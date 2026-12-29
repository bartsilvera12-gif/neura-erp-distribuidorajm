import { fetchWithSupabaseSession } from "@/lib/api/fetch-with-supabase-session";

export interface VentaCobranza {
  id: string;
  numero_control: string;
  numero_factura?: string | null;
  /** Punto de expedición real de la factura (ej. "002"); null si no tiene. */
  punto_expedicion?: string | null;
  fecha: string;
  vencimiento: string;
  total: number;
  cobrado: number;
  saldo: number;
  /** Días desde el vencimiento. Negativo = todavía no vence. */
  dias_vencida: number;
}

export interface ClienteCobranzaCredito {
  cliente_id: string | null;
  cliente: string;
  telefono: string | null;
  saldo: number;
  vencido: number;
  ventas: VentaCobranza[];
}

export interface CobranzaCredito {
  disponible: boolean;
  alcance?: "propias" | "todas";
  resumen: { total: number; vencido: number; clientes: number; ventas: number };
  clientes: ClienteCobranzaCredito[];
}

const VACIA: CobranzaCredito = {
  disponible: false,
  resumen: { total: 0, vencido: 0, clientes: 0, ventas: 0 },
  clientes: [],
};

/** Lo que falta cobrar de las ventas a crédito. */
export async function getCobranzaCredito(): Promise<CobranzaCredito> {
  try {
    const res = await fetchWithSupabaseSession("/api/cobranzas/credito", { cache: "no-store" });
    const json = (await res.json()) as {
      success?: boolean;
      data?: Partial<CobranzaCredito>;
      error?: string;
    };
    if (!res.ok || !json.success || !json.data) {
      console.error("[cobranzas] getCobranzaCredito:", json.error ?? res.statusText);
      return VACIA;
    }
    return {
      disponible: json.data.disponible === true,
      alcance: json.data.alcance,
      resumen: json.data.resumen ?? VACIA.resumen,
      clientes: json.data.clientes ?? [],
    };
  } catch (e) {
    console.error("[cobranzas] getCobranzaCredito:", e);
    return VACIA;
  }
}

/**
 * Una parte del cobro: medio + importe + datos propios del medio. Varios items
 * = pago mixto (se guarda como N movimientos en la caja).
 */
export type PagoCobro = {
  medio: string;
  monto: number;
  banco?: string | null;
  numero_cheque?: string | null;
  /** YYYY-MM-DD */
  fecha_emision?: string | null;
  /** YYYY-MM-DD */
  fecha_cobro?: string | null;
  cheque_titular?: string | null;
  /** YYYY-MM-DD */
  cheque_fecha_recepcion?: string | null;
  /** "al_dia" | "diferido" */
  cheque_tipo?: string | null;
};

export type ResultadoMulticobro =
  | {
      ok: true;
      cobrado: number;
      saldo: number;
      reciboNumero: string | null;
      clienteRuc: string | null;
      fecha: string;
      detalle: { numero: string; monto: number; saldo: number }[];
    }
  | { ok: false; error: string };

/** Cobra varias ventas del mismo cliente con un solo recibo. */
export async function cobrarVentas(
  items: { venta_id: string; monto: number }[],
  pago: Omit<PagoCobro, "monto">,
  fechaPago?: string | null
): Promise<ResultadoMulticobro> {
  try {
    const res = await fetchWithSupabaseSession("/api/cobranzas/credito/cobrar-multiple", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items,
        medio_pago: pago.medio,
        banco: pago.banco,
        numero_cheque: pago.numero_cheque,
        fecha_emision: pago.fecha_emision,
        fecha_cobro: pago.fecha_cobro,
        cheque_titular: pago.cheque_titular,
        cheque_fecha_recepcion: pago.cheque_fecha_recepcion,
        cheque_tipo: pago.cheque_tipo,
        fecha_pago: fechaPago || null,
      }),
    });
    const json = (await res.json()) as {
      success?: boolean;
      data?: {
        cobrado?: number;
        saldo?: number;
        recibo_numero?: string | null;
        cliente_ruc?: string | null;
        fecha?: string;
        detalle?: { numero: string; monto: number; saldo: number }[];
      };
      error?: string;
    };
    if (!res.ok || !json.success) return { ok: false, error: json.error ?? "No se pudo registrar el cobro." };
    return {
      ok: true,
      cobrado: json.data?.cobrado ?? 0,
      saldo: json.data?.saldo ?? 0,
      reciboNumero: json.data?.recibo_numero ?? null,
      clienteRuc: json.data?.cliente_ruc ?? null,
      fecha: json.data?.fecha ?? new Date().toISOString(),
      detalle: json.data?.detalle ?? [],
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Error de red." };
  }
}

/** Registra un cobro. Devuelve el saldo que queda y los datos del recibo, o el motivo del rechazo. */
export async function cobrarVenta(
  ventaId: string,
  pagos: PagoCobro[],
  fechaPago?: string | null
): Promise<
  | { ok: true; saldo: number; reciboId: string | null; reciboNumero: string | null; clienteRuc: string | null; fecha: string }
  | { ok: false; error: string }
> {
  try {
    const res = await fetchWithSupabaseSession("/api/cobranzas/credito/cobrar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ venta_id: ventaId, pagos, fecha_pago: fechaPago || null }),
    });
    const json = (await res.json()) as {
      success?: boolean;
      data?: {
        saldo?: number;
        recibo_id?: string | null;
        recibo_numero?: string | null;
        cliente_ruc?: string | null;
        fecha?: string;
      };
      error?: string;
    };
    if (!res.ok || !json.success) {
      return { ok: false, error: json.error ?? "No se pudo registrar el cobro." };
    }
    return {
      ok: true,
      saldo: json.data?.saldo ?? 0,
      reciboId: json.data?.recibo_id ?? null,
      reciboNumero: json.data?.recibo_numero ?? null,
      clienteRuc: json.data?.cliente_ruc ?? null,
      fecha: json.data?.fecha ?? new Date().toISOString(),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Error de red." };
  }
}
