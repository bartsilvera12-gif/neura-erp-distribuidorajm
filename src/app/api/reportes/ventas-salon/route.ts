import { NextRequest, NextResponse } from "next/server";
import { getTenantSupabaseFromAuthWithRol } from "@/lib/supabase/tenant-api";
import { esRolAdminEmpresaOGlobal } from "@/lib/auth/rol-empresa";
import { SOLO_ADMIN_VENTAS } from "@/lib/usuarios/server/alcance-ventas";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";
import { successResponse, errorResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";

export const runtime = "nodejs";

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const TZ = "America/Asuncion";

/**
 * GET /api/reportes/ventas-salon?desde=YYYY-MM-DD&hasta=YYYY-MM-DD
 * Ventas (sin anuladas) del salón: las que NO son de un reparto/camión y cuya factura
 * salió por el punto de expedición del salón (el de la configuración de facturación,
 * ej. 001-004) o no tiene factura propia. Quedan afuera los puntos de camiones y de otras bocas.
 */
export async function GET(request: NextRequest) {
  try {
    const ctx = await getTenantSupabaseFromAuthWithRol(request);
    if (!ctx) return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });
    if (!esRolAdminEmpresaOGlobal(ctx.auth.rol)) {
      return NextResponse.json(errorResponse(SOLO_ADMIN_VENTAS), { status: 403 });
    }
    const pool = getChatPostgresPool();
    if (!pool) return NextResponse.json(errorResponse("Sin conexión a la base."), { status: 503 });
    const sp = request.nextUrl.searchParams;
    const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
    const desde = FECHA.test(sp.get("desde") ?? "") ? sp.get("desde")! : `${hoy.slice(0, 8)}01`;
    const hasta = FECHA.test(sp.get("hasta") ?? "") ? sp.get("hasta")! : hoy;
    const schema = assertAllowedChatDataSchema(await fetchDataSchemaForEmpresaId(ctx.auth.empresa_id));
    const tV = quoteSchemaTable(schema, "ventas");
    const tF = quoteSchemaTable(schema, "facturas");
    const tS = quoteSchemaTable(schema, "empresa_sifen_config");

    const cfg = await pool.query<{ establecimiento: string | null; punto_expedicion: string | null }>(
      `SELECT establecimiento, punto_expedicion FROM ${tS} WHERE empresa_id = $1::uuid ORDER BY activo DESC NULLS LAST LIMIT 1`,
      [ctx.auth.empresa_id]
    );
    const est = (cfg.rows[0]?.establecimiento ?? "001").trim().padStart(3, "0");
    const punto = (cfg.rows[0]?.punto_expedicion ?? "004").trim().padStart(3, "0");

    const r = await pool.query<{ dia: string; total: string; contado: string; credito: string; ventas: string }>(
      `SELECT to_char((v.fecha AT TIME ZONE '${TZ}')::date, 'YYYY-MM-DD') AS dia,
              SUM(v.total)::text AS total,
              SUM(CASE WHEN v.tipo_venta = 'CREDITO' THEN 0 ELSE v.total END)::text AS contado,
              SUM(CASE WHEN v.tipo_venta = 'CREDITO' THEN v.total ELSE 0 END)::text AS credito,
              COUNT(*)::text AS ventas
         FROM ${tV} v
         LEFT JOIN ${tF} f ON f.id = v.factura_id
        WHERE v.empresa_id = $1::uuid
          AND COALESCE(v.estado, '') <> 'anulada'
          AND v.reparto_id IS NULL
          AND (f.id IS NULL OR COALESCE(btrim(f.punto_expedicion), '') IN ('', $4::text))
          AND (v.fecha AT TIME ZONE '${TZ}')::date >= $2::date
          AND (v.fecha AT TIME ZONE '${TZ}')::date <= $3::date
        GROUP BY 1
        ORDER BY 1`,
      [ctx.auth.empresa_id, desde, hasta, punto]
    );

    // Cobros de ventas a crédito del salón, ubicados en el día REAL del pago.
    const tM = quoteSchemaTable(schema, "caja_movimientos");
    const c = await pool.query<{ dia: string; cobrado: string }>(
      `SELECT to_char((m.created_at AT TIME ZONE '${TZ}')::date, 'YYYY-MM-DD') AS dia, SUM(m.monto)::text AS cobrado
         FROM ${tM} m
         JOIN ${tV} v ON v.id = m.venta_id
         LEFT JOIN ${tF} f ON f.id = v.factura_id
        WHERE m.empresa_id = $1::uuid AND m.tipo = 'ingreso' AND m.anulado_at IS NULL
          AND v.tipo_venta = 'CREDITO'
          AND COALESCE(v.estado, '') <> 'anulada'
          AND v.reparto_id IS NULL
          AND (f.id IS NULL OR COALESCE(btrim(f.punto_expedicion), '') IN ('', $4::text))
          AND (m.created_at AT TIME ZONE '${TZ}')::date >= $2::date
          AND (m.created_at AT TIME ZONE '${TZ}')::date <= $3::date
        GROUP BY 1`,
      [ctx.auth.empresa_id, desde, hasta, punto]
    );
    const mapa = new Map<string, { dia: string; total: number; contado: number; credito: number; ventas: number; cobrado: number }>();
    for (const x of r.rows) {
      mapa.set(x.dia, {
        dia: x.dia,
        total: Number(x.total) || 0,
        contado: Number(x.contado) || 0,
        credito: Number(x.credito) || 0,
        ventas: Number(x.ventas) || 0,
        cobrado: 0,
      });
    }
    for (const x of c.rows) {
      const d = mapa.get(x.dia) ?? { dia: x.dia, total: 0, contado: 0, credito: 0, ventas: 0, cobrado: 0 };
      d.cobrado = Number(x.cobrado) || 0;
      mapa.set(x.dia, d);
    }
    const dias = [...mapa.values()].sort((a, b) => (a.dia < b.dia ? -1 : 1));
    const tot = dias.reduce(
      (a, d) => ({
        total: a.total + d.total,
        contado: a.contado + d.contado,
        credito: a.credito + d.credito,
        ventas: a.ventas + d.ventas,
        cobrado: a.cobrado + d.cobrado,
      }),
      { total: 0, contado: 0, credito: 0, ventas: 0, cobrado: 0 }
    );
    return NextResponse.json(successResponse({ desde, hasta, boca: `${est}-${punto}`, dias, totales: tot }));
  } catch (e) {
    console.error("[/api/reportes/ventas-salon]", e instanceof Error ? e.message : e);
    return NextResponse.json(errorResponse("No se pudieron leer las ventas del salón."), { status: 500 });
  }
}
