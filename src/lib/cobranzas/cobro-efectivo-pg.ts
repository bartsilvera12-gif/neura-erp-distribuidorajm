import "server-only";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";
import { getConfigContable, generarAsientoEnTx, type AsientoLineaInput } from "@/lib/contabilidad/asientos-pg";

/**
 * Cobro en EFECTIVO de facturas, inmediato.
 *
 * A diferencia de la transferencia (que queda pendiente en Conciliación bancaria
 * hasta que un admin confirma que la plata entró al banco), el efectivo ya está
 * en mano: no hay banco que conciliar, así que el cobro se aplica al instante.
 *
 * Todo ocurre en UNA transacción atómica (o todas las facturas o ninguna). Por
 * cada factura: nace el pago (método 'efectivo') → baja el saldo/estado → y, si
 * la empresa lleva contabilidad (tiene cuenta de Caja configurada), se genera el
 * asiento Debe Caja / Haber Clientes (o Anticipos si la factura todavía no está
 * contabilizada), igual que al aprobar una transferencia pero contra Caja.
 *
 * Si NO hay cuenta de Caja configurada, el cobro igual se registra sin asiento
 * (como el módulo Pagos): no se bloquea a quien no usa el módulo de contabilidad.
 */

export class CobroEfectivoError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function pool() {
  const p = getChatPostgresPool();
  if (!p) throw new Error("Pool no disponible.");
  return p;
}

/** Una parte del cobro: un medio con su monto y los datos propios del medio. */
export interface ParteCobro {
  medio: "efectivo" | "transferencia" | "cheque";
  monto: number;
  banco?: string | null;
  numero?: string | null; // N° de cheque o de operación
  fecha_emision?: string | null;
  fecha_cobro?: string | null;
}

export interface RegistrarEfectivoMultipleInput {
  fecha: string;
  referencia?: string | null;
  created_by: string | null;
  items: { factura_id: string; monto: number }[];
  /** Si no viene, todo el cobro es efectivo. Si viene (cheque / mixto), su suma debe igualar la de los items. */
  partes?: ParteCobro[];
}

function referenciaDeParte(p: ParteCobro, base: string | null): string | null {
  const t: string[] = [];
  if (base) t.push(base);
  if (p.medio === "cheque") {
    if (p.banco) t.push(`Banco: ${p.banco}`);
    if (p.numero) t.push(`Cheque N° ${p.numero}`);
    if (p.fecha_emision) t.push(`Emitido ${p.fecha_emision}`);
    if (p.fecha_cobro) t.push(`A cobrar ${p.fecha_cobro}`);
  } else if (p.medio === "transferencia") {
    if (p.banco) t.push(`Banco: ${p.banco}`);
    if (p.numero) t.push(`Operación N° ${p.numero}`);
  }
  return t.length > 0 ? t.join(" · ") : null;
}

export interface CobroEfectivoRow {
  pago_id: string;
  factura_id: string;
  cliente_id: string | null;
  numero_factura: string;
  monto: number;
  nuevo_saldo: number;
  nuevo_estado: string;
  contabilizado: boolean;
}

export async function registrarEfectivoMultiple(
  schemaRaw: string,
  empresaId: string,
  d: RegistrarEfectivoMultipleInput
): Promise<CobroEfectivoRow[]> {
  const schema = assertAllowedChatDataSchema(schemaRaw);
  const tF = quoteSchemaTable(schema, "facturas");
  const tP = quoteSchemaTable(schema, "pagos");

  const items = (d.items ?? []).filter((it) => it && it.factura_id && Number(it.monto) > 0);
  if (items.length === 0) throw new CobroEfectivoError("Seleccioná al menos una factura con monto.");
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(d.fecha)) ? d.fecha : new Date().toISOString().slice(0, 10);
  const referencia = d.referencia?.trim() || null;

  // La contabilidad es opcional: solo asentamos si hay cuenta de Caja cargada.
  const config = await getConfigContable(schema, empresaId);
  const contabiliza = !!config?.cuenta_caja_id;

  const totalItems = items.reduce((s, it) => s + Number(it.monto), 0);
  const partes: ParteCobro[] =
    d.partes && d.partes.length > 0
      ? d.partes.filter((p) => Number(p.monto) > 0)
      : [{ medio: "efectivo", monto: totalItems }];
  const totalPartes = partes.reduce((s, p) => s + Number(p.monto), 0);
  if (partes.length === 0 || Math.abs(totalPartes - totalItems) > 0.5) {
    throw new CobroEfectivoError(
      `Lo repartido por forma de pago (${Math.round(totalPartes)}) no coincide con el total a cobrar (${Math.round(totalItems)}).`
    );
  }
  for (const p of partes) {
    if (p.medio === "cheque" && !p.numero?.trim()) throw new CobroEfectivoError("Cheque: falta el número.");
    if (p.medio === "cheque" && !p.banco?.trim()) throw new CobroEfectivoError("Cheque: falta el banco.");
    if (p.medio === "cheque" && !p.fecha_cobro) throw new CobroEfectivoError("Cheque: falta la fecha.");
  }
  const restantes = partes.map((parte) => ({ parte, resto: Number(parte.monto) }));

  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    const out: CobroEfectivoRow[] = [];
    for (const it of items) {
      const { rows: fr } = await client.query<{
        estado: string;
        estado_contable: string;
        saldo: string;
        cliente_id: string | null;
        moneda: string;
        numero_factura: string;
      }>(
        `SELECT estado, estado_contable, saldo, cliente_id, moneda, numero_factura
           FROM ${tF} WHERE id=$1::uuid AND empresa_id=$2::uuid FOR UPDATE`,
        [it.factura_id, empresaId]
      );
      const f = fr[0];
      if (!f) throw new CobroEfectivoError("Factura no encontrada.", 404);
      if (["Anulado", "Corregida NC"].includes(f.estado)) {
        throw new CobroEfectivoError(`La factura ${f.numero_factura} está anulada o corregida por NC.`);
      }
      const saldo = Number(f.saldo);
      const monto = Number(it.monto);
      if (monto > saldo) {
        throw new CobroEfectivoError(
          `El monto (${monto}) supera el saldo de la factura ${f.numero_factura} (${saldo}).`
        );
      }

      // Anticipo si la factura todavía no tiene asiento de venta (mismo criterio que la aprobación de transferencias).
      const esAnticipo = f.estado_contable !== "contabilizado";

      // Reparte el monto de esta factura entre las partes (en orden, sin duplicar):
      // cada parte se va consumiendo de factura en factura.
      const slices: { parte: ParteCobro; monto: number }[] = [];
      let faltaFactura = monto;
      for (const pr of restantes) {
        if (faltaFactura <= 0.0001) break;
        if (pr.resto <= 0.0001) continue;
        const x = Math.min(pr.resto, faltaFactura);
        slices.push({ parte: pr.parte, monto: x });
        pr.resto -= x;
        faltaFactura -= x;
      }
      if (slices.length === 0) throw new CobroEfectivoError("El reparto por forma de pago no alcanza para las facturas.");

      const nuevoSaldo = Math.max(0, saldo - monto);
      /** CHECK en BD solo admite Pagado | Pendiente | Vencido | Anulado — nunca "Parcial". */
      const nuevoEstado = nuevoSaldo <= 0 ? "Pagado" : f.estado === "Vencido" ? "Vencido" : "Pendiente";
      await client.query(
        `UPDATE ${tF} SET saldo=$3::numeric, estado=$4, updated_at=now() WHERE id=$1::uuid AND empresa_id=$2::uuid`,
        [it.factura_id, empresaId, nuevoSaldo, nuevoEstado]
      );

      for (const sl of slices) {
        // 1) Nace el pago de esta parte (el saldo ya se bajó arriba, una sola vez por factura).
        const { rows: pr } = await client.query<{ id: string }>(
          `INSERT INTO ${tP} (empresa_id, factura_id, cliente_id, monto, fecha_pago, metodo_pago, referencia, es_anticipo)
           VALUES ($1::uuid,$2::uuid,$3::uuid,$4::numeric,$5::date,$6,$7,$8::boolean)
           RETURNING id`,
          [empresaId, it.factura_id, f.cliente_id, sl.monto, fecha, sl.parte.medio, referenciaDeParte(sl.parte, referencia), esAnticipo]
        );
        const pagoId = pr[0].id;

        // 2) Asiento Debe Caja (o Banco si es transferencia) / Haber Clientes (o Anticipos), solo si hay contabilidad.
        let contabilizado = false;
        if (contabiliza) {
          const ctaHaber = esAnticipo ? config!.cuenta_anticipos_clientes_id : config!.cuenta_clientes_id;
          if (!ctaHaber) {
            throw new CobroEfectivoError(
              esAnticipo
                ? "Configurá la cuenta de Anticipos de Clientes en Configuración Contable."
                : "Configurá la cuenta general de Clientes (CxC) en Configuración Contable."
            );
          }
          // Cheque: queda en caja (valores a depositar) hasta que se deposite.
          const ctaDebe = sl.parte.medio === "transferencia" ? config!.cuenta_banco_id : config!.cuenta_caja_id;
          if (!ctaDebe) throw new CobroEfectivoError("Configurá la cuenta de Banco en Configuración Contable.");
          const etiqueta = sl.parte.medio === "efectivo" ? "efectivo" : sl.parte.medio;
          const lineas: AsientoLineaInput[] = [
            {
              cuenta_contable_id: ctaDebe,
              descripcion: `Cobro en ${etiqueta}`,
              debe: sl.monto,
              haber: 0,
              documento_tipo: "cobro",
              documento_id: pagoId,
            },
            {
              cuenta_contable_id: ctaHaber,
              descripcion: esAnticipo ? "Anticipos de clientes" : "Clientes / CxC",
              debe: 0,
              haber: sl.monto,
              documento_tipo: "cobro",
              documento_id: pagoId,
            },
          ];
          const asiento = await generarAsientoEnTx(client, schema, empresaId, {
            origen_tipo: "cobro_cliente",
            origen_id: pagoId,
            evento_origen: "cobro_efectivo",
            fecha_contable: fecha,
            glosa: `Cobro ${etiqueta} ${f.numero_factura}`,
            moneda: f.moneda === "USD" ? "USD" : "PYG",
            tipo_cambio: 1,
            lineas,
            createdBy: d.created_by,
          });
          await client.query(
            `UPDATE ${tP} SET estado_contable='contabilizado', asiento_contable_id=$3::uuid WHERE id=$1::uuid AND empresa_id=$2::uuid`,
            [pagoId, empresaId, asiento.id]
          );
          contabilizado = true;
        }

        out.push({
          pago_id: pagoId,
          factura_id: it.factura_id,
          cliente_id: f.cliente_id,
          numero_factura: f.numero_factura,
          monto: sl.monto,
          nuevo_saldo: nuevoSaldo,
          nuevo_estado: nuevoEstado,
          contabilizado,
        });
      }
    }
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => null);
    throw e;
  } finally {
    client.release();
  }
}
