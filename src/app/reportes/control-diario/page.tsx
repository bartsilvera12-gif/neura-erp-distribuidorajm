"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Download, Printer } from "lucide-react";
import { apiFetch } from "@/lib/api/fetch-with-supabase-session";
import type { ControlDiario, FilaControl, TotalesControl } from "@/lib/reportes/control-diario";

/**
 * Control diario: el mismo control de ventas, cobranzas y rendición que la
 * contadora hace en Excel, calculado desde los movimientos reales de caja.
 * Por usuario, separado en Salón / Administración / Repartidores.
 */

const gs = (n: number | null | undefined) => (n == null ? "" : Math.round(Number(n) || 0).toLocaleString("es-PY"));
const hoy = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Asuncion" }).format(new Date());
const fechaLarga = (f: string) => `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}`;

type Col = { titulo: string; valor: (f: FilaControl | TotalesControl) => number | null };
const otrosIng = (f: FilaControl | TotalesControl) =>
  "otros_ingresos_efectivo" in f ? f.otros_ingresos_efectivo + f.otros_ingresos_no_efectivo : f.otros_ingresos;
const cobCheque = (f: FilaControl | TotalesControl) =>
  "cobranzas_otros" in f ? f.cobranzas_cheque + f.cobranzas_otros : f.cobranzas_cheque;

const COLUMNAS: Col[] = [
  { titulo: "Apertura", valor: (f) => f.apertura },
  { titulo: "Ventas contado efectivo", valor: (f) => f.ventas_efectivo },
  { titulo: "Ventas transferencia", valor: (f) => f.ventas_transferencia },
  { titulo: "Ventas crédito", valor: (f) => f.ventas_credito },
  { titulo: "Cobranzas efectivo", valor: (f) => f.cobranzas_efectivo },
  { titulo: "Cobranzas transferencia", valor: (f) => f.cobranzas_transferencia },
  { titulo: "Cobranzas cheque", valor: cobCheque },
  { titulo: "Otros ingresos", valor: otrosIng },
  { titulo: "Descuentos", valor: (f) => f.descuentos },
  { titulo: "Gastos (egresos)", valor: (f) => f.gastos },
  { titulo: "Cortes / retiros", valor: (f) => f.cortes },
  { titulo: "Total vendido", valor: (f) => f.total_vendido },
  { titulo: "Efectivo generado en el día", valor: (f) => f.efectivo_generado },
  { titulo: "Efectivo que debe rendirse", valor: (f) => ("esperado" in f ? f.esperado : f.apertura + f.efectivo_generado) },
  { titulo: "Entregado a administración", valor: (f) => f.entregado },
  { titulo: "Diferencia", valor: (f) => f.diferencia },
];

export default function ControlDiarioPage() {
  const [fecha, setFecha] = useState(hoy());
  const [usuario, setUsuario] = useState("");
  const [sector, setSector] = useState("");
  const [data, setData] = useState<ControlDiario | null>(null);
  const [usuarios, setUsuarios] = useState<{ id: string; nombre: string }[]>([]);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      const q = new URLSearchParams({ fecha });
      if (usuario) q.set("usuario", usuario);
      if (sector) q.set("sector", sector);
      const r = await apiFetch(`/api/reportes/control-diario?${q.toString()}`, { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.success) throw new Error(j?.error ?? `Error ${r.status}`);
      setData(j.data as ControlDiario);
      setUsuarios((j.data as ControlDiario).usuarios);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cargar el reporte.");
      setData(null);
    } finally {
      setCargando(false);
    }
  }, [fecha, usuario, sector]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function exportar() {
    if (!data) return;
    const XLSX = await import("xlsx");
    const cab = ["USUARIO", ...COLUMNAS.map((c) => c.titulo.toUpperCase()), "ESTADO"];
    const aoa: (string | number)[][] = [[`CONTROL DIARIO · ${fechaLarga(data.fecha)}`], []];
    for (const g of data.grupos) {
      aoa.push([g.nombre.toUpperCase()], cab);
      for (const f of g.filas) {
        aoa.push([f.usuario, ...COLUMNAS.map((c) => c.valor(f) ?? ""), estadoCaja(f)]);
      }
      aoa.push([`TOTAL ${g.nombre.toUpperCase()}`, ...COLUMNAS.map((c) => c.valor(g.totales) ?? ""), ""], []);
    }
    aoa.push(["TOTAL GENERAL", ...COLUMNAS.map((c) => c.valor(data.totales) ?? ""), ""]);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = [{ wch: 24 }, ...COLUMNAS.map(() => ({ wch: 16 })), { wch: 14 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Control diario");
    XLSX.writeFile(wb, `control-diario-${data.fecha}.xlsx`);
  }

  return (
    <div className="factura-imprimible w-full min-w-0 space-y-5">
      <style>{`@media print { @page { size: A3 landscape; margin: 8mm; } .no-imprimir { display: none !important; } }`}</style>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <nav className="no-imprimir mb-1 text-xs text-slate-500">
            <Link href="/reportes" className="hover:text-[#4FAEB2]">Reportes</Link> /{" "}
            <span className="font-semibold text-slate-700">Control diario</span>
          </nav>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">CONTROL DIARIO · {fechaLarga(fecha)}</h1>
          <p className="no-imprimir mt-1 text-sm text-slate-500">
            Ventas, cobranzas y rendición del día por usuario, calculadas desde los movimientos de caja.
          </p>
        </div>
        <div className="no-imprimir flex flex-wrap items-end gap-2">
          <label className="text-xs font-semibold text-slate-500">Fecha
            <input type="date" value={fecha} onChange={(e) => e.target.value && setFecha(e.target.value)} className="mt-1 block rounded-lg border border-slate-200 px-2 py-1.5 text-sm" />
          </label>
          <label className="text-xs font-semibold text-slate-500">Sector
            <select value={sector} onChange={(e) => setSector(e.target.value)} className="mt-1 block rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
              <option value="">Todos</option>
              <option value="salon">Salón</option>
              <option value="administracion">Administración</option>
              <option value="repartidor">Repartidores</option>
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-500">Usuario
            <select value={usuario} onChange={(e) => setUsuario(e.target.value)} className="mt-1 block rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
              <option value="">Todos</option>
              {usuarios.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            <Printer className="h-4 w-4" /> Imprimir / PDF
          </button>
          <button type="button" onClick={() => void exportar()} disabled={!data} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-[#3F8E91] hover:bg-[#4FAEB2]/5 disabled:opacity-40">
            <Download className="h-4 w-4" /> Exportar Excel
          </button>
        </div>
      </div>

      {error ? <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
      {cargando && !data ? <p className="py-10 text-center text-sm text-slate-400">Cargando…</p> : null}
      {data && data.grupos.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">No hubo cajas ese día.</p>
      ) : null}

      {data && data.grupos.length > 0 ? (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Cuadro titulo="Total vendido" valor={`Gs. ${gs(data.totales.total_vendido)}`} fuerte />
            <Cuadro titulo="Ventas a crédito (no es plata recibida)" valor={`Gs. ${gs(data.totales.ventas_credito)}`} />
            <Cuadro titulo="Efectivo que debe rendirse" valor={`Gs. ${gs(data.totales.apertura + data.totales.efectivo_generado)}`} />
            <Cuadro titulo="Entregado a administración" valor={`Gs. ${gs(data.totales.entregado)}`}
              detalle={data.totales.sin_contar > 0 ? `${data.totales.sin_contar} caja(s) sin contar` : undefined} />
            <Cuadro titulo="Diferencia de rendición" valor={`Gs. ${gs(data.totales.diferencia)}`}
              color={Math.round(data.totales.diferencia) < 0 ? "text-red-700" : undefined} />
          </div>

          {data.grupos.map((g) => (
            <div key={g.sector} className="break-inside-avoid overflow-x-auto rounded-2xl border border-slate-300 bg-white shadow-sm">
              <div className="flex items-center justify-between bg-[#0B3A3D] px-4 py-2 text-white">
                <p className="text-sm font-bold uppercase tracking-wide">{g.nombre}</p>
                <p className="text-sm">Vendido: <b className="tabular-nums">Gs. {gs(g.totales.total_vendido)}</b></p>
              </div>
              <table className="w-full min-w-[1500px] text-xs">
                <thead className="bg-slate-100 text-[11px] uppercase text-slate-600">
                  <tr>
                    <th className="px-2 py-2 text-left">Usuario</th>
                    {COLUMNAS.map((c) => <th key={c.titulo} className="px-2 py-2 text-right">{c.titulo}</th>)}
                    <th className="px-2 py-2 text-left">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {g.filas.map((f) => (
                    <Fragment key={f.caja_id}>
                      <tr className="border-b border-slate-100">
                        <td className="px-2 py-1.5 font-medium text-slate-700">{f.usuario} <span className="text-[10px] text-slate-400">Caja {f.numero_caja}</span></td>
                        {COLUMNAS.map((c) => <Celda key={c.titulo} titulo={c.titulo} v={c.valor(f)} pendiente={f.entregado === null} />)}
                        <td className="px-2 py-1.5 text-slate-600">{estadoCaja(f)}</td>
                      </tr>
                      {g.sector === "salon" && (f.detalle_cortes.length > 0 || f.detalle_gastos.length > 0 || f.detalle_ingresos.length > 0) ? (
                        <tr className="border-b border-slate-100 bg-slate-50/60">
                          <td colSpan={COLUMNAS.length + 2} className="px-3 py-2 text-[11px] text-slate-600">
                            <Detalle titulo="Cortes / rendiciones parciales" items={f.detalle_cortes} />
                            <Detalle titulo="Gastos" items={f.detalle_gastos} />
                            <Detalle titulo="Otros ingresos" items={f.detalle_ingresos} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-amber-100 font-bold text-slate-900">
                    <td className="px-2 py-2">TOTAL {g.nombre.toUpperCase()}</td>
                    {COLUMNAS.map((c) => <Celda key={c.titulo} titulo={c.titulo} v={c.valor(g.totales)} />)}
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          ))}

          <p className="no-imprimir text-xs text-slate-500">
            Las ventas a crédito no se cuentan como dinero recibido: solo entran sus cobranzas, cada una una sola vez.
            Efectivo generado = ventas en efectivo + cobranzas en efectivo + otros ingresos − gastos (sin la apertura).
            Efectivo que debe rendirse = apertura + efectivo generado. Entregado = cortes del día + efectivo contado al
            cierre. Diferencia = entregado − lo que debe rendirse (negativo: falta plata). Las transferencias y cheques
            se informan aparte y no forman parte del efectivo a rendir.
          </p>
        </>
      ) : null}
    </div>
  );
}

function estadoCaja(f: FilaControl): string {
  if (f.estado !== "cerrada") return "Abierta";
  return f.entregado === null ? "Cerrada sin contar" : "Cerrada";
}

function Detalle({ titulo, items }: { titulo: string; items: { hora: string; concepto: string; monto: number; medio: string }[] }) {
  if (items.length === 0) return null;
  return (
    <p>
      <b>{titulo}:</b>{" "}
      {items.map((i, k) => (
        <span key={k} className="mr-3">{i.hora} {i.concepto} Gs. {gs(i.monto)}{i.medio && i.medio !== "efectivo" ? ` (${i.medio})` : ""}</span>
      ))}
    </p>
  );
}

function Celda({ titulo, v, pendiente = false }: { titulo: string; v: number | null; pendiente?: boolean }) {
  const esDif = titulo === "Diferencia";
  const sinDato = v === null;
  const color = sinDato ? "text-slate-300" : esDif && Math.round(v) < 0 ? "text-red-700" : esDif && Math.round(v) > 0 ? "text-amber-700" : "";
  return (
    <td className={`px-2 py-1.5 text-right tabular-nums ${color} ${pendiente && sinDato ? "italic" : ""}`}>
      {sinDato ? (pendiente ? "sin contar" : "") : v === 0 && !esDif ? "–" : gs(v)}
    </td>
  );
}

function Cuadro({ titulo, valor, detalle, fuerte = false, color }: { titulo: string; valor: string; detalle?: string; fuerte?: boolean; color?: string }) {
  return (
    <div className={`rounded-2xl border px-4 py-3 shadow-sm ${fuerte ? "border-[#0B3A3D] bg-[#0B3A3D] text-white" : "border-slate-200 bg-white"}`}>
      <p className={`text-[11px] font-semibold uppercase tracking-wide ${fuerte ? "text-white/70" : "text-slate-500"}`}>{titulo}</p>
      <p className={`mt-1 text-lg font-bold tabular-nums ${color ?? ""}`}>{valor}</p>
      {detalle ? <p className="text-[11px] text-slate-500">{detalle}</p> : null}
    </div>
  );
}
