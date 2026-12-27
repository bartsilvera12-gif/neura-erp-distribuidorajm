import { NextRequest, NextResponse } from "next/server";
import { getTenantSupabaseFromAuthWithRol } from "@/lib/supabase/tenant-api";
import { esRolAdminEmpresaOGlobal } from "@/lib/auth/rol-empresa";
import { SOLO_ADMIN_VENTAS } from "@/lib/usuarios/server/alcance-ventas";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { successResponse, errorResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";
import { conMotivo } from "@/lib/api/motivo-error";
import { getReporteCategorias, mesEnCursoAsuncion } from "@/lib/reportes/categorias-reporte";

export const runtime = "nodejs";

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

/** GET /api/reportes/categorias — Ventas y Compras por categoría de producto. */
export async function GET(request: NextRequest) {
  try {
    const ctx = await getTenantSupabaseFromAuthWithRol(request);
    if (!ctx) return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });
    if (!esRolAdminEmpresaOGlobal(ctx.auth.rol)) {
      return NextResponse.json(errorResponse(SOLO_ADMIN_VENTAS), { status: 403 });
    }
    const schema = await fetchDataSchemaForEmpresaId(ctx.auth.empresa_id);

    const sp = request.nextUrl.searchParams;
    const def = mesEnCursoAsuncion();
    const desde = FECHA.test(sp.get("desde") ?? "") ? sp.get("desde")! : def.desde;
    const hasta = FECHA.test(sp.get("hasta") ?? "") ? sp.get("hasta")! : def.hasta;
    if (desde > hasta) {
      return NextResponse.json(
        errorResponse("La fecha 'desde' no puede ser posterior a 'hasta'."),
        { status: 400 }
      );
    }

    const data = await getReporteCategorias(schema, ctx.auth.empresa_id, { desde, hasta });
    return NextResponse.json(successResponse(data));
  } catch (e) {
    console.error("[/api/reportes/categorias GET]", e instanceof Error ? e.message : e);
    return NextResponse.json(
      errorResponse(conMotivo("No se pudo generar el reporte por categoría", e)),
      { status: 500 }
    );
  }
}
