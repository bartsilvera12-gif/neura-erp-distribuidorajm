"use client";

import { useState } from "react";
import useSWR from "swr";
import { Printer } from "lucide-react";
import { fetchWithSupabaseSession } from "@/lib/api/fetch-with-supabase-session";
import PlanillaArqueo from "@/shared/caja/PlanillaArqueo";
import ReporteDiarioSalon, { type MovSuelto } from "@/shared/caja/ReporteDiarioSalon";
import { horaCorta, TEAL } from "@/shared/caja/arqueo-ui";

type Grupo = {
  key: string;
  titulo: string;
  online: boolean;
  apertura: { monto: number; hora: string | null };
  cajas: { id: string; numero_caja: number; estado: "abierta" | "cerrada"; fecha_apertura: string; fecha_cierre: string | null; monto_apertura: number }[];
  ventas: { cantidad: number; total: number; contado: number; credito: number; efectivo: number; transferencia: number; cheque: number; otros: number };
  cobranzas: { efectivo: number; transferencia: number; cheque: number; otros: number; total: number };
  detalle_cobranzas: { id: string; cliente: string; factura: string | null; medio: string; monto: number; hora: string }[];
  facturacion: { cantidad: number; total: number };
  movimientos: MovSuelto[];
  productos: { nombre: string; cantidad: number; monto: number }[];
  creditos: { total: number; clientes: { cliente: string; saldo: number; facturas: number }[] };
  facturas_credito: { id: string; cliente: string; factura: string | null; total: number; saldo: number }[];
};
type Panel = { desde: string; hasta: string; grupos: Grupo[] };

const gs = (v: number) => `Gs. ${Math.round(v).toLocaleString("es-PY")}`;

async function cargar(desde: string, hasta: string): Promise<Panel | null> {
  const res = await fetchWithSupabaseSession(`/api/cajas/panel?desde=${desde}&hasta=${hasta}`, { cache: "no-store" });
  const json = (await res.json()) as { success?: boolean; data?: { panel?: Panel } };
  return res.ok && json.success ? (json.data?.panel ?? null) : null;
}

function Tarjeta({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <h3 className="mb-3 text-sm font-semibold text-slate-700">{titulo}</h3>
      {children}
    </section>
  );
}

function Fila({ label, valor, fuerte }: { label: string; valor: string; fuerte?: boolean }) {
  return (
    <div className={`flex items-center justify-between py-1 text-sm ${fuerte ? "border-t border-slate-100 pt-2 font-bold text-slate-900" : "text-slate-600"}`}>
      <span>{label}</span>
      <span className="tabular-nums">{valor}</span>
    </div>
  );
}

/**
 * Panel del arqueo separado por Caja Salón, cada camión y Administración.
 * Cada pestaña muestra solo lo de sus cajas. Se actualiza solo cada 30 s.
 */
export default function PanelCajas({ desde, hasta, onCambio }: { desde: string; hasta: string; onCambio?: () => void }) {
  const [elegida, setElegida] = useState<string>("salon");
  const { data, isLoading, mutate } = useSWR(`cajas:panel:${desde}:${hasta}`, () => cargar(desde, hasta), {
    refreshInterval: 30_000,
    revalidateOnFocus: true,
    keepPreviousData: true,
  });

  if (isLoading && !data) return <p className="py-16 text-center text-sm text-slate-400">Cargando…</p>;
  if (!data) return <p className="py-16 text-center text-sm text-slate-500">No se pudo cargar el panel de cajas.</p>;

  const g = data.grupos.find((x) => x.key === elegida) ?? data.grupos[0];
  const esUnDia = data.desde === data.hasta;
  const esCamion = g.key.startsWith("camion:");
  const cortes = g.movimientos.filter((m) => m.clase === "corte");
  const gastosReales = g.movimientos.filter((m) => m.clase === "gasto");

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden" role="tablist">
        {data.grupos.map((x) => (
          <button
            key={x.key}
            type="button"
            role="tab"
            aria-selected={x.key === g.key}
            onClick={() => setElegida(x.key)}
            className={`flex items-center gap-2 rounded-xl border px-4 py-2 text-sm font-medium transition-colors ${
              x.key === g.key ? "border-transparent text-white" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
            }`}
            style={x.key === g.key ? { backgroundColor: TEAL } : undefined}
          >
            <span className={`h-2 w-2 rounded-full ${x.online ? "bg-emerald-400" : "bg-slate-300"}`} />
            {x.titulo}
          </button>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-bold text-slate-900">{g.titulo}</h2>
          <span className={`rounded-full px-3 py-0.5 text-xs font-semibold ${g.online ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
            {g.online ? "Online · caja abierta" : "Offline · caja cerrada"}
          </span>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 print:hidden"
        >
          <Printer className="h-4 w-4" />
          Imprimir rendición
        </button>
      </div>

      {g.key === "salon" ? (
        <div className="mb-6">
          <ReporteDiarioSalon
            grupos={data.grupos.filter((x) => x.key === "salon" || x.key === "admin")}
            desde={data.desde}
            hasta={data.hasta}
          />
        </div>
      ) : null}
      {esCamion ? (
        <div className="mb-6">
          <ReporteDiarioSalon grupos={[g]} desde={data.desde} hasta={data.hasta} camion titulo={g.titulo} />
        </div>
      ) : null}

      <section className="mb-4 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-4 shadow-sm print:hidden" style={{ breakInside: "avoid" }}>
        <h3 className="mb-2 text-sm font-semibold text-slate-700">Detalle por salón y repartidor</h3>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="py-1 pr-3">Salón / repartidor</th>
              <th className="py-1 pr-3 text-right">Saldo inicial</th>
              <th className="py-1 pr-3 text-right">Ventas en efectivo</th>
              <th className="py-1 pr-3 text-right">Cobranzas en efectivo</th>
              <th className="py-1 pr-3 text-right">Transferencias</th>
              <th className="py-1 text-right">Cheques</th>
            </tr>
          </thead>
          <tbody>
            {data.grupos.map((x) => (
              <tr key={x.key} className="border-b border-slate-100 text-slate-600">
                <td className="py-1 pr-3 font-medium text-slate-800">{x.titulo}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{gs(x.apertura.monto)}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{gs(x.ventas.efectivo)}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{gs(x.cobranzas.efectivo)}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{gs(x.ventas.transferencia + x.cobranzas.transferencia)}</td>
                <td className="py-1 text-right tabular-nums">{gs(x.ventas.cheque + x.cobranzas.cheque)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-1 text-[11px] text-slate-400">Cada fila es independiente; transferencias y cheques no son efectivo del cajón.</p>
      </section>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 print:hidden">
        {esCamion ? null : (
          <Tarjeta titulo="Apertura de caja">
            <Fila label="Monto inicial" valor={gs(g.apertura.monto)} />
            <Fila label="Hora de apertura" valor={g.apertura.hora ? horaCorta(g.apertura.hora) : "—"} />
            <Fila label="Cajas del período" valor={String(g.cajas.length)} />
          </Tarjeta>
        )}

        <Tarjeta titulo="Ventas">
          <Fila label="Efectivo" valor={gs(g.ventas.efectivo)} />
          <Fila label="Transferencias" valor={gs(g.ventas.transferencia)} />
          <Fila label="Cheques" valor={gs(g.ventas.cheque)} />
          {g.ventas.otros > 0 ? <Fila label="Otros medios" valor={gs(g.ventas.otros)} /> : null}
          <Fila label="A crédito" valor={gs(g.ventas.credito)} />
          <Fila label={`Total vendido (${g.ventas.cantidad})`} valor={gs(g.ventas.total)} fuerte />
        </Tarjeta>

        <Tarjeta titulo="Cobranzas">
          <Fila label="Efectivo" valor={gs(g.cobranzas.efectivo)} />
          <Fila label="Transferencias" valor={gs(g.cobranzas.transferencia)} />
          <Fila label="Cheques" valor={gs(g.cobranzas.cheque)} />
          {g.cobranzas.otros > 0 ? <Fila label="Otros medios" valor={gs(g.cobranzas.otros)} /> : null}
          <Fila label="Total cobrado" valor={gs(g.cobranzas.total)} fuerte />
        </Tarjeta>

        <Tarjeta titulo="Cortes (entregas de efectivo)">
          {cortes.length === 0 ? (
            <p className="text-sm text-slate-400">Sin cortes en el período.</p>
          ) : (
            <>
              <ul className="space-y-1 text-sm">
                {cortes.map((m, i) => (
                  <li key={m.id} className="flex items-center justify-between gap-2 text-slate-600">
                    <span className="truncate">Corte {i + 1}{m.concepto ? ` · ${m.concepto}` : ""}</span>
                    <span className="shrink-0 tabular-nums">{gs(m.monto)}</span>
                  </li>
                ))}
              </ul>
              <Fila label="Total entregado" valor={gs(cortes.reduce((s, m) => s + m.monto, 0))} fuerte />
            </>
          )}
        </Tarjeta>

        <Tarjeta titulo="Movimientos de egresos (gastos)">
          {gastosReales.length === 0 ? (
            <p className="text-sm text-slate-400">Sin gastos en el período.</p>
          ) : (
            <>
              <ul className="space-y-1 text-sm">
                {gastosReales.map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-2 text-slate-600">
                    <span className="truncate">{m.concepto}</span>
                    <span className="shrink-0 tabular-nums">{gs(m.monto)}</span>
                  </li>
                ))}
              </ul>
              <Fila label="Total gastos" valor={gs(gastosReales.reduce((s, m) => s + m.monto, 0))} fuerte />
            </>
          )}
        </Tarjeta>

        <Tarjeta titulo="Facturas a crédito del período">
          {g.facturas_credito.length === 0 ? (
            <p className="text-sm text-slate-400">Sin facturas a crédito.</p>
          ) : (
            <>
              <ul className="space-y-1 text-sm">
                {g.facturas_credito.map((f) => (
                  <li key={f.id} className="flex items-center justify-between gap-2 text-slate-600">
                    <span className="truncate">
                      {f.cliente}
                      {f.factura ? ` · ${f.factura}` : ""}
                      {f.saldo > 0 ? " · debe" : " · pagada"}
                    </span>
                    <span className="shrink-0 tabular-nums">{gs(f.total)}</span>
                  </li>
                ))}
              </ul>
              <Fila label="Total a crédito" valor={gs(g.facturas_credito.reduce((s, f) => s + f.total, 0))} fuerte />
            </>
          )}
        </Tarjeta>

        <Tarjeta titulo="Productos vendidos">
          {g.productos.length === 0 ? (
            <p className="text-sm text-slate-400">Sin ventas en el período.</p>
          ) : (
            <ol className="space-y-1 text-sm">
              {g.productos.map((p, i) => (
                <li key={p.nombre} className="flex items-center justify-between gap-2 text-slate-600">
                  <span className="truncate">{i + 1}. {p.nombre}</span>
                  <span className="shrink-0 tabular-nums">
                    {p.cantidad.toLocaleString("es-PY", { maximumFractionDigits: 2 })} · {gs(p.monto)}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </Tarjeta>

        <Tarjeta titulo="Créditos pendientes">
          {g.creditos.clientes.length === 0 ? (
            <p className="text-sm text-slate-400">Sin saldos pendientes.</p>
          ) : (
            <>
              <ul className="space-y-1 text-sm">
                {g.creditos.clientes.map((c) => (
                  <li key={c.cliente} className="flex items-center justify-between gap-2 text-slate-600">
                    <span className="truncate">{c.cliente}</span>
                    <span className="shrink-0 tabular-nums">{gs(c.saldo)}</span>
                  </li>
                ))}
              </ul>
              <Fila label="Total pendiente" valor={gs(g.creditos.total)} fuerte />
            </>
          )}
        </Tarjeta>
      </div>

      <h3 className="mb-3 mt-8 text-sm font-semibold text-slate-700 print:hidden">Cierre de caja</h3>
      {!esUnDia ? (
        <p className="rounded-2xl border border-dashed border-slate-200 py-8 text-center text-sm text-slate-500">
          Elegí un solo día (Desde = Hasta) para ver y firmar la planilla de cierre de cada caja.
        </p>
      ) : g.cajas.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-slate-200 py-8 text-center text-sm text-slate-500">
          No hubo cajas abiertas este día.
        </p>
      ) : (
        <div className="space-y-6">
          {g.cajas.map((c) => (
            <PlanillaArqueo
              key={c.id}
              cajaId={c.id}
              inline
              onGuardada={() => {
                mutate();
                onCambio?.();
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
