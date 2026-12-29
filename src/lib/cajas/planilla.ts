import type { ConteoEfectivo } from "./conteo";
import type { DesgloseVentas, FilaProducto } from "./por-producto";
import type { VentaConDescuento } from "@/lib/ventas/descuentos-reporte";

/** Un renglón de la planilla: a quién o qué, el N° de factura y el importe. */
export interface RenglonPlanilla {
  nombre: string;
  factura: string | null;
  monto: number;
  medio?: string;
  /** Tipo de movimiento de caja del que sale (egreso, retiro, ajuste). */
  tipo?: string;
}

/**
 * Planilla de arqueo de una caja, como la de papel de los camioneros:
 * contado, composición de caja, crédito del día, cobranzas, gastos y
 * transferencias, con la cuenta final de lo que tiene que rendir.
 */
export interface PlanillaArqueo {
  caja: {
    id: string;
    numero_caja: number;
    estado: "abierta" | "cerrada";
    fecha_apertura: string;
    fecha_cierre: string | null;
    monto_apertura: number;
    sencillo: number;
  };
  responsable: string | null;
  camion: string | null;
  conteo: ConteoEfectivo | null;
  /** Lo cobrado en la caja por ventas de contado (todos los medios). */
  contado: number;
  credito: RenglonPlanilla[];
  cobranzas: RenglonPlanilla[];
  /** Ingresos cargados a mano (no vienen de una venta). */
  otros_ingresos: RenglonPlanilla[];
  /** Egresos, retiros y ajustes con su concepto. */
  gastos: RenglonPlanilla[];
  /** Todo lo que entró por transferencia (ventas, cobranzas y otros). */
  transferencias: RenglonPlanilla[];
  cheques: number;
  /** Tarjeta u otros medios que no son efectivo, transferencia ni cheque. */
  otros_medios: number;
  /** Lo vendido en esta caja por categoría de producto (mayor primero). */
  por_categoria: { categoria: string; total: number }[];
  /** Cargado al camión, devuelto y vendido por producto. */
  por_producto: FilaProducto[];
  /** Total vendido, contado, crédito, cobros por medio y efectivo esperado. */
  desglose: DesgloseVentas;
  /** Ventas de esta caja con descuento, para controlarlas en el cierre. */
  descuentos: VentaConDescuento[];
  cuentas: { banco: string; cuenta: string | null; alias: string | null; titular: string | null; documento: string | null }[];
}

/** Lo que el camionero completa (y se guarda tal cual). */
export interface DatosPlanilla {
  /** Con cuánto arrancó la caja (apertura + sencillo): también se rinde. */
  apertura: number;
  contado: number;
  conteo: ConteoEfectivo;
  cheques: number;
  credito: RenglonPlanilla[];
  cobranzas: RenglonPlanilla[];
  /** Ingresos cargados a mano (repartos, etc.). Puede faltar en planillas viejas. */
  otros_ingresos?: RenglonPlanilla[];
  gastos: RenglonPlanilla[];
  transferencias: RenglonPlanilla[];
  observaciones: string;
  /**
   * Corrigió a mano algo que viene del sistema (contado, listas, cheques).
   * Sin esto, mientras no se envía, la planilla se actualiza sola con las ventas.
   */
  manual?: boolean;
}

export type EstadoPlanilla = "borrador" | "enviada" | "revisada";

export interface PlanillaGuardada {
  id: string;
  caja_id: string;
  fecha: string;
  responsable: string | null;
  camion: string | null;
  numero_caja: number | null;
  estado: EstadoPlanilla;
  datos: DatosPlanilla;
  enviada_at: string | null;
  revisada_at: string | null;
  revisada_por: string | null;
  updated_at: string;
}

/** Una fila de la lista del administrador. */
export interface PlanillaResumen {
  id: string;
  caja_id: string;
  fecha: string;
  responsable: string | null;
  camion: string | null;
  numero_caja: number | null;
  estado: EstadoPlanilla;
  total_ventas: number;
  total_contado: number;
  total_credito: number;
  total_cobranzas: number;
  total_gastos: number;
  total_transferencias: number;
  efectivo: number;
  diferencia: number;
  enviada_at: string | null;
  updated_at: string;
}

/**
 * ¿Es una entrega de efectivo (corte, retiro, depósito, entrega al salón) y no
 * un gasto real (combustible, almuerzo…)? Los cortes se cargan como retiro o
 * como egreso con concepto «corte», «retiro 1», «salón efectivo», etc.
 */
export function esEntregaEfectivo(m: { tipo?: string | null; categoria?: string | null; nombre?: string | null }): boolean {
  if (m.tipo === "retiro" || m.categoria === "corte") return true;
  if (m.tipo === "ajuste") return false;
  return /\b(corte|retiro|dep[oó]sito|entrega|sal[oó]n)/i.test(m.nombre ?? "");
}

const sumar = (l: RenglonPlanilla[]) => l.reduce((s, r) => s + (Number(r.monto) || 0), 0);

const esEfectivo = (r: RenglonPlanilla) => !r.medio || r.medio === "efectivo";
const sumarEfectivo = (l: RenglonPlanilla[]) => sumar(l.filter(esEfectivo));

/**
 * Cierre del efectivo físico del cajón, separado de transferencias y cheques.
 * Usa los mismos datos de la planilla (nada se suma dos veces: las ventas a
 * crédito cobradas van solo en «cobranzas» y las ventas de contado solo en
 * «contado»). El esperado coincide con el efectivo esperado del sistema.
 */
export function resumenEfectivo(
  d: DatosPlanilla,
  sistema: Pick<PlanillaArqueo, "desglose" | "cobranzas" | "otros_medios">,
  efectivoContado: number
) {
  const apertura = Number(d.apertura) || 0;
  const cobranzas = sumarEfectivo(d.cobranzas);
  const cobradoEfectivoSistema = sistema.desglose?.cobro_efectivo ?? 0;
  const contado = Math.max(0, cobradoEfectivoSistema - sumarEfectivo(sistema.cobranzas ?? []));
  const otrosIngresos = sumarEfectivo(d.otros_ingresos ?? []);
  const ingresos = contado + cobranzas + otrosIngresos;
  const egr = d.gastos.filter(esEfectivo);
  const gastos = sumar(egr.filter((r) => r.tipo !== "retiro" && r.tipo !== "ajuste"));
  const retiros = sumar(egr.filter((r) => r.tipo === "retiro"));
  const otrosMov = sumar(egr.filter((r) => r.tipo === "ajuste"));
  const egresos = gastos + retiros + otrosMov;
  const esperado = apertura + ingresos - egresos;
  return {
    apertura,
    contado,
    cobranzas,
    otrosIngresos,
    ingresos,
    gastos,
    retiros,
    otrosMov,
    egresos,
    esperado,
    contadoFisico: efectivoContado,
    diferencia: efectivoContado - esperado,
    transferencias: sumar(d.transferencias),
    cheques: Number(d.cheques) || 0,
    otrosMedios: sistema.otros_medios ?? 0,
  };
}

/**
 * Las cuentas de la planilla, como en el papel:
 *  - Total de ventas = contado + crédito.
 *  - Debe rendir = apertura + contado + cobranzas (lo que hubo en la caja).
 *  - Rinde = efectivo contado + cheques + gastos y vales + transferencias.
 *  - Diferencia = rinde − debe (negativo: falta plata).
 */
export function totalesPlanilla(d: DatosPlanilla, efectivo: number) {
  const credito = sumar(d.credito);
  const cobranzas = sumar(d.cobranzas);
  const otrosIngresos = sumar(d.otros_ingresos ?? []);
  const gastos = sumar(d.gastos);
  const transferencias = sumar(d.transferencias);
  const debe = (Number(d.apertura) || 0) + d.contado + cobranzas + otrosIngresos;
  const rinde = efectivo + (Number(d.cheques) || 0) + gastos + transferencias;
  return {
    ventas: d.contado + credito,
    credito,
    cobranzas,
    otros_ingresos: otrosIngresos,
    gastos,
    transferencias,
    debe,
    rinde,
    diferencia: rinde - debe,
  };
}
