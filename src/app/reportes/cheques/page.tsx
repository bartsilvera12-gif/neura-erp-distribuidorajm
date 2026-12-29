"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/api/fetch-with-supabase-session";

interface Fila {
  id: string;
  numero_cheque: string | null;
  titular: string | null;
  cliente: string | null;
  fecha_recepcion: string | null;
  tipo: "al_dia" | "diferido";
  fecha_pago: string | null;
  monto: number;
  estado: string;
  dias_para_vencer: number | null;
}
interface Resumen {
  por_vencer: { cantidad: number; total: number };
  vencidos: { cantidad: number; total: number };
  recibidos: { cantidad: number; total: number };
  cobrados: { cantidad: number; total: number };
}

const fmt = (n: number) => Math.round(Number(n) || 0).toLocaleString("es-PY");
const FILTROS: [string, string][] = [
  ["todos", "Todos"],
  ["por_vencer", "Por vencer"],
  ["vencidos", "Vencidos"],
  ["cobrados", "Cobrados"],
];

function etiqueta(f: Fila): { texto: string; cls: string } {
  if (f.estado === "cobrado") return { texto: "Cobrado", cls: "bg-emerald-100 text-emerald-700" };
  if (f.estado === "vencido") return { texto: "Vencido", cls: "bg-red-100 text-red-700" };
  if (f.estado === "por_vencer") {
    const d = f.dias_para_vencer ?? 0;
    const pronto = d <= 7;
    return {
      texto: d === 0 ? "Vence hoy" : `Vence en ${d} día${d === 1 ? "" : "s"}`,
      cls: pronto ? "bg-amber-100 text-amber-800" : "bg-sky-100 text-sky-700",
    };
  }
  return { texto: "Recibido", cls: "bg-slate-100 text-slate-600" };
}

export default function ReporteChequesPage() {
  const [filtro, setFiltro] = useState("todos");
  const [filas, setFilas] = useState<Fila[]>([]);
  const [resumen, setResumen] = useState<Resumen | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await apiFetch(`/api/reportes/cheques?estado=${filtro}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.success) {
        setError(j?.error ?? `Error ${r.status}`);
        return;
      }
      setFilas(j.data.filas as Fila[]);
      setResumen(j.data.resumen as Resumen);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error de red");
    } finally {
      setLoading(false);
    }
  }, [filtro]);

  useEffect(() => {
    load();
  }, [load]);

  async function marcar(f: Fila, cobrado: boolean) {
    const r = await apiFetch("/api/reportes/cheques", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: f.id, cobrado }),
    });
    if (r.ok) load();
    else setError("No se pudo actualizar el cheque.");
  }

  const tarjetas: [string, string, { cantidad: number; total: number } | undefined][] = [
    ["Por vencer", "por_vencer", resumen?.por_vencer],
    ["Vencidos", "vencidos", resumen?.vencidos],
    ["Cobrados", "cobrados", resumen?.cobrados],
  ];

  return (
    <div className="w-full min-w-0 space-y-5">
      <div>
        <nav className="mb-1 text-xs text-slate-500">
          <Link href="/reportes" className="hover:text-[#4FAEB2]">Reportes</Link> /{" "}
          <span className="font-semibold text-slate-700">Cheques recibidos</span>
        </nav>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Cheques recibidos</h1>
        <p className="mt-1 text-sm text-slate-500">
          Cheques cobrados en Cobranzas, ordenados por fecha de pago. Los diferidos se marcan por vencer
          o vencidos hasta que los marques como cobrados.
        </p>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {tarjetas.map(([label, key, v]) => (
          <button
            key={key}
            onClick={() => setFiltro(key)}
            className="rounded-2xl border border-slate-200 bg-white p-3 text-left shadow-sm hover:bg-slate-50"
          >
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-slate-900">{v?.cantidad ?? 0}</p>
            <p className="text-xs tabular-nums text-slate-500">Gs. {fmt(v?.total ?? 0)}</p>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        {FILTROS.map(([k, label]) => (
          <button
            key={k}
            onClick={() => setFiltro(k)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
              filtro === k
                ? "border-[#4FAEB2] bg-[#4FAEB2] text-white"
                : "border-slate-200 bg-white text-slate-600 hover:bg-[#4FAEB2]/5"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[820px] text-xs">
          <thead className="border-b bg-slate-50 uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2 text-left">N° cheque</th>
              <th className="px-3 py-2 text-left">Titular</th>
              <th className="px-3 py-2 text-left">Cliente</th>
              <th className="px-3 py-2 text-left">Recepción</th>
              <th className="px-3 py-2 text-left">Tipo</th>
              <th className="px-3 py-2 text-left">Fecha de pago</th>
              <th className="px-3 py-2 text-right">Monto</th>
              <th className="px-3 py-2 text-left">Estado</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={9} className="px-3 py-8 text-center text-slate-400">Cargando…</td></tr>
            ) : filas.length === 0 ? (
              <tr><td colSpan={9} className="px-3 py-8 text-center text-slate-400">Sin cheques para mostrar.</td></tr>
            ) : filas.map((f) => {
              const e = etiqueta(f);
              return (
                <tr key={f.id} className="border-b last:border-0 hover:bg-slate-50/60">
                  <td className="px-3 py-1.5">{f.numero_cheque ?? "—"}</td>
                  <td className="px-3 py-1.5">{f.titular ?? "—"}</td>
                  <td className="px-3 py-1.5">{f.cliente ?? "—"}</td>
                  <td className="px-3 py-1.5">{f.fecha_recepcion ?? "—"}</td>
                  <td className="px-3 py-1.5">{f.tipo === "diferido" ? "Diferido" : "Al día"}</td>
                  <td className="px-3 py-1.5">{f.fecha_pago ?? "—"}</td>
                  <td className="px-3 py-1.5 text-right font-semibold tabular-nums">{fmt(f.monto)}</td>
                  <td className="px-3 py-1.5">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${e.cls}`}>{e.texto}</span>
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    {f.estado === "cobrado" ? (
                      <button onClick={() => marcar(f, false)} className="text-[11px] text-slate-500 underline">Deshacer</button>
                    ) : (
                      <button onClick={() => marcar(f, true)} className="text-[11px] font-semibold text-[#3F8E91] underline">Marcar cobrado</button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
