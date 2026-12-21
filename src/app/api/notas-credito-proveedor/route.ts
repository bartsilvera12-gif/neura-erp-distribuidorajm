import { NextRequest, NextResponse } from "next/server";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { successResponse, errorResponse } from "@/lib/api/response";
import { requireContabilidadApiAccess } from "@/lib/contabilidad/contabilidad-auth";
import { createServiceRoleClient } from "@/lib/supabase/service-admin";
import {
  ALLOWED_COMPROBANTE_EXT, ALLOWED_COMPROBANTE_MIME, MAX_COMPROBANTE_BYTES, COMPRAS_COMPROBANTES_BUCKET,
  ensureComprasComprobantesBucket, signComprobante,
} from "@/lib/compras/comprobante-storage";
import { listNotasCredito, registrarNotaCredito, NotaCreditoValidationError } from "@/lib/reportes/notas-credito-proveedor-pg";

export const runtime = "nodejs";

/** GET /api/notas-credito-proveedor?proveedor_id= — historial de notas de crédito recibidas. */
export async function GET(request: NextRequest) {
  const auth = await requireContabilidadApiAccess(request);
  if (!auth.ok) return NextResponse.json(errorResponse(auth.message), { status: auth.status });
  try {
    const schema = await fetchDataSchemaForEmpresaId(auth.empresaId);
    const proveedorId = new URL(request.url).searchParams.get("proveedor_id");
    const rows = await listNotasCredito(schema, auth.empresaId, proveedorId);
    const supabase = createServiceRoleClient();
    const out = await Promise.all(
      rows.map(async (r) => ({ ...r, comprobante_url: await signComprobante(supabase, r.comprobante_path, 3600) }))
    );
    return NextResponse.json(successResponse({ rows: out }));
  } catch (err) {
    console.error("[/api/notas-credito-proveedor GET]", err instanceof Error ? err.message : err);
    return NextResponse.json(errorResponse("No se pudo cargar el historial de notas de crédito."), { status: 500 });
  }
}

/** POST — registra una nota de crédito (multipart: campos + 'file' PDF opcional). */
export async function POST(request: NextRequest) {
  const auth = await requireContabilidadApiAccess(request);
  if (!auth.ok) return NextResponse.json(errorResponse(auth.message), { status: auth.status });
  try {
    const schema = await fetchDataSchemaForEmpresaId(auth.empresaId);
    const form = await request.formData();
    const s = (k: string) => String(form.get(k) ?? "");

    const file = form.get("file");
    let path: string | null = null;
    let mime: string | null = null;
    let buf: Buffer | null = null;
    if (file instanceof File && file.size > 0) {
      if (!ALLOWED_COMPROBANTE_MIME.has(file.type)) {
        return NextResponse.json(errorResponse("Formato no permitido. Usá JPG, PNG, WebP o PDF."), { status: 400 });
      }
      if (file.size > MAX_COMPROBANTE_BYTES) {
        return NextResponse.json(errorResponse("Archivo demasiado grande (máx. 8 MB)."), { status: 413 });
      }
      path = `${auth.empresaId}/notas-credito-proveedor/${crypto.randomUUID()}.${ALLOWED_COMPROBANTE_EXT[file.type] ?? "bin"}`;
      mime = file.type;
      buf = Buffer.from(await file.arrayBuffer());
    }

    const id = await registrarNotaCredito(schema, auth.empresaId, {
      proveedor_id: s("proveedor_id"),
      compra_id: s("compra_id") || null,
      numero_nota: s("numero_nota"),
      fecha: s("fecha"),
      motivo: s("motivo"),
      monto: Number(s("monto")),
      observacion: s("observacion"),
      created_by: auth.usuarioCatalogId,
      usuario_nombre: auth.usuarioEmail,
      comprobante_path: path,
      comprobante_mime: mime,
    });

    if (buf && path && mime) {
      try {
        const supabase = createServiceRoleClient();
        await ensureComprasComprobantesBucket(supabase);
        const up = await supabase.storage.from(COMPRAS_COMPROBANTES_BUCKET).upload(path, buf, { contentType: mime, upsert: true });
        if (up.error) console.error("[/api/notas-credito-proveedor POST] upload", up.error.message);
      } catch (e) {
        console.error("[/api/notas-credito-proveedor POST] upload", e instanceof Error ? e.message : e);
      }
    }
    return NextResponse.json(successResponse({ id }));
  } catch (err) {
    if (err instanceof NotaCreditoValidationError) {
      return NextResponse.json(errorResponse(err.message), { status: 400 });
    }
    console.error("[/api/notas-credito-proveedor POST]", err instanceof Error ? err.message : err);
    return NextResponse.json(errorResponse("No se pudo registrar la nota de crédito."), { status: 500 });
  }
}
