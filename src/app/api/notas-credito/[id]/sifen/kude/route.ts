import { NextRequest, NextResponse } from "next/server";
import { getFacturasSupabaseFromAuth } from "@/lib/facturacion/facturas-service-client";
import { errorResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";
import { downloadSifenObject } from "@/lib/sifen/sifen-storage";
import { buildKudePdfBuffer } from "@/lib/sifen/kude-pdf";
import { loadKudeBranding } from "@/lib/sifen/kude-branding";
import { kudeFallbackQrUrl, parseKudeFromSignedRdeXml } from "@/lib/sifen/parse-kude-from-signed-xml";

/**
 * GET /api/notas-credito/[id]/sifen/kude
 * PDF KuDE de una nota de crédito aprobada, armado desde su XML firmado.
 * Query: `download=1` → Content-Disposition attachment.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getFacturasSupabaseFromAuth(request);
    if (!ctx) {
      return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });
    }
    const { auth, supabase } = ctx;

    const { id } = await params;
    const nid = id?.trim() ?? "";
    if (!nid) {
      return NextResponse.json(errorResponse("id de nota de crédito es obligatorio"), { status: 400 });
    }

    const { data: nc, error: errNc } = await supabase
      .from("nota_credito")
      .select("id, factura_id")
      .eq("id", nid)
      .eq("empresa_id", auth.empresa_id)
      .maybeSingle();
    if (errNc) return NextResponse.json(errorResponse(errNc.message), { status: 400 });
    if (!nc) return NextResponse.json(errorResponse("Nota de crédito no encontrada."), { status: 404 });

    const { data: ne, error: errNe } = await supabase
      .from("nota_credito_electronica")
      .select("estado_sifen, xml_firmado_path, cdc, sifen_ultima_respuesta_consulta_lote")
      .eq("nota_credito_id", nid)
      .eq("empresa_id", auth.empresa_id)
      .maybeSingle();
    if (errNe) return NextResponse.json(errorResponse(errNe.message), { status: 400 });
    if (!ne) {
      return NextResponse.json(errorResponse("No hay documento electrónico para esta nota de crédito."), {
        status: 404,
      });
    }
    if (String(ne.estado_sifen) !== "aprobado") {
      return NextResponse.json(
        errorResponse("El KuDE de la nota de crédito está disponible cuando la SET la aprobó."),
        { status: 403 }
      );
    }

    const xmlPath = ne.xml_firmado_path == null ? "" : String(ne.xml_firmado_path).trim();
    if (!xmlPath) {
      return NextResponse.json(errorResponse("No hay XML firmado en storage."), { status: 400 });
    }
    const dl = await downloadSifenObject(supabase, xmlPath);
    if (!dl.ok) {
      return NextResponse.json(errorResponse(`No se pudo descargar el XML firmado: ${dl.message}`), {
        status: 500,
      });
    }

    let parsed;
    try {
      parsed = parseKudeFromSignedRdeXml(dl.data.toString("utf8"));
    } catch (e) {
      const m = e instanceof Error ? e.message : "Error al leer el XML";
      return NextResponse.json(errorResponse(`XML firmado inválido: ${m}`), { status: 500 });
    }

    const cdcBd = ne.cdc == null ? "" : String(ne.cdc).trim();
    if (cdcBd && cdcBd !== parsed.cdc) {
      return NextResponse.json(
        errorResponse("Inconsistencia CDC: re-genere y firme el XML o contacte soporte."),
        { status: 409 }
      );
    }

    const { data: fac } = await supabase
      .from("facturas")
      .select("numero_factura")
      .eq("id", String((nc as { factura_id: string }).factura_id))
      .eq("empresa_id", auth.empresa_id)
      .maybeSingle();
    const facturaOrigenNumero =
      fac?.numero_factura == null ? null : String(fac.numero_factura);

    const consulta = ne.sifen_ultima_respuesta_consulta_lote as Record<string, unknown> | null;
    const detalle = consulta?.detallePorCdc ?? consulta?.detalle_por_cdc;
    let dProtAut: string | null = null;
    if (Array.isArray(detalle)) {
      const hit = (detalle as { cdc: string; dProtAut: string | null }[]).find((d) => d.cdc === parsed.cdc);
      const v = hit?.dProtAut;
      dProtAut = v != null && String(v).trim() !== "" ? String(v).trim() : null;
    }

    const qrUrl = parsed.dCarQR ?? kudeFallbackQrUrl(parsed.cdc);
    const branding = await loadKudeBranding(supabase, auth.empresa_id).catch(() => null);
    const numeroNc = `${parsed.timbrado.dEst}-${parsed.timbrado.dPunExp}-${parsed.timbrado.dNumDoc}`;

    let pdf: Buffer;
    try {
      pdf = await buildKudePdfBuffer({
        parsed,
        numeroFactura: numeroNc,
        dProtAut,
        qrUrl,
        branding,
        facturaOrigenNumero,
      });
    } catch (e) {
      const m = e instanceof Error ? e.message : "Error al generar PDF";
      return NextResponse.json(errorResponse(m), { status: 500 });
    }

    const fname = `KuDE-NC-${numeroNc}-${parsed.cdc.slice(-8)}.pdf`;
    const download = request.nextUrl.searchParams.get("download") === "1";
    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${fname}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Error";
    return NextResponse.json(errorResponse(msg), { status: 500 });
  }
}
