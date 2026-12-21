import { NextRequest, NextResponse } from "next/server";
import { getTenantSupabaseFromAuthWithRol } from "@/lib/supabase/tenant-api";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { successResponse, errorResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";
import { esRolAdminEmpresa } from "@/lib/modulos/resolve-effective-modules";
import { hoyEnAsuncion } from "@/lib/reportes/ventas-reporte";
import { getControlDiario } from "@/lib/reportes/control-diario-pg";

export const runtime = "nodejs";

/**
 * GET /api/reportes/control-diario?fecha=AAAA-MM-DD&usuario=<id>&sector=salon|administracion|repartidor
 * Control diario de ventas, cobranzas y rendición. Solo lectura; solo administrador.
 */
export async function GET(request: NextRequest) {
  try {
    const ctx = await getTenantSupabaseFromAuthWithRol(request);
    if (!ctx) return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });
    if (!esRolAdminEmpresa(ctx.auth.rol)) {
      return NextResponse.json(errorResponse("Este reporte es solo para el administrador."), { status: 403 });
    }
    const sp = request.nextUrl.searchParams;
    const pedida = sp.get("fecha") ?? "";
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(pedida) ? pedida : hoyEnAsuncion();
    const uid = sp.get("usuario") ?? "";
    const usuario = /^[0-9a-f-]{36}$/i.test(uid) ? uid : "";
    const schema = await fetchDataSchemaForEmpresaId(ctx.auth.empresa_id);
    const data = await getControlDiario(schema, ctx.auth.empresa_id, fecha, { usuario, sector: sp.get("sector") ?? "" });
    return NextResponse.json(successResponse(data));
  } catch (e) {
    console.error("[/api/reportes/control-diario]", e instanceof Error ? e.message : e);
    return NextResponse.json(errorResponse("No se pudo armar el control diario."), { status: 500 });
  }
}
