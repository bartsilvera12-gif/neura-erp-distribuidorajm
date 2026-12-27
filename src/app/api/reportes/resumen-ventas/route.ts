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
 * GET /api/reportes/resumen-ventas?desde=YYYY-MM-DD&hasta=YYYY-MM-DD&agrupar=dia|mes
 * Ventas (sin anuladas) agrupadas por período (día o mes) y por quien vendió
 * (el usuario que tenía abierta la caja de la venta) con su sector: salón,
 * administración o repartidor. Suma solo ventas (v.total): las cobranzas de ventas
 * viejas no entran. Cada venta se cuenta una sola vez.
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
    const porMes = sp.get("agrupar") === "mes";
    const schema = assertAllowedChatDataSchema(await fetchDataSchemaForEmpresaId(ctx.auth.empresa_id));
    const tV = quoteSchemaTable(schema, "ventas");
    const tC = quoteSchemaTable(schema, "cajas");
    const tU = quoteSchemaTable(schema, "usuarios");

    const r = await pool.query<{
      periodo: string;
      usuario_id: string | null;
      usuario: string | null;
      rol: string | null;
      total: string;
      ventas: string;
    }>(
      `SELECT to_char((v.fecha AT TIME ZONE '${TZ}')::date, '${porMes ? "YYYY-MM" : "YYYY-MM-DD"}') AS periodo,
              u.id::text AS usuario_id,
              COALESCE(NULLIF(btrim(u.nombre), ''), u.email) AS usuario,
              u.rol,
              SUM(v.total)::text AS total,
              COUNT(*)::text AS ventas
         FROM ${tV} v
         LEFT JOIN ${tC} k ON k.id = v.caja_id
         LEFT JOIN ${tU} u ON u.id = k.abierta_por
        WHERE v.empresa_id = $1::uuid
          AND COALESCE(v.estado, '') <> 'anulada'
          AND (v.fecha AT TIME ZONE '${TZ}')::date >= $2::date
          AND (v.fecha AT TIME ZONE '${TZ}')::date <= $3::date
        GROUP BY 1, u.id, 3, u.rol
        ORDER BY 1`,
      [ctx.auth.empresa_id, desde, hasta]
    );

    const filas = r.rows.map((x) => ({
      periodo: x.periodo,
      usuario_id: x.usuario_id ?? "sin-usuario",
      usuario: x.usuario ?? "Sin usuario",
      sector: !x.usuario_id ? "otros" : x.rol === "vendedor_movil" ? "repartidor" : x.rol === "admin" ? "administracion" : "salon",
      total: Number(x.total) || 0,
      ventas: Number(x.ventas) || 0,
    }));
    return NextResponse.json(successResponse({ desde, hasta, filas }));
  } catch (e) {
    console.error("[/api/reportes/resumen-ventas]", e instanceof Error ? e.message : e);
    return NextResponse.json(errorResponse("No se pudo armar el resumen de ventas."), { status: 500 });
  }
}
