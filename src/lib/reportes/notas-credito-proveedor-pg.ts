import "server-only";
import type { PoolClient } from "pg";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";

/**
 * Notas de crédito RECIBIDAS de proveedores (ej. bonificaciones). Descuentan el saldo de
 * Cuentas por Pagar. No crean una compra ni tocan el stock.
 * Si la factura ya está pagada (o la nota es mayor al saldo), lo que no se aplica queda como
 * crédito a favor, para aplicarlo después a otra factura (sin saldos negativos).
 */

export interface NotaCreditoInput {
  proveedor_id: string;
  compra_id?: string | null;
  numero_nota: string;
  fecha: string;
  motivo: string;
  monto: number;
  observacion?: string | null;
  created_by?: string | null;
  usuario_nombre?: string | null;
  comprobante_path?: string | null;
  comprobante_mime?: string | null;
}

export interface NotaCreditoRow {
  id: string;
  numero_nota: string;
  fecha: string;
  motivo: string;
  monto: string | number;
  proveedor_id: string;
  proveedor: string | null;
  compra_id: string | null;
  factura: string | null;
  aplicado: string | number;
  disponible: string | number;
  saldo_anterior: string | number | null;
  saldo_posterior: string | number | null;
  observacion: string | null;
  comprobante_path: string | null;
  estado: string;
}

export class NotaCreditoValidationError extends Error {}

function pool() {
  const p = getChatPostgresPool();
  if (!p) throw new Error("Pool no disponible.");
  return p;
}

function tablas(schemaRaw: string) {
  const schema = assertAllowedChatDataSchema(schemaRaw);
  return {
    tC: quoteSchemaTable(schema, "compras"),
    tPd: quoteSchemaTable(schema, "pagos_proveedores_detalle"),
    tPp: quoteSchemaTable(schema, "pagos_proveedores"),
    tN: quoteSchemaTable(schema, "notas_credito_proveedor"),
    tA: quoteSchemaTable(schema, "notas_credito_proveedor_aplicaciones"),
    tPr: quoteSchemaTable(schema, "proveedores"),
  };
}

type T = ReturnType<typeof tablas>;

/** Bloquea la compra y devuelve su saldo actual (total - pagos - notas de crédito). */
async function saldoCompraBloqueada(client: PoolClient, t: T, empresaId: string, compraId: string) {
  const { rows } = await client.query<{ total: string; proveedor_id: string; numero_control: string; saldo: string }>(
    `SELECT c.total, c.proveedor_id, c.numero_control,
            c.total
              - COALESCE((SELECT sum(d.monto) FROM ${t.tPd} d JOIN ${t.tPp} p ON p.id = d.pago_id
                           WHERE d.compra_id = c.id AND d.activo AND p.estado = 'activo'), 0)
              - COALESCE((SELECT sum(a.monto) FROM ${t.tA} a JOIN ${t.tN} n ON n.id = a.nota_id
                           WHERE a.compra_id = c.id AND a.activo AND n.estado = 'activo'), 0) AS saldo
       FROM ${t.tC} c
      WHERE c.id = $1::uuid AND c.empresa_id = $2::uuid AND c.tipo_pago = 'credito' AND COALESCE(c.estado,'') <> 'anulada'
      FOR UPDATE`,
    [compraId, empresaId]
  );
  return rows[0] ?? null;
}

async function aplicar(
  client: PoolClient, t: T, empresaId: string, notaId: string, compraId: string, proveedorId: string, tope: number
): Promise<{ aplicado: number; anterior: number; posterior: number; factura: string }> {
  const c = await saldoCompraBloqueada(client, t, empresaId, compraId);
  if (!c) throw new NotaCreditoValidationError("La factura no existe o no es a crédito.");
  if (c.proveedor_id !== proveedorId) throw new NotaCreditoValidationError(`La compra ${c.numero_control} es de otro proveedor.`);
  const anterior = Math.max(0, Number(c.saldo));
  const aplicado = Math.min(tope, anterior);
  if (aplicado > 0) {
    await client.query(
      `INSERT INTO ${t.tA} (empresa_id, nota_id, compra_id, monto, saldo_anterior, saldo_posterior)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6)`,
      [empresaId, notaId, compraId, aplicado, anterior, anterior - aplicado]
    );
  }
  return { aplicado, anterior, posterior: anterior - aplicado, factura: c.numero_control };
}

export async function registrarNotaCredito(schemaRaw: string, empresaId: string, input: NotaCreditoInput): Promise<string> {
  const t = tablas(schemaRaw);
  const numero = input.numero_nota.trim();
  if (!input.proveedor_id) throw new NotaCreditoValidationError("Elegí el proveedor.");
  if (!numero) throw new NotaCreditoValidationError("Falta el número de la nota de crédito.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.fecha)) throw new NotaCreditoValidationError("Fecha inválida.");
  if (!input.motivo.trim()) throw new NotaCreditoValidationError("Falta el motivo.");
  if (!(Number(input.monto) > 0)) throw new NotaCreditoValidationError("El importe debe ser mayor a 0.");

  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    const dup = await client.query(
      `SELECT 1 FROM ${t.tN} WHERE empresa_id = $1::uuid AND proveedor_id = $2::uuid AND lower(numero_nota) = lower($3) AND estado = 'activo'`,
      [empresaId, input.proveedor_id, numero]
    );
    if (dup.rows.length) throw new NotaCreditoValidationError("Esa nota de crédito ya fue registrada para este proveedor.");

    const prov = await client.query(`SELECT 1 FROM ${t.tPr} WHERE id = $1::uuid`, [input.proveedor_id]);
    if (!prov.rows.length) throw new NotaCreditoValidationError("Proveedor no encontrado.");

    const ins = await client.query<{ id: string }>(
      `INSERT INTO ${t.tN} (empresa_id, proveedor_id, compra_id, numero_nota, fecha, motivo, monto, observacion,
                            comprobante_path, comprobante_mime, created_by, usuario_nombre)
       VALUES ($1::uuid,$2::uuid,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [empresaId, input.proveedor_id, input.compra_id || null, numero, input.fecha, input.motivo.trim(), input.monto,
       input.observacion?.trim() || null, input.comprobante_path ?? null, input.comprobante_mime ?? null,
       input.created_by ?? null, input.usuario_nombre ?? null]
    );
    const id = ins.rows[0].id;
    if (input.compra_id) {
      const r = await aplicar(client, t, empresaId, id, input.compra_id, input.proveedor_id, Number(input.monto));
      await client.query(`UPDATE ${t.tN} SET saldo_anterior = $2, saldo_posterior = $3 WHERE id = $1::uuid`, [id, r.anterior, r.posterior]);
    }
    await client.query("COMMIT");
    return id;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    if ((e as { code?: string })?.code === "23505") throw new NotaCreditoValidationError("Esa nota de crédito ya fue registrada para este proveedor.");
    throw e;
  } finally {
    client.release();
  }
}

/** Aplica el crédito que sobró de una nota a otra factura del mismo proveedor. */
export async function aplicarCreditoDisponible(schemaRaw: string, empresaId: string, notaId: string, compraId: string): Promise<number> {
  const t = tablas(schemaRaw);
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ proveedor_id: string; disponible: string }>(
      `SELECT n.proveedor_id, n.monto - COALESCE((SELECT sum(a.monto) FROM ${t.tA} a WHERE a.nota_id = n.id AND a.activo), 0) AS disponible
         FROM ${t.tN} n WHERE n.id = $1::uuid AND n.empresa_id = $2::uuid AND n.estado = 'activo' FOR UPDATE`,
      [notaId, empresaId]
    );
    const n = rows[0];
    if (!n) throw new NotaCreditoValidationError("Nota de crédito no encontrada o anulada.");
    if (Number(n.disponible) <= 0.5) throw new NotaCreditoValidationError("Esta nota de crédito ya está aplicada por completo.");
    const r = await aplicar(client, t, empresaId, notaId, compraId, n.proveedor_id, Number(n.disponible));
    if (r.aplicado <= 0) throw new NotaCreditoValidationError("La factura elegida no tiene saldo para descontar.");
    await client.query("COMMIT");
    return r.aplicado;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function listNotasCredito(schemaRaw: string, empresaId: string, proveedorId?: string | null): Promise<NotaCreditoRow[]> {
  const t = tablas(schemaRaw);
  const params: unknown[] = [empresaId];
  let where = "n.empresa_id = $1::uuid";
  if (proveedorId) { params.push(proveedorId); where += " AND n.proveedor_id = $2::uuid"; }
  const { rows } = await pool().query<NotaCreditoRow>(
    `SELECT n.id, n.numero_nota, n.fecha::text AS fecha, n.motivo, n.monto, n.proveedor_id, pr.nombre AS proveedor,
            n.compra_id, COALESCE(c.numero_comprobante, c.numero_control) AS factura,
            COALESCE(ap.aplicado, 0) AS aplicado,
            CASE WHEN n.estado = 'activo' THEN n.monto - COALESCE(ap.aplicado, 0) ELSE 0 END AS disponible,
            n.saldo_anterior, n.saldo_posterior, n.observacion, n.comprobante_path, n.estado
       FROM ${t.tN} n
       LEFT JOIN ${t.tPr} pr ON pr.id = n.proveedor_id
       LEFT JOIN ${t.tC} c ON c.id = n.compra_id
       LEFT JOIN LATERAL (SELECT sum(a.monto) AS aplicado FROM ${t.tA} a WHERE a.nota_id = n.id AND a.activo) ap ON true
      WHERE ${where}
      ORDER BY n.fecha DESC, n.created_at DESC
      LIMIT 100`,
    params
  );
  return rows;
}

export async function anularNotaCredito(schemaRaw: string, empresaId: string, notaId: string): Promise<boolean> {
  const t = tablas(schemaRaw);
  const r = await pool().query(
    `UPDATE ${t.tN} SET estado = 'anulado', updated_at = now() WHERE id = $1::uuid AND empresa_id = $2::uuid AND estado = 'activo'`,
    [notaId, empresaId]
  );
  return (r.rowCount ?? 0) > 0;
}
