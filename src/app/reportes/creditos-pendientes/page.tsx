"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Download, Printer } from "lucide-react";
import { apiFetch } from "@/lib/api/fetch-with-supabase-session";
import type { CreditoRow, CreditosOpciones, CreditosResumen } from "@/lib/reportes/creditos-pendientes-pg";

/**
 * Créditos pendientes por cobrar: se arma solo con las ventas a crédito y los
 * cobros registrados, al momento de consultar. Sin planillas ni carga manual.
 */

const gs = (n: number) => Math.round(Number(n) || 0).toLocaleString("es-PY");
const fechaPy = (f: string) => (/^\d{4}-\d{2}-\d{2}/.test(f) ? `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}` : f);
const ETIQUETA: Record<string, string> = { pendiente: "Pendiente", parcial: "Parcial", vencida: "Vencida", cobrada: "Cobrada" };
const COLOR: Record<string, string> = {
  pendiente: "bg-slate-100 text-slate-700",
  parcial: "bg-amber-50 text-amber-700",
  vencida: "bg-red-50 text-red-700",
  cobrada: "bg-emerald-50 text-emerald-700",
};

export default function CreditosPendientesPage() {
  const [sector, setSector] = useState("");
  const [ver, setVer] = useState("pendientes");
  const [estado, setEstado] = useState("");
  const [desde, setDesde] = useState("");
  const [hasta, setHasta] = useState("");
  const [rows, setRows] = useState<CreditoRow[]>([]);
  const [resumen, setResumen] = useState<CreditosResumen | null>(null);
  const [opciones, setOpciones] = useState<CreditosOpciones>({ camiones: [] });
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      const q = new URLSearchParams({ ver });
      if (sector) q.set("sector", sector);
      if (estado) q.set("estado", estado);
      if (desde) q.set("desde", desde);
      if (hasta) q.set("hasta", hasta);
      const r = await apiFetch(`/api/reportes/creditos-pendientes?${q.toString()}`, { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.success) throw new Error(j?.error ?? `Error ${r.status}`);
      setRows((j.data?.rows ?? []) as CreditoRow[]);
      const rs = (j.data?.resumen ?? null) as CreditosResumen | null;
      setResumen(rs ? { ...rs, por_vendedor: rs.por_vendedor ?? [], clientes_mayor_deuda: rs.clientes_mayor_deuda ?? [] } : null);
      setOpciones({ camiones: j.data?.opciones?.camiones ?? [] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cargar el reporte.");
      setRows([]);
      setResumen(null);
    } finally {
      setCargando(false);
    }
  }, [sector, ver, desde, hasta, estado]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const nombreFiltro =
    sector === "salon" ? "Salón" : sector === "administracion" ? "Administración"
      : opciones.camiones.find((c) => `camion:${c.id}` === sector)?.nombre ?? "Todos los usuarios";

  async function exportar() {
    const XLSX = await import("xlsx");
    const aoa: (string | number)[][] = [
      [`CRÉDITOS PENDIENTES POR COBRAR · ${nombreFiltro}`], [],
      ["VENDEDOR / PUNTO", "CLIENTE", "FACTURA", "FECHA", "VENCIMIENTO", "MONTO ORIGINAL", "COBRADO", "SALDO PENDIENTE", "DÍAS DE ATRASO", "ESTADO"],
      ...rows.map((r) => [r.punto ? `${r.sector_nombre} (${r.punto})` : r.sector_nombre, r.cliente, r.factura, fechaPy(r.fecha), fechaPy(r.vencimiento), r.monto, r.cobrado, r.saldo, r.dias_atraso, ETIQUETA[r.estado]]),
    ];
    if (resumen) {
      aoa.push([], ["RESUMEN"],
        ["Total vendido a crédito", resumen.total_vendido], ["Total cobrado", resumen.total_recuperado],
        ["Total pendiente por cobrar", resumen.total_pendiente], ["Total vencido", resumen.total_vencido],
        ["Cantidad de facturas pendientes", resumen.facturas_pendientes],
        ["Cobrado en el período de facturas anteriores", resumen.cobrado_facturas_anteriores]);
      aoa.push([], ["RESUMEN POR VENDEDOR"],
        ["Vendedor", "Vendido a crédito", "Cobrado", "Pendiente", "Vencido", "Facturas pendientes", "Clientes con mayor deuda"],
        ...resumen.por_vendedor.map((p) => [p.sector_nombre, p.total_vendido, p.total_cobrado, p.total_pendiente, p.total_vencido, p.facturas_pendientes,
          p.clientes_mayor_deuda.map((c) => `${c.cliente} (${gs(c.saldo)})`).join("; ")]));
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = [{ wch: 28 }, { wch: 32 }, { wch: 20 }, { wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 14 }, { wch: 16 }, { wch: 10 }, { wch: 12 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Créditos pendientes");
    XLSX.writeFile(wb, `creditos-pendientes-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  const tarjetas: { t: string; v: string; c: string }[] = resumen
    ? [
        { t: "Total vendido a crédito", v: `₲ ${gs(resumen.total_vendido)}`, c: "border-slate-100 bg-slate-50 text-slate-800" },
        { t: "Total recuperado (cobranzas)", v: `₲ ${gs(resumen.total_recuperado)}`, c: "border-emerald-100 bg-emerald-50 text-emerald-700" },
        { t: "Total pendiente por cobrar", v: `₲ ${gs(resumen.total_pendiente)}`, c: "border-slate-100 bg-slate-50 text-slate-800" },
        { t: "Total vencido", v: `₲ ${gs(resumen.total_vencido)}`, c: "border-red-100 bg-red-50 text-red-700" },
        { t: "Facturas pendientes", v: String(resumen.facturas_pendientes), c: "border-slate-100 bg-slate-50 text-slate-800" },
      ]
    : [];

  return (
    <div className="factura-imprimible w-full min-w-0 space-y-5">
      <style>{`@media print { @page { size: A4 landscape; margin: 8mm; } .no-imprimir { display: none !important; } }`}</style>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <nav className="no-imprimir mb-1 text-xs text-slate-500">
            <Link href="/reportes" className="hover:text-[#4FAEB2]">Reportes</Link> /{" "}
            <span className="font-semibold text-slate-700">Créditos pendientes por cobrar</span>
          </nav>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Créditos pendientes por cobrar</h1>
          <p className="mt-1 text-sm text-slate-500">
            {nombreFiltro} · se actualiza solo con cada venta a crédito y cada cobranza. Los cobros anulados no cuentan.
          </p>
        </div>
        <div className="no-imprimir flex gap-2">
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            <Printer className="h-4 w-4" /> Imprimir / PDF
          </button>
          <button type="button" onClick={exportar} disabled={rows.length === 0} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-[#3F8E91] hover:bg-[#4FAEB2]/5 disabled:opacity-40">
            <Download className="h-4 w-4" /> Exportar Excel
          </button>
        </div>
      </div>

      <div className="no-imprimir grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-4">
        <label className="text-xs font-semibold text-slate-500">Usuario / origen
          <select value={sector} onChange={(e) => setSector(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
            <option value="">Todos los usuarios</option>
            {opciones.camiones.map((c) => <option key={c.id} value={`camion:${c.id}`}>{c.nombre}</option>)}
            <option value="salon">Salón</option>
            <option value="administracion">Administración</option>
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-500">Mostrar
          <select value={ver} onChange={(e) => setVer(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
            <option value="pendientes">Solo pendientes</option>
            <option value="todas">Historial (incluye cobradas)</option>
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-500">Estado
          <select value={estado} onChange={(e) => setEstado(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
            <option value="">Todos los estados</option>
            <option value="pendiente">Pendiente</option>
            <option value="parcial">Parcialmente cobrado</option>
            <option value="cobrada">Pagado</option>
            <option value="vencida">Vencido</option>
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-500">Facturadas desde
          <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" />
        </label>
        <label className="text-xs font-semibold text-slate-500">Facturadas hasta
          <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" />
        </label>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      {resumen && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {tarjetas.map((t) => (
            <div key={t.t} className={`rounded-xl border px-4 py-3 ${t.c}`}>
              <p className="text-xs opacity-70">{t.t}</p>
              <p className="text-lg font-bold tabular-nums">{t.v}</p>
            </div>
          ))}
        </div>
      )}

      {resumen && resumen.cobrado_facturas_anteriores > 0 && (
        <p className="text-xs text-slate-500">
          Cobranzas recibidas en el período sobre facturas emitidas antes: <b>₲ {gs(resumen.cobrado_facturas_anteriores)}</b> (ya incluidas en el total cobrado de esas facturas, no son ventas del período).
        </p>
      )}

      {resumen && resumen.por_vendedor.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          <p className="px-3 pt-3 text-sm font-semibold text-slate-700">Resumen por vendedor</p>
          <table className="w-full min-w-[700px] text-xs">
            <thead className="border-b bg-slate-50 uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-2 py-2 text-left">Vendedor</th>
                <th className="px-2 py-2 text-right">Vendido a crédito</th>
                <th className="px-2 py-2 text-right">Cobrado</th>
                <th className="px-2 py-2 text-right">Pendiente</th>
                <th className="px-2 py-2 text-right">Vencido</th>
                <th className="px-2 py-2 text-right">Fact. pendientes</th>
                <th className="px-2 py-2 text-left">Clientes con mayor deuda</th>
              </tr>
            </thead>
            <tbody>
              {resumen.por_vendedor.map((p) => (
                <tr key={p.sector} className="border-b last:border-0">
                  <td className="px-2 py-1.5 font-medium">{p.sector_nombre}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{gs(p.total_vendido)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{gs(p.total_cobrado)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{gs(p.total_pendiente)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{gs(p.total_vencido)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{p.facturas_pendientes}</td>
                  <td className="px-2 py-1.5">{p.clientes_mayor_deuda.map((c) => `${c.cliente} (${gs(c.saldo)})`).join(" · ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {resumen && resumen.clientes_mayor_deuda.length > 0 && (
        <p className="text-xs text-slate-600">
          <b>Clientes con mayor deuda:</b> {resumen.clientes_mayor_deuda.map((c) => `${c.cliente} (₲ ${gs(c.saldo)})`).join(" · ")}
        </p>
      )}

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[900px] text-xs">
          <thead className="border-b bg-slate-50 uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2 py-2 text-left">Vendedor / punto</th>
              <th className="px-2 py-2 text-left">Cliente</th>
              <th className="px-2 py-2 text-left">Factura</th>
              <th className="px-2 py-2 text-left">Fecha</th>
              <th className="px-2 py-2 text-left">Vencimiento</th>
              <th className="px-2 py-2 text-right">Monto original</th>
              <th className="px-2 py-2 text-right">Cobrado</th>
              <th className="px-2 py-2 text-right">Saldo pendiente</th>
              <th className="px-2 py-2 text-right">Días de atraso</th>
              <th className="px-2 py-2 text-center">Estado</th>
            </tr>
          </thead>
          <tbody>
            {cargando ? (
              <tr><td colSpan={10} className="px-2 py-8 text-center text-slate-400">Cargando…</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={10} className="px-2 py-8 text-center text-slate-400">No hay créditos pendientes con estos filtros.</td></tr>
            ) : rows.map((r) => (
              <tr key={r.venta_id} className="border-b last:border-0 hover:bg-slate-50/60">
                <td className="px-2 py-1.5">{r.sector_nombre}{r.punto ? ` · ${r.punto}` : ""}</td>
                <td className="px-2 py-1.5">{r.cliente}</td>
                <td className="px-2 py-1.5 font-mono">{r.factura}</td>
                <td className="px-2 py-1.5">{fechaPy(r.fecha)}</td>
                <td className="px-2 py-1.5">{fechaPy(r.vencimiento)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{gs(r.monto)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{gs(r.cobrado)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums font-semibold">{gs(r.saldo)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{r.dias_atraso}</td>
                <td className="px-2 py-1.5 text-center">
                  <span className={`rounded px-1.5 py-0.5 font-medium ${COLOR[r.estado]}`}>{ETIQUETA[r.estado]}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
