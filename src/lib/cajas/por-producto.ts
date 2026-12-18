/** Una fila del arqueo por producto: lo cargado al camión, devuelto y vendido. */
export interface FilaProducto {
  producto_id: string;
  codigo: string;
  producto: string;
  cargada: number;
  devuelta: number;
  vendida: number;
  monto: number;
  /**
   * Lo que realmente queda en el camión al final de ese día (saldo real de la
   * ubicación): incluye lo que traía de días anteriores, ajustes y anulaciones.
   * `undefined` si la caja no tiene camión.
   */
  saldo?: number;
}

/** Productos ordenados por código, numéricamente (73, 1575, 2283…), de menor a mayor. */
export function ordenarPorCodigo<T extends { codigo: string }>(filas: T[]): T[] {
  return [...filas].sort((a, b) =>
    String(a.codigo ?? "").localeCompare(String(b.codigo ?? ""), "es", { numeric: true }),
  );
}

/**
 * Diferencia del día: cargado − vendido − devuelto, solo con los movimientos de
 * ese día. No arrastra saldos de días anteriores (el stock real acumulado del
 * camión queda en Inventario, campo `saldo`).
 */
export const saldoFila = (f: FilaProducto) =>
  Math.round((f.cargada - f.devuelta - f.vendida) * 1000) / 1000;

/**
 * Diferencia entre el saldo real del camión y lo que dan las cargas, devoluciones
 * y ventas del día (cargada − devuelta − vendida). Distinto de 0 = el camión traía
 * stock (o faltante) de días anteriores, o hubo ajustes/anulaciones.
 */
export const arrastreFila = (f: FilaProducto) => {
  if (f.saldo === undefined) return 0;
  return Math.round((f.saldo - (f.cargada - f.devuelta - f.vendida)) * 1000) / 1000;
};

/** Desglose de ventas de una caja: la condición de venta va separada del medio de cobro. */
export interface DesgloseVentas {
  total: number;
  contado: number;
  credito: number;
  /** Plata cobrada (ventas al contado y cobranzas) por medio de pago. */
  cobro_efectivo: number;
  cobro_transferencia: number;
  /** Tarjeta, cheque u otros: no están en el cajón ni en el banco por transferencia. */
  cobro_otros: number;
  /** Efectivo que tiene que haber en el cajón (apertura, sencillo, cobros, gastos). */
  efectivo_esperado: number;
}

export const cantidadProd = (n: number) =>
  Number(n).toLocaleString("es-PY", { maximumFractionDigits: 2 });
