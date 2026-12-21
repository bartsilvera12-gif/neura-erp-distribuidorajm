import "server-only";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";

/**
 * Pagos a proveedores (recibo semanal): un recibo cancela total o parcialmente
 * varias compras a crédito. No toca la compra ni el stock: solo descuenta saldo.
 */

export interface PagoItemInput { compra_id: string; monto: number }

export interface PagoProveedorInput {
  proveedor_id: string;
  numero_recibo: string;
  fecha: string;
  medio_pago: string;
  monto: number;
  observacion?: string | null;
  items: PagoItemInput[];
  created_by?: string | null;
  usuario_nombre?: string | null;
  comprobante_path?: string | null;
  comprobante_mime?: string | null;
}

export interface PagoProveedorRow {
  id: string;
  numero_recibo: string;
  fecha: string;
  medio_pago: string;
  monto: string | number;
  proveedor_id: string;
  proveedor: string | null;
  observacion: string | null;
  comprobante_path: string | null;
  estado: string;
  facturas: string | null;
}

function pool() {
  const p = getChatPostgresPool();
  if (!p) throw new Error("Pool no disponible.");
  return p;
}

export class PagoValidationError extends Error {}

export async function registrarPagoProveedor(schemaRaw: string, empresaId: string, input: PagoProveedorInput): Promise<string> {
  const schema = assertAllowedChatDataSchema(schemaRaw);
  const tC = quoteSchemaTable(schema, "compras");
  const tPd = quoteSchemaTable(schema, "pagos_proveedores_detalle");
  const tPp = quoteSchemaTable(schema, "pagos_proveedores");
  const tA = quoteSchemaTable(schema, "notas_credito_proveedor_aplicaciones");
  const tN = quoteSchemaTable(schema, "notas_credito_proveedor");

  if (!input.numero_recibo.trim()) throw new PagoValidationError("Falta el número de recibo.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.fecha)) throw new PagoValidationError("Fecha inválida.");
  if (!input.medio_pago.trim()) throw new PagoValidationError("Falta el medio de pago.");
  if (!input.items.length) throw new PagoValidationError("Elegí al menos una factura.");
  const suma = input.items.reduce((a, i) => a + (Number(i.monto) || 0), 0);
  if (input.items.some((i) => !(Number(i.monto) > 0))) throw new PagoValidationError("Cada factura debe tener un importe mayor a 0.");
  if (Math.abs(suma - input.monto) > 0.5) throw new PagoValidationError("El importe del recibo no coincide con la suma de las facturas.");
  if (new Set(input.items.map((i) => i.compra_id)).size !== input.items.length) throw new PagoValidationError("Factura repetida.");

  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    const dup = await client.query(
      `SELECT 1 FROM ${tPp} WHERE empresa_id = $1::uuid AND proveedor_id = $2::uuid AND lower(numero_recibo) = lower($3) AND estado = 'activo'`,
      [empresaId, input.proveedor_id, input.numero_recibo.trim()]
    );
    if (dup.rows.length) throw new PagoValidationError("Ya hay un recibo con ese número para este proveedor.");

    for (const it of input.items) {
      const { rows } = await client.query<{ total: string; proveedor_id: string; pagado: string; numero_control: string }>(
        `SELECT c.total, c.proveedor_id, c.numero_control,
                COALESCE((SELECT sum(d.monto) FROM ${tPd} d JOIN ${tPp} p ON p.id = d.pago_id
                           WHERE d.compra_id = c.id AND d.activo AND p.estado = 'activo'), 0)
                + COALESCE((SELECT sum(a.monto) FROM ${tA} a JOIN ${tN} n ON n.id = a.nota_id
                           WHERE a.compra_id = c.id AND a.activo AND n.estado = 'activo'), 0) AS pagado
           FROM ${tC} c
          WHERE c.id = $1::uuid AND c.empresa_id = $2::uuid AND c.tipo_pago = 'credito' AND COALESCE(c.estado,'') <> 'anulada'
          FOR UPDATE`,
        [it.compra_id, empresaId]
      );
      const c = rows[0];
      if (!c) throw new PagoValidationError("Una de las facturas no existe o no es a crédito.");
      if (c.proveedor_id !== input.proveedor_id) throw new PagoValidationError(`La compra ${c.numero_control} es de otro proveedor.`);
      const saldo = Number(c.total) - Number(c.pagado);
      if (Number(it.monto) > saldo + 0.5) {
        throw new PagoValidationError(`La compra ${c.numero_control} tiene saldo ${Math.round(saldo)}: no se puede pagar ${Math.round(Number(it.monto))}.`);
      }
    }

    const ins = await client.query<{ id: string }>(
      `INSERT INTO ${tPp} (empresa_id, proveedor_id, numero_recibo, fecha, medio_pago, monto, observacion,
                           comprobante_path, comprobante_mime, created_by, usuario_nombre)
       VALUES ($1::uuid,$2::uuid,$3,$4::date,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [empresaId, input.proveedor_id, input.numero_recibo.trim(), input.fecha, input.medio_pago.trim(), input.monto,
       input.observacion?.trim() || null, input.comprobante_path ?? null, input.comprobante_mime ?? null,
       input.created_by ?? null, input.usuario_nombre ?? null]
    );
    const pagoId = ins.rows[0].id;
    for (const it of input.items) {
      await client.query(
        `INSERT INTO ${tPd} (empresa_id, pago_id, compra_id, monto) VALUES ($1::uuid,$2::uuid,$3::uuid,$4)`,
        [empresaId, pagoId, it.compra_id, it.monto]
      );
    }
    await client.query("COMMIT");
    return pagoId;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function listPagosProveedores(
  schemaRaw: string, empresaId: string, proveedorId?: string | null
): Promise<PagoProveedorRow[]> {
  const schema = assertAllowedChatDataSchema(schemaRaw);
  const tPd = quoteSchemaTable(schema, "pagos_proveedores_detalle");
  const tPp = quoteSchemaTable(schema, "pagos_proveedores");
  const tC = quoteSchemaTable(schema, "compras");
  const tPr = quoteSchemaTable(schema, "proveedores");
  const params: unknown[] = [empresaId];
  let where = "p.empresa_id = $1::uuid";
  if (proveedorId) { params.push(proveedorId); where += ` AND p.proveedor_id = $2::uuid`; }
  const { rows } = await pool().query<PagoProveedorRow>(
    `SELECT p.id, p.numero_recibo, p.fecha::text AS fecha, p.medio_pago, p.monto, p.proveedor_id,
            pr.nombre AS proveedor, p.observacion, p.comprobante_path, p.estado,
            (SELECT string_agg(COALESCE(c.numero_comprobante, c.numero_control) || ' (' || round(d.monto)::text || ')', ', ')
               FROM ${tPd} d JOIN ${tC} c ON c.id = d.compra_id WHERE d.pago_id = p.id) AS facturas
       FROM ${tPp} p LEFT JOIN ${tPr} pr ON pr.id = p.proveedor_id
      WHERE ${where}
      ORDER BY p.fecha DESC, p.created_at DESC
      LIMIT 100`,
    params
  );
  return rows;
}

export async function anularPagoProveedor(schemaRaw: string, empresaId: string, pagoId: string): Promise<boolean> {
  const schema = assertAllowedChatDataSchema(schemaRaw);
  const tPp = quoteSchemaTable(schema, "pagos_proveedores");
  const r = await pool().query(
    `UPDATE ${tPp} SET estado = 'anulado', updated_at = now() WHERE id = $1::uuid AND empresa_id = $2::uuid AND estado = 'activo'`,
    [pagoId, empresaId]
  );
  return (r.rowCount ?? 0) > 0;
}
