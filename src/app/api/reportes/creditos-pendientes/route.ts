import { NextRequest, NextResponse } from "next/server";
import { getTenantSupabaseFromAuth } from "@/lib/supabase/tenant-api";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { getChatPostgresPool } from "@/lib/supabase/chat-pg-pool";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";
import { successResponse, errorResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";
import { alcanceCobranza } from "@/lib/cobranzas/server/alcance-cobranza";
import { getCreditosPendientes } from "@/lib/reportes/creditos-pendientes-pg";

export const runtime = "nodejs";

/**
 * GET /api/reportes/creditos-pendientes?sector=&ver=pendientes|todas&desde=&hasta=
 * Créditos por cobrar calculados al momento. Solo lectura. Un repartidor ve
 * solo las facturas de su punto de expedición (mismo alcance que Cobranzas).
 */
export async function GET(request: NextRequest) {
  try {
    const ctx = await getTenantSupabaseFromAuth(request);
    if (!ctx) return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });
    const pool = getChatPostgresPool();
    if (!pool) return NextResponse.json(errorResponse("Sin conexión a la base."), { status: 503 });
    const empresaId = ctx.auth.empresa_id;
    const schema = assertAllowedChatDataSchema(await fetchDataSchemaForEmpresaId(empresaId));
    const alcance = await alcanceCobranza(pool, {
      schema,
      empresaId,
      email: ctx.auth.user?.email,
      catalogId: ctx.auth.usuarioCatalogId ?? null,
    });
    const sp = request.nextUrl.searchParams;
    const data = await getCreditosPendientes(
      pool,
      schema,
      empresaId,
      { sector: sp.get("sector") ?? "", ver: sp.get("ver") ?? "pendientes", desde: sp.get("desde") ?? "", hasta: sp.get("hasta") ?? "", estado: sp.get("estado") ?? "" },
      alcance.todas ? null : alcance.puntos
    );
    return NextResponse.json(successResponse({ ...data, alcance: alcance.todas ? "todas" : "propias" }));
  } catch (e) {
    console.error("[/api/reportes/creditos-pendientes]", e instanceof Error ? e.message : e);
    return NextResponse.json(errorResponse("No se pudo armar el reporte de créditos pendientes."), { status: 500 });
  }
}
