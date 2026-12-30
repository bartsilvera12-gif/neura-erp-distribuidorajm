"use client";

import { useEffect, useState } from "react";
import { Printer } from "lucide-react";

export type MovSuelto = { id: string; clase: "corte" | "extra" | "gasto"; concepto: string; medio: string; monto: number; hora: string };
export type GrupoReporte = {
  titulo: string;
  apertura: { monto: number };
  ventas: { efectivo: number; transferencia: number; total: number; cheque: number; otros: number; credito: number };
  cobranzas: { efectivo: number; transferencia: number; total: number };
  movimientos: MovSuelto[];
  detalle_cobranzas?: { id: string; cliente: string; factura: string | null; medio: string; monto: number; hora: string }[];
  facturas_credito?: { id: string; cliente: string; factura: string | null; total: number; saldo: number }[];
};

const gs = (v: number) => `Gs. ${Math.round(v).toLocaleString("es-PY")}`;
const TZ = "America/Asuncion";
const hora = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleTimeString("es-PY", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
};
const fechaHora = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString("es-PY", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
};
const suma = (l: { monto: number }[]) => l.reduce((s, x) => s + x.monto, 0);

function Seccion({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="mb-4 rounded-xl border border-slate-200 p-3" style={{ breakInside: "avoid" }}>
      <h3 className="mb-2 text-sm font-bold text-slate-800">{titulo}</h3>
      {children}
    </section>
  );
}
function Fila({ t, v, fuerte, nota }: { t: string; v: number; fuerte?: boolean; nota?: string }) {
  return (
    <div className={`flex items-center justify-between py-0.5 text-sm ${fuerte ? "border-t border-slate-200 pt-1 font-bold text-slate-900" : "text-slate-600"}`}>
      <span>
        {t}
        {nota ? <span className="ml-1 text-[11px] text-slate-400">{nota}</span> : null}
      </span>
      <span className="tabular-nums">{gs(v)}</span>
    </div>
  );
}
function Detalle({ filas, vacio, col }: { filas: MovSuelto[]; vacio: string; col: string }) {
  if (filas.length === 0) return <p className="text-xs text-slate-400">{vacio}</p>;
  return (
    <table className="mb-1 w-full text-sm">
      <thead className="text-[11px] uppercase text-slate-500">
        <tr>
          <th className="py-0.5 text-left">{col}</th>
          <th className="py-0.5 text-left">Fecha</th>
          <th className="py-0.5 text-left">Hora</th>
          <th className="py-0.5 text-right">Monto</th>
        </tr>
      </thead>
      <tbody>
        {filas.map((m) => (
          <tr key={m.id} className="border-t border-slate-100 text-slate-600">
            <td className="py-0.5">{m.concepto}</td>
            <td className="py-0.5">{fechaHora(m.hora)}</td>
            <td className="py-0.5 tabular-nums">{hora(m.hora)}</td>
            <td className="py-0.5 text-right tabular-nums">{gs(m.monto)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Reporte diario del salón (Caja Salón + Administración), sin camiones.
 * Efectivo que debe rendirse = ventas efectivo + cobranzas efectivo +
 * ingresos extraordinarios − gastos y retiros (los cortes no se restan: son lo
 * entregado). Las transferencias son informativas.
 */
export default function ReporteDiarioSalon({
  grupos,
  desde,
  hasta,
  camion,
  titulo,
}: {
  grupos: GrupoReporte[];
  desde: string;
  hasta: string;
  /** Camión: mismo formato que el Salón, sin apertura/sencillo. */
  camion?: boolean;
  titulo?: string;
}) {
  const [imprimiendo, setImprimiendo] = useState(false);
  useEffect(() => {
    if (!imprimiendo) return;
    const fin = () => setImprimiendo(false);
    window.addEventListener("afterprint", fin);
    const id = window.setTimeout(() => window.print(), 150);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("afterprint", fin);
    };
  }, [imprimiendo]);

  const apertura = grupos.reduce((s, g) => s + g.apertura.monto, 0);
  const ventasEf = grupos.reduce((s, g) => s + g.ventas.efectivo, 0);
  const ventasTr = grupos.reduce((s, g) => s + g.ventas.transferencia, 0);
  const ventasTotal = grupos.reduce((s, g) => s + g.ventas.total, 0);
  const cobEf = grupos.reduce((s, g) => s + g.cobranzas.efectivo, 0);
  const cobTr = grupos.reduce((s, g) => s + g.cobranzas.transferencia, 0);
  const movs = grupos.flatMap((g) => g.movimientos).sort((a, b) => a.hora.localeCompare(b.hora));
  const efectivo = (c: MovSuelto["clase"]) => movs.filter((m) => m.clase === c && m.medio === "efectivo");
  const cortes = efectivo("corte");
  const extras = efectivo("extra");
  const gastos = efectivo("gasto");
  const creditos = grupos.flatMap((g) => g.facturas_credito ?? []);
  const detalleCob = grupos.flatMap((g) => g.detalle_cobranzas ?? []).sort((a, b) => a.hora.localeCompare(b.hora));
  const ventasCredito = grupos.reduce((s, g) => s + g.ventas.credito, 0);
  const totCortes = suma(cortes);
  const totExtras = suma(extras);
  const totGastos = suma(gastos);
  const debe = ventasEf + cobEf + totExtras - totGastos;
  const dif = totCortes - debe;
  const dia = desde === hasta ? fechaHora(`${desde}T12:00:00Z`) : `${fechaHora(`${desde}T12:00:00Z`)} al ${fechaHora(`${hasta}T12:00:00Z`)}`;

  return (
    <div className={imprimiendo ? "reporte-solo" : "print:hidden"}>
      {imprimiendo ? (
        <style>{`@media print { body * { visibility: hidden !important; } #reporte-diario-salon, #reporte-diario-salon * { visibility: visible !important; } #reporte-diario-salon { position: absolute; left: 0; top: 0; width: 100%; border: 0; } }`}</style>
      ) : null}
      <div className="mb-2 flex justify-end print:hidden">
        <button
          type="button"
          onClick={() => setImprimiendo(true)}
          className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
        >
          <Printer className="h-4 w-4" />
          Imprimir reporte diario
        </button>
      </div>
      <div id="reporte-diario-salon" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-bold text-slate-900">
          {camion ? `Reporte diario · ${titulo ?? "Camión"}` : "Reporte diario del Salón de Ventas"}
        </h2>
        <p className="mb-4 text-sm text-slate-500">{camion ? "Arqueo de caja" : "Caja y Administración"} · {dia}</p>

        <Seccion titulo="1. Resumen de caja">
          {camion ? null : <Fila t="Apertura de caja (efectivo al iniciar)" v={apertura} />}
          <Fila t="Ventas en efectivo" v={ventasEf} />
          <Fila t="Ventas por transferencia" v={ventasTr} nota="(informativo)" />
          {camion ? <Fila t="Venta a crédito" v={ventasCredito} /> : null}
          {camion ? <Fila t="Cobro por transferencia" v={cobTr} nota="(informativo)" /> : null}
          {camion ? <Fila t="Cobro por efectivo" v={cobEf} /> : null}
          {camion ? <Fila t="Total de cobros (transferencia + efectivo)" v={cobEf + cobTr} fuerte /> : null}
          <Fila t="Total vendido" v={ventasTotal} fuerte />
        </Seccion>

        <Seccion titulo="2. Desglose de rendición de cortes">
          <Detalle filas={cortes} vacio="Sin cortes en el día." col="Corte" />
          <Fila t="Total de efectivo recibido en cortes" v={totCortes} fuerte />
        </Seccion>

        <Seccion titulo="3. Cobranzas">
          {detalleCob.length === 0 ? (
            <p className="text-xs text-slate-400">Sin cobranzas en el día.</p>
          ) : (
            <table className="mb-1 w-full text-sm">
              <thead className="text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="py-0.5 text-left">Cliente</th>
                  <th className="py-0.5 text-left">Factura</th>
                  <th className="py-0.5 text-left">Medio</th>
                  <th className="py-0.5 text-right">Monto</th>
                </tr>
              </thead>
              <tbody>
                {detalleCob.map((c) => (
                  <tr key={c.id} className="border-t border-slate-100 text-slate-600">
                    <td className="py-0.5">{c.cliente}</td>
                    <td className="py-0.5">{c.factura ?? "—"}</td>
                    <td className="py-0.5 capitalize">{c.medio || "—"}</td>
                    <td className="py-0.5 text-right tabular-nums">{gs(c.monto)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Fila t="Cobranzas en efectivo" v={cobEf} />
          <Fila t="Cobranzas por transferencia" v={cobTr} nota="(informativo)" />
          <Fila t="Total de cobranzas" v={cobEf + cobTr} fuerte />
        </Seccion>

        <Seccion titulo="4. Ingresos extraordinarios en efectivo">
          <Detalle filas={extras} vacio="Sin ingresos extraordinarios." col="Motivo" />
          <Fila t="Total de ingresos extraordinarios" v={totExtras} fuerte />
        </Seccion>

        <Seccion titulo="5. Gastos de caja">
          <Detalle filas={gastos} vacio="Sin gastos." col="Motivo" />
          <Fila t="Total de gastos" v={totGastos} fuerte />
        </Seccion>

        <Seccion titulo="Facturas a crédito del día (quiénes quedaron debiendo)">
          {creditos.length === 0 ? (
            <p className="text-xs text-slate-400">Sin facturas a crédito.</p>
          ) : (
            <table className="mb-1 w-full text-sm">
              <thead className="text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="py-0.5 text-left">Cliente</th>
                  <th className="py-0.5 text-left">Factura</th>
                  <th className="py-0.5 text-right">Total</th>
                  <th className="py-0.5 text-right">Debe</th>
                </tr>
              </thead>
              <tbody>
                {creditos.map((f) => (
                  <tr key={f.id} className="border-t border-slate-100 text-slate-600">
                    <td className="py-0.5">{f.cliente}</td>
                    <td className="py-0.5">{f.factura ?? "—"}</td>
                    <td className="py-0.5 text-right tabular-nums">{gs(f.total)}</td>
                    <td className="py-0.5 text-right tabular-nums">{gs(f.saldo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Fila t="Total a crédito" v={creditos.reduce((s, f) => s + f.total, 0)} fuerte />
        </Seccion>

        <Seccion titulo="6. Efectivo que debe rendirse">
          <Fila t="Ventas en efectivo" v={ventasEf} />
          <Fila t="+ Cobranzas en efectivo" v={cobEf} />
          <Fila t="+ Ingresos extraordinarios en efectivo" v={totExtras} />
          <Fila t="− Gastos en efectivo" v={totGastos} />
          <Fila t="Efectivo que debe rendirse" v={debe} fuerte />
        </Seccion>

        <Seccion titulo="7. Control de rendición">
          <Fila t="Total de efectivo que debe rendirse" v={debe} />
          <Fila t="Total de efectivo entregado en los cortes" v={totCortes} />
          <div
            className={`mt-1 flex items-center justify-between rounded-lg px-3 py-2 text-sm font-bold ${
              Math.round(dif) === 0 ? "bg-emerald-50 text-emerald-700" : dif < 0 ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700"
            }`}
          >
            <span>Diferencia: {Math.round(dif) === 0 ? "cuadra" : dif < 0 ? "faltante" : "sobrante"}</span>
            <span className="tabular-nums">{gs(Math.abs(dif))}</span>
          </div>
          {camion ? null : (
            <div className="mt-2">
              <Fila t="Saldo de apertura (por separado)" v={apertura} />
              <Fila t="Efectivo total disponible (apertura + efectivo a rendir − cortes)" v={apertura + debe - totCortes} fuerte />
            </div>
          )}
        </Seccion>
      </div>
    </div>
  );
}
