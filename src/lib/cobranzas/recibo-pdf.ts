import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";

export interface ReciboPdfDatos {
  emisor: { nombre: string; ruc?: string | null; ubicacion?: string | null; telefono?: string | null };
  reciboNumero: string;
  fecha: string;
  cliente: string;
  clienteRuc?: string | null;
  monto: number;
  montoLetras: string;
  concepto: string;
  medioPago: string;
  saldo: number | null;
  detalle?: { numero: string; monto: number; saldo: number; fecha?: string | null }[];
  fechaFactura?: string | null;
  facturaNumero?: string | null;
  items?: string[];
}

const gs = (n: number) => `Gs. ${Math.round(n).toLocaleString("es-PY")}`;
// Las fuentes estándar solo soportan Latin-1: reemplazamos lo que no entra.
const limpio = (s: string) => s.replace(/[^\x20-\x7E\xA0-\xFF]/g, "-");

function partir(texto: string, font: PDFFont, size: number, ancho: number): string[] {
  const out: string[] = [];
  let linea = "";
  for (const palabra of limpio(texto).split(/\s+/)) {
    const prueba = linea ? `${linea} ${palabra}` : palabra;
    if (font.widthOfTextAtSize(prueba, size) > ancho && linea) {
      out.push(linea);
      linea = palabra;
    } else linea = prueba;
  }
  if (linea) out.push(linea);
  return out;
}

/** Genera el recibo en A4 (solo lectura: no toca el cobro). */
export async function generarReciboPdf(d: ReciboPdfDatos): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28;
  const H = 841.89;
  const M = 50;
  const ancho = W - M * 2;
  let page = pdf.addPage([W, H]);
  let y = H - M;

  const nuevaPaginaSiHaceFalta = (alto: number) => {
    if (y - alto < M) {
      page = pdf.addPage([W, H]);
      y = H - M;
    }
  };
  const texto = (t: string, x: number, size: number, f = font, color = rgb(0, 0, 0)) =>
    page.drawText(limpio(t), { x, y, size, font: f, color });
  const derecha = (t: string, size: number, f = font, xFin = W - M) =>
    page.drawText(limpio(t), { x: xFin - f.widthOfTextAtSize(limpio(t), size), y, size, font: f });
  const linea = () => {
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: rgb(0.75, 0.78, 0.82) });
  };
  const parrafo = (t: string, size: number, f = font, gap = 3) => {
    for (const l of partir(t, f, size, ancho)) {
      nuevaPaginaSiHaceFalta(size + gap);
      y -= size;
      texto(l, M, size, f);
      y -= gap;
    }
  };
  const etiqueta = (t: string) => {
    nuevaPaginaSiHaceFalta(20);
    y -= 8;
    y -= 9;
    texto(t.toUpperCase(), M, 8, bold, rgb(0.4, 0.45, 0.5));
    y -= 4;
  };

  // Encabezado
  y -= 18;
  texto(d.emisor.nombre.toUpperCase(), M, 16, bold);
  const sub = [d.emisor.ruc ? `RUC: ${d.emisor.ruc}` : "", d.emisor.ubicacion ?? "", d.emisor.telefono ? `Tel: ${d.emisor.telefono}` : ""]
    .filter(Boolean)
    .join("  ·  ");
  if (sub) {
    y -= 14;
    texto(sub, M, 9, font, rgb(0.35, 0.4, 0.45));
  }
  derecha("RECIBO DE DINERO", 14, bold);
  y -= 14;
  derecha(`N° ${d.reciboNumero}`, 11, bold);
  y -= 13;
  derecha(d.fecha, 10);
  y -= 14;
  linea();

  // Monto
  y -= 34;
  page.drawRectangle({ x: M, y: y - 8, width: ancho, height: 34, color: rgb(0.94, 0.96, 0.98) });
  texto("TOTAL RECIBIDO", M + 10, 9, bold, rgb(0.4, 0.45, 0.5));
  derecha(gs(d.monto), 18, bold, W - M - 10);
  y -= 14;

  etiqueta("Recibí de");
  parrafo(`${d.cliente.toUpperCase()}${d.clienteRuc ? ` (${d.clienteRuc})` : ""}`, 11, bold);
  etiqueta("La suma de guaraníes");
  parrafo(`${d.montoLetras.toUpperCase()}.-`, 10);
  etiqueta("En concepto de");
  parrafo(d.concepto, 10);

  if (d.detalle && d.detalle.length > 0) {
    etiqueta("Facturas abonadas");
    nuevaPaginaSiHaceFalta(20);
    y -= 10;
    texto("Factura", M, 9, bold);
    derecha("Saldo pendiente", 9, bold);
    derecha("Importe abonado", 9, bold, W - M - 120);
    y -= 4;
    linea();
    for (const f of d.detalle) {
      nuevaPaginaSiHaceFalta(18);
      y -= 14;
      texto(f.fecha ? `${f.numero}  (${f.fecha})` : f.numero, M, 10);
      derecha(f.saldo > 0.5 ? gs(f.saldo) : "Cancelada", 10);
      derecha(gs(f.monto), 10, font, W - M - 120);
    }
    y -= 4;
  }

  if (d.facturaNumero && !(d.detalle && d.detalle.length > 0)) {
    etiqueta("Factura");
    parrafo(`N° ${d.facturaNumero}${d.fechaFactura ? ` - Emitida: ${d.fechaFactura}` : ""}`, 10);
  }

  if (d.items && d.items.length > 0) {
    etiqueta("Detalle de la venta");
    for (const i of d.items) parrafo(`- ${i}`, 9);
  }

  etiqueta("Forma de pago");
  parrafo(`${d.medioPago}: ${gs(d.monto)}`, 10);

  if (d.saldo != null) {
    etiqueta("Saldo pendiente");
    parrafo(d.saldo > 0.5 ? gs(d.saldo) : "Sin saldo pendiente (cancelado)", 11, bold);
  }

  nuevaPaginaSiHaceFalta(110);
  y -= 70;
  page.drawLine({ start: { x: W / 2 - 100, y }, end: { x: W / 2 + 100, y }, thickness: 0.8 });
  y -= 12;
  const f = "Firma y aclaración";
  page.drawText(f, { x: W / 2 - font.widthOfTextAtSize(f, 9) / 2, y, size: 9, font });
  y -= 24;
  const g = "¡Gracias por su pago!";
  page.drawText(g, { x: W / 2 - font.widthOfTextAtSize(g, 9) / 2, y, size: 9, font, color: rgb(0.4, 0.45, 0.5) });

  return pdf.save();
}
