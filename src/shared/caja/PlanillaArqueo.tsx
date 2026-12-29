"use client";

import TablaDescuentos from "@/shared/ventas/TablaDescuentos";
import { useEffect, useRef, useState } from "react";
import { DesgloseDeVentas, VentasPorProducto } from "@/shared/caja/ArqueoProductos";
import TicketArqueo, { ANCHO_TICKET_MM } from "@/shared/caja/TicketArqueo";
import useSWR from "swr";
import { CheckCircle2, Plus, Printer, RotateCcw, Send, Trash2, X } from "lucide-react";
import { createPortal } from "react-dom";
import { fetchWithSupabaseSession } from "@/lib/api/fetch-with-supabase-session";
import MontoInput from "@/components/ui/MontoInput";
import ConteoEfectivoTabla from "@/shared/caja/ConteoEfectivo";
import { useEmisor } from "@/shared/hooks/useEmisor";
import { totalConteo } from "@/lib/cajas/conteo";
import {
  totalesPlanilla,
  resumenEfectivo,
  esEntregaEfectivo,
  type DatosPlanilla,
  type PlanillaArqueo as Sistema,
  type PlanillaGuardada,
  type RenglonPlanilla,
} from "@/lib/cajas/planilla";

type Respuesta = {
  disponible: boolean;
  es_admin: boolean;
  sistema: Sistema;
  guardada: PlanillaGuardada | null;
  datos: DatosPlanilla;
};

const gs = (v: number) => `Gs. ${Math.round(v).toLocaleString("es-PY")}`;
function fecha(iso: string): string {
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("es-PY", { timeZone: "America/Asuncion", day: "2-digit", month: "2-digit", year: "numeric" });
}
const ESTADO: Record<string, { texto: string; clase: string }> = {
  borrador: { texto: "Sin enviar", clase: "bg-slate-100 text-slate-600" },
  enviada: { texto: "Enviada al administrador", clase: "bg-sky-50 text-sky-700" },
  revisada: { texto: "Revisada", clase: "bg-emerald-50 text-emerald-700" },
};
const INPUT =
  "h-8 min-w-0 rounded-md border border-slate-200 bg-white px-2 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2] disabled:bg-slate-50";

/**
 * Planilla de arqueo de caja, como la hoja de papel de los camioneros pero
 * en el sistema: viene completada con lo que el sistema ya sabe (contado,
 * crédito, cobranzas, transferencias, gastos) y el camionero la corrige,
 * cuenta los billetes y la envía. El administrador la ve en Cobranzas →
 * Planillas de arqueo.
 */
export default function PlanillaArqueo({
  cajaId,
  onCerrar,
  onGuardada,
  inline = false,
}: {
  cajaId: string;
  /** Sin `onCerrar` no hay botón de cerrar (la planilla está en la página). */
  onCerrar?: () => void;
  onGuardada?: () => void;
  /** En la página de Arqueo, sin ventana encima. */
  inline?: boolean;
}) {
  const url = `/api/cajas/${cajaId}/planilla`;
  const { data, error, mutate } = useSWR<Respuesta>(
    url,
    async () => {
      const res = await fetchWithSupabaseSession(url, { cache: "no-store" });
      const j = (await res.json().catch(() => ({}))) as { data?: Respuesta; error?: string };
      if (!res.ok || !j.data) throw new Error(j.error ?? "No se pudo abrir la planilla.");
      return j.data;
    },
    // En vivo: cada venta o cobranza nueva aparece sola, sin recargar.
    { refreshInterval: 60_000, revalidateOnFocus: true, keepPreviousData: true }
  );

  useEffect(() => {
    if (inline) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [inline]);

  const contenido = error ? (
    <div className="rounded-2xl border border-slate-200 bg-white p-6">
      <p className="text-sm text-red-700">{(error as Error).message}</p>
      {onCerrar ? (
        <button type="button" onClick={onCerrar} className="mt-4 rounded-lg border px-4 py-2 text-sm">
          Cerrar
        </button>
      ) : null}
    </div>
  ) : !data ? (
    <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">Abriendo la planilla…</p>
  ) : (
    <Formulario
      // Sin guardar todavía, sigue a lo que el sistema va sumando (ventas,
      // cobranzas, gastos); ya guardada, manda lo que se cargó.
      // No se rearma en cada actualización: perdería el conteo a medio cargar.
      // El formulario se pone al día solo (ver `Formulario`).
      key={`${data.guardada?.id ?? "nueva"}-${data.guardada?.estado ?? "borrador"}`}
      r={data}
      url={url}
      onCerrar={onCerrar}
      onGuardada={() => {
        void mutate();
        onGuardada?.();
      }}
    />
  );

  if (inline) return contenido;
  if (typeof document === "undefined") return null;
  return createPortal(
    <div role="dialog" aria-modal="true" className="modal-comprobante fixed inset-0 z-50 overflow-y-auto bg-slate-900/50 p-3 sm:p-6">
      <div className="mx-auto w-full max-w-6xl">{contenido}</div>
    </div>,
    document.body
  );
}

function Formulario({
  r,
  url,
  onCerrar,
  onGuardada,
}: {
  r: Respuesta;
  url: string;
  onCerrar?: () => void;
  onGuardada: () => void;
}) {
  const { emisor } = useEmisor();
  const [d, setD] = useState<DatosPlanilla>(r.datos);
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  const estado = r.guardada?.estado ?? "borrador";
  // Si tocó a mano algo que viene del sistema, se deja de actualizar solo
  // hasta que guarde: si no, la próxima actualización le borraría el cambio.
  const [tocado, setTocado] = useState(r.datos.manual === true);
  const enVivo = estado === "borrador" && !tocado;

  // Sin enviar, la planilla sigue a las ventas: cada lectura nueva trae lo del
  // sistema. El conteo de billetes y las observaciones son de quien la llena.
  useEffect(() => {
    if (estado !== "borrador" || tocado) return;
    const sis = r.sistema;
    setD((x) => ({
      ...x,
      contado: sis.contado,
      cheques: sis.cheques,
      credito: sis.credito,
      cobranzas: sis.cobranzas,
      otros_ingresos: sis.otros_ingresos,
      gastos: sis.gastos,
      transferencias: sis.transferencias,
    }));
  }, [r.sistema, estado, tocado]);
  const soloLectura = estado === "revisada" && !r.es_admin;
  const s = r.sistema;

  // Puede faltar si el navegador trae una respuesta vieja en cache (SWR
  // persistido): sin esto, `.length` rompe la pantalla hasta que revalida.
  const porProducto = s.por_producto ?? [];
  const efectivo = totalConteo(d.conteo);
  const t = totalesPlanilla(d, efectivo);
  // Los cortes (entregas de efectivo) van aparte de los gastos reales.
  const entregas = d.gastos.filter((r) => esEntregaEfectivo(r));
  const gastosReales = d.gastos.filter((r) => !esEntregaEfectivo(r));

  // Impresión en ticket térmico: se arma el ticket de 80 mm, se mide su alto
  // (así el papel no se parte en páginas) y recién ahí se imprime.
  const [ticket, setTicket] = useState(false);
  const [largoMm, setLargoMm] = useState(200);
  const refTicket = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ticket) return;
    const fin = () => setTicket(false);
    window.addEventListener("afterprint", fin);
    const alto = refTicket.current?.getBoundingClientRect().height ?? 0;
    if (alto > 0) setLargoMm(Math.max(60, Math.ceil(alto / (96 / 25.4)) + 6));
    const id = window.setTimeout(() => window.print(), 250);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("afterprint", fin);
    };
  }, [ticket]);
  const noImprimir = ticket ? "print:hidden" : "";
  const cambiar = (patch: Partial<DatosPlanilla>) => {
    if (Object.keys(patch).some((k) => !["conteo", "observaciones", "apertura"].includes(k))) setTocado(true);
    setD((x) => ({ ...x, ...patch }));
  };

  async function guardar(enviar: boolean) {
    if (
      enviar &&
      !window.confirm(
        s.caja.estado === "abierta"
          ? "¿Enviar la planilla al administrador y CERRAR LA CAJA? Las ventas que se hagan después van a una caja nueva."
          : "¿Enviar la planilla al administrador?"
      )
    )
      return;
    setGuardando(true);
    setAviso(null);
    try {
      const res = await fetchWithSupabaseSession(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ datos: { ...d, manual: tocado }, enviar }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(j.error ?? "No se pudo guardar la planilla.");
      setAviso({ ok: true, texto: enviar ? "Planilla enviada al administrador." : "Planilla guardada." });
      onGuardada();
    } catch (e) {
      setAviso({ ok: false, texto: e instanceof Error ? e.message : "No se pudo guardar la planilla." });
    } finally {
      setGuardando(false);
    }
  }

  async function revisar(revisada: boolean) {
    if (!r.guardada) return;
    setGuardando(true);
    const res = await fetchWithSupabaseSession(`/api/planillas-arqueo/${r.guardada.id}/revisar`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revisada }),
    });
    setGuardando(false);
    if (!res.ok) setAviso({ ok: false, texto: "No se pudo marcar la planilla." });
    else onGuardada();
  }

  function traerDelSistema() {
    if (!window.confirm("¿Volver a traer las ventas, cobranzas y movimientos del sistema? Lo que cambiaste a mano en esas listas se pierde (el conteo de billetes se queda).")) return;
    setTocado(false);
    setD((x) => ({
      ...x,
      apertura: s.caja.monto_apertura + s.caja.sencillo,
      contado: s.contado,
      cheques: s.cheques,
      credito: s.credito,
      cobranzas: s.cobranzas,
      otros_ingresos: s.otros_ingresos,
      gastos: s.gastos,
      transferencias: s.transferencias,
    }));
  }

  return (
    <div className={`factura-imprimible ${ticket ? "ticket-activo" : ""} rounded-2xl border border-slate-200 bg-white shadow-sm print:rounded-none print:border-0 print:shadow-none`}>
      {/* Encabezado */}
      {ticket ? (
        <>
          {/* Con varias cajas en la página, solo esta va al papel. */}
          <style>{`@media print { @page { size: ${ANCHO_TICKET_MM}mm ${largoMm}mm; margin: 0; } body { margin: 0 !important; } .factura-imprimible:not(.ticket-activo) { display: none !important; } }`}</style>
          <div className="pointer-events-none fixed left-[-9999px] top-0 print:static print:left-0">
            <TicketArqueo
              ref={refTicket}
              s={s}
              t={{ debe: t.debe, rinde: t.rinde, diferencia: t.diferencia, efectivo }}
              titulo={emisor?.razon_social ?? emisor?.nombre_fantasia ?? "Distribuidora JM"}
              fecha={fecha(s.caja.fecha_apertura)}
            />
          </div>
        </>
      ) : null}
      <div className={`flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 ${noImprimir}`}>
        <div>
          <h2 className="text-lg font-bold tracking-tight text-slate-900">Arqueo de caja</h2>
          <p className="mt-0.5 text-sm text-slate-500">
            {fecha(s.caja.fecha_apertura)}
            {s.responsable ? ` · ${s.responsable}` : ""}
            {s.camion ? ` · Camión ${s.camion}` : ""}
          </p>
          <span className={`mt-1.5 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${ESTADO[estado].clase}`}>
            {ESTADO[estado].texto}
            {estado === "revisada" && r.guardada?.revisada_por ? ` por ${r.guardada.revisada_por}` : ""}
          </span>
          {estado === "borrador" ? (
            <span className="no-imprimir ml-2 mt-1.5 inline-flex items-center gap-1 text-xs text-slate-500">
              <span className={`h-2 w-2 rounded-full ${enVivo ? "animate-pulse bg-emerald-500" : "bg-amber-400"}`} />
              {enVivo ? "En vivo: se actualiza con cada venta" : "Corregida a mano: no se actualiza sola («Traer del sistema» la vuelve a poner en vivo)"}
            </span>
          ) : null}
        </div>
        <div className="no-imprimir flex flex-wrap gap-2">
          {!soloLectura ? (
            <button type="button" onClick={traerDelSistema}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">
              <RotateCcw className="h-3.5 w-3.5" /> Traer del sistema
            </button>
          ) : null}
          <button type="button" onClick={() => setTicket(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">
            <Printer className="h-3.5 w-3.5" /> Imprimir ticket
          </button>
          <button type="button" onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">
            <Printer className="h-3.5 w-3.5" /> Imprimir hoja
          </button>
          {onCerrar ? (
            <button type="button" onClick={onCerrar} aria-label="Cerrar"
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-100">
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </div>

      {!r.disponible ? (
        <p className="mx-5 mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          Falta correr el SQL 58 (planillas de arqueo): se puede completar, pero todavía no se puede guardar.
        </p>
      ) : null}

      <div className={`space-y-5 p-5 ${noImprimir}`}>
        <CierreEfectivo
          ef={resumenEfectivo(d, s, efectivo)}
          titulo={s.camion ? `Camión ${s.camion}` : s.responsable ?? `Caja ${s.caja.numero_caja}`}
        />

        {/* Totales de arriba */}
        <div className="grid gap-3 sm:grid-cols-3">
          <CampoMonto etiqueta="Total s/ factura contado" valor={d.contado} onCambio={(v) => cambiar({ contado: v })} disabled={soloLectura}
            ayuda={`Según el sistema: ${gs(s.contado)}`} />
          <CampoMonto etiqueta="Apertura / sencillo" valor={d.apertura} onCambio={(v) => cambiar({ apertura: v })} disabled={soloLectura}
            ayuda="Con lo que arrancó la caja" />
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Total de ventas</p>
            <p className="text-xl font-bold tabular-nums text-slate-900">{gs(t.ventas)}</p>
            <p className="text-[11px] text-slate-500">Contado {gs(d.contado)} + crédito {gs(t.credito)}</p>
          </div>
        </div>

        {/* Desglose de ventas (condición de venta aparte del medio de cobro) y
            vendido por producto con lo cargado y devuelto del camión. Es
            informativo; lo que rinde sale de la cuenta. */}
        {s.desglose ? <DesgloseDeVentas d={s.desglose} /> : null}
        <VentasPorProducto filas={porProducto} />

        {/* Descuentos: resaltados para que el encargado los controle. */}
        <TablaDescuentos filas={s.descuentos ?? []} />

        <div className="grid gap-5 lg:grid-cols-2">
          {/* Composición de caja */}
          <div>
            <p className="mb-2 text-sm font-semibold text-slate-800">Composición de caja</p>
            <ConteoEfectivoTabla conteo={d.conteo} onChange={(c) => cambiar({ conteo: c })} soloLectura={soloLectura} />
            <div className="mt-2">
              <CampoMonto etiqueta="Cheques" valor={d.cheques} onCambio={(v) => cambiar({ cheques: v })} disabled={soloLectura} />
            </div>
          </div>

          <div className="space-y-4">
            {/* La cuenta */}
            <div className="rounded-xl border-2 border-slate-200 p-4">
              <p className="mb-2 text-sm font-semibold text-slate-800">Cuenta de la caja</p>
              {/* Arriba: todo lo que entró, por cualquier medio. Abajo: dónde
                  está esa plata. Las transferencias y los cheques están en los
                  dos lados a propósito: entraron, pero no están en billetes. */}
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Lo que entró a la caja</p>
              <Linea texto="Apertura / sencillo" ayuda="con lo que arrancó la caja" valor={d.apertura} />
              <Linea texto="Ventas de contado" ayuda="efectivo, transferencia, tarjeta y cheque" valor={d.contado} />
              <Linea texto="Cobranza de créditos" ayuda="deudas cobradas, por cualquier medio" valor={t.cobranzas} />
              <Linea texto="Otros ingresos (repartos, etc.)" ayuda="ingresos cargados a mano en la caja" valor={t.otros_ingresos} />
              <Linea texto="Debe rendir" ayuda="todo lo de arriba (no solo efectivo)" valor={t.debe} fuerte />
              <div className="my-2 border-t border-slate-100" />
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Dónde está esa plata</p>
              <Linea texto="Efectivo contado" ayuda="billetes y monedas del cajón" valor={efectivo} />
              {efectivo === 0 ? (
                <p className="my-1 rounded-md bg-amber-50 px-2 py-1.5 text-xs font-medium text-amber-800">
                  Falta contar los billetes: cargalos en «Composición de caja». Hasta entonces la diferencia no es real.
                </p>
              ) : null}
              {d.cheques ? <Linea texto="Cheques" ayuda="recibidos, no son efectivo" valor={d.cheques} /> : null}
              <Linea texto="Gastos, vales y otros" ayuda="lo que se pagó o retiró de la caja" valor={t.gastos} />
              <Linea texto="Transferencias" ayuda="entraron al banco, no al cajón" valor={t.transferencias} />
              <Linea texto="Rinde" ayuda="todo lo de esta parte" valor={t.rinde} fuerte />
              <div
                className={`mt-2 flex items-center justify-between rounded-lg px-3 py-2 text-sm font-bold ${
                  Math.round(t.diferencia) === 0
                    ? "bg-emerald-50 text-emerald-700"
                    : t.diferencia < 0
                      ? "bg-red-50 text-red-700"
                      : "bg-amber-50 text-amber-700"
                }`}
              >
                <span>{Math.round(t.diferencia) === 0 ? "Cuadra" : t.diferencia < 0 ? "Falta" : "Sobra"}</span>
                <span className="tabular-nums">{gs(Math.abs(t.diferencia))}</span>
              </div>
              <p className="mt-1 text-[11px] text-slate-500">Debe rendir − Rinde. Si falta, hay menos plata de la que entró.</p>
            </div>

            {/* Datos para transferencias */}
            <div className="rounded-xl border border-slate-200 p-4 text-sm">
              <p className="font-semibold text-slate-800">Datos para transferencias</p>
              {emisor?.razon_social ? <p className="text-xs text-slate-500">{emisor.razon_social}</p> : null}
              {s.cuentas.length === 0 ? (
                <p className="mt-1 text-xs text-slate-400">Se cargan en Bancos (cuenta propia).</p>
              ) : (
                <ul className="mt-1.5 space-y-1 text-xs text-slate-700">
                  {s.cuentas.map((k, i) => (
                    <li key={i}>
                      <b>{k.banco}</b>
                      {k.alias ? ` · Alias: ${k.alias}` : ""}
                      {k.cuenta ? ` · Cta. ${k.cuenta}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
          <ListaEditable titulo="Detalle de factura crédito" filas={d.credito} conFactura disabled={soloLectura}
            onCambio={(f) => cambiar({ credito: f })} placeholder="Cliente" />
          <ListaEditable titulo="Cobranza crédito" filas={d.cobranzas} conFactura disabled={soloLectura}
            onCambio={(f) => cambiar({ cobranzas: f })} placeholder="Cliente" />
        </div>
        <ListaEditable titulo="Otros ingresos (repartos, etc.)" filas={d.otros_ingresos ?? []} disabled={soloLectura}
          onCambio={(f) => cambiar({ otros_ingresos: f })} placeholder="Concepto" />
        <div className="grid gap-5 lg:grid-cols-2">
          <ListaEditable titulo="Cortes (entregas de efectivo)" filas={entregas} disabled={soloLectura}
            rotulo="Corte" nuevo={{ tipo: "retiro" }}
            onCambio={(f) => cambiar({ gastos: [...f, ...gastosReales] })} placeholder="Concepto (corte, retiro, salón efectivo…)" />
          <ListaEditable titulo="Transferencias" filas={d.transferencias} disabled={soloLectura}
            onCambio={(f) => cambiar({ transferencias: f })} placeholder="Cliente" />
        </div>
        <ListaEditable titulo="Movimientos de egresos (gastos, vales y otros)" filas={gastosReales} disabled={soloLectura}
          onCambio={(f) => cambiar({ gastos: [...entregas, ...f] })} placeholder="Concepto (combustible, almuerzo, extra, retención…)" />

        <label className="block">
          <span className="mb-1 block text-sm font-semibold text-slate-800">Observaciones</span>
          <textarea
            value={d.observaciones}
            onChange={(e) => cambiar({ observaciones: e.target.value })}
            disabled={soloLectura}
            rows={2}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2] disabled:bg-slate-50"
          />
        </label>
      </div>

      <div className="no-imprimir flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 px-5 py-4">
        {aviso ? (
          <p className={`mr-auto text-sm ${aviso.ok ? "text-emerald-700" : "text-red-700"}`}>{aviso.texto}</p>
        ) : null}
        {onCerrar ? (
          <button type="button" onClick={onCerrar} className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100">
            Cerrar
          </button>
        ) : null}
        {soloLectura || !r.disponible ? null : (
          <>
            <button type="button" onClick={() => void guardar(false)} disabled={guardando}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              {guardando ? "Guardando…" : r.es_admin && estado !== "borrador" ? "Guardar cambios" : "Guardar sin enviar"}
            </button>
            {estado === "revisada" ? null : (
              <button type="button" onClick={() => void guardar(true)} disabled={guardando}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#4FAEB2] px-4 py-2 text-sm font-semibold text-white hover:bg-[#3F8E91] disabled:opacity-50">
                <Send className="h-4 w-4" />
                {estado === "enviada"
                  ? "Volver a enviar"
                  : s.caja.estado === "abierta"
                    ? "Enviar y cerrar caja"
                    : "Enviar al administrador"}
              </button>
            )}
          </>
        )}
        {r.es_admin && r.guardada ? (
          estado === "revisada" ? (
            <button type="button" onClick={() => void revisar(false)} disabled={guardando}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Reabrir
            </button>
          ) : (
            <button type="button" onClick={() => void revisar(true)} disabled={guardando}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">
              <CheckCircle2 className="h-4 w-4" /> Marcar revisada
            </button>
          )
        ) : null}
      </div>
    </div>
  );
}

function Fila({ t, v, nivel = 0, fuerte = false }: { t: string; v: number; nivel?: number; fuerte?: boolean }) {
  return (
    <div
      className={`flex items-center justify-between gap-3 py-0.5 text-sm ${fuerte ? "border-t border-slate-200 pt-1 font-bold text-slate-900" : "text-slate-600"}`}
      style={{ paddingLeft: nivel * 16 }}
    >
      <span>{t}</span>
      <span className="tabular-nums">{gs(v)}</span>
    </div>
  );
}

function CierreEfectivo({ ef, titulo }: { ef: ReturnType<typeof resumenEfectivo>; titulo: string }) {
  const dif = Math.round(ef.diferencia);
  return (
    <div className="rounded-xl border-2 border-slate-300 p-4" style={{ breakInside: "avoid" }}>
      <p className="mb-2 text-base font-bold text-slate-900">Cierre de efectivo · {titulo}</p>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <Fila t="1. Saldo inicial de efectivo" v={ef.apertura} fuerte />
          <p className="mt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">2. Ingresos en efectivo</p>
          <Fila t="Ventas al contado" v={ef.contado} nivel={1} />
          <Fila t="Cobranzas de créditos" v={ef.cobranzas} nivel={1} />
          <Fila t="Otros ingresos" v={ef.otrosIngresos} nivel={1} />
          <Fila t="Total ingresos" v={ef.ingresos} fuerte />
          <p className="mt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">3. Egresos en efectivo</p>
          <Fila t="Gastos" v={ef.gastos} nivel={1} />
          <Fila t="Retiros" v={ef.retiros} nivel={1} />
          <Fila t="Otros movimientos (ajustes)" v={ef.otrosMov} nivel={1} />
          <Fila t="Total egresos" v={ef.egresos} fuerte />
        </div>
        <div>
          <Fila t="4. Efectivo esperado al cierre" v={ef.esperado} fuerte />
          <p className="text-[11px] text-slate-400">Saldo inicial + ingresos − egresos</p>
          <Fila t="5. Efectivo realmente contado" v={ef.contadoFisico} fuerte />
          <div
            className={`mt-2 flex items-center justify-between rounded-lg px-3 py-2 text-sm font-bold ${
              dif === 0 ? "bg-emerald-50 text-emerald-700" : dif < 0 ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700"
            }`}
          >
            <span>6. Diferencia: {dif === 0 ? "cuadra" : dif < 0 ? "faltante" : "sobrante"}</span>
            <span className="tabular-nums">{gs(Math.abs(dif))}</span>
          </div>
          <div className="mt-4 rounded-lg border border-dashed border-slate-300 p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              7. Fuera del cajón (no se suman al efectivo)
            </p>
            <Fila t="Transferencias" v={ef.transferencias} />
            <Fila t="Cheques" v={ef.cheques} />
            {ef.otrosMedios > 0 ? <Fila t="Tarjeta y otros medios" v={ef.otrosMedios} /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function CampoMonto({
  etiqueta,
  valor,
  onCambio,
  disabled,
  ayuda,
}: {
  etiqueta: string;
  valor: number;
  onCambio: (v: number) => void;
  disabled?: boolean;
  ayuda?: string;
}) {
  return (
    <label className="block rounded-xl border border-slate-200 px-4 py-2.5">
      <span className="block text-xs font-semibold uppercase tracking-wide text-slate-500">{etiqueta}</span>
      <MontoInput
        value={valor}
        onChange={onCambio}
        decimals={false}
        disabled={disabled}
        className="mt-0.5 w-full border-0 p-0 text-xl font-bold tabular-nums text-slate-900 outline-none disabled:bg-transparent"
      />
      {ayuda ? <span className="block text-[11px] text-slate-400">{ayuda}</span> : null}
    </label>
  );
}

function Linea({ texto, valor, fuerte = false, ayuda }: { texto: string; valor: number; fuerte?: boolean; ayuda?: string }) {
  return (
    <div className={`flex items-center justify-between gap-3 py-0.5 text-sm ${fuerte ? "font-bold text-slate-900" : "text-slate-600"}`}>
      <span className="min-w-0">
        {texto}
        {ayuda ? <span className="block text-[11px] font-normal leading-tight text-slate-400">{ayuda}</span> : null}
      </span>
      <span className="tabular-nums">{gs(valor)}</span>
    </div>
  );
}

/** Lista que se completa a mano: nombre, N° de factura (si va) e importe. */
function ListaEditable({
  titulo,
  filas,
  onCambio,
  conFactura = false,
  disabled,
  placeholder,
  rotulo,
  nuevo,
}: {
  titulo: string;
  filas: RenglonPlanilla[];
  onCambio: (f: RenglonPlanilla[]) => void;
  conFactura?: boolean;
  disabled?: boolean;
  placeholder: string;
  /** Texto que numera cada renglón (ej. «Corte» → Corte 1, Corte 2…). */
  rotulo?: string;
  /** Datos de los renglones nuevos (ej. tipo retiro, para que sean cortes). */
  nuevo?: Partial<RenglonPlanilla>;
}) {
  const total = filas.reduce((s, f) => s + (Number(f.monto) || 0), 0);
  const set = (i: number, patch: Partial<RenglonPlanilla>) => onCambio(filas.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200">
      <div className="flex items-center justify-between bg-slate-50 px-3 py-2">
        <p className="text-sm font-semibold text-slate-800">{titulo}</p>
        <p className="text-sm font-bold tabular-nums text-slate-900">{gs(total)}</p>
      </div>
      <div className="divide-y divide-slate-100">
        {filas.length === 0 ? <p className="px-3 py-3 text-xs text-slate-400">Sin renglones.</p> : null}
        {filas.map((f, i) => (
          <div
            key={i}
            className={`grid items-center gap-1.5 px-2 py-1.5 ${
              conFactura
                ? "grid-cols-[20px_minmax(0,1fr)_72px_120px_28px]"
                : rotulo
                  ? "grid-cols-[52px_minmax(0,1fr)_120px_28px]"
                  : "grid-cols-[20px_minmax(0,1fr)_120px_28px]"
            }`}
          >
            <span className="text-right text-xs text-slate-400">{rotulo ? `${rotulo} ${i + 1}` : i + 1}</span>
            <input value={f.nombre} onChange={(e) => set(i, { nombre: e.target.value })} disabled={disabled}
              placeholder={placeholder} aria-label={`${titulo}: nombre ${i + 1}`} className={`${INPUT} w-full`} />
            {conFactura ? (
              <input value={f.factura ?? ""} onChange={(e) => set(i, { factura: e.target.value })} disabled={disabled}
                placeholder="Fac" aria-label={`${titulo}: factura ${i + 1}`} className={`${INPUT} w-full text-center`} />
            ) : null}
            <MontoInput value={f.monto} onChange={(v) => set(i, { monto: v })} decimals={false} disabled={disabled}
              aria-label={`${titulo}: importe ${i + 1}`} className={`${INPUT} w-full text-right tabular-nums`} />
            {disabled ? null : (
              <button type="button" onClick={() => onCambio(filas.filter((_, j) => j !== i))} aria-label="Quitar renglón"
                className="no-imprimir shrink-0 rounded p-1 text-slate-300 hover:bg-red-50 hover:text-red-500">
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        ))}
      </div>
      {disabled ? null : (
        <button type="button" onClick={() => onCambio([...filas, { nombre: "", factura: null, monto: 0, ...nuevo }])}
          className="no-imprimir flex w-full items-center justify-center gap-1 border-t border-slate-100 py-2 text-xs font-semibold text-[#3F8E91] hover:bg-slate-50">
          <Plus className="h-3.5 w-3.5" /> Agregar renglón
        </button>
      )}
    </div>
  );
}
