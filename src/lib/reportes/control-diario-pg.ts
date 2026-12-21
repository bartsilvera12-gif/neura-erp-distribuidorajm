import "server-only";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { queryWithRetry } from "@/lib/supabase/pg-retry";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";
import { armarControlDiario, type CajaDia, type ControlDiario, type MovDetalle, type Sector } from "@/lib/reportes/control-diario";

/**
 * Control diario: lee cajas, movimientos de caja y ventas del día (solo lectura).
 * Cada cobro se cuenta una sola vez (el movimiento de caja de la venta);
 * las ventas a crédito se muestran aparte y no suman como plata recibida.
 */
const TZ = "America/Asuncion";
const n = (v: unknown) => (v == null ? 0 : Number(v) || 0);
const esCorte = (c: string) => /corte|dep[oó]sito|cierre|retiro/i.test(c);

export async function getControlDiario(
  schemaRaw: string,
  empresaId: string,
  fecha: string,
  filtro: { usuario?: string; sector?: string }
): Promise<ControlDiario> {
  const schema = assertAllowedChatDataSchema(schemaRaw);
  const pool = getChatPostgresPool();
  if (!pool) throw new Error("Pool no disponible.");
  const tC = quoteSchemaTable(schema, "cajas");
  const tM = quoteSchemaTable(schema, "caja_movimientos");
  const tV = quoteSchemaTable(schema, "ventas");
  const tU = quoteSchemaTable(schema, "usuarios");

  const cajasQ = await queryWithRetry<{
    id: string; numero_caja: number; estado: string; abierta_por: string | null; usuario: string | null; rol: string | null;
    apertura: string; contado: string | null;
  }>(
    pool,
    `SELECT k.id, k.numero_caja, k.estado, k.abierta_por::text AS abierta_por,
            COALESCE(NULLIF(btrim(u.nombre), ''), u.email) AS usuario, u.rol,
            (COALESCE(k.monto_apertura, 0) + COALESCE(k.sencillo, 0))::text AS apertura,
            k.monto_cierre_contado::text AS contado
       FROM ${tC} k
       LEFT JOIN ${tU} u ON u.id = k.abierta_por
      WHERE k.empresa_id = $1::uuid
        AND (k.fecha_apertura AT TIME ZONE $2)::date = $3::date
      ORDER BY k.fecha_apertura`,
    [empresaId, TZ, fecha]
  );
  const ids = cajasQ.rows.map((c) => c.id);

  const movs = ids.length
    ? (
        await queryWithRetry<{
          caja_id: string; tipo: string; concepto: string | null; medio: string; monto: string;
          venta_tipo: string | null; hora: string;
        }>(
          pool,
          `SELECT mv.caja_id, mv.tipo, mv.concepto, lower(btrim(COALESCE(mv.medio_pago, ''))) AS medio, mv.monto::text AS monto,
                  v.tipo_venta AS venta_tipo, to_char(mv.created_at AT TIME ZONE $3, 'HH24:MI') AS hora
             FROM ${tM} mv
             LEFT JOIN ${tV} v ON v.id = mv.venta_id
            WHERE mv.empresa_id = $1::uuid AND mv.caja_id = ANY($2::uuid[]) AND mv.anulado_at IS NULL
            ORDER BY mv.created_at`,
          [empresaId, ids, TZ]
        )
      ).rows
    : [];

  const ventas = ids.length
    ? (
        await queryWithRetry<{ caja_id: string; credito: string; descuentos: string }>(
          pool,
          `SELECT caja_id::text AS caja_id,
                  COALESCE(sum(total) FILTER (WHERE tipo_venta = 'CREDITO'), 0)::text AS credito,
                  COALESCE(sum(descuento_monto), 0)::text AS descuentos
             FROM ${tV}
            WHERE caja_id = ANY($1::uuid[]) AND COALESCE(estado, '') <> 'anulada'
            GROUP BY caja_id`,
          [ids]
        )
      ).rows
    : [];
  const ventaPorCaja = new Map(ventas.map((v) => [v.caja_id, v]));

  const todas: CajaDia[] = cajasQ.rows.map((c) => {
    const propios = movs.filter((m) => m.caja_id === c.id);
    const r: CajaDia = {
      caja_id: c.id,
      numero_caja: Number(c.numero_caja),
      usuario_id: c.abierta_por,
      usuario: c.usuario ?? (c.abierta_por ? `Usuario ${c.abierta_por.slice(0, 8)}` : "Sin usuario"),
      sector: c.rol === "vendedor_movil" ? "repartidor" : c.rol === "admin" ? "administracion" : "salon",
      fecha,
      estado: c.estado,
      apertura: n(c.apertura),
      ventas_efectivo: 0, ventas_transferencia: 0, ventas_otros: 0,
      ventas_credito: n(ventaPorCaja.get(c.id)?.credito),
      cobranzas_efectivo: 0, cobranzas_transferencia: 0, cobranzas_cheque: 0, cobranzas_otros: 0,
      otros_ingresos_efectivo: 0, otros_ingresos_no_efectivo: 0,
      descuentos: n(ventaPorCaja.get(c.id)?.descuentos),
      gastos: 0, cortes: 0,
      efectivo_contado: c.contado === null ? null : n(c.contado),
      detalle_gastos: [], detalle_cortes: [], detalle_ingresos: [],
    };
    for (const m of propios) {
      const monto = n(m.monto);
      const concepto = m.concepto?.trim() || "Sin concepto";
      const det: MovDetalle = { hora: m.hora, concepto, monto, medio: m.medio };
      if (m.tipo === "ingreso") {
        if (m.venta_tipo === "CONTADO") {
          if (m.medio === "efectivo") r.ventas_efectivo += monto;
          else if (m.medio === "transferencia") r.ventas_transferencia += monto;
          else r.ventas_otros += monto;
        } else if (m.venta_tipo === "CREDITO") {
          if (m.medio === "efectivo") r.cobranzas_efectivo += monto;
          else if (m.medio === "transferencia") r.cobranzas_transferencia += monto;
          else if (m.medio === "cheque") r.cobranzas_cheque += monto;
          else r.cobranzas_otros += monto;
        } else {
          // Ingreso cargado a mano (no viene de una venta).
          if (m.medio === "efectivo") r.otros_ingresos_efectivo += monto;
          else r.otros_ingresos_no_efectivo += monto;
          r.detalle_ingresos.push(det);
        }
        continue;
      }
      if (m.medio !== "efectivo" && m.tipo !== "retiro") {
        // Egreso/ajuste que no salió del efectivo: no afecta lo que hay que rendir.
        if (m.tipo === "egreso") r.detalle_gastos.push(det);
        continue;
      }
      if (m.tipo === "retiro" || (m.tipo === "egreso" && esCorte(concepto))) {
        r.cortes += monto;
        r.detalle_cortes.push(det);
      } else if (m.tipo === "egreso") {
        r.gastos += monto;
        r.detalle_gastos.push(det);
      } else if (m.tipo === "ajuste") {
        r.gastos -= monto;
      }
    }
    return r;
  });

  const usuarios = new Map<string, string>();
  for (const c of todas) if (c.usuario_id) usuarios.set(c.usuario_id, c.usuario);

  const sectores: Sector[] = ["salon", "administracion", "repartidor"];
  const filtradas = todas.filter(
    (c) =>
      (!filtro.usuario || c.usuario_id === filtro.usuario) &&
      (!filtro.sector || !sectores.includes(filtro.sector as Sector) || c.sector === filtro.sector)
  );
  const res = armarControlDiario(fecha, filtradas);
  res.usuarios = [...usuarios.entries()].map(([id, nombre]) => ({ id, nombre })).sort((a, b) => a.nombre.localeCompare(b.nombre));
  return res;
}
