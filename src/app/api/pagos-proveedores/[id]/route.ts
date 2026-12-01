import { NextRequest, NextResponse } from "next/server";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { successResponse, errorResponse } from "@/lib/api/response";
import { requireContabilidadApiAccess } from "@/lib/contabilidad/contabilidad-auth";
import { anularPagoProveedor } from "@/lib/reportes/pagos-proveedores-pg";

export const runtime = "nodejs";

/** DELETE — anula el recibo (las facturas vuelven a tener ese saldo; queda en el historial). */
export async function DELETE(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireContabilidadApiAccess(request);
  if (!auth.ok) return NextResponse.json(errorResponse(auth.message), { status: auth.status });
  try {
    const { id } = await ctx.params;
    const schema = await fetchDataSchemaForEmpresaId(auth.empresaId);
    const ok = await anularPagoProveedor(schema, auth.empresaId, id);
    if (!ok) return NextResponse.json(errorResponse("Recibo no encontrado o ya anulado."), { status: 404 });
    return NextResponse.json(successResponse({ id }));
  } catch (err) {
    console.error("[/api/pagos-proveedores DELETE]", err instanceof Error ? err.message : err);
    return NextResponse.json(errorResponse("No se pudo anular el recibo."), { status: 500 });
  }
}
