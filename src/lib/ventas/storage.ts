import type { Venta } from "./types";
import { fetchWithSupabaseSession } from "@/lib/api/fetch-with-supabase-session";

export type ResultadoGuardarVenta =
  | { success: true; venta: Venta; depositoAplicado: number }
  | { success: false; error: string };

/**
 * Lista ventas del tenant (misma fuente que el dashboard: tablas `ventas` / `ventas_items`).
 */
export async function getVentas(rango?: { desde?: string; hasta?: string }): Promise<Venta[]> {
  try {
    const qs = new URLSearchParams();
    if (rango?.desde) qs.set("desde", rango.desde);
    if (rango?.hasta) qs.set("hasta", rango.hasta);
    const url = qs.toString() ? `/api/ventas?${qs.toString()}` : "/api/ventas";
    const res = await fetchWithSupabaseSession(url, { cache: "no-store" });
    const json = (await res.json()) as {
      success?: boolean;
      data?: { ventas?: Venta[] };
      error?: string;
    };
    if (!res.ok || !json.success || !json.data?.ventas) {
      console.error("[ventas] getVentas:", json.error ?? res.statusText);
      return [];
    }
    return json.data.ventas;
  } catch (e) {
    console.error("[ventas] getVentas:", e);
    return [];
  }
}

/**
 * Crea una venta en base de datos (transacción servidor: ítems, stock, movimientos).
 */
export async function saveVenta(
  datos: Omit<Venta, "id" | "numero_control" | "fecha"> & {
    deposito_id?: string | null;
    /** Descuento sobre el total, en guaraníes. */
    descuento?: number;
    /** Descuento no visible en el papel (viene del descuento fijo del cliente). */
    descuento_oculto?: boolean;
    /** Pago mixto: cuánto entra por cada medio. */
    pagos?: { medio: string; monto: number }[] | null;
  }
): Promise<ResultadoGuardarVenta> {
  if (!datos.items || datos.items.length === 0) {
    return { success: false, error: "La venta debe tener al menos un producto." };
  }

  try {
    const res = await fetchWithSupabaseSession("/api/ventas/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: datos.items,
        moneda: datos.moneda,
        tipo_cambio: datos.tipo_cambio,
        subtotal: datos.subtotal,
        monto_iva: datos.monto_iva,
        total: datos.total,
        tipo_venta: datos.tipo_venta,
        plazo_dias: datos.plazo_dias,
        metodo_pago: datos.metodo_pago ?? null,
        caja_id: datos.caja_id ?? null,
        reparto_id: datos.reparto_id ?? null,
        lista_precio: datos.lista_precio ?? "minorista",
        cliente_id: datos.cliente_id ?? null,
        deposito_id: datos.deposito_id ?? null,
        pagos: datos.pagos ?? null,
        descuento: datos.descuento ?? 0,
        descuento_oculto: datos.descuento_oculto === true,
        observaciones: null,
      }),
    });

    const json = (await res.json()) as {
      success?: boolean;
      data?: { venta?: Venta; deposito_aplicado?: number };
      error?: string;
    };

    if (!res.ok || !json.success || !json.data?.venta) {
      return {
        success: false,
        error: json.error ?? `No se pudo registrar la venta (${res.status}).`,
      };
    }

    return { success: true, venta: json.data.venta, depositoAplicado: Number(json.data.deposito_aplicado ?? 0) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Error de red.";
    return { success: false, error: msg };
  }
}

/**
 * Anula una venta: deja sin efecto el cobro y devuelve la mercadería al camión.
 *
 * El número de la venta no se reutiliza. Anular no borra: la venta queda a la
 * vista, marcada, porque un comprobante que desaparece es un comprobante que
 * nadie puede explicar después.
 */
/** Corrige medios e importes de cobro de una venta ya registrada (queda auditado en caja). */
export async function corregirPagosVenta(
  ventaId: string,
  pagos: { medio: string; monto: number }[],
  motivo: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetchWithSupabaseSession(
      `/api/ventas/${encodeURIComponent(ventaId)}/pagos`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pagos, motivo }),
      }
    );
    const json = (await res.json()) as { success?: boolean; error?: string };
    if (!res.ok || !json.success) {
      return { ok: false, error: json.error ?? "No se pudo corregir el pago." };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Error de red." };
  }
}

export async function anularVenta(
  ventaId: string,
  motivo?: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetchWithSupabaseSession(
      `/api/ventas/${encodeURIComponent(ventaId)}/anular`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ motivo: motivo ?? "" }),
      }
    );
    const json = (await res.json()) as { success?: boolean; error?: string };
    if (!res.ok || !json.success) {
      return { ok: false, error: json.error ?? "No se pudo anular la venta." };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Error de red." };
  }
}
