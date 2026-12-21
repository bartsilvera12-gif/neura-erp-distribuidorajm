/**
 * Control diario de ventas, cobranzas y rendición (compartido servidor/pantalla).
 *
 * Por cada caja del día (una persona):
 *  - Ventas: contado en efectivo / transferencia / otros medios, y crédito.
 *    El crédito NUNCA se cuenta como plata recibida.
 *  - Cobranzas: cobros de ventas a crédito, por medio (efectivo/transf./cheque).
 *  - Efectivo generado en el día = ventas en efectivo + cobranzas en efectivo
 *    + otros ingresos en efectivo − gastos (sin contar la apertura).
 *  - Debe rendir (efectivo) = apertura + efectivo generado − cortes ya entregados.
 *    Se muestra también el esperado antes de cortes: apertura + generado.
 *  - Entregado = cortes del día + efectivo contado al cierre.
 *  - Diferencia = entregado − (apertura + efectivo generado). Negativo: falta plata.
 */

export type Sector = "salon" | "administracion" | "repartidor";
export const SECTOR_NOMBRE: Record<Sector, string> = {
  salon: "Salón",
  administracion: "Administración",
  repartidor: "Repartidores",
};

export type MovDetalle = { hora: string; concepto: string; monto: number; medio: string };

export type CajaDia = {
  caja_id: string;
  numero_caja: number;
  usuario_id: string | null;
  usuario: string;
  sector: Sector;
  fecha: string;
  estado: string;
  apertura: number;
  ventas_efectivo: number;
  ventas_transferencia: number;
  ventas_otros: number;
  ventas_credito: number;
  cobranzas_efectivo: number;
  cobranzas_transferencia: number;
  cobranzas_cheque: number;
  cobranzas_otros: number;
  otros_ingresos_efectivo: number;
  otros_ingresos_no_efectivo: number;
  descuentos: number;
  gastos: number;
  cortes: number;
  efectivo_contado: number | null;
  detalle_gastos: MovDetalle[];
  detalle_cortes: MovDetalle[];
  detalle_ingresos: MovDetalle[];
};

export type FilaControl = CajaDia & {
  total_vendido: number;
  total_cobranzas: number;
  efectivo_generado: number;
  esperado: number;
  debe_rendir: number;
  entregado: number | null;
  diferencia: number | null;
};

export type TotalesControl = {
  ventas_efectivo: number;
  ventas_transferencia: number;
  ventas_otros: number;
  ventas_credito: number;
  cobranzas_efectivo: number;
  cobranzas_transferencia: number;
  cobranzas_cheque: number;
  descuentos: number;
  otros_ingresos: number;
  gastos: number;
  cortes: number;
  apertura: number;
  total_vendido: number;
  efectivo_generado: number;
  debe_rendir: number;
  entregado: number;
  diferencia: number;
  sin_contar: number;
};

export type GrupoControl = { sector: Sector; nombre: string; filas: FilaControl[]; totales: TotalesControl };

export type ControlDiario = {
  fecha: string;
  grupos: GrupoControl[];
  totales: TotalesControl;
  usuarios: { id: string; nombre: string }[];
};

export function filaControl(c: CajaDia): FilaControl {
  const total_vendido = c.ventas_efectivo + c.ventas_transferencia + c.ventas_otros + c.ventas_credito;
  const total_cobranzas = c.cobranzas_efectivo + c.cobranzas_transferencia + c.cobranzas_cheque + c.cobranzas_otros;
  const efectivo_generado = c.ventas_efectivo + c.cobranzas_efectivo + c.otros_ingresos_efectivo - c.gastos;
  const esperado = c.apertura + efectivo_generado;
  const debe_rendir = esperado - c.cortes;
  const entregado = c.efectivo_contado === null ? null : c.cortes + c.efectivo_contado;
  return {
    ...c,
    total_vendido,
    total_cobranzas,
    efectivo_generado,
    esperado,
    debe_rendir,
    entregado,
    diferencia: entregado === null ? null : entregado - esperado,
  };
}

export function sumarControl(filas: FilaControl[]): TotalesControl {
  const t: TotalesControl = {
    ventas_efectivo: 0, ventas_transferencia: 0, ventas_otros: 0, ventas_credito: 0,
    cobranzas_efectivo: 0, cobranzas_transferencia: 0, cobranzas_cheque: 0,
    descuentos: 0, otros_ingresos: 0, gastos: 0, cortes: 0, apertura: 0,
    total_vendido: 0, efectivo_generado: 0, debe_rendir: 0, entregado: 0, diferencia: 0, sin_contar: 0,
  };
  for (const f of filas) {
    t.ventas_efectivo += f.ventas_efectivo;
    t.ventas_transferencia += f.ventas_transferencia;
    t.ventas_otros += f.ventas_otros;
    t.ventas_credito += f.ventas_credito;
    t.cobranzas_efectivo += f.cobranzas_efectivo;
    t.cobranzas_transferencia += f.cobranzas_transferencia;
    t.cobranzas_cheque += f.cobranzas_cheque + f.cobranzas_otros;
    t.descuentos += f.descuentos;
    t.otros_ingresos += f.otros_ingresos_efectivo + f.otros_ingresos_no_efectivo;
    t.gastos += f.gastos;
    t.cortes += f.cortes;
    t.apertura += f.apertura;
    t.total_vendido += f.total_vendido;
    t.efectivo_generado += f.efectivo_generado;
    t.debe_rendir += f.debe_rendir;
    if (f.entregado === null) t.sin_contar += 1;
    else {
      t.entregado += f.entregado;
      t.diferencia += f.diferencia ?? 0;
    }
  }
  return t;
}

const ORDEN: Sector[] = ["salon", "administracion", "repartidor"];

export function armarControlDiario(fecha: string, cajas: CajaDia[]): ControlDiario {
  const filas = cajas.map(filaControl);
  const grupos: GrupoControl[] = ORDEN.map((sector) => {
    const fs = filas.filter((f) => f.sector === sector);
    return { sector, nombre: SECTOR_NOMBRE[sector], filas: fs, totales: sumarControl(fs) };
  }).filter((g) => g.filas.length > 0);
  const usuarios = new Map<string, string>();
  for (const c of cajas) if (c.usuario_id) usuarios.set(c.usuario_id, c.usuario);
  return {
    fecha,
    grupos,
    totales: sumarControl(filas),
    usuarios: [...usuarios.entries()].map(([id, nombre]) => ({ id, nombre })).sort((a, b) => a.nombre.localeCompare(b.nombre)),
  };
}
