"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Download, Printer } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { apiFetch } from "@/lib/api/fetch-with-supabase-session";

/**
 * Reportes → Resumen de ventas: como la hoja RESUMEN del Excel.
 * Mensual (por día), Semestral (por mes, con comparación) y Panorama general (año).
 * Cada venta se cuenta una vez, sin anuladas; no incluye cobranzas. Exporta a Excel y PDF.
 */

type Fila = { periodo: string; usuario_id: string; usuario: string; sector: string; total: number; ventas: number };
type Vista = "mensual" | "semestral" | "panorama";
type Col = { id: string; nombre: string; sector: string };

const hoy = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Asuncion" }).format(new Date());
const gs = (v: number) => `Gs. ${Math.round(v).toLocaleString("es-PY")}`;
const num = (v: number) => Math.round(v).toLocaleString("es-PY");
const INPUT = "mt-1 block rounded-lg border border-slate-200 px-2 py-1.5 text-sm";
const BTN = "inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40";
const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const SECTOR: Record<string, string> = { salon: "Salón", administracion: "Administración", repartidor: "Repartidor", otros: "Sin usuario" };
const ORDEN = ["salon", "administracion", "repartidor", "otros"];

function columnas(filas: Fila[]): Col[] {
  const m = new Map<string, Col>();
  for (const f of filas) if (!m.has(f.usuario_id)) m.set(f.usuario_id, { id: f.usuario_id, nombre: f.usuario, sector: f.sector });
  return [...m.values()].sort((a, b) => ORDEN.indexOf(a.sector) - ORDEN.indexOf(b.sector) || a.nombre.localeCompare(b.nombre));
}
function celdas(filas: Fila[]) {
  const m = new Map<string, number>();
  for (const f of filas) m.set(`${f.periodo}|${f.usuario_id}`, (m.get(`${f.periodo}|${f.usuario_id}`) ?? 0) + f.total);
  return m;
}

export default function ResumenVentasPage() {
  const [vista, setVista] = useState<Vista>("mensual");
  const [mes, setMes] = useState(hoy().slice(0, 7));
  const [anio, setAnio] = useState(Number(hoy().slice(0, 4)));
  const [semestre, setSemestre] = useState<1 | 2>(Number(hoy().slice(5, 7)) <= 6 ? 1 : 2);
  const [filas, setFilas] = useState<Fila[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);

  const query = useMemo(() => {
    if (vista === "mensual") {
      const y = Number(mes.slice(0, 4));
      const m = Number(mes.slice(5, 7));
      const ult = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return `desde=${mes}-01&hasta=${mes}-${String(ult).padStart(2, "0")}&agrupar=dia`;
    }
    return `desde=${anio}-01-01&hasta=${anio}-12-31&agrupar=mes`;
  }, [vista, mes, anio]);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      const r = await apiFetch(`/api/reportes/resumen-ventas?${query}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.success) throw new Error(j?.error ?? `Error ${r.status}`);
      setFilas((j.data?.filas ?? []) as Fila[]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cargar el reporte.");
      setFilas(null);
    } finally {
      setCargando(false);
    }
  }, [query]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const cols = useMemo(() => columnas(filas ?? []), [filas]);
  const cel = useMemo(() => celdas(filas ?? []), [filas]);

  // Períodos (filas de la tabla) según la vista.
  const periodos = useMemo(() => {
    if (vista === "mensual") {
      const y = Number(mes.slice(0, 4));
      const m = Number(mes.slice(5, 7));
      const ult = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return Array.from({ length: ult }, (_, i) => ({ key: `${mes}-${String(i + 1).padStart(2, "0")}`, label: String(i + 1).padStart(2, "0") + "/" + mes.slice(5, 7) }));
    }
    const ini = vista === "semestral" ? (semestre === 1 ? 1 : 7) : 1;
    const cant = vista === "semestral" ? 6 : 12;
    return Array.from({ length: cant }, (_, i) => ({ key: `${anio}-${String(ini + i).padStart(2, "0")}`, label: MESES[ini + i - 1] }));
  }, [vista, mes, anio, semestre]);

  const filasTabla = useMemo(() => {
    let acum = 0;
    return periodos.map((p) => {
      const porCol = cols.map((c) => cel.get(`${p.key}|${c.id}`) ?? 0);
      const total = porCol.reduce((s, x) => s + x, 0);
      acum += total;
      return { ...p, porCol, total, acum };
    });
  }, [periodos, cols, cel]);

  const totalGeneral = filasTabla.reduce((s, f) => s + f.total, 0);
  const totalPorCol = cols.map((_, i) => filasTabla.reduce((s, f) => s + f.porCol[i], 0));
  const conVenta = filasTabla.filter((f) => f.total > 0);
  const promedio = conVenta.length ? totalGeneral / conVenta.length : 0;
  const mayor = conVenta.length ? conVenta.reduce((a, b) => (b.total > a.total ? b : a)) : null;
  const menor = conVenta.length ? conVenta.reduce((a, b) => (b.total < a.total ? b : a)) : null;
  const totalSector = (s: string) => cols.reduce((a, c, i) => (c.sector === s ? a + totalPorCol[i] : a), 0);

  // Semestres (para comparar) usando todo el año cargado.
  const sem = useMemo(() => {
    const suma = (desdeM: number, hastaM: number) =>
      (filas ?? []).filter((f) => Number(f.periodo.slice(5, 7)) >= desdeM && Number(f.periodo.slice(5, 7)) <= hastaM).reduce((s, f) => s + f.total, 0);
    return { s1: suma(1, 6), s2: suma(7, 12) };
  }, [filas]);
  const totalMes = (m: number) => (filas ?? []).filter((f) => Number(f.periodo.slice(5, 7)) === m).reduce((s, f) => s + f.total, 0);

  const titulo =
    vista === "mensual" ? `Resumen mensual ${MESES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}` : vista === "semestral" ? `Resumen ${semestre}.º semestre ${anio}` : `Panorama general ${anio}`;
  const unidad = vista === "mensual" ? "Día" : "Mes";
  const datosGrafico = filasTabla.map((f) => ({ nombre: f.label, total: Math.round(f.total) }));

  async function exportar() {
    if (!filas) return;
    const XLSX = await import("xlsx");
    const aoa: (string | number)[][] = [
      [titulo.toUpperCase()],
      [],
      [unidad.toUpperCase(), ...cols.map((c) => `${c.nombre} (${SECTOR[c.sector]})`), "TOTAL", "ACUMULADO"],
      ...filasTabla.map((f) => [f.label, ...f.porCol.map(Math.round), Math.round(f.total), Math.round(f.acum)]),
      [],
      ["TOTAL", ...totalPorCol.map(Math.round), Math.round(totalGeneral), Math.round(totalGeneral)],
      [],
      ["Promedio diario/mensual (períodos con ventas)", Math.round(promedio)],
      ["Mayor venta", mayor ? `${mayor.label}: ${Math.round(mayor.total)}` : "-"],
      ["Menor venta", menor ? `${menor.label}: ${Math.round(menor.total)}` : "-"],
    ];
    if (vista !== "mensual") aoa.push([], ["1.er semestre", Math.round(sem.s1)], ["2.º semestre", Math.round(sem.s2)], ["Diferencia", Math.round(sem.s2 - sem.s1)]);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = [{ wch: 22 }, ...cols.map(() => ({ wch: 20 })), { wch: 18 }, { wch: 18 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Resumen");
    XLSX.writeFile(wb, `resumen-ventas-${vista}-${vista === "mensual" ? mes : anio + (vista === "semestral" ? `-S${semestre}` : "")}.xlsx`);
  }

  const VISTAS: { k: Vista; t: string }[] = [
    { k: "mensual", t: "Resumen mensual" },
    { k: "semestral", t: "Resumen semestral" },
    { k: "panorama", t: "Panorama general" },
  ];

  return (
    <div className="factura-imprimible w-full min-w-0 space-y-5">
      <style>{`@media print { @page { size: A4 landscape; margin: 10mm; } .no-imprimir { display: none !important; } }`}</style>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <nav className="no-imprimir mb-1 text-xs text-slate-500">
            <Link href="/reportes" className="hover:text-[#4FAEB2]">Reportes</Link> /{" "}
            <span className="font-semibold text-slate-700">Resumen de ventas</span>
          </nav>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Resumen de ventas</h1>
          <p className="mt-1 text-sm text-slate-500">
            Ventas por día, usuario y sector, sin anuladas y sin cobranzas. Cada venta se cuenta una sola vez.
          </p>
        </div>
        <div className="no-imprimir flex gap-2">
          <button type="button" onClick={() => void exportar()} disabled={!filas} className={BTN}><Download className="h-4 w-4" /> Exportar Excel</button>
          <button type="button" onClick={() => window.print()} disabled={!filas} className={BTN}><Printer className="h-4 w-4" /> Exportar PDF</button>
        </div>
      </div>

      <div className="no-imprimir flex flex-wrap items-end gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
          {VISTAS.map((v) => (
            <button
              key={v.k}
              type="button"
              onClick={() => setVista(v.k)}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${vista === v.k ? "bg-[#4FAEB2] text-white" : "text-slate-600 hover:bg-slate-50"}`}
            >
              {v.t}
            </button>
          ))}
        </div>
        {vista === "mensual" ? (
          <label className="text-xs font-semibold text-slate-500">Mes
            <input type="month" value={mes} onChange={(e) => e.target.value && setMes(e.target.value)} className={INPUT} />
          </label>
        ) : (
          <>
            <label className="text-xs font-semibold text-slate-500">Año
              <input type="number" min={2020} max={2100} value={anio} onChange={(e) => Number(e.target.value) > 2000 && setAnio(Number(e.target.value))} className={`${INPUT} w-24`} />
            </label>
            {vista === "semestral" ? (
              <label className="text-xs font-semibold text-slate-500">Semestre
                <select value={semestre} onChange={(e) => setSemestre(Number(e.target.value) === 2 ? 2 : 1)} className={INPUT}>
                  <option value={1}>Enero a junio</option>
                  <option value={2}>Julio a diciembre</option>
                </select>
              </label>
            ) : null}
          </>
        )}
      </div>

      {error ? <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
      {cargando && !filas ? <p className="py-10 text-center text-sm text-slate-400">Cargando…</p> : null}

      {filas ? (
        <>
          <h2 className="text-lg font-bold text-slate-900">{titulo}</h2>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Kpi t="Total general" v={gs(totalGeneral)} />
            <Kpi t={vista === "mensual" ? "Promedio diario" : "Promedio mensual"} v={gs(promedio)} />
            <Kpi t={vista === "mensual" ? "Día de mayor venta" : "Mes de mayor venta"} v={mayor ? `${mayor.label} · ${gs(mayor.total)}` : "-"} />
            <Kpi t={vista === "mensual" ? "Día de menor venta" : "Mes de menor venta"} v={menor ? `${menor.label} · ${gs(menor.total)}` : "-"} />
            <Kpi t="Ventas del salón" v={gs(totalSector("salon"))} />
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Evolución de las ventas</p>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={datosGrafico}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="nombre" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={(v: number) => `${Math.round(v / 1_000_000)}M`} />
                  <Tooltip formatter={(v) => gs(Number(v))} />
                  <Bar dataKey="total" name="Ventas" fill="#4FAEB2" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-500">
                <tr>
                  <th className="px-3 py-2">{unidad}</th>
                  {cols.map((c) => (
                    <th key={c.id} className="px-3 py-2 text-right">{c.nombre}<br /><span className="font-normal">{SECTOR[c.sector]}</span></th>
                  ))}
                  <th className="px-3 py-2 text-right">Total</th>
                  <th className="px-3 py-2 text-right">Acumulado</th>
                  {vista !== "mensual" ? <th className="px-3 py-2 text-right">vs. mes anterior</th> : null}
                </tr>
              </thead>
              <tbody>
                {filasTabla.map((f, i) => {
                  const ant = i > 0 ? filasTabla[i - 1].total : 0;
                  const dif = i > 0 && ant > 0 ? ((f.total - ant) / ant) * 100 : null;
                  return (
                    <tr key={f.key} className="border-t border-slate-100">
                      <td className="px-3 py-1.5 font-medium text-slate-800">{f.label}</td>
                      {f.porCol.map((v, j) => (
                        <td key={cols[j].id} className="px-3 py-1.5 text-right tabular-nums">{v ? num(v) : "-"}</td>
                      ))}
                      <td className="px-3 py-1.5 text-right font-semibold tabular-nums">{num(f.total)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-slate-600">{num(f.acum)}</td>
                      {vista !== "mensual" ? (
                        <td className={`px-3 py-1.5 text-right tabular-nums ${dif == null ? "text-slate-400" : dif >= 0 ? "text-emerald-600" : "text-red-600"}`}>
                          {dif == null ? "-" : `${dif >= 0 ? "+" : ""}${dif.toFixed(1)}%`}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                <tr>
                  <td className="px-3 py-2">Total</td>
                  {totalPorCol.map((v, j) => (
                    <td key={cols[j].id} className="px-3 py-2 text-right tabular-nums">{num(v)}</td>
                  ))}
                  <td className="px-3 py-2 text-right tabular-nums">{num(totalGeneral)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{num(totalGeneral)}</td>
                  {vista !== "mensual" ? <td /> : null}
                </tr>
              </tfoot>
            </table>
          </div>

          {vista !== "mensual" ? (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Comparación entre semestres {anio}</p>
              <table className="w-full text-left text-sm">
                <thead className="text-xs font-semibold text-slate-500">
                  <tr>
                    <th className="py-1">Enero a junio</th>
                    <th className="py-1 text-right">Total</th>
                    <th className="py-1 pl-6">Julio a diciembre</th>
                    <th className="py-1 text-right">Total</th>
                    <th className="py-1 text-right">Diferencia</th>
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: 6 }, (_, i) => {
                    const a = totalMes(i + 1);
                    const b = totalMes(i + 7);
                    return (
                      <tr key={i} className="border-t border-slate-100">
                        <td className="py-1">{MESES[i]}</td>
                        <td className="py-1 text-right tabular-nums">{num(a)}</td>
                        <td className="py-1 pl-6">{MESES[i + 6]}</td>
                        <td className="py-1 text-right tabular-nums">{num(b)}</td>
                        <td className="py-1 text-right tabular-nums">{num(b - a)}</td>
                      </tr>
                    );
                  })}
                  <tr className="border-t-2 border-slate-200 font-bold">
                    <td className="py-1">Total 1.er semestre</td>
                    <td className="py-1 text-right tabular-nums">{num(sem.s1)}</td>
                    <td className="py-1 pl-6">Total 2.º semestre</td>
                    <td className="py-1 text-right tabular-nums">{num(sem.s2)}</td>
                    <td className="py-1 text-right tabular-nums">{num(sem.s2 - sem.s1)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : null}

          {vista === "panorama" || vista === "mensual" ? (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                {vista === "panorama" ? "Ventas totales por usuario y sector" : "Totales del mes por sector"}
              </p>
              <ul className="space-y-1 text-sm">
                {cols.map((c, i) => (
                  <li key={c.id} className="flex justify-between border-b border-slate-100 py-1">
                    <span>{c.nombre} <span className="text-slate-400">({SECTOR[c.sector]})</span></span>
                    <b className="tabular-nums">{gs(totalPorCol[i])}</b>
                  </li>
                ))}
                <li className="flex justify-between py-1"><span>Total del salón</span><b className="tabular-nums">{gs(totalSector("salon"))}</b></li>
                <li className="flex justify-between py-1"><span>Consolidado general</span><b className="tabular-nums">{gs(totalGeneral)}</b></li>
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function Kpi({ t, v }: { t: string; v: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t}</p>
      <p className="mt-1 text-base font-bold tabular-nums text-slate-900">{v}</p>
    </div>
  );
}
