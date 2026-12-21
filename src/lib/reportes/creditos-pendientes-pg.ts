import "server-only";
import type { Pool } from "pg";
import { quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";
import { queryWithRetry } from "@/lib/supabase/pg-retry";

/**
 * Créditos pendientes por cobrar. Se calcula al momento de consultar desde las
 * ventas a crédito (no anuladas) y los ingresos de caja imputados a cada una
 * (los cobros anulados no cuentan), igual que la cobranza del sistema: no hay
 * una planilla ni una segunda cuenta que mantener.
 *
 * Sector de cada factura:
 *  - su punto de expedición coincide con el de un camión → ese camión;
 *  - si no, por quien abrió la caja de la venta: administrador → Administración,
 *    repartidor → su camión, cualquier otro → Salón.
 */

const TZ = "America/Asuncion";

export type EstadoCredito = "pendiente" | "parcial" | "vencida" | "cobrada";

export interface CreditoRow {
  venta_id: string;
  cliente: string;
  factura: string;
  fecha: string;
  vencimiento: string;
  monto: number;
  cobrado: number;
  saldo: number;
  dias_atraso: number;
  estado: EstadoCredito;
  /** "salon" | "administracion" | "camion:<id>" */
  sector: string;
  sector_nombre: string;
  /** Punto de expedición real de la factura ("" si no tiene). */
  punto: string;
}

export interface CreditosResumen {
  total_vendido: number;
  total_recuperado: number;
  total_pendiente: number;
  total_vencido: number;
  facturas_pendientes: number;
  /** Cobranzas recibidas en el período sobre facturas emitidas antes del período. */
  cobrado_facturas_anteriores: number;
  clientes_mayor_deuda: { cliente: string; saldo: number; facturas: number }[];
  por_vendedor: {
    sector: string; sector_nombre: string; total_vendido: number; total_cobrado: number;
    total_pendiente: number; total_vencido: number; facturas_pendientes: number;
    clientes_mayor_deuda: { cliente: string; saldo: number }[];
  }[];
}

export interface CreditosOpciones {
  camiones: { id: string; nombre: string }[];
}

export interface CreditosFiltro {
  /** "" = todos | "salon" | "administracion" | "camion:<id>" */
  sector?: string;
  /** "pendientes" (por defecto) | "todas" (incluye las ya cobradas: historial) */
  ver?: string;
  desde?: string;
  hasta?: string;
  /** "" = todos | pendiente | parcial | cobrada (pagado) | vencida */
  estado?: string;
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

export async function getCreditosPendientes(
  pool: Pool,
  schemaRaw: string,
  empresaId: string,
  filtro: CreditosFiltro,
  /** Puntos de expedición permitidos (repartidor); null = ve todo. */
  soloPuntos: string[] | null
): Promise<{ rows: CreditoRow[]; resumen: CreditosResumen; opciones: CreditosOpciones }> {
  const schema = assertAllowedChatDataSchema(schemaRaw);
  const tV = quoteSchemaTable(schema, "ventas");
  const tCl = quoteSchemaTable(schema, "clientes");
  const tF = quoteSchemaTable(schema, "facturas");
  const tM = quoteSchemaTable(schema, "caja_movimientos");
  const tK = quoteSchemaTable(schema, "cajas");
  const tU = quoteSchemaTable(schema, "usuarios");
  const tCam = quoteSchemaTable(schema, "camiones");

  const cols = await queryWithRetry<{ columna: string }>(
    pool,
    `SELECT column_name AS columna FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'clientes'`,
    [schema]
  );
  const colCli = new Set(cols.rows.map((r) => r.columna));
  const cand = ["empresa", "nombre_contacto", "nombre", "razon_social"].filter((c) => colCli.has(c));
  const exprNombre = cand.length
    ? `COALESCE(${cand.map((c) => `NULLIF(btrim(c.${c}), '')`).join(", ")}, 'Sin nombre')`
    : `'Sin nombre'`;

  const params: unknown[] = [empresaId, TZ];
  let extra = "";
  if (FECHA.test(filtro.desde ?? "")) {
    params.push(filtro.desde);
    extra += ` AND (v.fecha AT TIME ZONE $2)::date >= $${params.length}::date`;
  }
  if (FECHA.test(filtro.hasta ?? "")) {
    params.push(filtro.hasta);
    extra += ` AND (v.fecha AT TIME ZONE $2)::date <= $${params.length}::date`;
  }
  if (soloPuntos) {
    params.push(soloPuntos);
    extra += ` AND fx.punto_expedicion = ANY($${params.length}::text[])`;
  }

  const q = await queryWithRetry<{
    id: string; cliente: string; factura: string; fecha: string; vencimiento: string; total: string; cobrado: string;
    dias: number; sector: string; sector_nombre: string; punto: string;
  }>(
    pool,
    `SELECT v.id::text AS id, ${exprNombre} AS cliente,
            COALESCE(fx.numero_factura, v.numero_control) AS factura,
            (v.fecha AT TIME ZONE $2)::date::text AS fecha,
            ((v.fecha AT TIME ZONE $2)::date + COALESCE(v.plazo_dias, 0))::text AS vencimiento,
            v.total::text AS total,
            COALESCE((SELECT sum(m.monto) FROM ${tM} m
                       WHERE m.venta_id = v.id AND m.tipo = 'ingreso' AND m.anulado_at IS NULL), 0)::text AS cobrado,
            ((now() AT TIME ZONE $2)::date - ((v.fecha AT TIME ZONE $2)::date + COALESCE(v.plazo_dias, 0)))::int AS dias,
            COALESCE(NULLIF(btrim(fx.punto_expedicion), ''), '') AS punto,
            CASE WHEN cam.id IS NOT NULL THEN 'camion:' || cam.id::text
                 WHEN u.rol = 'admin' THEN 'administracion'
                 ELSE 'salon' END AS sector,
            CASE WHEN cam.id IS NOT NULL THEN cam.alias
                 WHEN u.rol = 'admin' THEN 'Administración'
                 ELSE 'Salón' END AS sector_nombre
       FROM ${tV} v
       LEFT JOIN ${tCl} c ON c.id = v.cliente_id
       LEFT JOIN ${tF} fx ON fx.id = v.factura_id AND fx.empresa_id = v.empresa_id
       LEFT JOIN ${tK} k ON k.id = v.caja_id
       LEFT JOIN ${tU} u ON u.id = k.abierta_por
       LEFT JOIN LATERAL (
         SELECT cm.id, cm.alias FROM ${tCam} cm
          WHERE cm.empresa_id = v.empresa_id
            AND ((NULLIF(btrim(fx.punto_expedicion), '') IS NOT NULL
                  AND lpad(btrim(cm.punto_expedicion), 3, '0') = lpad(btrim(fx.punto_expedicion), 3, '0'))
              OR (NULLIF(btrim(fx.punto_expedicion), '') IS NULL AND u.rol = 'vendedor_movil'
                  AND cm.repartidor_id = u.id AND cm.activo = true))
          ORDER BY cm.activo DESC, cm.created_at DESC LIMIT 1
       ) cam ON true
      WHERE v.empresa_id = $1::uuid
        AND v.tipo_venta = 'CREDITO'
        AND COALESCE(v.estado, '') <> 'anulada'
        ${extra}
      ORDER BY 5 NULLS LAST, 2, 3`,
    params
  );

  const sectorFiltro = (filtro.sector ?? "").trim();
  const estadoFiltro = ["pendiente", "parcial", "cobrada", "vencida"].includes(filtro.estado ?? "") ? filtro.estado! : "";
  const todas = filtro.ver === "todas" || estadoFiltro === "cobrada";
  const rows: CreditoRow[] = [];
  const resumen: CreditosResumen = {
    total_vendido: 0, total_recuperado: 0, total_pendiente: 0, total_vencido: 0, facturas_pendientes: 0,
    cobrado_facturas_anteriores: 0, clientes_mayor_deuda: [], por_vendedor: [],
  };
  const deudaCliente = new Map<string, { saldo: number; facturas: number }>();
  const porV = new Map<string, CreditosResumen["por_vendedor"][number] & { _d: Map<string, number> }>();

  for (const r of q.rows) {
    if (sectorFiltro && r.sector !== sectorFiltro) continue;
    const monto = Number(r.total) || 0;
    const cobrado = Math.min(Number(r.cobrado) || 0, monto);
    const saldo = Math.max(0, monto - cobrado);
    const saldada = !(saldo > 0.5);
    const atraso = Math.max(0, r.dias);
    const estado: EstadoCredito = saldada ? "cobrada" : atraso > 0 ? "vencida" : cobrado > 0.5 ? "parcial" : "pendiente";

    let pv = porV.get(r.sector);
    if (!pv) {
      pv = {
        sector: r.sector, sector_nombre: r.sector_nombre, total_vendido: 0, total_cobrado: 0, total_pendiente: 0,
        total_vencido: 0, facturas_pendientes: 0, clientes_mayor_deuda: [], _d: new Map(),
      };
      porV.set(r.sector, pv);
    }
    resumen.total_vendido += monto;
    resumen.total_recuperado += cobrado;
    pv.total_vendido += monto;
    pv.total_cobrado += cobrado;
    if (!saldada) {
      resumen.total_pendiente += saldo;
      resumen.facturas_pendientes += 1;
      pv.total_pendiente += saldo;
      pv.facturas_pendientes += 1;
      if (atraso > 0) { resumen.total_vencido += saldo; pv.total_vencido += saldo; }
      const dc = deudaCliente.get(r.cliente) ?? { saldo: 0, facturas: 0 };
      dc.saldo += saldo; dc.facturas += 1;
      deudaCliente.set(r.cliente, dc);
      pv._d.set(r.cliente, (pv._d.get(r.cliente) ?? 0) + saldo);
    }
    if (saldada && !todas) continue;
    if (estadoFiltro && estado !== estadoFiltro) continue;
    rows.push({
      punto: r.punto,
      venta_id: r.id, cliente: r.cliente, factura: r.factura, fecha: r.fecha, vencimiento: r.vencimiento,
      monto, cobrado, saldo: saldada ? 0 : saldo, dias_atraso: saldada ? 0 : atraso, estado,
      sector: r.sector, sector_nombre: r.sector_nombre,
    });
  }
  resumen.clientes_mayor_deuda = [...deudaCliente.entries()]
    .map(([cliente, d]) => ({ cliente, saldo: d.saldo, facturas: d.facturas }))
    .sort((a, b) => b.saldo - a.saldo).slice(0, 5);
  resumen.por_vendedor = [...porV.values()].map(({ _d, ...p }) => ({
    ...p,
    clientes_mayor_deuda: [..._d.entries()].map(([cliente, saldo]) => ({ cliente, saldo })).sort((a, b) => b.saldo - a.saldo).slice(0, 3),
  })).sort((a, b) => a.sector_nombre.localeCompare(b.sector_nombre));

  // Cobranzas del período sobre facturas emitidas antes del período (solo sin filtro de sector).
  if (FECHA.test(filtro.desde ?? "") && !sectorFiltro) {
    const p2: unknown[] = [empresaId, TZ, filtro.desde];
    let ex2 = "";
    if (FECHA.test(filtro.hasta ?? "")) { p2.push(filtro.hasta); ex2 += ` AND (m.created_at AT TIME ZONE $2)::date <= $${p2.length}::date`; }
    if (soloPuntos) { p2.push(soloPuntos); ex2 += ` AND fx.punto_expedicion = ANY($${p2.length}::text[])`; }
    const c = await queryWithRetry<{ s: string }>(
      pool,
      `SELECT COALESCE(sum(m.monto), 0)::text AS s
         FROM ${tM} m
         JOIN ${tV} v ON v.id = m.venta_id
         LEFT JOIN ${tF} fx ON fx.id = v.factura_id AND fx.empresa_id = v.empresa_id
        WHERE v.empresa_id = $1::uuid AND v.tipo_venta = 'CREDITO' AND COALESCE(v.estado, '') <> 'anulada'
          AND m.tipo = 'ingreso' AND m.anulado_at IS NULL
          AND (v.fecha AT TIME ZONE $2)::date < $3::date
          AND (m.created_at AT TIME ZONE $2)::date >= $3::date ${ex2}`,
      p2
    );
    resumen.cobrado_facturas_anteriores = Number(c.rows[0]?.s) || 0;
  }
  // Más atrasadas primero.
  rows.sort((a, b) => b.dias_atraso - a.dias_atraso || a.cliente.localeCompare(b.cliente));

  const cams = await queryWithRetry<{ id: string; alias: string }>(
    pool,
    `SELECT id::text AS id, alias FROM ${tCam} WHERE empresa_id = $1::uuid AND activo = true ORDER BY alias`,
    [empresaId]
  );
  return { rows, resumen, opciones: { camiones: cams.rows.map((c) => ({ id: c.id, nombre: c.alias })) } };
}
