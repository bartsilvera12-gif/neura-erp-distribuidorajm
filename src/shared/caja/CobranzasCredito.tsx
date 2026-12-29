"use client";

import { useMemo, useState } from "react";
import { HandCoins, Phone, RefreshCw, Search } from "lucide-react";
import { useCobranzaCredito } from "@/shared/hooks/useCobranzaCredito";
import {
  cobrarVenta,
  cobrarVentas,
  type ClienteCobranzaCredito,
  type VentaCobranza,
} from "@/lib/cobranzas/credito";
import ReciboCobro, { type DatosReciboCobro } from "@/shared/caja/ReciboCobro";
import CobranzasTabs from "@/shared/cobranzas/CobranzasTabs";

const TEAL = "#4FAEB2";

function gs(v: number): string {
  return `Gs. ${Math.round(v).toLocaleString("es-PY")}`;
}

/** Bocas (puntos de expedición) de la distribuidora. */
const BOCAS: Record<string, string> = {
  "001": "Administración",
  "002": "Carlos Portillo",
  "003": "William Gamarra",
  "004": "Salón",
};

function etiquetaBoca(p: string): string {
  return `001-${p} – ${BOCAS[p] ?? `Punto ${p}`}`;
}

function hoyEnAsuncion(): string {
  return new Intl.DateTimeFormat("es-PY", {
    timeZone: "America/Asuncion",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date());
}

// ── Tramos de mora ────────────────────────────────────────────────────────────

type TramoKey = "por_vencer" | "tramo_1" | "tramo_2" | "tramo_3";

/**
 * Tramo por días de atraso, no por cantidad de cuotas: acá no hay cuotas, hay
 * una venta fiada que se cobra en la próxima vuelta. Los cortes son los de la
 * ruta: lo de esta semana, lo del mes, y lo que ya hay que ir a reclamar.
 */
function tramoDeDias(dias: number): TramoKey {
  if (dias < 0) return "por_vencer";
  if (dias <= 7) return "tramo_1";
  if (dias <= 30) return "tramo_2";
  return "tramo_3";
}

const TRAMO_LABEL: Record<TramoKey, string> = {
  por_vencer: "Por vencer",
  tramo_1: "Tramo 1",
  tramo_2: "Tramo 2",
  tramo_3: "Tramo 3",
};

const TRAMO_AYUDA: Record<TramoKey, string> = {
  por_vencer: "Todavía no vence",
  tramo_1: "Vencida hace 7 días o menos",
  tramo_2: "Vencida hace 8 a 30 días",
  tramo_3: "Vencida hace más de 30 días",
};

const TRAMO_CLASS: Record<TramoKey, string> = {
  por_vencer: "border-sky-200 bg-sky-50 text-sky-700",
  tramo_1: "border-amber-200 bg-amber-50 text-amber-700",
  tramo_2: "border-orange-200 bg-orange-50 text-orange-700",
  tramo_3: "border-rose-200 bg-rose-50 text-rose-700",
};

const TRAMO_PESO: Record<TramoKey, number> = {
  por_vencer: 0,
  tramo_1: 1,
  tramo_2: 2,
  tramo_3: 3,
};

/** El cliente se clasifica por su peor venta: es la que hay que ir a cobrar. */
function peorTramo(ventas: VentaCobranza[]): TramoKey {
  let peor: TramoKey = "por_vencer";
  for (const v of ventas) {
    const t = tramoDeDias(v.dias_vencida);
    if (TRAMO_PESO[t] > TRAMO_PESO[peor]) peor = t;
  }
  return peor;
}

/** "Vencida hace 12 días" / "Vence hoy" / "Vence en 3 días". */
function estadoVencimiento(dias: number): { texto: string; vencida: boolean } {
  if (dias > 0) return { texto: `Vencida hace ${dias} ${dias === 1 ? "día" : "días"}`, vencida: true };
  if (dias === 0) return { texto: "Vence hoy", vencida: true };
  const faltan = -dias;
  return { texto: `Vence en ${faltan} ${faltan === 1 ? "día" : "días"}`, vencida: false };
}

// ── KPI ───────────────────────────────────────────────────────────────────────

function Kpi({
  label,
  value,
  accent,
  onClick,
  active,
}: {
  label: string;
  value: string | number;
  accent?: "featured" | "danger" | "warning";
  onClick?: () => void;
  active?: boolean;
}) {
  const valueCls =
    accent === "featured"
      ? "text-[#3F8E91]"
      : accent === "danger"
        ? "text-rose-700"
        : accent === "warning"
          ? "text-amber-700"
          : "text-slate-900";
  const clickable = typeof onClick === "function";
  return (
    <div
      onClick={onClick}
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
      onKeyDown={
        clickable
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
      className={`rounded-2xl border bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${
        clickable
          ? "cursor-pointer transition-shadow hover:shadow-md focus:outline-none focus:ring-2 focus:ring-[#4FAEB2]/30"
          : ""
      } ${active ? "border-[#4FAEB2] ring-2 ring-[#4FAEB2]/30" : "border-slate-200"}`}
    >
      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">
        {label}
        {clickable ? (
          <span className="ml-1 text-[#4FAEB2]">{active ? "· filtrando" : "· filtrar"}</span>
        ) : null}
      </p>
      <p
        className={`mt-1.5 whitespace-nowrap text-lg font-semibold tabular-nums tracking-tight sm:text-2xl ${valueCls}`}
      >
        {value}
      </p>
    </div>
  );
}

function TramoBadge({ tramo }: { tramo: TramoKey }) {
  return (
    <span
      title={TRAMO_AYUDA[tramo]}
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${TRAMO_CLASS[tramo]}`}
    >
      {TRAMO_LABEL[tramo]}
    </span>
  );
}

// ── Pantalla ──────────────────────────────────────────────────────────────────

/**
 * Seguimiento de cobranzas de las ventas a crédito.
 *
 * Lo que se cobra en la ruta es la venta fiada, no una factura de suscripción:
 * la deuda es el total de la venta menos lo que se le fue cobrando, sin una
 * tabla intermedia que pueda quedar desfasada.
 *
 * Arriba, los números del día y los tramos de mora, para saber por dónde
 * arrancar la vuelta. Abajo, cada cliente con sus ventas y el botón de cobrar.
 *
 * El cobro entra como ingreso de caja imputado a esa venta, así que aparece
 * solo en el arqueo del día. El vendedor no carga nada dos veces.
 */
export default function CobranzasCredito() {
  const { cobranza, isLoading, mutate } = useCobranzaCredito();
  const [cobrando, setCobrando] = useState<{ venta: VentaCobranza; cliente: string } | null>(null);
  const [cobrandoVarias, setCobrandoVarias] = useState<{ ventas: VentaCobranza[]; cliente: string } | null>(null);
  const [tramoFiltro, setTramoFiltro] = useState<TramoKey | "todos">("todos");
  const [soloVencido, setSoloVencido] = useState(false);
  const [query, setQuery] = useState("");

  const [boca, setBoca] = useState<string>("todas");
  const [nroFactura, setNroFactura] = useState("");

  const clientesTodos = useMemo(() => cobranza?.clientes ?? [], [cobranza?.clientes]);

  /** Bocas (puntos de expedición) que aparecen en las deudas, más las 4 conocidas. */
  const opcionesBoca = useMemo(() => {
    const set = new Set<string>(Object.keys(BOCAS));
    let sinPunto = false;
    for (const c of clientesTodos)
      for (const v of c.ventas) {
        if (v.punto_expedicion) set.add(v.punto_expedicion);
        else sinPunto = true;
      }
    const out = [...set].sort().map((p) => ({ value: p, label: etiquetaBoca(p) }));
    if (sinPunto) out.push({ value: "sin", label: "Sin punto de expedición" });
    return out;
  }, [clientesTodos]);

  /**
   * Filtra por boca y por número de factura mirando CADA venta (no al cliente),
   * y recalcula saldo y vencido del cliente con lo que queda: las deudas de
   * distintas bocas no se mezclan.
   */
  const clientes = useMemo(() => {
    const nf = nroFactura.trim().toLowerCase();
    if (boca === "todas" && nf === "") return clientesTodos;
    const out: ClienteCobranzaCredito[] = [];
    for (const c of clientesTodos) {
      const ventas = c.ventas.filter((v) => {
        if (boca === "sin" ? !!v.punto_expedicion : boca !== "todas" && v.punto_expedicion !== boca) return false;
        if (nf !== "" && !(v.numero_factura ?? "").toLowerCase().includes(nf)) return false;
        return true;
      });
      if (ventas.length === 0) continue;
      out.push({
        ...c,
        ventas,
        saldo: ventas.reduce((s, v) => s + v.saldo, 0),
        vencido: ventas.reduce((s, v) => s + (v.dias_vencida > 0 ? v.saldo : 0), 0),
      });
    }
    return out;
  }, [clientesTodos, boca, nroFactura]);

  /** Cada cliente con su tramo ya resuelto: se usa para contar y para filtrar. */
  const conTramo = useMemo(
    () => clientes.map((c) => ({ cliente: c, tramo: peorTramo(c.ventas) })),
    [clientes]
  );

  const contadoPorTramo = useMemo(() => {
    const n: Record<TramoKey, number> = { por_vencer: 0, tramo_1: 0, tramo_2: 0, tramo_3: 0 };
    for (const { tramo } of conTramo) n[tramo] += 1;
    return n;
  }, [conTramo]);

  const ventasVencidas = useMemo(
    () => clientes.reduce((s, c) => s + c.ventas.filter((v) => v.dias_vencida >= 0).length, 0),
    [clientes]
  );

  const filtrados = useMemo(() => {
    const t = query.trim().toLowerCase();
    return conTramo
      .filter(({ tramo }) => tramoFiltro === "todos" || tramo === tramoFiltro)
      .filter(({ cliente }) => !soloVencido || cliente.vencido > 0)
      .filter(({ cliente }) => {
        if (t === "") return true;
        return (
          cliente.cliente.toLowerCase().includes(t) ||
          (cliente.telefono ?? "").toLowerCase().includes(t) ||
          cliente.ventas.some((v) => v.numero_control.toLowerCase().includes(t))
        );
      });
  }, [conTramo, tramoFiltro, soloVencido, query]);

  const chips: { key: TramoKey | "todos"; label: string; count: number }[] = [
    { key: "todos", label: "Todos", count: conTramo.length },
    { key: "tramo_3", label: "Tramo 3", count: contadoPorTramo.tramo_3 },
    { key: "tramo_2", label: "Tramo 2", count: contadoPorTramo.tramo_2 },
    { key: "tramo_1", label: "Tramo 1", count: contadoPorTramo.tramo_1 },
    { key: "por_vencer", label: "Por vencer", count: contadoPorTramo.por_vencer },
  ];

  const resumen = useMemo(
    () => ({
      total: clientes.reduce((s, c) => s + c.saldo, 0),
      vencido: clientes.reduce((s, c) => s + c.vencido, 0),
      clientes: clientes.length,
      ventas: clientes.reduce((s, c) => s + c.ventas.length, 0),
    }),
    [clientes]
  );
  const hayFiltro =
    tramoFiltro !== "todos" || soloVencido || query.trim() !== "" || boca !== "todas" || nroFactura.trim() !== "";

  return (
    // El shell mobile no pone margen lateral: lo pone cada pantalla. Sin esto
    // el contenido queda pegado al borde izquierdo del celular.
    <div className="space-y-6 px-4 pb-24 pt-4 sm:px-6 sm:pb-10">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 shrink-0 rounded-full bg-[#4FAEB2] shadow-[0_0_0_3px_rgba(79,174,178,0.18)]"
            />
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#4FAEB2]">
              Operativo
            </p>
          </div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900">
            Seguimiento de cobranzas
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Ventas a crédito con saldo y tramos de mora
            {cobranza?.alcance === "propias" ? ", de tu camión" : ""} · al {hoyEnAsuncion()}.
          </p>
        </div>
        <button
          type="button"
          onClick={() => mutate()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:border-[#4FAEB2]/60 hover:text-[#3F8E91]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} /> Actualizar
        </button>
      </div>

      <CobranzasTabs />

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Total adeudado" value={gs(resumen.total)} accent="danger" />
        <Kpi label="Clientes con deuda" value={resumen.clientes} accent="featured" />
        <Kpi label="Ventas vencidas" value={ventasVencidas} />
        <Kpi
          label="Monto vencido"
          value={gs(resumen.vencido)}
          accent={resumen.vencido > 0 ? "danger" : undefined}
          onClick={() => setSoloVencido((v) => !v)}
          active={soloVencido}
        />
      </div>
      <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
        <Kpi label="Por vencer" value={contadoPorTramo.por_vencer} />
        <Kpi label="Tramo 1" value={contadoPorTramo.tramo_1} />
        <Kpi label="Tramo 2" value={contadoPorTramo.tramo_2} accent="warning" />
        <Kpi label="Tramo 3" value={contadoPorTramo.tramo_3} accent="danger" />
      </div>

      {/* Filtros */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {chips.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => setTramoFiltro(c.key)}
              title={c.key === "todos" ? undefined : TRAMO_AYUDA[c.key]}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors ${
                tramoFiltro === c.key
                  ? "border-[#4FAEB2] bg-[#4FAEB2]/10 text-[#3F8E91]"
                  : "border-slate-200 bg-white text-slate-600 hover:border-[#4FAEB2]/60"
              }`}
            >
              {c.label}
              <span className="tabular-nums text-slate-400">({c.count})</span>
            </button>
          ))}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <select
            value={boca}
            onChange={(e) => setBoca(e.target.value)}
            aria-label="Filtrar por boca"
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 shadow-sm focus:border-[#4FAEB2] focus:outline-none"
          >
            <option value="todas">Todas las bocas</option>
            {opcionesBoca.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <input
            value={nroFactura}
            onChange={(e) => setNroFactura(e.target.value)}
            placeholder="Número de factura…"
            aria-label="Filtrar por número de factura"
            className="w-44 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 shadow-sm focus:border-[#4FAEB2] focus:outline-none focus:ring-2 focus:ring-[#4FAEB2]/20"
          />
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar cliente, teléfono o venta…"
            aria-label="Buscar en cobranzas"
            className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-700 shadow-sm focus:border-[#4FAEB2] focus:outline-none focus:ring-2 focus:ring-[#4FAEB2]/20"
          />
        </div>
        </div>
      </div>

      {cobranza && !cobranza.disponible ? (
        <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800">
          Este schema no tiene la tabla de ventas, así que no hay crédito que cobrar.
        </p>
      ) : null}

      {/* Lista */}
      {isLoading && !cobranza ? (
        <p className="py-10 text-center text-sm text-slate-400">Cargando…</p>
      ) : filtrados.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 p-10 text-center">
          <HandCoins className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-2 text-sm text-slate-500">
            {clientesTodos.length === 0
              ? "No hay nada pendiente de cobro."
              : "No hay clientes con deuda para este filtro."}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {clientesTodos.length === 0
              ? "Acá aparecen las ventas a crédito hasta que se cobran del todo."
              : "Probá con otro tramo o limpiá la búsqueda."}
          </p>
        </div>
      ) : (
        <>
          {hayFiltro ? (
            <p className="text-xs text-slate-500">
              Mostrando {filtrados.length} de {conTramo.length}{" "}
              {conTramo.length === 1 ? "cliente" : "clientes"}.
            </p>
          ) : null}
          <ul className="space-y-3">
            {filtrados.map(({ cliente, tramo }) => (
              <TarjetaCliente
                key={cliente.cliente_id ?? cliente.cliente}
                cliente={cliente}
                tramo={tramo}
                onCobrar={(v, nombre) => setCobrando({ venta: v, cliente: nombre })}
                onCobrarVarias={(vs, nombre) => setCobrandoVarias({ ventas: vs, cliente: nombre })}
              />
            ))}
          </ul>
        </>
      )}

      {cobrandoVarias ? (
        <ModalMulticobro
          ventas={cobrandoVarias.ventas}
          clienteNombre={cobrandoVarias.cliente}
          onCerrar={() => setCobrandoVarias(null)}
          onCobrado={() => {
            setCobrandoVarias(null);
            mutate();
          }}
        />
      ) : null}

      {cobrando ? (
        <ModalCobro
          venta={cobrando.venta}
          clienteNombre={cobrando.cliente}
          onCerrar={() => setCobrando(null)}
          onCobrado={() => {
            setCobrando(null);
            mutate();
          }}
        />
      ) : null}
    </div>
  );
}

function TarjetaCliente({
  cliente,
  tramo,
  onCobrar,
  onCobrarVarias,
}: {
  cliente: ClienteCobranzaCredito;
  tramo: TramoKey;
  onCobrar: (v: VentaCobranza, clienteNombre: string) => void;
  onCobrarVarias: (ventas: VentaCobranza[], clienteNombre: string) => void;
}) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const seleccionadas = cliente.ventas.filter((v) => sel.has(v.id));
  const totalSel = seleccionadas.reduce((s, v) => s + v.saldo, 0);
  const alternar = (id: string) =>
    setSel((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <li className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 p-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-sm font-bold text-slate-900">{cliente.cliente}</p>
            <TramoBadge tramo={tramo} />
          </div>
          {cliente.telefono ? (
            <a
              href={`tel:${cliente.telefono.replace(/\s+/g, "")}`}
              className="mt-0.5 inline-flex items-center gap-1 text-xs text-[#3F8E91]"
            >
              <Phone className="h-3 w-3" />
              {cliente.telefono}
            </a>
          ) : null}
        </div>
        <div className="shrink-0 text-right">
          <p className="text-base font-bold tabular-nums text-slate-900">{gs(cliente.saldo)}</p>
          {cliente.vencido > 0 ? (
            <p className="text-[11px] font-semibold text-rose-600">
              {gs(cliente.vencido)} vencido
            </p>
          ) : null}
        </div>
      </div>

      {cliente.ventas.length > 1 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2 text-xs text-slate-600">
          <button
            type="button"
            onClick={() =>
              setSel(sel.size === cliente.ventas.length ? new Set() : new Set(cliente.ventas.map((v) => v.id)))
            }
            className="font-semibold text-[#3F8E91]"
          >
            {sel.size === cliente.ventas.length ? "Quitar selección" : "Seleccionar todas"}
          </button>
          {seleccionadas.length > 0 ? (
            <div className="flex items-center gap-3">
              <span>
                {seleccionadas.length} {seleccionadas.length === 1 ? "factura" : "facturas"} · Total{" "}
                <b className="tabular-nums text-slate-900">{gs(totalSel)}</b>
              </span>
              <button
                type="button"
                onClick={() => onCobrarVarias(seleccionadas, cliente.cliente)}
                className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
                style={{ backgroundColor: TEAL }}
              >
                Cobrar seleccionadas
              </button>
            </div>
          ) : (
            <span className="text-slate-400">Marcá varias facturas para cobrarlas juntas</span>
          )}
        </div>
      ) : null}

      <ul className="divide-y divide-slate-100">
        {cliente.ventas.map((v) => {
          const est = estadoVencimiento(v.dias_vencida);
          return (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              {cliente.ventas.length > 1 ? (
                <input
                  type="checkbox"
                  checked={sel.has(v.id)}
                  onChange={() => alternar(v.id)}
                  aria-label={`Seleccionar ${v.numero_control}`}
                  className="h-4 w-4 shrink-0 accent-[#4FAEB2]"
                />
              ) : null}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-800">
                  {v.numero_control}
                  {v.numero_factura ? ` · ${v.numero_factura}` : ""}
                </p>
                <p
                  className={`text-[11px] ${est.vencida ? "font-semibold text-rose-600" : "text-slate-500"}`}
                >
                  {est.texto} · {v.vencimiento}
                </p>
                {v.cobrado > 0 ? (
                  <p className="text-[11px] text-slate-400">
                    Cobrado {gs(v.cobrado)} de {gs(v.total)}
                  </p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-sm font-bold tabular-nums text-slate-900">{gs(v.saldo)}</span>
                <button
                  type="button"
                  onClick={() => onCobrar(v, cliente.cliente)}
                  className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
                  style={{ backgroundColor: TEAL }}
                >
                  Cobrar
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </li>
  );
}

/**
 * Cobro de varias facturas del mismo cliente en una operación. El monto que
 * entrega el cliente se reparte de la más antigua a la más nueva y cada
 * importe se puede ajustar a mano; la suma tiene que coincidir con lo entregado.
 */
function ModalMulticobro({
  ventas,
  clienteNombre,
  onCerrar,
  onCobrado,
}: {
  ventas: VentaCobranza[];
  clienteNombre: string;
  onCerrar: () => void;
  onCobrado: () => void;
}) {
  const ordenadas = useMemo(
    () =>
      [...ventas].sort((a, b) =>
        a.vencimiento !== b.vencimiento
          ? a.vencimiento < b.vencimiento ? -1 : 1
          : a.numero_control.localeCompare(b.numero_control)
      ),
    [ventas]
  );
  const totalDeuda = ordenadas.reduce((s, v) => s + v.saldo, 0);
  const n = (s: string) => Number(s.replace(/\./g, "").replace(",", ".")) || 0;
  const repartir = (entrega: number): Record<string, string> => {
    let resto = entrega;
    const out: Record<string, string> = {};
    for (const v of ordenadas) {
      const x = Math.max(0, Math.min(resto, Math.round(v.saldo)));
      out[v.id] = String(x);
      resto -= x;
    }
    return out;
  };
  type Medio = "efectivo" | "transferencia" | "cheque";
  const [medio, setMedio] = useState<Medio>("efectivo");
  // Arranca vacío: si arrancara con la deuda completa, un "Cobrar" sin tocar
  // el campo cancelaba todas las facturas por error. El parcial se escribe y se reparte.
  const [entrega, setEntrega] = useState("");
  const [asignado, setAsignado] = useState<Record<string, string>>(() => repartir(0));
  const [banco, setBanco] = useState("");
  const [numeroCheque, setNumeroCheque] = useState("");
  const [fechaEmision, setFechaEmision] = useState("");
  const [fechaCobro, setFechaCobro] = useState("");
  const [chequeTitular, setChequeTitular] = useState("");
  const [chequeRecepcion, setChequeRecepcion] = useState("");
  const [chequeTipo, setChequeTipo] = useState<"al_dia" | "diferido">("al_dia");
  const [fechaPago, setFechaPago] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recibo, setRecibo] = useState<DatosReciboCobro | null>(null);
  const [verRecibo, setVerRecibo] = useState(false);

  const entregaNum = n(entrega);
  const totalAsignado = ordenadas.reduce((s, v) => s + n(asignado[v.id] ?? "0"), 0);
  const excede = ordenadas.some((v) => n(asignado[v.id] ?? "0") > v.saldo + 0.5);
  const descuadre = Math.abs(totalAsignado - entregaNum) > 0.5;
  const pendiente = totalDeuda - totalAsignado;
  const inputCls =
    "h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]";

  async function confirmar() {
    if (guardando) return;
    if (medio === "cheque" && !numeroCheque.trim()) {
      setError("Cheque: cargá el número del cheque.");
      return;
    }
    if (medio === "cheque" && !chequeTitular.trim()) {
      setError("Cheque: cargá el titular del cheque.");
      return;
    }
    if (medio === "cheque" && !chequeRecepcion) {
      setError("Cheque: cargá la fecha de recepción.");
      return;
    }
    if (medio === "cheque" && chequeTipo === "diferido" && !fechaCobro) {
      setError("Cheque diferido: cargá la fecha de pago.");
      return;
    }
    setGuardando(true);
    setError(null);
    const items = ordenadas
      .map((v) => ({ venta_id: v.id, monto: n(asignado[v.id] ?? "0") }))
      .filter((i) => i.monto > 0);
    const res = await cobrarVentas(items, {
      medio,
      banco: banco.trim() || null,
      numero_cheque: numeroCheque.trim() || null,
      fecha_emision: fechaEmision || null,
      fecha_cobro: medio === "cheque" && chequeTipo === "diferido" ? fechaCobro || null : null,
      cheque_titular: chequeTitular.trim() || null,
      cheque_fecha_recepcion: chequeRecepcion || null,
      cheque_tipo: chequeTipo,
    }, fechaPago || null);
    setGuardando(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setRecibo({
      cliente: clienteNombre,
      clienteRuc: res.clienteRuc,
      ventaNumero: res.detalle.map((d) => d.numero).join(", "),
      monto: res.cobrado,
      saldo: res.saldo,
      concepto: `Pago de ${res.detalle.length} facturas a crédito`,
      detalle: res.detalle,
      medioPago: medio,
      fecha: res.fecha,
      reciboNumero: res.reciboNumero ?? "—",
    });
  }

  if (recibo) {
    return (
      <>
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 p-0 sm:items-center sm:p-4">
          <div className="w-full max-w-md rounded-t-2xl bg-white p-5 sm:rounded-2xl">
            <h2 className="text-base font-bold text-emerald-700">Cobro registrado ✓</h2>
            <p className="mt-0.5 text-sm text-slate-600">
              Se cobró {gs(recibo.monto)} en {recibo.detalle?.length ?? 0} facturas con el recibo {recibo.reciboNumero}.
              {(recibo.saldo ?? 0) > 0.5 ? ` Queda pendiente ${gs(recibo.saldo ?? 0)}.` : " Facturas canceladas."}
            </p>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setVerRecibo(true)}
                className="flex-1 rounded-xl py-3 text-sm font-semibold text-white"
                style={{ backgroundColor: TEAL }}
              >
                Imprimir recibo
              </button>
              <button
                type="button"
                onClick={onCobrado}
                className="flex-1 rounded-xl border border-slate-200 py-3 text-sm font-medium text-slate-600"
              >
                Listo
              </button>
            </div>
          </div>
        </div>
        {verRecibo ? <ReciboCobro datos={recibo} onCerrar={() => setVerRecibo(false)} /> : null}
      </>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 p-0 sm:items-center sm:p-4">
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl">
        <h2 className="text-base font-bold text-slate-900">Cobrar {ordenadas.length} facturas</h2>
        <p className="mt-0.5 text-sm text-slate-500">
          {clienteNombre} · Deuda total <b className="tabular-nums text-slate-900">{gs(totalDeuda)}</b>
        </p>

        <label className="mt-4 block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Con qué pagó</span>
          <select
            value={medio}
            onChange={(e) => { setMedio(e.target.value as Medio); setError(null); }}
            className="h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]"
          >
            <option value="efectivo">Efectivo</option>
            <option value="transferencia">Transferencia</option>
            <option value="cheque">Cheque</option>
          </select>
        </label>

        <label className="mt-3 block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Monto que entrega el cliente</span>
          <input
            inputMode="numeric"
            value={entrega}
            onChange={(e) => {
              setError(null);
              setEntrega(e.target.value);
              setAsignado(repartir(Math.min(n(e.target.value), Math.round(totalDeuda))));
            }}
            className="h-11 w-full rounded-lg border border-slate-200 px-3 text-lg font-bold tabular-nums outline-none focus:ring-2 focus:ring-[#4FAEB2]"
          />
        </label>

        <label className="mt-3 block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Fecha del pago</span>
          <input
            type="date"
            value={fechaPago}
            max={new Date().toLocaleDateString("en-CA", { timeZone: "America/Asuncion" })}
            onChange={(e) => setFechaPago(e.target.value)}
            className={inputCls}
          />
          <span className="mt-1 block text-[11px] text-slate-400">Vacío = hoy. Poné el día real en que pagó.</span>
        </label>

        {medio === "transferencia" ? (
          <label className="mt-3 block">
            <span className="mb-1 block text-xs font-medium text-slate-600">Banco de origen</span>
            <input
              type="text"
              value={banco}
              onChange={(e) => setBanco(e.target.value.toUpperCase())}
              placeholder="Ej. CONTINENTAL, ITAÚ…"
              className={`${inputCls} uppercase`}
            />
          </label>
        ) : null}
        {medio === "cheque" ? (
          <>
            <label className="mt-3 block">
              <span className="mb-1 block text-xs font-medium text-slate-600">N° de cheque</span>
              <input type="text" value={numeroCheque} onChange={(e) => setNumeroCheque(e.target.value)} className={inputCls} />
            </label>
            <label className="mt-3 block">
              <span className="mb-1 block text-xs font-medium text-slate-600">Titular del cheque</span>
              <input type="text" value={chequeTitular} onChange={(e) => setChequeTitular(e.target.value)} className={inputCls} />
            </label>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-600">Fecha de recepción</span>
                <input type="date" value={chequeRecepcion} onChange={(e) => setChequeRecepcion(e.target.value)} className={inputCls} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-600">Fecha emisión</span>
                <input type="date" value={fechaEmision} onChange={(e) => setFechaEmision(e.target.value)} className={inputCls} />
              </label>
            </div>
            <label className="mt-3 block">
              <span className="mb-1 block text-xs font-medium text-slate-600">Tipo de cheque</span>
              <select value={chequeTipo} onChange={(e) => setChequeTipo(e.target.value as "al_dia" | "diferido")} className={inputCls}>
                <option value="al_dia">Al día</option>
                <option value="diferido">Diferido</option>
              </select>
            </label>
            {chequeTipo === "diferido" ? (
              <label className="mt-3 block">
                <span className="mb-1 block text-xs font-medium text-slate-600">Fecha de pago (vencimiento)</span>
                <input type="date" value={fechaCobro} onChange={(e) => setFechaCobro(e.target.value)} className={inputCls} />
              </label>
            ) : null}
          </>
        ) : null}

        <p className="mt-4 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
          Distribución (de la más antigua a la más nueva)
        </p>
        <ul className="mt-1 divide-y divide-slate-100 rounded-lg border border-slate-200">
          {ordenadas.map((v) => (
            <li key={v.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-slate-800">{v.numero_control}</p>
                <p className="text-[11px] text-slate-500">
                  Vence {v.vencimiento} · Debe {gs(v.saldo)}
                </p>
              </div>
              <input
                inputMode="numeric"
                aria-label={`Monto a aplicar a ${v.numero_control}`}
                value={asignado[v.id] ?? "0"}
                onChange={(e) => { setError(null); setAsignado((p) => ({ ...p, [v.id]: e.target.value })); }}
                className="h-9 w-32 rounded-lg border border-slate-200 px-2 text-right text-sm tabular-nums outline-none focus:ring-2 focus:ring-[#4FAEB2]"
              />
            </li>
          ))}
        </ul>

        <div className="mt-3 space-y-0.5 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
          <p className="flex justify-between"><span>Total asignado</span><b className="tabular-nums text-slate-900">{gs(totalAsignado)}</b></p>
          <p className="flex justify-between"><span>Saldo pendiente</span><b className="tabular-nums text-slate-900">{gs(Math.max(0, pendiente))}</b></p>
        </div>

        {excede ? (
          <p className="mt-3 rounded-lg bg-red-50 p-2.5 text-xs text-red-700">Una factura tiene más que su saldo.</p>
        ) : descuadre ? (
          <p className="mt-3 rounded-lg bg-amber-50 p-2.5 text-xs text-amber-800">
            Lo asignado ({gs(totalAsignado)}) no coincide con lo que entrega el cliente ({gs(entregaNum)}).
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-3 rounded-lg bg-red-50 p-2.5 text-xs text-red-700">{error}</p>
        ) : null}

        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={onCerrar}
            disabled={guardando}
            className="flex-1 rounded-xl border border-slate-200 py-3 text-sm font-medium text-slate-600 disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={confirmar}
            disabled={guardando || totalAsignado <= 0 || excede || descuadre}
            className="flex-1 rounded-xl py-3 text-sm font-semibold text-white disabled:opacity-50"
            style={{ backgroundColor: TEAL }}
          >
            {guardando ? "Registrando…" : "Registrar cobro"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ModalCobro({
  venta,
  clienteNombre,
  onCerrar,
  onCobrado,
}: {
  venta: VentaCobranza;
  clienteNombre: string;
  onCerrar: () => void;
  onCobrado: () => void;
}) {
  // Arranca con el saldo completo: cobrar todo es lo que pasa casi siempre, y
  // el parcial se escribe encima.
  // Medios soportados: efectivo, transferencia (banco), cheque (número + fechas),
  // y mixto (reparte el cobro entre los otros tres).
  type Medio = "efectivo" | "transferencia" | "cheque" | "mixto";
  const [medio, setMedio] = useState<Medio>("efectivo");
  // El monto arranca vacío: si arrancara con el saldo completo, un "Registrar
  // cobro" sin tocar el campo cancelaba la deuda entera por error. Para cobrar
  // todo está el botón "Cobrar todo".
  const [monto, setMonto] = useState("");
  // Datos específicos para transferencia y cheque (un solo medio).
  const [banco, setBanco] = useState("");
  const [numeroCheque, setNumeroCheque] = useState("");
  const [fechaEmision, setFechaEmision] = useState("");
  const [fechaCobro, setFechaCobro] = useState("");
  const [chequeTitular, setChequeTitular] = useState("");
  const [chequeRecepcion, setChequeRecepcion] = useState("");
  const [chequeTipo, setChequeTipo] = useState<"al_dia" | "diferido">("al_dia");
  const [fechaPago, setFechaPago] = useState("");
  // Datos del pago mixto (hasta 3 partes).
  const [mixEfectivo, setMixEfectivo] = useState("");
  const [mixTransferencia, setMixTransferencia] = useState("");
  const [mixTransferenciaBanco, setMixTransferenciaBanco] = useState("");
  const [mixCheque, setMixCheque] = useState("");
  const [mixChequeNum, setMixChequeNum] = useState("");
  const [mixChequeEmision, setMixChequeEmision] = useState("");
  const [mixChequeCobro, setMixChequeCobro] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recibo, setRecibo] = useState<DatosReciboCobro | null>(null);
  const [verRecibo, setVerRecibo] = useState(false);

  const n = (s: string) => Number(s.replace(/\./g, "").replace(",", ".")) || 0;
  const montoNum = medio === "mixto"
    ? n(mixEfectivo) + n(mixTransferencia) + n(mixCheque)
    : n(monto);
  const parcial = montoNum > 0 && montoNum < venta.saldo - 0.5;

  function pagosDelFormulario(): import("@/lib/cobranzas/credito").PagoCobro[] {
    if (medio === "efectivo") return [{ medio: "efectivo", monto: n(monto) }];
    if (medio === "transferencia") {
      return [{ medio: "transferencia", monto: n(monto), banco: banco.trim() || null }];
    }
    if (medio === "cheque") {
      return [{
        medio: "cheque", monto: n(monto),
        numero_cheque: numeroCheque.trim() || null,
        fecha_emision: fechaEmision || null,
        fecha_cobro: chequeTipo === "diferido" ? fechaCobro || null : null,
        cheque_titular: chequeTitular.trim() || null,
        cheque_fecha_recepcion: chequeRecepcion || null,
        cheque_tipo: chequeTipo,
      }];
    }
    // mixto: arma hasta 3 items con lo que tenga monto > 0.
    const out: import("@/lib/cobranzas/credito").PagoCobro[] = [];
    if (n(mixEfectivo) > 0) out.push({ medio: "efectivo", monto: n(mixEfectivo) });
    if (n(mixTransferencia) > 0) out.push({ medio: "transferencia", monto: n(mixTransferencia), banco: mixTransferenciaBanco.trim() || null });
    if (n(mixCheque) > 0) out.push({
      medio: "cheque", monto: n(mixCheque),
      numero_cheque: mixChequeNum.trim() || null,
      fecha_emision: mixChequeEmision || null,
      fecha_cobro: chequeTipo === "diferido" ? mixChequeCobro || null : null,
      cheque_titular: chequeTitular.trim() || null,
      cheque_fecha_recepcion: chequeRecepcion || null,
      cheque_tipo: chequeTipo,
    });
    return out;
  }

  async function confirmar() {
    if (guardando) return;
    setGuardando(true);
    setError(null);
    const pagos = pagosDelFormulario();
    // Validación mínima en cliente: cheque exige número.
    for (const p of pagos) {
      if (p.medio === "cheque" && !p.numero_cheque) {
        setGuardando(false);
        setError("Cheque: cargá el número del cheque.");
        return;
      }
      if (p.medio === "cheque" && !p.cheque_titular) {
        setGuardando(false);
        setError("Cheque: cargá el titular del cheque.");
        return;
      }
      if (p.medio === "cheque" && !p.cheque_fecha_recepcion) {
        setGuardando(false);
        setError("Cheque: cargá la fecha de recepción.");
        return;
      }
      if (p.medio === "cheque" && p.cheque_tipo === "diferido" && !p.fecha_cobro) {
        setGuardando(false);
        setError("Cheque diferido: cargá la fecha de pago.");
        return;
      }
    }
    const res = await cobrarVenta(venta.id, pagos, fechaPago || null);
    setGuardando(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setRecibo({
      cliente: clienteNombre,
      clienteRuc: res.clienteRuc,
      ventaNumero: venta.numero_control,
      monto: montoNum,
      saldo: res.saldo,
      medioPago: medio,
      fecha: res.fecha,
      reciboNumero:
        res.reciboNumero ?? (res.reciboId ? `REC-${res.reciboId.slice(0, 8).toUpperCase()}` : venta.numero_control),
    });
  }

  // Pantalla de "cobro registrado": da el recibo y cierra.
  if (recibo) {
    return (
      <>
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 p-0 sm:items-center sm:p-4">
          <div className="w-full max-w-md rounded-t-2xl bg-white p-5 sm:rounded-2xl">
            <h2 className="text-base font-bold text-emerald-700">Cobro registrado ✓</h2>
            <p className="mt-0.5 text-sm text-slate-600">
              Se cobró {gs(recibo.monto)} de {venta.numero_control}.
              {(recibo.saldo ?? 0) > 0.5
                ? ` Queda debiendo ${gs(recibo.saldo ?? 0)}.`
                : " Venta cancelada."}
            </p>

            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setVerRecibo(true)}
                className="flex-1 rounded-xl py-3 text-sm font-semibold text-white"
                style={{ backgroundColor: TEAL }}
              >
                Imprimir recibo
              </button>
              <button
                type="button"
                onClick={onCobrado}
                className="flex-1 rounded-xl border border-slate-200 py-3 text-sm font-medium text-slate-600"
              >
                Listo
              </button>
            </div>
          </div>
        </div>
        {verRecibo ? <ReciboCobro datos={recibo} onCerrar={() => setVerRecibo(false)} /> : null}
      </>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 p-0 sm:items-center sm:p-4">
      <div className="w-full max-w-md rounded-t-2xl bg-white p-5 sm:rounded-2xl max-h-[92vh] overflow-y-auto">
        <h2 className="text-base font-bold text-slate-900">Cobrar {venta.numero_control}</h2>
        <p className="mt-0.5 text-sm text-slate-500">Debe {gs(venta.saldo)}.</p>

        <label className="mt-4 block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Con qué pagó</span>
          <select
            value={medio}
            onChange={(e) => { setMedio(e.target.value as typeof medio); setError(null); }}
            className="h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]"
          >
            <option value="efectivo">Efectivo</option>
            <option value="transferencia">Transferencia</option>
            <option value="cheque">Cheque</option>
            <option value="mixto">Pago mixto</option>
          </select>
        </label>

        {medio !== "mixto" ? (
          <label className="mt-3 block">
            <span className="mb-1 block text-xs font-medium text-slate-600">Monto cobrado</span>
            <input
              inputMode="numeric"
              value={monto}
              onChange={(e) => { setError(null); setMonto(e.target.value); }}
              placeholder="Cuánto paga el cliente"
              className="h-11 w-full rounded-lg border border-slate-200 px-3 text-lg font-bold tabular-nums outline-none focus:ring-2 focus:ring-[#4FAEB2]"
              autoFocus
            />
            <button
              type="button"
              onClick={() => { setError(null); setMonto(String(Math.round(venta.saldo))); }}
              className="mt-1.5 text-xs font-semibold text-[#3F8E91]"
            >
              Cobrar todo ({gs(venta.saldo)})
            </button>
          </label>
        ) : null}

        <label className="mt-3 block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Fecha del pago</span>
          <input
            type="date"
            value={fechaPago}
            max={new Date().toLocaleDateString("en-CA", { timeZone: "America/Asuncion" })}
            onChange={(e) => setFechaPago(e.target.value)}
            className="h-11 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]"
          />
          <span className="mt-1 block text-[11px] text-slate-400">Vacío = hoy. Poné el día real en que pagó.</span>
        </label>

        {medio === "transferencia" ? (
          <label className="mt-3 block">
            <span className="mb-1 block text-xs font-medium text-slate-600">Banco de origen</span>
            <input
              type="text"
              value={banco}
              onChange={(e) => setBanco(e.target.value.toUpperCase())}
              placeholder="Ej. CONTINENTAL, ITAÚ…"
              className="h-11 w-full rounded-lg border border-slate-200 px-3 text-sm uppercase outline-none focus:ring-2 focus:ring-[#4FAEB2]"
            />
          </label>
        ) : null}

        {medio === "cheque" ? (
          <>
            <label className="mt-3 block">
              <span className="mb-1 block text-xs font-medium text-slate-600">N° de cheque</span>
              <input
                type="text"
                value={numeroCheque}
                onChange={(e) => setNumeroCheque(e.target.value)}
                className="h-11 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]"
              />
            </label>
            <label className="mt-3 block">
              <span className="mb-1 block text-xs font-medium text-slate-600">Titular del cheque</span>
              <input type="text" value={chequeTitular} onChange={(e) => setChequeTitular(e.target.value)}
                className="h-11 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
            </label>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-600">Fecha de recepción</span>
                <input type="date" value={chequeRecepcion} onChange={(e) => setChequeRecepcion(e.target.value)}
                  className="h-11 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-600">Fecha emisión</span>
                <input type="date" value={fechaEmision} onChange={(e) => setFechaEmision(e.target.value)}
                  className="h-11 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
              </label>
            </div>
            <label className="mt-3 block">
              <span className="mb-1 block text-xs font-medium text-slate-600">Tipo de cheque</span>
              <select value={chequeTipo} onChange={(e) => setChequeTipo(e.target.value as "al_dia" | "diferido")}
                className="h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]">
                <option value="al_dia">Al día</option>
                <option value="diferido">Diferido</option>
              </select>
            </label>
            {chequeTipo === "diferido" ? (
              <label className="mt-3 block">
                <span className="mb-1 block text-xs font-medium text-slate-600">Fecha de pago (vencimiento)</span>
                <input type="date" value={fechaCobro} onChange={(e) => setFechaCobro(e.target.value)}
                  className="h-11 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
              </label>
            ) : null}
          </>
        ) : null}

        {medio === "mixto" ? (
          <div className="mt-3 space-y-3 rounded-lg border border-slate-200 bg-slate-50/50 p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Repartí el cobro — total {gs(montoNum)}
            </p>
            <label className="block">
              <span className="mb-1 block text-xs text-slate-600">Efectivo (Gs.)</span>
              <input inputMode="numeric" value={mixEfectivo} onChange={(e) => setMixEfectivo(e.target.value)}
                placeholder="0"
                className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm tabular-nums outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
            </label>
            <div className="space-y-2">
              <label className="block">
                <span className="mb-1 block text-xs text-slate-600">Transferencia (Gs.)</span>
                <input inputMode="numeric" value={mixTransferencia} onChange={(e) => setMixTransferencia(e.target.value)}
                  placeholder="0"
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm tabular-nums outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
              </label>
              {n(mixTransferencia) > 0 ? (
                <input type="text" value={mixTransferenciaBanco} onChange={(e) => setMixTransferenciaBanco(e.target.value.toUpperCase())}
                  placeholder="Banco de origen"
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm uppercase outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
              ) : null}
            </div>
            <div className="space-y-2">
              <label className="block">
                <span className="mb-1 block text-xs text-slate-600">Cheque (Gs.)</span>
                <input inputMode="numeric" value={mixCheque} onChange={(e) => setMixCheque(e.target.value)}
                  placeholder="0"
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm tabular-nums outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
              </label>
              {n(mixCheque) > 0 ? (
                <>
                  <input type="text" value={mixChequeNum} onChange={(e) => setMixChequeNum(e.target.value)}
                    placeholder="N° de cheque"
                    className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
                  <input type="text" value={chequeTitular} onChange={(e) => setChequeTitular(e.target.value)}
                    placeholder="Titular del cheque"
                    className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
                  <label className="block">
                    <span className="mb-1 block text-xs text-slate-600">Fecha de recepción</span>
                    <input type="date" value={chequeRecepcion} onChange={(e) => setChequeRecepcion(e.target.value)}
                      className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <input type="date" value={mixChequeEmision} onChange={(e) => setMixChequeEmision(e.target.value)}
                      className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
                    <select value={chequeTipo} onChange={(e) => setChequeTipo(e.target.value as "al_dia" | "diferido")}
                      className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]">
                      <option value="al_dia">Al día</option>
                      <option value="diferido">Diferido</option>
                    </select>
                  </div>
                  {chequeTipo === "diferido" ? (
                    <label className="block">
                      <span className="mb-1 block text-xs text-slate-600">Fecha de pago (vencimiento)</span>
                      <input type="date" value={mixChequeCobro} onChange={(e) => setMixChequeCobro(e.target.value)}
                        className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-[#4FAEB2]" />
                    </label>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        ) : null}

        {parcial ? (
          <p className="mt-3 rounded-lg bg-amber-50 p-2.5 text-xs text-amber-800">
            Cobro parcial: le quedan debiendo {gs(venta.saldo - montoNum)}.
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="mt-3 rounded-lg bg-red-50 p-2.5 text-xs text-red-700">
            {error}
          </p>
        ) : null}

        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={onCerrar}
            disabled={guardando}
            className="flex-1 rounded-xl border border-slate-200 py-3 text-sm font-medium text-slate-600 disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={confirmar}
            disabled={guardando || montoNum <= 0}
            className="flex-1 rounded-xl py-3 text-sm font-semibold text-white disabled:opacity-50"
            style={{ backgroundColor: TEAL }}
          >
            {guardando ? "Registrando…" : "Registrar cobro"}
          </button>
        </div>
      </div>
    </div>
  );
}
