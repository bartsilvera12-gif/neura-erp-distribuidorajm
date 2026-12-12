import { NextRequest, NextResponse } from "next/server";
import { getFacturasSupabaseFromAuth } from "@/lib/facturacion/facturas-service-client";
import { errorResponse, successResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { usuarioDelSchema } from "@/lib/repartos/server/repartos-pg";
import { esRolAdminEmpresa } from "@/lib/modulos/resolve-effective-modules";
import { facturaDeVenta } from "@/lib/ventas/server/venta-a-factura";
import { correrPaso, estadoSifen, pasosPendientes } from "@/lib/ventas/server/sifen-pasos";
import { soltarFactura, tomarFactura } from "@/lib/ventas/server/sifen-vigilante";
import { esperarEnvioDiario } from "@/lib/sifen/envio-fin-de-dia";

/**
 * POST /api/ventas/[id]/sifen/emitir
 *
 * Factura electrónica de una venta de la caja: crea la factura (una sola vez
 * por venta), la genera, la firma y la manda a la SET. La aprobación llega
 * después: la caja la pregunta con /sifen/estado hasta que la SET responda.
 *
 * Si SIFEN no está activo devuelve `sifen_activo: false` y la caja sigue con
 * el comprobante de siempre.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await getFacturasSupabaseFromAuth(request);
    if (!ctx) return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });
    const { auth, supabase } = ctx;
    const { id } = await params;
    const ventaId = id?.trim();
    if (!ventaId) return NextResponse.json(errorResponse("Falta la venta."), { status: 400 });

    const { data: cfg } = await supabase
      .from("empresa_sifen_config")
      .select("activo, ambiente")
      .eq("empresa_id", auth.empresa_id)
      .maybeSingle();
    const c = (cfg ?? {}) as { activo?: boolean; ambiente?: string | null };
    if (!c.activo) {
      return NextResponse.json(successResponse({ sifen_activo: false }));
    }

    // Quien vende desde un camión factura con el punto de su camión; el
    // administrador, con el punto general.
    const schema = await fetchDataSchemaForEmpresaId(auth.empresa_id);
    const yo = await usuarioDelSchema({
      schema,
      empresaId: auth.empresa_id,
      email: auth.user.email,
      catalogId: auth.usuarioCatalogId ?? null,
    });
    const usuarioCamion = yo && !esRolAdminEmpresa(yo.rol) ? yo.id : null;

    // Solo el administrador puede elegir el punto 001 (licitaciones).
    const puntoPedido = (request.nextUrl.searchParams.get("punto") ?? "").trim();
    const esAdmin = Boolean(yo && esRolAdminEmpresa(yo.rol));
    const puntoAdmin = esAdmin && /^\d{3}$/.test(puntoPedido) ? puntoPedido : null;

    const fac = await facturaDeVenta(supabase, auth.empresa_id, ventaId, usuarioCamion, puntoAdmin);
    if (!fac.ok) return NextResponse.json(errorResponse(fac.message), { status: fac.status });

    // Si el vigilante ya la está mandando, no se manda dos veces: la caja
    // sigue preguntando el estado como siempre.
    // El envío a la SET va al final del día (ver lib/sifen/envio-fin-de-dia.ts):
    // acá solo se genera y firma, que es lo que hace falta para imprimir.
    const envioDiferido = esperarEnvioDiario();
    if (tomarFactura(fac.facturaId)) {
      try {
        const antes = await estadoSifen(supabase, auth.empresa_id, fac.facturaId);
        // `?hasta=firmado`: la caja primero pide solo generar y firmar (lo
        // justo para imprimir el KuDE) y el envío a la SET lo pide después,
        // por detrás, sin hacer esperar a nadie.
        const soloFirmar = request.nextUrl.searchParams.get("hasta") === "firmado";
        for (const paso of pasosPendientes(antes.estado_sifen)) {
          if ((soloFirmar || envioDiferido) && paso === "enviar") break;
          const r = await correrPaso(request, fac.facturaId, paso);
          if (!r.ok) {
            const ahora = await estadoSifen(supabase, auth.empresa_id, fac.facturaId);
            return NextResponse.json(
              { ...errorResponse(r.message), data: { sifen_activo: true, factura_id: fac.facturaId, ...ahora } },
              { status: 400 }
            );
          }
        }
      } finally {
        soltarFactura(fac.facturaId);
      }
    }

    const despues = await estadoSifen(supabase, auth.empresa_id, fac.facturaId);
    return NextResponse.json(
      successResponse({
        sifen_activo: true,
        ambiente: c.ambiente ?? null,
        factura_id: fac.facturaId,
        envio_diferido: envioDiferido,
        ...despues,
      })
    );
  } catch (err) {
    console.error("[/api/ventas/[id]/sifen/emitir]", err instanceof Error ? err.message : err);
    return NextResponse.json(
      errorResponse(err instanceof Error ? err.message : "No se pudo emitir la factura electrónica."),
      { status: 500 }
    );
  }
}
