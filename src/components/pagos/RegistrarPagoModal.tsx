"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api/fetch-with-supabase-session";
import { hoyYmdLocal } from "@/lib/fechas/calendario";
import { useBancosActivos } from "@/shared/hooks/useBancosActivos";
import { revisarComprobante } from "@/lib/cobranzas/conciliacion-comprobante-storage";
import { ACCEPT_COMPROBANTE, prepararComprobante } from "@/lib/comprobantes/preparar-imagen";

const inputClass =
  "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 shadow-sm focus:border-[#4FAEB2] focus:outline-none focus:ring-2 focus:ring-[#4FAEB2]/30";
const labelClass = "block text-xs font-medium text-slate-500 mb-1";

/**
 * Ref de la factura desde la que se abre el cobro. `cliente_id` es obligatorio:
 * el modal muestra TODAS las facturas pendientes de ese cliente para permitir
 * cobrar varias con una sola transferencia (cobro múltiple).
 */
export type RegistrarPagoFacturaRef = {
  id: string;
  numero_factura: string;
  saldo: number;
  moneda: "GS" | "USD";
  cliente_id: string;
  cliente_label?: string;
};

type FacturaCliente = {
  id: string;
  numero_factura: string;
  saldo: number;
  estado: string;
  fecha: string | null;
  fecha_vencimiento: string | null;
};

type Fila = { fac: FacturaCliente; checked: boolean; montoStr: string; idem: string };



const uuid = () =>
  globalThis.crypto?.randomUUID?.() ??
  "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));

const soloDigitos = (s: string) => Number(String(s).replace(/[^\d]/g, "")) || 0;
const fmtGs = (n: number) => `Gs. ${Math.round(n).toLocaleString("es-PY")}`;

export function RegistrarPagoModal({
  open,
  factura,
  onClose,
  onExito,
}: {
  open: boolean;
  factura: RegistrarPagoFacturaRef | null;
  onClose: () => void;
  onExito: () => void | Promise<void>;
}) {
  // Forma de pago: transferencia (queda pendiente de aprobación) o efectivo
  // (se aplica al instante, sin banco ni comprobante). Arranca en transferencia
  // para no cambiarle el flujo de siempre a quien ya lo usa.
  const [medio, setMedio] = useState<"transferencia" | "efectivo" | "cheque" | "mixto">("transferencia");
  // Cheque
  const [chBanco, setChBanco] = useState("");
  const [chNumero, setChNumero] = useState("");
  const [chFecha, setChFecha] = useState("");
  // Mixto (efectivo + transferencia + cheque)
  const [mxEfectivo, setMxEfectivo] = useState("");
  const [mxTransf, setMxTransf] = useState("");
  const [mxTransfBanco, setMxTransfBanco] = useState("");
  const [mxTransfNum, setMxTransfNum] = useState("");
  const [mxCheque, setMxCheque] = useState("");
  const [mxChBanco, setMxChBanco] = useState("");
  const [mxChNumero, setMxChNumero] = useState("");
  const [mxChFecha, setMxChFecha] = useState("");
  const [fechaPago, setFechaPago] = useState("");
  const [bancoOrigen, setBancoOrigen] = useState("");
  const [titular, setTitular] = useState("");
  const [numeroOperacion, setNumeroOperacion] = useState("");
  const [file, setFile] = useState<File | null>(null);
  // Qué tiene de malo el archivo elegido, si tiene algo.
  const [fileProblema, setFileProblema] = useState<string | null>(null);
  // El cobro salió, pero algo menor no: se muestra en ámbar, no en verde.
  const [doneEsAviso, setDoneEsAviso] = useState(false);
  const [filas, setFilas] = useState<Fila[]>([]);
  const [cargando, setCargando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const { bancos, cuentasPropias } = useBancosActivos(open && !!factura);

  const cargarFacturas = useCallback(async (clienteId: string) => {
    setCargando(true);
    try {
      const r = await apiFetch(`/api/facturas?cliente_id=${encodeURIComponent(clienteId)}`, { cache: "no-store" });
      const j = (await r.json().catch(() => ({}))) as { data?: FacturaCliente[] };
      const lista = (Array.isArray(j.data) ? j.data : [])
        .filter((f) => Number(f.saldo) > 0 && !["Anulado", "Corregida NC"].includes(String(f.estado)))
        .sort((a, b) => {
          const va = a.fecha_vencimiento ?? a.fecha ?? "";
          const vb = b.fecha_vencimiento ?? b.fecha ?? "";
          return va < vb ? -1 : va > vb ? 1 : 0;
        });
      setFilas(
        lista.map((f) => ({ fac: f, checked: true, montoStr: fmtGs(Number(f.saldo)).replace("Gs. ", ""), idem: uuid() }))
      );
    } catch {
      setFilas([]);
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !factura) return;
    setMedio("transferencia");
    setFechaPago(hoyYmdLocal());
    setBancoOrigen("");
    setTitular("");
    setNumeroOperacion("");
    setChBanco(""); setChNumero(""); setChFecha("");
    setMxEfectivo(""); setMxTransf(""); setMxTransfBanco(""); setMxTransfNum("");
    setMxCheque(""); setMxChBanco(""); setMxChNumero(""); setMxChFecha("");
    setFile(null);
    setFileProblema(null);
    setErrorMsg(null);
    setDoneMsg(null);
    void cargarFacturas(factura.cliente_id);
  }, [open, factura?.cliente_id, cargarFacturas]);

  if (!open || !factura) return null;

  const seleccionadas = filas.filter((r) => r.checked);
  const total = seleccionadas.reduce((s, r) => s + soloDigitos(r.montoStr), 0);
  const todasTildadas = filas.length > 0 && filas.every((r) => r.checked);

  function setFila(id: string, patch: Partial<Fila>) {
    setFilas((prev) => prev.map((r) => (r.fac.id === id ? { ...r, ...patch } : r)));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (seleccionadas.length === 0) return setErrorMsg("Tildá al menos una factura.");
    for (const r of seleccionadas) {
      const m = soloDigitos(r.montoStr);
      if (m <= 0) return setErrorMsg(`Ingresá un monto válido para ${r.fac.numero_factura}.`);
      if (m > Number(r.fac.saldo)) return setErrorMsg(`El monto de ${r.fac.numero_factura} supera su saldo.`);
    }

    // Efectivo / Cheque / Mixto: se aplican al instante y bajan el saldo.
    if (medio === "efectivo" || medio === "cheque" || medio === "mixto") {
      type Parte = { medio: string; monto: number; banco?: string; numero?: string; fecha_cobro?: string };
      let partes: Parte[] = [];
      if (medio === "cheque") {
        if (!chBanco.trim()) return setErrorMsg("Indicá el banco del cheque.");
        if (!chNumero.trim()) return setErrorMsg("Indicá el número del cheque.");
        if (!chFecha) return setErrorMsg("Indicá la fecha del cheque.");
        partes = [{ medio: "cheque", monto: total, banco: chBanco.trim(), numero: chNumero.trim(), fecha_cobro: chFecha }];
      } else if (medio === "mixto") {
        const ef = soloDigitos(mxEfectivo);
        const tr = soloDigitos(mxTransf);
        const ch = soloDigitos(mxCheque);
        if (ef + tr + ch <= 0) return setErrorMsg("Cargá el importe de al menos una forma de pago.");
        if (ef + tr + ch !== total) {
          return setErrorMsg(`Lo repartido (${fmtGs(ef + tr + ch)}) no coincide con el total a cobrar (${fmtGs(total)}).`);
        }
        if (tr > 0 && !mxTransfBanco.trim()) return setErrorMsg("Indicá el banco de la transferencia.");
        if (tr > 0 && !mxTransfNum.trim()) return setErrorMsg("Indicá el número de operación de la transferencia.");
        if (ch > 0 && (!mxChBanco.trim() || !mxChNumero.trim() || !mxChFecha)) {
          return setErrorMsg("Del cheque indicá banco, número y fecha.");
        }
        if (ef > 0) partes.push({ medio: "efectivo", monto: ef });
        if (tr > 0) partes.push({ medio: "transferencia", monto: tr, banco: mxTransfBanco.trim(), numero: mxTransfNum.trim() });
        if (ch > 0) partes.push({ medio: "cheque", monto: ch, banco: mxChBanco.trim(), numero: mxChNumero.trim(), fecha_cobro: mxChFecha });
      }
      setGuardando(true);
      setErrorMsg(null);
      try {
        const items = seleccionadas.map((r) => ({ factura_id: r.fac.id, monto: soloDigitos(r.montoStr) }));
        const r = await apiFetch("/api/cobranzas/efectivo", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fecha: fechaPago, items, partes }),
        });
        const j = (await r.json().catch(() => ({}))) as { success?: boolean; error?: string };
        setGuardando(false);
        if (!r.ok || !j?.success) {
          setErrorMsg(j?.error || "No se pudo registrar el cobro. Verificá los datos y volvé a intentar.");
          return;
        }
        await Promise.resolve(onExito());
        setDoneEsAviso(false);
        setDoneMsg(
          `${seleccionadas.length} ${seleccionadas.length === 1 ? "factura cobrada" : "facturas cobradas"} ${
            medio === "efectivo" ? "en efectivo" : medio === "cheque" ? "con cheque" : "con pago mixto"
          }. El saldo ya quedó actualizado.`
        );
      } catch (err) {
        setGuardando(false);
        setErrorMsg(err instanceof Error ? err.message : "Error de red. Volvé a intentar.");
      }
      return;
    }

    if (!bancoOrigen.trim()) return setErrorMsg("Indicá el banco de origen.");
    if (!titular.trim()) return setErrorMsg("Indicá el titular (quién envía).");
    if (!numeroOperacion.trim()) return setErrorMsg("Indicá el número de comprobante / operación.");
    if (!file) return setErrorMsg("Adjuntá el comprobante de la transferencia.");
    // Mismo criterio que el servidor, para enterarse acá y no después de esperar.
    const problema = revisarComprobante(file);
    if (problema) return setErrorMsg(problema);

    setGuardando(true);
    setErrorMsg(null);
    try {
      const items = seleccionadas.map((r) => ({ factura_id: r.fac.id, monto: soloDigitos(r.montoStr), idempotency_key: r.idem }));
      const fd = new FormData();
      fd.set("cliente_id", factura!.cliente_id);
      fd.set("fecha", fechaPago);
      fd.set("banco_origen", bancoOrigen.trim());
      fd.set("titular", titular.trim());
      fd.set("numero_operacion", numeroOperacion.trim());
      fd.set("items", JSON.stringify(items));
      fd.set("file", file, file.name);

      const r = await apiFetch("/api/cobranzas/conciliacion/multiple", { method: "POST", body: fd });
      const j = (await r.json().catch(() => ({}))) as { success?: boolean; error?: string; data?: { warning?: string } };
      setGuardando(false);
      if (!r.ok || !j?.success) {
        setErrorMsg(j?.error || "No se pudo registrar el cobro. Verificá los datos y volvé a intentar.");
        return;
      }
      await Promise.resolve(onExito());
      setDoneEsAviso(Boolean(j.data?.warning));
      setDoneMsg(
        j.data?.warning ||
          `${seleccionadas.length} ${seleccionadas.length === 1 ? "factura enviada" : "facturas enviadas"} a aprobación en Conciliación bancaria. El saldo se actualiza cuando un administrador lo apruebe.`
      );
    } catch (err) {
      setGuardando(false);
      setErrorMsg(err instanceof Error ? err.message : "Error de red. Volvé a intentar.");
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose} role="presentation">
      <div
        // En un celular el formulario es más alto que la pantalla: sin esto
        // los botones quedan fuera y no hay forma de llegar.
        className="max-h-[85dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-xl bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <h3 className="mb-1 text-lg font-bold text-gray-800">Registrar cobro</h3>
        <p className="mb-3 text-xs text-slate-500">
          {factura.cliente_label ? <>Cliente: <b>{factura.cliente_label}</b> · </> : null}
          {medio === "efectivo" ? (
            <>Cobro en efectivo. Se aplica <b>al instante</b> y baja el saldo.</>
          ) : medio === "cheque" ? (
            <>Cobro con cheque. Se aplica <b>al instante</b> y baja el saldo.</>
          ) : medio === "mixto" ? (
            <>Pago mixto (efectivo, transferencia y cheque). Se aplica <b>al instante</b> y baja el saldo.</>
          ) : (
            <>Cobro por transferencia. Queda <b>pendiente de aprobación</b> en Conciliación bancaria.</>
          )}
        </p>

        {!doneMsg ? (
          <div className="mb-4 inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5" role="tablist" aria-label="Forma de pago">
            {(["transferencia", "efectivo", "cheque", "mixto"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={medio === m}
                onClick={() => {
                  setMedio(m);
                  setErrorMsg(null);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  medio === m ? "bg-white text-[#3F8E91] shadow-sm" : "text-slate-500 hover:text-slate-700"
                }`}
              >
                {m === "transferencia" ? "Transferencia" : m === "efectivo" ? "Efectivo" : m === "cheque" ? "Cheque" : "Mixto"}
              </button>
            ))}
          </div>
        ) : null}

        {doneMsg ? (
          <div className="space-y-4">
            <div
              className={`rounded-lg border px-3 py-3 text-sm ${
                doneEsAviso
                  ? "border-amber-200 bg-amber-50 text-amber-800"
                  : "border-emerald-200 bg-emerald-50 text-emerald-800"
              }`}
            >
              {doneEsAviso ? "⚠️" : "✅"} {doneMsg}
            </div>
            <button type="button" onClick={onClose} className="rounded-lg bg-[#3F8E91] px-4 py-2 text-sm font-medium text-white hover:bg-[#357a7d]">
              Listo
            </button>
          </div>
        ) : (
          <>
            {errorMsg && (
              <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{errorMsg}</div>
            )}
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <span className={labelClass}>Facturas pendientes</span>
                  {filas.length > 0 && (
                    <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[#3F8E91]">
                      <input
                        type="checkbox"
                        checked={todasTildadas}
                        onChange={(e) => setFilas((prev) => prev.map((r) => ({ ...r, checked: e.target.checked })))}
                      />
                      Seleccionar todas
                    </label>
                  )}
                </div>
                <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200">
                  {cargando ? (
                    <p className="px-3 py-4 text-center text-sm text-slate-400">Cargando facturas…</p>
                  ) : filas.length === 0 ? (
                    <p className="px-3 py-4 text-center text-sm text-slate-500">Este cliente no tiene facturas pendientes.</p>
                  ) : (
                    filas.map((r) => (
                      <div key={r.fac.id} className="flex items-center gap-2.5 border-b border-slate-100 px-3 py-2 last:border-0">
                        <input type="checkbox" checked={r.checked} onChange={(e) => setFila(r.fac.id, { checked: e.target.checked })} />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm text-slate-800">
                            {r.fac.numero_factura}
                            {r.fac.fecha_vencimiento ? (
                              <span className="text-slate-400"> · vence {String(r.fac.fecha_vencimiento).slice(0, 10)}</span>
                            ) : null}
                          </div>
                          <div className="text-[11px] text-slate-500">Saldo {fmtGs(Number(r.fac.saldo))}</div>
                        </div>
                        <input
                          value={r.montoStr}
                          onChange={(e) => setFila(r.fac.id, { montoStr: e.target.value })}
                          disabled={!r.checked}
                          inputMode="numeric"
                          className={`w-28 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-right text-sm text-slate-800 focus:border-[#4FAEB2] focus:outline-none focus:ring-2 focus:ring-[#4FAEB2]/30 disabled:opacity-40`}
                        />
                      </div>
                    ))
                  )}
                </div>
                <div className="mt-2 flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
                  <span className="text-sm text-slate-500">Total a cobrar</span>
                  <span className="text-base font-semibold text-slate-800">{fmtGs(total)}</span>
                </div>
              </div>

              {medio === "transferencia" ? (
                cuentasPropias.length > 0 ? (
                  <div className="rounded-lg border border-[#4FAEB2]/40 bg-[#4FAEB2]/5 px-3 py-2.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-[#3F8E91]">
                      Transferir a {cuentasPropias.length === 1 ? "esta cuenta" : "una de estas cuentas"}
                    </p>
                    <ul className="mt-1.5 space-y-1.5">
                      {cuentasPropias.map((c) => (
                        <li key={c.id} className="text-sm text-slate-700">
                          <span className="font-semibold">{c.nombre}</span>
                          {c.numero_cuenta ? <> · Cta. <span className="font-mono">{c.numero_cuenta}</span></> : null}
                          {c.titular_cuenta ? <div className="text-xs text-slate-500">{c.titular_cuenta}</div> : null}
                          {c.documento_titular ? <div className="text-xs text-slate-500">RUC/CI: {c.documento_titular}</div> : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    No hay ninguna cuenta de la empresa cargada, así que no se puede indicar a dónde transferir.
                    Cargala en <a href="/configuracion/bancos" className="underline">Configuración → Bancos</a>,
                    marcando «Es una cuenta de la empresa».
                  </p>
                )
              ) : null}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass} htmlFor="rp-fecha">
                    {medio === "transferencia" ? "Fecha de la transferencia" : "Fecha del cobro"}
                  </label>
                  <input id="rp-fecha" type="date" value={fechaPago} onChange={(e) => setFechaPago(e.target.value)} className={inputClass} required />
                </div>
                {medio === "transferencia" ? (
                  <>
                    <div>
                      <label className={labelClass} htmlFor="rp-banco">Banco de origen</label>
                      <select id="rp-banco" value={bancoOrigen} onChange={(e) => setBancoOrigen(e.target.value)} className={inputClass} required>
                        <option value="">— Seleccioná el banco —</option>
                        {bancos.map((b) => (
                          <option key={b.id} value={b.nombre}>{b.nombre}</option>
                        ))}
                      </select>
                      {bancos.length === 0 && (
                        <p className="mt-1 text-[11px] text-amber-700">
                          No hay bancos cargados. Cargalos en{" "}
                          <a href="/configuracion/bancos" className="underline">Configuración → Bancos</a>.
                        </p>
                      )}
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="rp-titular">Titular (quién envía)</label>
                      <input
                        id="rp-titular"
                        type="text"
                        value={titular}
                        onChange={(e) => setTitular(e.target.value.toUpperCase())}
                        className={`${inputClass} uppercase placeholder:normal-case`}
                        placeholder="Titular de la cuenta que envía"
                        required
                      />
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="rp-nro">N° de comprobante / operación</label>
                      <input id="rp-nro" type="text" value={numeroOperacion} onChange={(e) => setNumeroOperacion(e.target.value)} className={inputClass} placeholder="Nº de operación" required />
                    </div>
                  </>
                ) : null}
              </div>

              {medio === "cheque" ? (
                <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50/50 p-3">
                  <div>
                    <label className={labelClass} htmlFor="rp-ch-banco">Banco del cheque</label>
                    <input id="rp-ch-banco" type="text" value={chBanco} onChange={(e) => setChBanco(e.target.value.toUpperCase())} className={`${inputClass} uppercase`} placeholder="Ej. CONTINENTAL" />
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="rp-ch-num">N° de cheque</label>
                    <input id="rp-ch-num" type="text" value={chNumero} onChange={(e) => setChNumero(e.target.value)} className={inputClass} placeholder="N° de cheque" />
                  </div>
                  <div className="col-span-2">
                    <label className={labelClass} htmlFor="rp-ch-fecha">Fecha del cheque</label>
                    <input id="rp-ch-fecha" type="date" value={chFecha} onChange={(e) => setChFecha(e.target.value)} className={inputClass} />
                  </div>
                </div>
              ) : null}

              {medio === "mixto" ? (
                <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/50 p-3">
                  {(() => {
                    const rep = soloDigitos(mxEfectivo) + soloDigitos(mxTransf) + soloDigitos(mxCheque);
                    return (
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                        Repartí el cobro — repartido {fmtGs(rep)} de {fmtGs(total)}
                      </p>
                    );
                  })()}
                  <div>
                    <label className={labelClass} htmlFor="rp-mx-ef">Efectivo (Gs.)</label>
                    <input id="rp-mx-ef" inputMode="numeric" value={mxEfectivo} onChange={(e) => setMxEfectivo(e.target.value)} className={inputClass} placeholder="0" />
                  </div>
                  <div className="space-y-2">
                    <label className={labelClass} htmlFor="rp-mx-tr">Transferencia (Gs.)</label>
                    <input id="rp-mx-tr" inputMode="numeric" value={mxTransf} onChange={(e) => setMxTransf(e.target.value)} className={inputClass} placeholder="0" />
                    {soloDigitos(mxTransf) > 0 ? (
                      <div className="grid grid-cols-2 gap-2">
                        <input type="text" value={mxTransfBanco} onChange={(e) => setMxTransfBanco(e.target.value.toUpperCase())} className={`${inputClass} uppercase`} placeholder="Banco de origen" />
                        <input type="text" value={mxTransfNum} onChange={(e) => setMxTransfNum(e.target.value)} className={inputClass} placeholder="N° de operación" />
                      </div>
                    ) : null}
                  </div>
                  <div className="space-y-2">
                    <label className={labelClass} htmlFor="rp-mx-ch">Cheque (Gs.)</label>
                    <input id="rp-mx-ch" inputMode="numeric" value={mxCheque} onChange={(e) => setMxCheque(e.target.value)} className={inputClass} placeholder="0" />
                    {soloDigitos(mxCheque) > 0 ? (
                      <div className="grid grid-cols-3 gap-2">
                        <input type="text" value={mxChBanco} onChange={(e) => setMxChBanco(e.target.value.toUpperCase())} className={`${inputClass} uppercase`} placeholder="Banco del cheque" />
                        <input type="text" value={mxChNumero} onChange={(e) => setMxChNumero(e.target.value)} className={inputClass} placeholder="N° de cheque" />
                        <input type="date" value={mxChFecha} onChange={(e) => setMxChFecha(e.target.value)} className={inputClass} />
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {medio === "transferencia" ? (
                <div>
                  <label className={labelClass} htmlFor="rp-file">Comprobante <span className="text-slate-400">(obligatorio — JPG, PNG, WebP o PDF)</span></label>
                  <input
                    id="rp-file"
                    type="file"
                    accept={ACCEPT_COMPROBANTE}
                    onChange={async (e) => {
                      const crudo = e.target.files?.[0] ?? null;
                      // El iPhone entrega HEIC y fotos de varios MB: se normaliza
                      // a JPEG y se achica antes de revisar nada.
                      const f = crudo ? await prepararComprobante(crudo) : null;
                      setFile(f);
                      setFileProblema(f ? revisarComprobante(f) : null);
                    }}
                    className="w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-sm file:font-medium file:text-slate-700 hover:file:bg-slate-200"
                  />
                  {fileProblema ? (
                    <p className="mt-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
                      {fileProblema}
                    </p>
                  ) : file ? (
                    <p className="mt-1.5 text-xs text-emerald-700">
                      ✓ {file.name} · {(file.size / 1024).toFixed(0)} KB
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="flex gap-3 pt-1">
                <button type="submit" disabled={guardando || cargando} className="rounded-lg bg-[#3F8E91] px-4 py-2 text-sm font-medium text-white hover:bg-[#357a7d] disabled:opacity-50">
                  {guardando ? (medio !== "transferencia" ? "Registrando…" : "Enviando…") : medio !== "transferencia" ? "Registrar cobro" : "Enviar a aprobación"}
                </button>
                <button type="button" onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2 text-sm hover:bg-slate-50">
                  Cancelar
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
