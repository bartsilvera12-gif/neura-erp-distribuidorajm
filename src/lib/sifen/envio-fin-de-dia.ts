/**
 * Envío a la SET al final del día.
 *
 * Las facturas se generan y firman al cobrar (con eso ya tienen CDC y QR y el
 * KuDE se imprime al toque) y se mandan a la SET a la noche, por defecto desde
 * las 22:00 de Asunción. La SET admite transmitir el DE hasta 72 h después.
 *
 * Variables: SIFEN_ENVIO_DIARIO_HORA (0-23, def. 22) y SIFEN_ENVIO_INMEDIATO=1
 * para volver a mandar al toque.
 */
const ZONA = "America/Asuncion";

export function horaEnvioDiario(): number {
  const n = Number(process.env.SIFEN_ENVIO_DIARIO_HORA ?? "22");
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : 22;
}

function partes(d: Date) {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONA,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const v = (t: string) => p.find((x) => x.type === t)?.value ?? "00";
  return { fecha: `${v("year")}-${v("month")}-${v("day")}`, hora: Number(v("hour")) };
}

/**
 * ¿Hay que esperar a la noche para mandar una factura de esta fecha?
 * Sí si es de hoy y todavía no es la hora de envío. Las de días anteriores
 * salen siempre (no esperan otro día más).
 */
export function esperarEnvioDiario(fechaDocumento: Date | string | number = Date.now()): boolean {
  if (process.env.SIFEN_ENVIO_INMEDIATO === "1") return false;
  const ahora = partes(new Date());
  if (ahora.hora >= horaEnvioDiario()) return false;
  return partes(new Date(fechaDocumento)).fecha === ahora.fecha;
}
