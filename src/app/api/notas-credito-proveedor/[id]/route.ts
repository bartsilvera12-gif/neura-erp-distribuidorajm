import { NextRequest, NextResponse } from "next/server";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { successResponse, errorResponse } from "@/lib/api/response";
import { requireContabilidadApiAccess } from "@/lib/contabilidad/contabilidad-auth";
import { anularNotaCredito, aplicarCreditoDisponible, NotaCreditoValidationError } from "@/lib/reportes/notas-credito-proveedor-pg";

export const runtime = "nodejs";

/** POST { compra_id } — aplica el crédito disponible de la nota a otra factura del proveedor. */
export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireContabilidadApiAccess(request);
  if (!auth.ok) return NextResponse.json(errorResponse(auth.message), { status: auth.status });
  try {
    const { id } = await ctx.params;
    const body = (await request.json().catch(() => ({}))) as { compra_id?: string };
    if (!body.compra_id) return NextResponse.json(errorResponse("Elegí la factura."), { status: 400 });
    const schema = await fetchDataSchemaForEmpresaId(auth.empresaId);
    const aplicado = await aplicarCreditoDisponible(schema, auth.empresaId, id, body.compra_id);
    return NextResponse.json(successResponse({ id, aplicado }));
  } catch (err) {
    if (err instanceof NotaCreditoValidationError) return NextResponse.json(errorResponse(err.message), { status: 400 });
    console.error("[/api/notas-credito-proveedor/[id] POST]", err instanceof Error ? err.message : err);
    return NextResponse.json(errorResponse("No se pudo aplicar el crédito."), { status: 500 });
  }
}

/** DELETE — anula la nota (la deuda vuelve a su valor; queda en el historial). */
export async function DELETE(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireContabilidadApiAccess(request);
  if (!auth.ok) return NextResponse.json(errorResponse(auth.message), { status: auth.status });
  try {
    const { id } = await ctx.params;
    const schema = await fetchDataSchemaForEmpresaId(auth.empresaId);
    const ok = await anularNotaCredito(schema, auth.empresaId, id);
    if (!ok) return NextResponse.json(errorResponse("Nota de crédito no encontrada o ya anulada."), { status: 404 });
    return NextResponse.json(successResponse({ id }));
  } catch (err) {
    console.error("[/api/notas-credito-proveedor/[id] DELETE]", err instanceof Error ? err.message : err);
    return NextResponse.json(errorResponse("No se pudo anular la nota de crédito."), { status: 500 });
  }
}
