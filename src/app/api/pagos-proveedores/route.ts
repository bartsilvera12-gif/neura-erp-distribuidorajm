import { NextRequest, NextResponse } from "next/server";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { successResponse, errorResponse } from "@/lib/api/response";
import { requireContabilidadApiAccess } from "@/lib/contabilidad/contabilidad-auth";
import { createServiceRoleClient } from "@/lib/supabase/service-admin";
import {
  ALLOWED_COMPROBANTE_EXT, ALLOWED_COMPROBANTE_MIME, MAX_COMPROBANTE_BYTES, COMPRAS_COMPROBANTES_BUCKET,
  ensureComprasComprobantesBucket, signComprobante,
} from "@/lib/compras/comprobante-storage";
import {
  listPagosProveedores, registrarPagoProveedor, PagoValidationError, type PagoItemInput,
} from "@/lib/reportes/pagos-proveedores-pg";

export const runtime = "nodejs";

/** GET /api/pagos-proveedores?proveedor_id= — historial de recibos pagados. */
export async function GET(request: NextRequest) {
  const auth = await requireContabilidadApiAccess(request);
  if (!auth.ok) return NextResponse.json(errorResponse(auth.message), { status: auth.status });
  try {
    const schema = await fetchDataSchemaForEmpresaId(auth.empresaId);
    const proveedorId = new URL(request.url).searchParams.get("proveedor_id");
    const rows = await listPagosProveedores(schema, auth.empresaId, proveedorId);
    const supabase = createServiceRoleClient();
    const out = await Promise.all(
      rows.map(async (r) => ({ ...r, comprobante_url: await signComprobante(supabase, r.comprobante_path, 3600) }))
    );
    return NextResponse.json(successResponse({ rows: out }));
  } catch (err) {
    console.error("[/api/pagos-proveedores GET]", err instanceof Error ? err.message : err);
    return NextResponse.json(errorResponse("No se pudo cargar el historial de pagos."), { status: 500 });
  }
}

/** POST — registra un recibo (multipart: campos + 'items' JSON + 'file' opcional). */
export async function POST(request: NextRequest) {
  const auth = await requireContabilidadApiAccess(request);
  if (!auth.ok) return NextResponse.json(errorResponse(auth.message), { status: auth.status });
  try {
    const schema = await fetchDataSchemaForEmpresaId(auth.empresaId);
    const form = await request.formData();
    const s = (k: string) => String(form.get(k) ?? "");
    let items: PagoItemInput[] = [];
    try { items = JSON.parse(s("items")) as PagoItemInput[]; } catch { /* queda vacío */ }
    items = (Array.isArray(items) ? items : []).map((i) => ({ compra_id: String(i.compra_id), monto: Number(i.monto) }));

    const file = form.get("file");
    let path: string | null = null;
    let mime: string | null = null;
    const supabase = createServiceRoleClient();
    let buf: Buffer | null = null;
    if (file instanceof File && file.size > 0) {
      if (!ALLOWED_COMPROBANTE_MIME.has(file.type)) {
        return NextResponse.json(errorResponse("Formato no permitido. Usá JPG, PNG, WebP o PDF."), { status: 400 });
      }
      if (file.size > MAX_COMPROBANTE_BYTES) {
        return NextResponse.json(errorResponse("Archivo demasiado grande (máx. 8 MB)."), { status: 413 });
      }
      path = `${auth.empresaId}/pagos-proveedores/${crypto.randomUUID()}.${ALLOWED_COMPROBANTE_EXT[file.type] ?? "bin"}`;
      mime = file.type;
      buf = Buffer.from(await file.arrayBuffer());
    }

    const pagoId = await registrarPagoProveedor(schema, auth.empresaId, {
      proveedor_id: s("proveedor_id"),
      numero_recibo: s("numero_recibo"),
      fecha: s("fecha"),
      medio_pago: s("medio_pago"),
      monto: Number(s("monto")),
      observacion: s("observacion"),
      items,
      created_by: auth.usuarioCatalogId,
      usuario_nombre: auth.usuarioEmail,
      comprobante_path: path,
      comprobante_mime: mime,
    });

    if (buf && path && mime) {
      try {
        await ensureComprasComprobantesBucket(supabase);
        const up = await supabase.storage.from(COMPRAS_COMPROBANTES_BUCKET).upload(path, buf, { contentType: mime, upsert: true });
        if (up.error) console.error("[/api/pagos-proveedores POST] upload", up.error.message);
      } catch (e) {
        console.error("[/api/pagos-proveedores POST] upload", e instanceof Error ? e.message : e);
      }
    }
    return NextResponse.json(successResponse({ id: pagoId }));
  } catch (err) {
    if (err instanceof PagoValidationError) {
      return NextResponse.json(errorResponse(err.message), { status: 400 });
    }
    console.error("[/api/pagos-proveedores POST]", err instanceof Error ? err.message : err);
    return NextResponse.json(errorResponse("No se pudo registrar el pago."), { status: 500 });
  }
}
