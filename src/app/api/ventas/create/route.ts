import { NextRequest, NextResponse } from "next/server";
import { porcentajeDe } from "@/lib/ventas/descuento";
import { createServiceRoleClient } from "@/lib/supabase/service-admin";
import { METODOS_COBRO, MEDIOS_MIXTO, type MedioMixto, type PagoMixto } from "@/lib/ventas/types";
import { esListaPrecio, type ListaPrecio } from "@/lib/ventas/listas-precio";
import { getUserAndEmpresa } from "@/lib/middleware/auth";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { createVentaTransaccionalPg } from "@/lib/ventas/server/create-venta-pg";
import type { CreateVentaItemInput } from "@/lib/ventas/server/create-venta-pg";
import { successResponse, errorResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";
import { puede } from "@/lib/usuarios/server/permisos-pg";
import { asegurarCajaAbierta } from "@/lib/cajas/server/asegurar-caja";
import { listaDelCamion, listaDelSalon, ubicacionDelCamionDe } from "@/lib/camiones/server/camion-del-usuario";
import { usuarioDelSchema } from "@/lib/repartos/server/repartos-pg";
import type { Venta, LineaVenta } from "@/lib/ventas/types";

function asItems(body: unknown): CreateVentaItemInput[] | null {
  if (!body || typeof body !== "object") return null;
  const raw = (body as { items?: unknown }).items;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: CreateVentaItemInput[] = [];
  for (const x of raw) {
    if (!x || typeof x !== "object") return null;
    const r = x as Record<string, unknown>;
    const tipoIva = r.tipo_iva;
    if (tipoIva !== "EXENTA" && tipoIva !== "5%" && tipoIva !== "10%") return null;
    out.push({
      producto_id: String(r.producto_id ?? ""),
      producto_nombre: String(r.producto_nombre ?? ""),
      sku: String(r.sku ?? ""),
      cantidad: Number(r.cantidad),
      precio_venta_original: Number(r.precio_venta_original),
      precio_venta: Number(r.precio_venta),
      tipo_iva: tipoIva,
      subtotal: Number(r.subtotal),
      monto_iva: Number(r.monto_iva),
      total_linea: Number(r.total_linea),
      empaque_id:
        typeof r.empaque_id === "string" && /^[0-9a-f-]{36}$/i.test(r.empaque_id) ? r.empaque_id : null,
    });
  }
  if (out.some((i) => !i.producto_id || !(i.cantidad > 0))) return null;
  return out;
}

function toVentaResponse(
  items: CreateVentaItemInput[],
  meta: {
    id: string;
    numero_control: string;
    fechaIso: string;
    moneda: Venta["moneda"];
    tipo_cambio: number;
    tipo_venta: Venta["tipo_venta"];
    plazo_dias?: number;
    subtotal: number;
    monto_iva: number;
    total: number;
    descuento?: number;
    descuento_oculto?: boolean;
  }
): Venta {
  const lineas: LineaVenta[] = items.map((i) => ({
    producto_id: i.producto_id,
    producto_nombre: i.producto_nombre,
    sku: i.sku,
    cantidad: i.cantidad,
    precio_venta_original: i.precio_venta_original,
    precio_venta: i.precio_venta,
    tipo_iva: i.tipo_iva,
    subtotal: i.subtotal,
    monto_iva: i.monto_iva,
    total_linea: i.total_linea,
  }));
  return {
    id: meta.id,
    numero_control: meta.numero_control,
    items: lineas,
    moneda: meta.moneda,
    tipo_cambio: meta.tipo_cambio,
    subtotal: meta.subtotal,
    monto_iva: meta.monto_iva,
    total: meta.total,
    tipo_venta: meta.tipo_venta,
    plazo_dias: meta.plazo_dias,
    fecha: meta.fechaIso,
    ...(meta.descuento && meta.descuento > 0
      ? {
          descuento_monto: meta.descuento,
          descuento_porcentaje: porcentajeDe(meta.total + meta.descuento, meta.descuento),
          descuento_oculto: meta.descuento_oculto === true,
        }
      : {}),
  };
}

/**
 * POST /api/ventas/create — venta + ítems + stock + movimientos (una transacción Postgres).
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await getUserAndEmpresa(request);
    if (!auth) {
      return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(errorResponse("JSON inválido."), { status: 400 });
    }

    const items = asItems(body);
    if (!items) {
      return NextResponse.json(errorResponse("Payload inválido: items requeridos."), { status: 400 });
    }

    const o = body as Record<string, unknown>;
    const moneda = o.moneda === "USD" ? "USD" : "GS";
    const tipoCambio = Number(o.tipo_cambio) || 1;
    const tipoVenta = o.tipo_venta === "CREDITO" ? "CREDITO" : "CONTADO";
    const plazoDias =
      tipoVenta === "CREDITO" && o.plazo_dias != null && String(o.plazo_dias).trim() !== ""
        ? parseInt(String(o.plazo_dias), 10)
        : null;
    const clienteRaw = o.cliente_id;
    const clienteId =
      clienteRaw === null || clienteRaw === undefined || clienteRaw === ""
        ? null
        : String(clienteRaw);
    const observaciones =
      o.observaciones === null || o.observaciones === undefined
        ? null
        : String(o.observaciones).slice(0, 4000);

    // Sin lista (pantallas viejas en caché) es minorista, que es lo que era todo.
    const listaPrecio: ListaPrecio = esListaPrecio(o.lista_precio) ? o.lista_precio : "minorista";

    const repartoRaw = o.reparto_id;
    const repartoId =
      repartoRaw === null || repartoRaw === undefined || repartoRaw === ""
        ? null
        : String(repartoRaw);

    const METODOS_VALIDOS = ["efectivo", "tarjeta", "transferencia", "cheque", "mixto"] as const;
    type Metodo = (typeof METODOS_VALIDOS)[number];
    const metodoRaw = String(o.metodo_pago ?? "").trim().toLowerCase();
    const metodoPago = (METODOS_VALIDOS as readonly string[]).includes(metodoRaw)
      ? (metodoRaw as Metodo)
      : null;

    // Hoy se cobra solo en efectivo, transferencia o cheque. Tarjeta y mixto
    // siguen siendo valores válidos en la base (hay ventas viejas con ellos),
    // pero una venta NUEVA de contado no puede entrar con esos: una pantalla
    // vieja en caché los podría seguir ofreciendo.
    //
    // Mixto sí, pero con el reparto: cuánto en efectivo, cuánto por
    // transferencia y cuánto en cheque. Cada parte entra a la caja con su medio.
    let pagosMixto: PagoMixto[] | null = null;
    if (tipoVenta === "CONTADO" && metodoPago === "mixto") {
      const crudos = Array.isArray(o.pagos) ? (o.pagos as unknown[]) : [];
      const medios = MEDIOS_MIXTO.map((m) => m.value) as string[];
      const porMedio = new Map<MedioMixto, number>();
      for (const x of crudos) {
        const r = (x ?? {}) as Record<string, unknown>;
        const medio = String(r.medio ?? "");
        const monto = Math.round(Number(r.monto));
        if (!medios.includes(medio) || !Number.isFinite(monto) || monto < 0) {
          return NextResponse.json(errorResponse("Pago mixto inválido. Recargá la caja."), { status: 400 });
        }
        if (monto > 0) porMedio.set(medio as MedioMixto, (porMedio.get(medio as MedioMixto) ?? 0) + monto);
      }
      if (porMedio.size === 0) {
        return NextResponse.json(errorResponse("En el pago mixto, poné cuánto va en cada medio."), { status: 400 });
      }
      pagosMixto = [...porMedio.entries()].map(([medio, monto]) => ({ medio, monto }));
    }
    if (
      tipoVenta === "CONTADO" &&
      metodoPago !== null &&
      metodoPago !== "mixto" &&
      !(METODOS_COBRO.map((m) => m.value) as string[]).includes(metodoPago)
    ) {
      return NextResponse.json(
        errorResponse("Se cobra en efectivo, transferencia o cheque. Recargá la caja."),
        { status: 400 }
      );
    }

    const cajaRaw = o.caja_id;
    const cajaId =
      cajaRaw === null || cajaRaw === undefined || cajaRaw === "" ? null : String(cajaRaw);

    // Una venta de contado cobra plata: sin medio de cobro no se sabe cómo
    // entró, y el arqueo queda sin poder cuadrar.
    if (tipoVenta === "CONTADO" && metodoPago === null) {
      return NextResponse.json(errorResponse("Indicá con qué se cobra la venta."), { status: 400 });
    }
    // A crédito no se cobra ahora: un medio de cobro acá sería mentira.
    if (tipoVenta === "CREDITO" && metodoPago !== null) {
      return NextResponse.json(
        errorResponse("Una venta a crédito no se cobra al emitirla: el medio se registra al cobrar."),
        { status: 400 }
      );
    }

    const subtotalDeclarado = Number(o.subtotal);
    const montoIvaDeclarado = Number(o.monto_iva);
    const totalDeclarado = Number(o.total);

    if ([subtotalDeclarado, montoIvaDeclarado, totalDeclarado].some((n) => Number.isNaN(n))) {
      return NextResponse.json(errorResponse("Totales inválidos."), { status: 400 });
    }

    // Descuento sobre el total, en guaraníes (0 = sin descuento).
    const descuento = o.descuento === null || o.descuento === undefined ? 0 : Math.round(Number(o.descuento));
    if (!Number.isFinite(descuento) || descuento < 0) {
      return NextResponse.json(errorResponse("Descuento inválido."), { status: 400 });
    }
    // Descuento fijo del cliente: no se imprime en el comprobante, pero queda
    // registrado en la venta. El cajero puede modificarlo igual; si lo tocó,
    // la caja manda false y vuelve a imprimirse normalmente.
    const descuentoOculto = (o as { descuento_oculto?: unknown }).descuento_oculto === true;

    if (moneda === "USD" && tipoCambio <= 0) {
      return NextResponse.json(errorResponse("Tipo de cambio inválido para USD."), { status: 400 });
    }

    const schema = await fetchDataSchemaForEmpresaId(auth.empresa_id);

    // Vender a crédito es comprometer plata de la empresa: se puede negar por
    // usuario. Se valida acá y no solo escondiendo el switch en la pantalla.
    if (
      tipoVenta === "CREDITO" &&
      !(await puede(
        { schema, empresaId: auth.empresa_id, email: auth.user.email },
        "venta.credito"
      ))
    ) {
      return NextResponse.json(errorResponse("No tenés permiso para vender a crédito."), {
        status: 403,
      });
    }

    // Toda venta de contado necesita una caja donde imputarse, pero pedirla a
    // mano era un paso que en la calle nadie daba: el vendedor quiere cobrar.
    // Si no hay ninguna abierta se abre una en 0, que es el saldo real —el
    // camión sale sin plata en el cajón—, y se cierra con el cierre de reparto.
    //
    // La venta a crédito también queda en la caja de quien vende (no mueve
    // plata): así sale en su planilla de arqueo. Si no se pudo, sigue sin caja.
    let cajaFinal = cajaId;
    if (tipoVenta === "CREDITO" && cajaFinal === null) {
      cajaFinal = await asegurarCajaAbierta(schema, auth.empresa_id, auth.usuarioCatalogId).catch(() => null);
    }
    if (tipoVenta === "CONTADO" && cajaFinal === null) {
      cajaFinal = await asegurarCajaAbierta(schema, auth.empresa_id, auth.usuarioCatalogId);
      if (cajaFinal === null) {
        return NextResponse.json(
          errorResponse("No se pudo abrir la caja para cobrar esta venta."),
          { status: 409 }
        );
      }
    }

    // Si el que vende tiene un camión asignado, la venta sale de su camión:
    // sin repartos que abrir ni cerrar. Una venta que todavía llega con
    // `reparto_id` (pantallas viejas) sigue saliendo de ese camión.
    let ubicacionCamion: string | null = null;
    const yo = await usuarioDelSchema({
      schema,
      empresaId: auth.empresa_id,
      email: auth.user.email,
      catalogId: auth.usuarioCatalogId ?? null,
    });
    // Quién factura: queda guardado en la venta (created_by, vendedor, nombre).
    const ventaUsuarioId = yo?.id ?? auth.usuarioCatalogId ?? null;
    let ventaUsuarioNombre: string | null = auth.user.email ?? null;
    if (auth.usuarioCatalogId) {
      try {
        const { data } = await createServiceRoleClient()
          .from("usuarios")
          .select("nombre, email")
          .eq("id", auth.usuarioCatalogId)
          .maybeSingle();
        const u = (data ?? {}) as { nombre?: string | null; email?: string | null };
        ventaUsuarioNombre = u.nombre?.trim() || u.email || ventaUsuarioNombre;
      } catch {
        /* queda el correo */
      }
    }
    if (repartoId === null) {
      ubicacionCamion = await ubicacionDelCamionDe({ schema, empresaId: auth.empresa_id, usuario: yo });
    }
    // El camión vende con su lista (se elige en la compra), no con la que
    // mande la pantalla.
    // Y el salón con la suya (SQL 50). Una venta con reparto viejo, la que mande.
    const listaFinal: ListaPrecio = ubicacionCamion
      ? ((await listaDelCamion({ schema, empresaId: auth.empresa_id, ubicacionId: ubicacionCamion })) ?? listaPrecio)
      : repartoId === null
        ? ((await listaDelSalon({ schema, empresaId: auth.empresa_id })) ?? listaPrecio)
        : listaPrecio;

    // Depósito del cliente con el que se paga (SQL 56). Solo de contado.
    const depositoRaw = String(o.deposito_id ?? "").trim();
    const depositoId =
      tipoVenta === "CONTADO" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(depositoRaw)
        ? depositoRaw
        : null;

    // Quién aplica el descuento: queda en la venta para el cierre de caja.
    let descuentoUsuario: string | null = null;
    if (descuento > 0) {
      descuentoUsuario = auth.user.email ?? null;
      if (auth.usuarioCatalogId) {
        try {
          const { data } = await createServiceRoleClient()
            .from("usuarios")
            .select("nombre, email")
            .eq("id", auth.usuarioCatalogId)
            .maybeSingle();
          const u = (data ?? {}) as { nombre?: string | null; email?: string | null };
          descuentoUsuario = u.nombre?.trim() || u.email || descuentoUsuario;
        } catch {
          /* queda el correo */
        }
      }
    }

    const creada = await createVentaTransaccionalPg({
      schema,
      empresaId: auth.empresa_id,
      clienteId,
      observaciones,
      moneda,
      tipoCambio,
      tipoVenta,
      metodoPago,
      pagosMixto,
      cajaId: cajaFinal,
      repartoId,
      ubicacionId: ubicacionCamion,
      depositoId,
      listaPrecio: listaFinal,
      plazoDias: Number.isFinite(plazoDias as number) ? plazoDias : null,
      items,
      subtotalDeclarado,
      montoIvaDeclarado,
      totalDeclarado,
      descuento,
      descuentoUsuario,
      descuentoOculto,
      usuarioId: ventaUsuarioId,
      usuarioNombre: ventaUsuarioNombre,
    });
    const { ventaId, numeroControl, fechaIso, depositoAplicado } = creada;

    let sub = 0;
    let iv = 0;
    let tot = 0;
    for (const it of creada.items) {
      sub += it.subtotal;
      iv += it.monto_iva;
      tot += it.total_linea;
    }

    const venta = toVentaResponse(creada.items, {
      id: ventaId,
      numero_control: numeroControl,
      fechaIso,
      moneda,
      tipo_cambio: tipoCambio,
      tipo_venta: tipoVenta,
      plazo_dias: tipoVenta === "CREDITO" ? plazoDias ?? undefined : undefined,
      subtotal: sub,
      monto_iva: iv,
      total: tot,
      descuento: creada.descuento,
      descuento_oculto: descuentoOculto,
    });

    return NextResponse.json(
      successResponse({ venta, deposito_aplicado: depositoAplicado, descuento: creada.descuento })
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Error al crear la venta.";
    const status =
      msg.includes("Stock insuficiente") ||
      msg.includes("no existen") ||
      msg.includes("Cliente no encontrado") ||
      msg.includes("Totales no coinciden") ||
      msg.includes("al menos un") ||
      msg.includes("descuento")
        ? 400
        : 500;
    return NextResponse.json(errorResponse(msg), { status });
  }
}
