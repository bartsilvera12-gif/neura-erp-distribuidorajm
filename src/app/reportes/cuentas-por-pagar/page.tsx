"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/api/fetch-with-supabase-session";
import { getProveedores } from "@/lib/proveedores/storage";
import type { Proveedor } from "@/lib/proveedores/types";
import { FechaSelect } from "@/components/ui/FechaSelect";

interface Row {
  compra_id: string; numero_control: string; fecha: string | null; fecha_vencimiento: string | null;
  proveedor: string | null; ruc: string | null; tipo_comprobante: string | null; numero_comprobante: string | null;
  timbrado: string | null; plazo_dias: number | null; cuotas: number; proveedor_id: string | null;
  total: number; pagado: number; saldo: number; monto_cuota: number; vencida: boolean; dias_para_vencer: number | null;
}
interface PagoHist {
  id: string; numero_recibo: string; fecha: string; medio_pago: string; monto: number; proveedor: string | null;
  estado: string; facturas: string | null; comprobante_url: string | null;
}
interface NotaCreditoHist {
  id: string; numero_nota: string; fecha: string; motivo: string; monto: number; proveedor_id: string; proveedor: string | null;
  factura: string | null; aplicado: number; disponible: number; saldo_anterior: number | null; saldo_posterior: number | null;
  estado: string; comprobante_url: string | null;
}
interface Totals { cantidad: number; total: number; vencido: number; por_vencer: number }

/** «2026-11-09» → «09/11/2026», como en Compras. */
const fechaPy = (f: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(f ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "—";
};
const fmt = (n: number) => Math.round(Number(n) || 0).toLocaleString("es-PY");
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export default function CuentasPorPagarPage() {
  const [desde, setDesde] = useState("");
  const [hasta, setHasta] = useState(today());
  const [proveedorId, setProveedorId] = useState("");
  const [estado, setEstado] = useState("");
  const [proveedores, setProveedores] = useState<Proveedor[]>([]);

  const [rows, setRows] = useState<Row[]>([]);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [excluidas, setExcluidas] = useState<{ contado: number; total_contado: number; anuladas: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (desde) p.set("desde", desde);
    if (hasta) p.set("hasta", hasta);
    if (proveedorId) p.set("proveedor_id", proveedorId);
    if (estado) p.set("estado", estado);
    return p.toString();
  }, [desde, hasta, proveedorId, estado]);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const r = await apiFetch(`/api/reportes/cuentas-por-pagar?${qs}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.success) { setError(j?.error ?? `Error ${r.status}`); setRows([]); setTotals(null); return; }
      setRows(j.data.rows as Row[]);
      setTotals(j.data.totals as Totals);
      setExcluidas(j.data.excluidas ?? null);
    } catch (e) { setError(e instanceof Error ? e.message : "Error de red"); }
    finally { setLoading(false); }
  }, [qs]);

  useEffect(() => { getProveedores().then(setProveedores).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  // ---- Pago (recibo) a proveedor ----
  const [sel, setSel] = useState<Record<string, number>>({}); // compra_id -> importe a pagar
  const [modal, setModal] = useState(false);
  const [recibo, setRecibo] = useState("");
  const [fechaPago, setFechaPago] = useState(today());
  const [medio, setMedio] = useState("Efectivo");
  const [obs, setObs] = useState("");
  const [archivo, setArchivo] = useState<File | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [errPago, setErrPago] = useState<string | null>(null);
  const [okPago, setOkPago] = useState<string | null>(null);
  const [pagos, setPagos] = useState<PagoHist[]>([]);

  const cargarPagos = useCallback(async () => {
    try {
      const r = await apiFetch(`/api/pagos-proveedores${proveedorId ? `?proveedor_id=${proveedorId}` : ""}`);
      const j = await r.json().catch(() => ({}));
      if (r.ok && j?.success) setPagos(j.data.rows as PagoHist[]);
    } catch { /* sin historial */ }
  }, [proveedorId]);
  useEffect(() => { cargarPagos(); }, [cargarPagos]);

  const seleccionadas = rows.filter((r) => sel[r.compra_id] !== undefined);
  const provSel = new Set(seleccionadas.map((r) => r.proveedor_id));
  const totalSel = seleccionadas.reduce((a, r) => a + (sel[r.compra_id] || 0), 0);
  const mezcla = provSel.size > 1;

  function toggle(r: Row) {
    setSel((s) => {
      const n = { ...s };
      if (n[r.compra_id] !== undefined) delete n[r.compra_id]; else n[r.compra_id] = Math.round(Number(r.saldo));
      return n;
    });
  }

  async function guardarPago() {
    setErrPago(null);
    if (mezcla) { setErrPago("Elegí facturas de un solo proveedor."); return; }
    if (!recibo.trim()) { setErrPago("Cargá el número de recibo."); return; }
    const items = seleccionadas.map((r) => ({ compra_id: r.compra_id, monto: sel[r.compra_id] || 0 }));
    if (items.some((i) => !(i.monto > 0))) { setErrPago("Cada factura elegida necesita un importe mayor a 0."); return; }
    const fd = new FormData();
    fd.set("proveedor_id", String(seleccionadas[0].proveedor_id ?? ""));
    fd.set("numero_recibo", recibo); fd.set("fecha", fechaPago); fd.set("medio_pago", medio);
    fd.set("monto", String(totalSel)); fd.set("observacion", obs); fd.set("items", JSON.stringify(items));
    if (archivo) fd.set("file", archivo);
    setGuardando(true);
    try {
      const r = await apiFetch("/api/pagos-proveedores", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.success) { setErrPago(j?.error ?? `Error ${r.status}`); return; }
      setOkPago(`Recibo ${recibo} registrado por ₲ ${fmt(totalSel)}.`);
      setModal(false); setSel({}); setRecibo(""); setObs(""); setArchivo(null);
      await load(); await cargarPagos();
    } catch (e) { setErrPago(e instanceof Error ? e.message : "Error de red"); }
    finally { setGuardando(false); }
  }

  async function anular(p: PagoHist) {
    if (!confirm(`¿Anular el recibo ${p.numero_recibo}? Las facturas vuelven a quedar con deuda.`)) return;
    const r = await apiFetch(`/api/pagos-proveedores/${p.id}`, { method: "DELETE" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j?.success) { setError(j?.error ?? `Error ${r.status}`); return; }
    await load(); await cargarPagos();
  }

  // ---- Notas de crédito recibidas del proveedor (bonificaciones) ----
  const [ncModal, setNcModal] = useState(false);
  const [ncProv, setNcProv] = useState("");
  const [ncFactura, setNcFactura] = useState("");
  const [ncFacturas, setNcFacturas] = useState<Row[]>([]);
  const [ncNumero, setNcNumero] = useState("");
  const [ncFecha, setNcFecha] = useState(today());
  const [ncMotivo, setNcMotivo] = useState("Bonificación");
  const [ncMonto, setNcMonto] = useState("");
  const [ncObs, setNcObs] = useState("");
  const [ncArchivo, setNcArchivo] = useState<File | null>(null);
  const [ncGuardando, setNcGuardando] = useState(false);
  const [ncErr, setNcErr] = useState<string | null>(null);
  const [notas, setNotas] = useState<NotaCreditoHist[]>([]);

  const cargarNotas = useCallback(async () => {
    try {
      const r = await apiFetch(`/api/notas-credito-proveedor${proveedorId ? `?proveedor_id=${proveedorId}` : ""}`);
      const j = await r.json().catch(() => ({}));
      if (r.ok && j?.success) setNotas(j.data.rows as NotaCreditoHist[]);
    } catch { /* sin historial */ }
  }, [proveedorId]);
  useEffect(() => { cargarNotas(); }, [cargarNotas]);

  useEffect(() => {
    if (!ncModal || !ncProv) { setNcFacturas([]); return; }
    let vivo = true;
    (async () => {
      try {
        const out: Row[] = [];
        for (const est of ["", "pagadas"]) {
          const r = await apiFetch(`/api/reportes/cuentas-por-pagar?proveedor_id=${ncProv}${est ? `&estado=${est}` : ""}`);
          const j = await r.json().catch(() => ({}));
          if (r.ok && j?.success) out.push(...(j.data.rows as Row[]));
        }
        if (vivo) setNcFacturas(out);
      } catch { if (vivo) setNcFacturas([]); }
    })();
    return () => { vivo = false; };
  }, [ncModal, ncProv]);

  const ncFacturaSel = ncFacturas.find((f) => f.compra_id === ncFactura) ?? null;
  const ncMontoNum = Number(ncMonto) || 0;
  const ncSaldoAnt = ncFacturaSel ? Math.max(0, Math.round(Number(ncFacturaSel.saldo))) : 0;
  const ncAplica = Math.min(ncMontoNum, ncSaldoAnt);

  function abrirNc() {
    setNcErr(null); setOkPago(null);
    setNcProv(proveedorId || ""); setNcFactura(""); setNcNumero(""); setNcMonto(""); setNcObs(""); setNcArchivo(null);
    setNcMotivo("Bonificación"); setNcFecha(today());
    setNcModal(true);
  }

  async function guardarNc() {
    setNcErr(null);
    if (!ncProv) { setNcErr("Elegí el proveedor."); return; }
    if (!ncNumero.trim()) { setNcErr("Cargá el número de la nota de crédito."); return; }
    if (!ncMotivo.trim()) { setNcErr("Cargá el motivo."); return; }
    if (!(ncMontoNum > 0)) { setNcErr("El importe debe ser mayor a 0."); return; }
    const fd = new FormData();
    fd.set("proveedor_id", ncProv); fd.set("compra_id", ncFactura); fd.set("numero_nota", ncNumero);
    fd.set("fecha", ncFecha); fd.set("motivo", ncMotivo); fd.set("monto", String(ncMontoNum)); fd.set("observacion", ncObs);
    if (ncArchivo) fd.set("file", ncArchivo);
    setNcGuardando(true);
    try {
      const r = await apiFetch("/api/notas-credito-proveedor", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.success) { setNcErr(j?.error ?? `Error ${r.status}`); return; }
      const sobra = ncMontoNum - ncAplica;
      setOkPago(`Nota de crédito ${ncNumero} registrada por ₲ ${fmt(ncMontoNum)}.${ncFactura && sobra > 0 ? ` Quedan ₲ ${fmt(sobra)} de crédito a favor.` : ""}${!ncFactura ? " Queda como crédito a favor para aplicar a una factura." : ""}`);
      setNcModal(false);
      await load(); await cargarNotas();
    } catch (e) { setNcErr(e instanceof Error ? e.message : "Error de red"); }
    finally { setNcGuardando(false); }
  }

  async function anularNc(n: NotaCreditoHist) {
    if (!confirm(`¿Anular la nota de crédito ${n.numero_nota}? La deuda vuelve a su valor anterior.`)) return;
    const r = await apiFetch(`/api/notas-credito-proveedor/${n.id}`, { method: "DELETE" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j?.success) { setError(j?.error ?? `Error ${r.status}`); return; }
    await load(); await cargarNotas();
  }

  async function aplicarNc(n: NotaCreditoHist) {
    const destino = rows.find((r) => r.proveedor_id === n.proveedor_id && Number(r.saldo) > 0);
    if (!destino) { setError("No hay una factura con saldo de ese proveedor para aplicar el crédito."); return; }
    if (!confirm(`¿Aplicar ₲ ${fmt(Number(n.disponible))} de la nota ${n.numero_nota} a la factura ${destino.numero_comprobante || destino.numero_control} (saldo ₲ ${fmt(destino.saldo)})?`)) return;
    const r = await apiFetch(`/api/notas-credito-proveedor/${n.id}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ compra_id: destino.compra_id }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j?.success) { setError(j?.error ?? `Error ${r.status}`); return; }
    await load(); await cargarNotas();
  }

  async function exportar() {
    setError(null);
    try {
      const r = await apiFetch(`/api/reportes/cuentas-por-pagar/export?${qs}`);
      if (!r.ok) { setError(`No autorizado o error al exportar (${r.status}).`); return; }
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a"); a.href = url; a.download = "cuentas-por-pagar.xlsx";
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    } catch (e) { setError(e instanceof Error ? e.message : "Error al exportar"); }
  }

  return (
    <div className="w-full min-w-0 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <nav className="mb-1 text-xs text-slate-500">
            <Link href="/reportes" className="hover:text-[#4FAEB2]">Reportes</Link> / <span className="font-semibold text-slate-700">Cuentas por Pagar</span>
          </nav>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Cuentas por Pagar</h1>
          <p className="mt-1 text-sm text-slate-500">Deuda con proveedores por compras a crédito. Vencimiento: el que cargaste en la compra (si no tiene, fecha + plazo). Excluye compras anuladas.</p>
        </div>
        <button onClick={exportar} className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-[#3F8E91] hover:bg-[#4FAEB2]/5">
          Exportar Excel
        </button>
      </div>

      {totals && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-100 bg-slate-50 px-4 py-3">
            <p className="text-xs text-slate-400">Documentos</p>
            <p className="text-lg font-bold tabular-nums text-slate-800">{totals.cantidad}</p>
          </div>
          <div className="rounded-xl border border-slate-100 bg-slate-50 px-4 py-3">
            <p className="text-xs text-slate-400">Total adeudado</p>
            <p className="text-lg font-bold tabular-nums text-slate-800">₲ {fmt(totals.total)}</p>
          </div>
          <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3">
            <p className="text-xs text-red-500">Vencido</p>
            <p className="text-lg font-bold tabular-nums text-red-700">₲ {fmt(totals.vencido)}</p>
          </div>
          <div className="rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-3">
            <p className="text-xs text-emerald-600">Por vencer</p>
            <p className="text-lg font-bold tabular-nums text-emerald-700">₲ {fmt(totals.por_vencer)}</p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-3 lg:grid-cols-5">
        <label className="text-xs font-semibold text-slate-500">Desde
          <FechaSelect value={desde} onChange={(e) => setDesde(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" /></label>
        <label className="text-xs font-semibold text-slate-500">Hasta
          <FechaSelect value={hasta} onChange={(e) => setHasta(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" /></label>
        <label className="text-xs font-semibold text-slate-500">Proveedor
          <select value={proveedorId} onChange={(e) => setProveedorId(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
            <option value="">Todos</option>
            {proveedores.map((p) => <option key={p.id} value={String(p.id)}>{p.nombre}</option>)}
          </select></label>
        <label className="text-xs font-semibold text-slate-500">Estado
          <select value={estado} onChange={(e) => setEstado(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
            <option value="">Todas</option>
            <option value="vencidas">Vencidas</option>
            <option value="por_vencer">Por vencer</option>
            <option value="pagadas">Pagadas</option>
          </select></label>
        <div className="flex items-end">
          <button onClick={load} className="w-full rounded-lg bg-[#4FAEB2] px-3 py-2 text-sm font-semibold text-white hover:bg-[#3F8E91]">Aplicar</button>
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      {/* Por qué en Compras hay más: acá solo entra lo que se debe. */}
      {excluidas && (excluidas.contado > 0 || excluidas.anuladas > 0) ? (
        <p className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
          En estas fechas{proveedorId ? " y con este proveedor" : ""} no aparecen:{" "}
          {excluidas.contado > 0 ? (
            <b>
              {excluidas.contado} {excluidas.contado === 1 ? "compra de contado" : "compras de contado"} (₲{" "}
              {fmt(excluidas.total_contado)}, ya pagadas)
            </b>
          ) : null}
          {excluidas.contado > 0 && excluidas.anuladas > 0 ? " y " : ""}
          {excluidas.anuladas > 0 ? (
            <b>
              {excluidas.anuladas} {excluidas.anuladas === 1 ? "anulada" : "anuladas"}
            </b>
          ) : null}
          . Cuentas por pagar muestra solo las compras <b>a crédito</b>, que son las que se deben.
        </p>
      ) : null}

      {okPago && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{okPago}</div>}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
        <span className="text-slate-600">
          {seleccionadas.length === 0
            ? "Marcá las facturas que cubre el recibo del proveedor."
            : `${seleccionadas.length} factura(s) elegida(s) — ₲ ${fmt(totalSel)}`}
          {mezcla ? " · Elegí facturas de un solo proveedor." : ""}
        </span>
        <button
          disabled={seleccionadas.length === 0 || mezcla}
          onClick={() => { setErrPago(null); setOkPago(null); setModal(true); }}
          className="rounded-lg bg-[#4FAEB2] px-3 py-2 font-semibold text-white hover:bg-[#3F8E91] disabled:opacity-40"
        >Registrar pago</button>
        <button onClick={abrirNc} className="rounded-lg border border-[#4FAEB2] bg-white px-3 py-2 font-semibold text-[#3F8E91] hover:bg-[#4FAEB2]/5">Registrar nota de crédito</button>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[1000px] text-xs">
          <thead className="border-b bg-slate-50 uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2 py-2" />
              <th className="px-2 py-2 text-left">N° Control</th>
              <th className="px-2 py-2 text-left">Fecha</th>
              <th className="px-2 py-2 text-left">Vencimiento</th>
              <th className="px-2 py-2 text-left">Proveedor</th>
              <th className="px-2 py-2 text-left">Comprobante</th>
              <th className="px-2 py-2 text-right">Plazo</th>
              <th className="px-2 py-2 text-right">Cuotas</th>
              <th className="px-2 py-2 text-right">Monto/cuota</th>
              <th className="px-2 py-2 text-right">Total factura</th>
              <th className="px-2 py-2 text-right">Pagado</th>
              <th className="px-2 py-2 text-right">Saldo</th>
              <th className="px-2 py-2 text-center">Estado</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={13} className="px-2 py-8 text-center text-slate-400">Cargando…</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={13} className="px-2 py-8 text-center text-slate-400">Sin deudas a crédito en el período/filtros.</td></tr>
            ) : rows.map((r) => (
              <tr key={r.compra_id} className="border-b last:border-0 hover:bg-slate-50/60">
                <td className="px-2 py-1.5">
                  {Number(r.saldo) > 0 && (
                    <input type="checkbox" aria-label={`Elegir ${r.numero_control}`} checked={sel[r.compra_id] !== undefined} onChange={() => toggle(r)} />
                  )}
                </td>
                <td className="px-2 py-1.5 font-mono">{r.numero_control}</td>
                <td className="px-2 py-1.5">{fechaPy(r.fecha)}</td>
                <td className="px-2 py-1.5">{fechaPy(r.fecha_vencimiento)}</td>
                <td className="px-2 py-1.5">{r.proveedor ?? "—"}</td>
                <td className="px-2 py-1.5">{[r.tipo_comprobante, r.numero_comprobante].filter(Boolean).join(" ") || "—"}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{r.plazo_dias ?? "—"}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{r.cuotas}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{fmt(r.monto_cuota)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{fmt(r.total)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{fmt(r.pagado)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums font-semibold">{fmt(r.saldo)}</td>
                <td className="px-2 py-1.5 text-center">
                  {Number(r.saldo) <= 0 ? (
                    <span className="rounded px-1.5 py-0.5 font-medium bg-slate-100 text-slate-600">Pagada</span>
                  ) : r.vencida ? (
                    <span className="rounded px-1.5 py-0.5 font-medium bg-red-50 text-red-700">Vencida</span>
                  ) : (
                    <span className="rounded px-1.5 py-0.5 font-medium bg-emerald-50 text-emerald-700">
                      {r.dias_para_vencer != null ? `${r.dias_para_vencer} d` : "Por vencer"}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          {totals && rows.length > 0 && (
            <tfoot className="border-t bg-slate-50 font-semibold text-slate-800">
              <tr>
                <td className="px-2 py-2" colSpan={10}>SALDO TOTAL ADEUDADO ({totals.cantidad} doc.)</td>
                <td className="px-2 py-2 text-right tabular-nums">{fmt(totals.total)}</td>
                <td />
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <h2 className="border-b px-3 py-2 text-sm font-semibold text-slate-700">Pagos a proveedores (historial)</h2>
        <table className="w-full min-w-[800px] text-xs">
          <thead className="border-b bg-slate-50 uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2 py-2 text-left">Recibo</th>
              <th className="px-2 py-2 text-left">Fecha</th>
              <th className="px-2 py-2 text-left">Proveedor</th>
              <th className="px-2 py-2 text-left">Medio</th>
              <th className="px-2 py-2 text-left">Facturas</th>
              <th className="px-2 py-2 text-right">Importe</th>
              <th className="px-2 py-2 text-center">Estado</th>
              <th className="px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {pagos.length === 0 ? (
              <tr><td colSpan={8} className="px-2 py-6 text-center text-slate-400">Todavía no hay pagos registrados.</td></tr>
            ) : pagos.map((p) => (
              <tr key={p.id} className={`border-b last:border-0 ${p.estado === "anulado" ? "text-slate-400 line-through" : ""}`}>
                <td className="px-2 py-1.5 font-mono">{p.numero_recibo}</td>
                <td className="px-2 py-1.5">{fechaPy(p.fecha)}</td>
                <td className="px-2 py-1.5">{p.proveedor ?? "—"}</td>
                <td className="px-2 py-1.5">{p.medio_pago}</td>
                <td className="px-2 py-1.5">{p.facturas ?? "—"}</td>
                <td className="px-2 py-1.5 text-right tabular-nums font-semibold">{fmt(p.monto)}</td>
                <td className="px-2 py-1.5 text-center">{p.estado === "anulado" ? "Anulado" : "Activo"}</td>
                <td className="px-2 py-1.5 text-right whitespace-nowrap">
                  {p.comprobante_url && <a href={p.comprobante_url} target="_blank" rel="noreferrer" className="mr-3 text-[#3F8E91] hover:underline">Ver comprobante</a>}
                  {p.estado !== "anulado" && <button onClick={() => anular(p)} className="text-red-600 hover:underline">Anular</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <h2 className="border-b px-3 py-2 text-sm font-semibold text-slate-700">Notas de crédito de proveedores (historial)</h2>
        <table className="w-full min-w-[900px] text-xs">
          <thead className="border-b bg-slate-50 uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2 py-2 text-left">Nota</th>
              <th className="px-2 py-2 text-left">Fecha</th>
              <th className="px-2 py-2 text-left">Proveedor</th>
              <th className="px-2 py-2 text-left">Factura</th>
              <th className="px-2 py-2 text-left">Motivo</th>
              <th className="px-2 py-2 text-right">Importe</th>
              <th className="px-2 py-2 text-right">Saldo anterior</th>
              <th className="px-2 py-2 text-right">Saldo posterior</th>
              <th className="px-2 py-2 text-right">Crédito a favor</th>
              <th className="px-2 py-2 text-center">Estado</th>
              <th className="px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {notas.length === 0 ? (
              <tr><td colSpan={11} className="px-2 py-6 text-center text-slate-400">Todavía no hay notas de crédito registradas.</td></tr>
            ) : notas.map((n) => (
              <tr key={n.id} className={`border-b last:border-0 ${n.estado === "anulado" ? "text-slate-400 line-through" : ""}`}>
                <td className="px-2 py-1.5 font-mono">{n.numero_nota}</td>
                <td className="px-2 py-1.5">{fechaPy(n.fecha)}</td>
                <td className="px-2 py-1.5">{n.proveedor ?? "—"}</td>
                <td className="px-2 py-1.5">{n.factura ?? "—"}</td>
                <td className="px-2 py-1.5">{n.motivo}</td>
                <td className="px-2 py-1.5 text-right tabular-nums font-semibold">{fmt(n.monto)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{n.saldo_anterior != null ? fmt(n.saldo_anterior) : "—"}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{n.saldo_posterior != null ? fmt(n.saldo_posterior) : "—"}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{fmt(n.disponible)}</td>
                <td className="px-2 py-1.5 text-center">{n.estado === "anulado" ? "Anulada" : "Activa"}</td>
                <td className="px-2 py-1.5 text-right whitespace-nowrap">
                  {n.comprobante_url && <a href={n.comprobante_url} target="_blank" rel="noreferrer" className="mr-3 text-[#3F8E91] hover:underline">Ver comprobante</a>}
                  {n.estado !== "anulado" && Number(n.disponible) > 0.5 && <button onClick={() => aplicarNc(n)} className="mr-3 text-[#3F8E91] hover:underline">Aplicar crédito</button>}
                  {n.estado !== "anulado" && <button onClick={() => anularNc(n)} className="text-red-600 hover:underline">Anular</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {ncModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[90vh] w-full max-w-xl space-y-3 overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
            <h2 className="text-lg font-semibold text-slate-900">Registrar nota de crédito de proveedor</h2>
            <p className="text-sm text-slate-500">Descuenta la deuda con el proveedor. No genera una compra ni mueve el stock.</p>
            <div className="grid grid-cols-2 gap-2">
              <label className="col-span-2 text-xs font-semibold text-slate-500">Proveedor de la nota
                <select value={ncProv} onChange={(e) => { setNcProv(e.target.value); setNcFactura(""); }} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
                  <option value="">Elegí un proveedor</option>
                  {proveedores.map((p) => <option key={p.id} value={String(p.id)}>{p.nombre}</option>)}
                </select></label>
              <label className="col-span-2 text-xs font-semibold text-slate-500">Factura asociada
                <select value={ncFactura} onChange={(e) => setNcFactura(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
                  <option value="">Sin factura (queda como crédito a favor)</option>
                  {ncFacturas.map((f) => (
                    <option key={f.compra_id} value={f.compra_id}>
                      {(f.numero_comprobante || f.numero_control)} — saldo ₲ {fmt(Math.max(0, Number(f.saldo)))}
                    </option>
                  ))}
                </select></label>
              <label className="text-xs font-semibold text-slate-500">N° de nota de crédito
                <input value={ncNumero} onChange={(e) => setNcNumero(e.target.value)} placeholder="001-001-0000000" className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" /></label>
              <label className="text-xs font-semibold text-slate-500">Fecha de la nota
                <FechaSelect value={ncFecha} onChange={(e) => setNcFecha(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" /></label>
              <label className="text-xs font-semibold text-slate-500">Motivo
                <input value={ncMotivo} onChange={(e) => setNcMotivo(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" /></label>
              <label className="text-xs font-semibold text-slate-500">Importe de la nota
                <input type="number" min={0} value={ncMonto} onChange={(e) => setNcMonto(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" /></label>
              <label className="col-span-2 text-xs font-semibold text-slate-500">Comprobante (PDF o foto)
                <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setNcArchivo(e.target.files?.[0] ?? null)} className="mt-1 w-full text-xs" /></label>
            </div>
            <label className="block text-xs font-semibold text-slate-500">Observación
              <input value={ncObs} onChange={(e) => setNcObs(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" /></label>
            {ncFacturaSel && ncMontoNum > 0 && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2 text-sm text-slate-700">
                <p>Saldo anterior de la factura: ₲ {fmt(ncSaldoAnt)}</p>
                <p>Saldo posterior: <b>₲ {fmt(ncSaldoAnt - ncAplica)}</b></p>
                {ncMontoNum > ncAplica && <p className="text-amber-700">Quedan ₲ {fmt(ncMontoNum - ncAplica)} como crédito a favor del proveedor.</p>}
              </div>
            )}
            {ncErr && <div className="rounded-lg border border-red-200 bg-red-50 p-2 text-sm text-red-700">{ncErr}</div>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setNcModal(false)} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">Cancelar</button>
              <button onClick={guardarNc} disabled={ncGuardando} className="rounded-lg bg-[#4FAEB2] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
                {ncGuardando ? "Guardando…" : "Confirmar nota de crédito"}
              </button>
            </div>
          </div>
        </div>
      )}

      {modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[90vh] w-full max-w-xl space-y-3 overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
            <h2 className="text-lg font-semibold text-slate-900">Registrar pago a proveedor</h2>
            <p className="text-sm text-slate-500">{seleccionadas[0]?.proveedor ?? ""}</p>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs font-semibold text-slate-500">N° de recibo
                <input value={recibo} onChange={(e) => setRecibo(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" /></label>
              <label className="text-xs font-semibold text-slate-500">Fecha de pago
                <FechaSelect value={fechaPago} onChange={(e) => setFechaPago(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" /></label>
              <label className="text-xs font-semibold text-slate-500">Medio de pago
                <select value={medio} onChange={(e) => setMedio(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
                  {["Efectivo", "Transferencia", "Cheque", "Tarjeta", "Otro"].map((m) => <option key={m} value={m}>{m}</option>)}
                </select></label>
              <label className="text-xs font-semibold text-slate-500">Comprobante (foto o PDF)
                <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setArchivo(e.target.files?.[0] ?? null)} className="mt-1 w-full text-xs" /></label>
            </div>
            <div className="rounded-lg border border-slate-200">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-500"><tr>
                  <th className="px-2 py-1.5 text-left">Factura</th>
                  <th className="px-2 py-1.5 text-right">Saldo</th>
                  <th className="px-2 py-1.5 text-right">Importe a pagar</th>
                </tr></thead>
                <tbody>
                  {seleccionadas.map((r) => (
                    <tr key={r.compra_id} className="border-t">
                      <td className="px-2 py-1">{r.numero_comprobante || r.numero_control}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{fmt(r.saldo)}</td>
                      <td className="px-2 py-1 text-right">
                        <input type="number" min={0} max={Math.round(Number(r.saldo))} aria-label={`Importe ${r.numero_control}`} value={sel[r.compra_id] ?? 0}
                          onChange={(e) => setSel((s) => ({ ...s, [r.compra_id]: Number(e.target.value) }))}
                          className="w-28 rounded border border-slate-200 px-1.5 py-1 text-right tabular-nums" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <label className="block text-xs font-semibold text-slate-500">Observación
              <input value={obs} onChange={(e) => setObs(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" /></label>
            <p className="text-sm font-semibold text-slate-800">Importe total del recibo: ₲ {fmt(totalSel)}</p>
            {errPago && <div className="rounded-lg border border-red-200 bg-red-50 p-2 text-sm text-red-700">{errPago}</div>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setModal(false)} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">Cancelar</button>
              <button onClick={guardarPago} disabled={guardando} className="rounded-lg bg-[#4FAEB2] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
                {guardando ? "Guardando…" : "Confirmar pago"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
