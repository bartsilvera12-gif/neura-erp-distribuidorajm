"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Download, Printer } from "lucide-react";
import { apiFetch } from "@/lib/api/fetch-with-supabase-session";

/**
 * Reportes → Ventas del Salón: ventas del punto del salón (ej. 001-004), sin camiones
 * ni otras bocas. Filtros día / semana / mes / rango. Exporta a Excel y a PDF (imprimir).
 */

type Dia = { dia: string; total: number; contado: number; credito: number; ventas: number; cobrado: number };
type Totales = { total: number; contado: number; credito: number; ventas: number; cobrado: number };
type Modo = "dia" | "semana" | "mes" | "rango";

const hoy = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Asuncion" }).format(new Date());
const gs = (v: number) => `Gs. ${Math.round(v).toLocaleString("es-PY")}`;
const INPUT = "mt-1 block rounded-lg border border-slate-200 px-2 py-1.5 text-sm";

function sumarDias(f: string, n: number) {
  const d = new Date(`${f}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function rangoDe(modo: Modo, base: string): { desde: string; hasta: string } {
  if (modo === "dia") return { desde: base, hasta: base };
  if (modo === "semana") {
    const dow = (new Date(`${base}T12:00:00Z`).getUTCDay() + 6) % 7; // lunes = 0
    const lunes = sumarDias(base, -dow);
    return { desde: lunes, hasta: sumarDias(lunes, 6) };
  }
  const y = Number(base.slice(0, 4));
  const m = Number(base.slice(5, 7));
  const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { desde: `${base.slice(0, 8)}01`, hasta: `${base.slice(0, 8)}${String(ultimo).padStart(2, "0")}` };
}

export default function VentasSalonPage() {
  const [modo, setModo] = useState<Modo>("mes");
  const [base, setBase] = useState(hoy());
  const [desdeR, setDesdeR] = useState(`${hoy().slice(0, 8)}01`);
  const [hastaR, setHastaR] = useState(hoy());
  const [dias, setDias] = useState<Dia[] | null>(null);
  const [tot, setTot] = useState<Totales | null>(null);
  const [boca, setBoca] = useState("001-004");
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);

  const { desde, hasta } = modo === "rango" ? { desde: desdeR, hasta: hastaR } : rangoDe(modo, base);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      const r = await apiFetch(`/api/reportes/ventas-salon?desde=${desde}&hasta=${hasta}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.success) throw new Error(j?.error ?? `Error ${r.status}`);
      setDias((j.data?.dias ?? []) as Dia[]);
      setTot(j.data?.totales as Totales);
      if (j.data?.boca) setBoca(String(j.data.boca));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cargar el reporte.");
      setDias(null);
      setTot(null);
    } finally {
      setCargando(false);
    }
  }, [desde, hasta]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function exportar() {
    if (!dias || !tot) return;
    const XLSX = await import("xlsx");
    const aoa: (string | number)[][] = [
      [`VENTAS DEL SALÓN ${boca} · ${desde} al ${hasta}`],
      [],
      ["FECHA", "VENTAS", "CONTADO", "CRÉDITO", "TOTAL VENDIDO", "COBRADO DE CRÉDITOS"],
      ...dias.map((d) => [d.dia, d.ventas, Math.round(d.contado), Math.round(d.credito), Math.round(d.total), Math.round(d.cobrado)]),
      [],
      ["TOTAL", tot.ventas, Math.round(tot.contado), Math.round(tot.credito), Math.round(tot.total), Math.round(tot.cobrado)],
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = [14, 10, 16, 16, 18, 22].map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Ventas del salón");
    XLSX.writeFile(wb, `ventas-salon-${desde}-a-${hasta}.xlsx`);
  }

  const BTN = "inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40";
  const MODOS: { k: Modo; t: string }[] = [
    { k: "dia", t: "Día" },
    { k: "semana", t: "Semana" },
    { k: "mes", t: "Mes" },
    { k: "rango", t: "Rango" },
  ];

  return (
    <div className="factura-imprimible w-full min-w-0 space-y-5">
      <style>{`@media print { @page { size: A4 portrait; margin: 10mm; } .no-imprimir { display: none !important; } }`}</style>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <nav className="no-imprimir mb-1 text-xs text-slate-500">
            <Link href="/reportes" className="hover:text-[#4FAEB2]">Reportes</Link> /{" "}
            <span className="font-semibold text-slate-700">Ventas del Salón</span>
          </nav>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Ventas del Salón {boca}</h1>
          <p className="mt-1 text-sm text-slate-500">
            Del {desde} al {hasta}. Solo el punto del salón: no incluye camiones ni otras bocas.
          </p>
        </div>
        <div className="no-imprimir flex flex-wrap items-end gap-2">
          <button type="button" onClick={() => window.print()} className={BTN}>
            <Printer className="h-4 w-4" /> Exportar PDF
          </button>
          <button type="button" onClick={() => void exportar()} disabled={!dias?.length} className={BTN}>
            <Download className="h-4 w-4" /> Exportar Excel
          </button>
        </div>
      </div>

      <div className="no-imprimir flex flex-wrap items-end gap-2">
        <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 bg-white">
          {MODOS.map((m) => (
            <button
              key={m.k}
              type="button"
              onClick={() => setModo(m.k)}
              className={`px-3 py-1.5 text-sm font-semibold ${modo === m.k ? "bg-[#4FAEB2] text-white" : "text-slate-600 hover:bg-slate-50"}`}
            >
              {m.t}
            </button>
          ))}
        </div>
        {modo === "rango" ? (
          <>
            <label className="text-xs font-semibold text-slate-500">Desde
              <input type="date" value={desdeR} onChange={(e) => e.target.value && setDesdeR(e.target.value)} className={INPUT} />
            </label>
            <label className="text-xs font-semibold text-slate-500">Hasta
              <input type="date" value={hastaR} onChange={(e) => e.target.value && setHastaR(e.target.value)} className={INPUT} />
            </label>
          </>
        ) : (
          <label className="text-xs font-semibold text-slate-500">
            {modo === "dia" ? "Día" : modo === "semana" ? "Una fecha de la semana" : "Una fecha del mes"}
            <input type="date" value={base} onChange={(e) => e.target.value && setBase(e.target.value)} className={INPUT} />
          </label>
        )}
      </div>

      {error ? <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
      {cargando && !dias ? <p className="py-10 text-center text-sm text-slate-400">Cargando…</p> : null}

      {dias && tot ? (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Cuadro titulo="Total vendido" valor={gs(tot.total)} resaltar />
            <Cuadro titulo="Contado" valor={gs(tot.contado)} />
            <Cuadro titulo="Crédito" valor={gs(tot.credito)} />
            <Cuadro titulo="Cantidad de ventas" valor={tot.ventas.toLocaleString("es-PY")} />
            <Cuadro titulo="Cobrado de créditos" valor={gs(tot.cobrado)} />
          </div>
          {dias.length === 0 ? (
            <p className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
              No hubo ventas del salón en este período.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold text-slate-500">
                  <tr>
                    <th className="px-4 py-2">Fecha</th>
                    <th className="px-4 py-2 text-right">Ventas</th>
                    <th className="px-4 py-2 text-right">Contado</th>
                    <th className="px-4 py-2 text-right">Crédito</th>
                    <th className="px-4 py-2 text-right">Total</th>
                    <th className="px-4 py-2 text-right">Cobrado de créditos (por fecha de pago)</th>
                  </tr>
                </thead>
                <tbody>
                  {dias.map((d) => (
                    <tr key={d.dia} className="border-t border-slate-100">
                      <td className="px-4 py-2 text-slate-800">{d.dia.split("-").reverse().join("/")}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{d.ventas.toLocaleString("es-PY")}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{gs(d.contado)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{gs(d.credito)}</td>
                      <td className="px-4 py-2 text-right font-semibold tabular-nums">{gs(d.total)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{gs(d.cobrado)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

function Cuadro({ titulo, valor, resaltar }: { titulo: string; valor: string; resaltar?: boolean }) {
  return (
    <div className={`rounded-xl border px-4 py-3 ${resaltar ? "border-[#4FAEB2]/40 bg-[#4FAEB2]/5" : "border-slate-200 bg-white"}`}>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{titulo}</p>
      <p className="mt-1 text-xl font-bold tabular-nums text-slate-900">{valor}</p>
    </div>
  );
}
