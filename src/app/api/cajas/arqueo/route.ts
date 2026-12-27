import { NextRequest, NextResponse } from "next/server";
import { getTenantSupabaseFromAuthWithRol } from "@/lib/supabase/tenant-api";
import { getUserAndEmpresa } from "@/lib/middleware/auth";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";
import { queryWithRetry } from "@/lib/supabase/pg-retry";
import { resolverUsuarioTenant } from "@/lib/usuarios/server/usuario-tenant";
import { successResponse, errorResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";
import { esRolAdminEmpresaOGlobal } from "@/lib/auth/rol-empresa";
import type { ConteoEfectivo } from "@/lib/cajas/conteo";
import { cerrarCajasVencidas } from "@/lib/cajas/server/cierre-automatico";
import { ventasPorProducto } from "@/lib/cajas/server/por-producto";
import type { DesgloseVentas, FilaProducto } from "@/lib/cajas/por-producto";

const TZ = "America/Asuncion";
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

function num(v: string | number | null): number {
  if (v === null) return 0;
  return typeof v === "number" ? v : Number(v);
}

function etiquetaMedio(medio: string): string {
  if (medio === "efectivo") return "Efectivo";
  if (medio === "tarjeta") return "Tarjeta";
  if (medio === "transferencia") return "Transferencia";
  if (medio === "cheque") return "Cheque";
  if (medio === "otro") return "Otro";
  if (medio === "") return "Sin registrar";
  return medio.charAt(0).toUpperCase() + medio.slice(1);
}

/**
 * GET /api/cajas/arqueo?fecha=YYYY-MM-DD
 *
 * Arqueo de las cajas de un día: apertura, movimientos y cuánto debería haber
 * en efectivo.
 *
 * Va sobre `caja_movimientos` y no sobre `ventas` a propósito: en la caja
 * también entran y salen retiros, egresos y devoluciones. Sumando solo ventas,
 * el total no cuadra contra la plata que hay en el cajón.
 */
export async function GET(request: NextRequest) {
  try {
    const ctx = await getTenantSupabaseFromAuthWithRol(request);
    if (!ctx) return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });

    const empresaId = ctx.auth.empresa_id;
    const schema = assertAllowedChatDataSchema(await fetchDataSchemaForEmpresaId(empresaId));
    const pool = getChatPostgresPool();
    if (!pool) return NextResponse.json(errorResponse("Pool no disponible."), { status: 500 });

    const pedida = request.nextUrl.searchParams.get("fecha")?.trim() ?? "";
    if (pedida && !FECHA_RE.test(pedida)) {
      return NextResponse.json(errorResponse("Fecha inválida: se espera YYYY-MM-DD."), {
        status: 400,
      });
    }

    const existeQ = await queryWithRetry<{ cajas: string | null; movs: string | null }>(
      pool,
      `SELECT to_regclass($1)::text AS cajas, to_regclass($2)::text AS movs`,
      [`${schema}.cajas`, `${schema}.caja_movimientos`]
    );
    if (existeQ.rows[0]?.cajas === null || existeQ.rows[0]?.movs === null) {
      return NextResponse.json(successResponse({ arqueo: { disponible: false, cajas: [] } }));
    }

    // Pasadas las 23:00, la caja del día se cierra sola.
    await cerrarCajasVencidas(pool, schema, empresaId);

    const fechaQ = await queryWithRetry<{ fecha: string }>(
      pool,
      `SELECT COALESCE(NULLIF($1, '')::date, (now() AT TIME ZONE $2)::date)::text AS fecha`,
      [pedida, TZ]
    );
    const fecha = fechaQ.rows[0].fecha;

    const tC = quoteSchemaTable(schema, "cajas");
    const tM = quoteSchemaTable(schema, "caja_movimientos");

    // Alcance. Por defecto se mira UNA caja: la propia. Ver la lista de todas
    // las del día es otra cosa —la mira el dueño, no el que está vendiendo— y
    // se pide explícitamente. Solo el administrador: al resto se le muestran las suyas.
    const todas =
      request.nextUrl.searchParams.get("alcance") === "todas" && esRolAdminEmpresaOGlobal(ctx.auth.rol);

    // ¿La tabla guarda quién abrió la caja? Si la guarda, un vendedor ve las
    // suyas y no las de los demás. Las abiertas automáticamente al cobrar antes
    // de que esto existiera no tienen dueño: se cuentan como propias, porque
    // esconderlas dejaría al vendedor sin ninguna caja a la vista.
    const colsQ = await queryWithRetry<{ columna: string }>(
      pool,
      `SELECT column_name AS columna FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'cajas'`,
      [schema]
    );
    const cols = new Set(colsQ.rows.map((r) => r.columna));
    const colDueno = cols.has("abierta_por")
      ? "abierta_por"
      : cols.has("usuario_id")
        ? "usuario_id"
        : null;

    const auth = await getUserAndEmpresa(request);
    const yo = auth?.usuarioCatalogId ?? null;

    /*
     * "Mi arqueo" es donde están MIS VENTAS, no solo las cajas que abrí yo.
     *
     * El camionero cobra y la venta queda imputada a la caja que estuviera
     * abierta en ese momento, que puede no ser la suya: entonces su arqueo le
     * daba cero y tenía que ir a buscar la plata en "todas las cajas". Una
     * venta es suya cuando salió de SU reparto (`ventas.reparto_id`), así que
     * las cajas que contienen esas ventas también son suyas para mirar.
     *
     * Esto además cubre lo ya cobrado antes del arreglo, sin tocar los datos.
     */
    const yoTenant =
      !todas && yo
        ? await resolverUsuarioTenant({
            schema,
            empresaId,
            email: auth?.user?.email,
            catalogId: yo,
          })
        : null;

    const hayVentasYRepartos = await queryWithRetry<{ v: string | null; r: string | null }>(
      pool,
      `SELECT to_regclass($1)::text AS v, to_regclass($2)::text AS r`,
      [`${schema}.ventas`, `${schema}.repartos`]
    );
    const puedePorReparto =
      !!yoTenant && !!hayVentasYRepartos.rows[0]?.v && !!hayVentasYRepartos.rows[0]?.r;

    const paramsCajas: unknown[] = [empresaId, TZ, fecha];
    let filtroDueno = "";
    if (!todas && (colDueno || puedePorReparto)) {
      const partes: string[] = [];
      if (colDueno && yo) {
        paramsCajas.push(yo);
        partes.push(`${colDueno} = $${paramsCajas.length}::uuid OR ${colDueno} IS NULL`);
      }
      if (puedePorReparto) {
        paramsCajas.push(yoTenant!.id);
        partes.push(
          `id IN (SELECT v.caja_id
                    FROM ${quoteSchemaTable(schema, "ventas")} v
                    JOIN ${quoteSchemaTable(schema, "repartos")} r ON r.id = v.reparto_id
                   WHERE v.empresa_id = $1::uuid
                     AND v.caja_id IS NOT NULL
                     AND r.repartidor_id = $${paramsCajas.length}::uuid)`
        );
      }
      if (partes.length > 0) filtroDueno = ` AND ( ${partes.join(" OR ")} )`;
    }

    // Una caja abierta ayer y todavía sin cerrar sigue siendo la caja de hoy:
    // se incluye aunque su apertura sea de otro día.
    const cajasQ = await queryWithRetry<{
      id: string;
      numero_caja: number;
      dueno: string | null;
      estado: string;
      fecha_apertura: string;
      fecha_cierre: string | null;
      monto_apertura: string;
      monto_cierre_contado: string | null;
      monto_esperado_efectivo: string | null;
      diferencia: string | null;
      sencillo: string;
      conteo: ConteoEfectivo | null;
    }>(
      pool,
      `SELECT id, numero_caja, estado,
              ${colDueno ? `${colDueno}::text` : "NULL::text"} AS dueno,
              fecha_apertura::text AS fecha_apertura,
              fecha_cierre::text   AS fecha_cierre,
              monto_apertura::text AS monto_apertura,
              monto_cierre_contado::text    AS monto_cierre_contado,
              monto_esperado_efectivo::text AS monto_esperado_efectivo,
              diferencia::text              AS diferencia,
              ${cols.has("sencillo") ? "sencillo::text" : "'0'"} AS sencillo,
              ${cols.has("conteo_efectivo") ? "conteo_efectivo" : "NULL::jsonb"} AS conteo
         FROM ${tC}
        WHERE empresa_id = $1::uuid
          AND ( (fecha_apertura AT TIME ZONE $2)::date = $3::date
                OR (estado = 'abierta' AND (fecha_apertura AT TIME ZONE $2)::date <= $3::date) )
          ${filtroDueno}
        -- La abierta primero: es la que se está usando ahora.
        ORDER BY (estado = 'abierta') DESC, fecha_apertura DESC
        ${todas ? "" : "LIMIT 5"}`,
      paramsCajas
    );

    // Las ventas a crédito del día no entran al cajón, pero son parte de lo
    // vendido: sin esa fila, el vendedor que fió medio camión ve un arqueo que
    // no se parece a su jornada. Va aparte y nunca sumada al efectivo.
    let credito = { cantidad: 0, total: 0 };
    const hayVentas = await queryWithRetry<{ t: string | null }>(
      pool,
      `SELECT to_regclass($1)::text AS t`,
      [`${schema}.ventas`]
    );
    if (hayVentas.rows[0]?.t) {
      const credQ = await queryWithRetry<{ cantidad: string; total: string }>(
        pool,
        `SELECT count(*)::text AS cantidad, COALESCE(sum(total), 0)::text AS total
           FROM ${quoteSchemaTable(schema, "ventas")}
          WHERE empresa_id = $1::uuid
            AND tipo_venta = 'CREDITO'
            AND COALESCE(estado, '') <> 'anulada'
            AND (fecha AT TIME ZONE $2)::date = $3::date`,
        [empresaId, TZ, fecha]
      );
      credito = {
        cantidad: Number(credQ.rows[0]?.cantidad ?? 0),
        total: Number(credQ.rows[0]?.total ?? 0),
      };
    }

    if (cajasQ.rows.length === 0) {
      /*
       * Ninguna caja TUYA ese día no es lo mismo que ningún movimiento ese día.
       * Si hay cajas de otra persona, el arqueo en cero hace pensar que no se
       * cobró nada, cuando en realidad la plata está en la caja de otro. Se
       * cuenta y se avisa, para que se sepa dónde mirar.
       */
      let otras = 0;
      if (!todas) {
        const otrasQ = await queryWithRetry<{ n: string }>(
          pool,
          `SELECT count(*)::text AS n FROM ${tC}
            WHERE empresa_id = $1::uuid
              AND ( (fecha_apertura AT TIME ZONE $2)::date = $3::date
                    OR (estado = 'abierta' AND (fecha_apertura AT TIME ZONE $2)::date <= $3::date) )`,
          [empresaId, TZ, fecha]
        );
        otras = Number(otrasQ.rows[0]?.n ?? 0);
      }
      return NextResponse.json(
        successResponse({
          arqueo: {
            disponible: true,
            fecha,
            alcance: todas ? "todas" : "mia",
            credito,
            cajas: [],
            otras_cajas: otras,
          },
        })
      );
    }

    const ids = cajasQ.rows.map((c) => c.id);

    // Los anulados no cuentan: esa plata no entró ni salió.
    const movsQ = await queryWithRetry<{
      caja_id: string;
      tipo: string;
      medio: string;
      es_venta: boolean;
      cantidad: string;
      total: string;
    }>(
      pool,
      `SELECT caja_id,
              tipo,
              lower(btrim(COALESCE(medio_pago, ''))) AS medio,
              (venta_id IS NOT NULL)                 AS es_venta,
              count(*)::text                         AS cantidad,
              COALESCE(sum(monto), 0)::text          AS total
         FROM ${tM}
        WHERE empresa_id = $1::uuid
          AND caja_id = ANY($2::uuid[])
          AND anulado_at IS NULL
        GROUP BY caja_id, tipo, 3, 4
        ORDER BY sum(monto) DESC NULLS LAST`,
      [empresaId, ids]
    );

    // Los movimientos que no vienen de una venta —un retiro para combustible, el
    // pago a un funcionario— son los que explican por qué el efectivo esperado
    // no es igual a lo cobrado. Van con su concepto: "salieron 400.000" sin
    // decir para qué no le sirve a nadie al cerrar.
    const manualesQ = await queryWithRetry<{
      caja_id: string;
      tipo: string;
      concepto: string | null;
      medio: string;
      monto: string;
      fecha: string | null;
    }>(
      pool,
      `SELECT caja_id, tipo, concepto,
              lower(btrim(COALESCE(medio_pago, ''))) AS medio,
              monto::text AS monto,
              created_at::text AS fecha
         FROM ${tM}
        WHERE empresa_id = $1::uuid
          AND caja_id = ANY($2::uuid[])
          AND anulado_at IS NULL
          AND venta_id IS NULL
        ORDER BY created_at DESC
        LIMIT 100`,
      [empresaId, ids]
    );
    const manualesPorCaja = new Map<string, typeof manualesQ.rows>();
    for (const row of manualesQ.rows) {
      const lista = manualesPorCaja.get(row.caja_id) ?? [];
      lista.push(row);
      manualesPorCaja.set(row.caja_id, lista);
    }

    const porCaja = new Map<string, typeof movsQ.rows>();
    for (const row of movsQ.rows) {
      const lista = porCaja.get(row.caja_id) ?? [];
      lista.push(row);
      porCaja.set(row.caja_id, lista);
    }

    // Lo vendido en cada caja por categoría (la principal de cada producto):
    // carne, pollo, lácteos… Es un agregado: si falta alguna tabla o columna,
    // el arqueo sale igual, sin este desglose.
    const porCategoria = new Map<string, { categoria: string; total: number }[]>();
    try {
      const ids = cajasQ.rows.map((c) => c.id);
      const ok = await queryWithRetry<{ cp: string | null; col: string | null; cc: string | null }>(
        pool,
        `SELECT to_regclass($1)::text AS cp,
                (SELECT column_name FROM information_schema.columns
                  WHERE table_schema = $2 AND table_name = 'productos' AND column_name = 'categoria_principal_id') AS col,
                (SELECT column_name FROM information_schema.columns
                  WHERE table_schema = $2 AND table_name = 'ventas' AND column_name = 'caja_id') AS cc`,
        [`${schema}.categorias_productos`, schema]
      );
      const r0 = ok.rows[0];
      if (ids.length > 0 && hayVentas.rows[0]?.t && r0?.cp && r0?.col && r0?.cc) {
        const catQ = await queryWithRetry<{ caja_id: string; categoria: string; total: string }>(
          pool,
          `SELECT v.caja_id,
                  COALESCE(NULLIF(btrim(cp.nombre), ''), 'Sin categoría') AS categoria,
                  COALESCE(sum(vi.total_linea), 0)::text AS total
             FROM ${quoteSchemaTable(schema, "ventas_items")} vi
             JOIN ${quoteSchemaTable(schema, "ventas")} v ON v.id = vi.venta_id
             LEFT JOIN ${quoteSchemaTable(schema, "productos")} p ON p.id = vi.producto_id
             LEFT JOIN ${quoteSchemaTable(schema, "categorias_productos")} cp ON cp.id = p.categoria_principal_id
            WHERE v.empresa_id = $1::uuid
              AND v.caja_id = ANY($2::uuid[])
              AND COALESCE(v.estado, '') <> 'anulada'
            GROUP BY 1, 2
            ORDER BY sum(vi.total_linea) DESC NULLS LAST`,
          [empresaId, ids]
        );
        for (const row of catQ.rows) {
          const lista = porCategoria.get(row.caja_id) ?? [];
          lista.push({ categoria: row.categoria, total: num(row.total) });
          porCategoria.set(row.caja_id, lista);
        }
      }
    } catch (e) {
      console.error("[/api/cajas/arqueo] ventas por categoría:", e instanceof Error ? e.message : e);
    }

    // Por producto (cargado, devuelto, vendido) y total vendido por condición
    // de venta. Son agregados de solo lectura: si algo falla, el arqueo sale igual.
    let porProducto = new Map<string, FilaProducto[]>();
    const condicion = new Map<string, { contado: number; credito: number }>();
    try {
      porProducto = await ventasPorProducto(pool, schema, empresaId, ids);
      if (hayVentas.rows[0]?.t) {
        const vq = await queryWithRetry<{ caja_id: string; tipo_venta: string; total: string }>(
          pool,
          `SELECT caja_id, tipo_venta, COALESCE(sum(total), 0)::text AS total
             FROM ${quoteSchemaTable(schema, "ventas")}
            WHERE empresa_id = $1::uuid AND caja_id = ANY($2::uuid[])
              AND COALESCE(estado, '') <> 'anulada'
            GROUP BY caja_id, tipo_venta`,
          [empresaId, ids]
        );
        for (const row of vq.rows) {
          const acc = condicion.get(row.caja_id) ?? { contado: 0, credito: 0 };
          if (row.tipo_venta === "CREDITO") acc.credito += num(row.total);
          else acc.contado += num(row.total);
          condicion.set(row.caja_id, acc);
        }
      }
    } catch (e) {
      console.error("[/api/cajas/arqueo] por producto:", e instanceof Error ? e.message : e);
    }

    // Quién abrió cada caja (y su camión): el administrador que mira todas las
    // cajas del día necesita saber cuál es la de cada repartidor. Es solo un
    // rótulo: si algo falla, el arqueo sale igual sin él.
    const responsables = new Map<string, string>();
    try {
      const duenos = [...new Set(cajasQ.rows.map((c) => c.dueno).filter((x): x is string => !!x))];
      if (duenos.length > 0) {
        const rq = await queryWithRetry<{ id: string; nombre: string | null; camion: string | null }>(
          pool,
          `SELECT u.id::text AS id, u.nombre,
                  (SELECT btrim(cm.alias) FROM ${quoteSchemaTable(schema, "camiones")} cm
                    WHERE cm.repartidor_id = u.id AND cm.empresa_id = $1::uuid
                    ORDER BY cm.activo DESC LIMIT 1) AS camion
             FROM ${quoteSchemaTable(schema, "usuarios")} u
            WHERE u.id = ANY($2::uuid[])`,
          [empresaId, duenos]
        );
        for (const u of rq.rows) {
          const nombre = (u.nombre ?? "").trim();
          const txt = u.camion && nombre && !u.camion.toLowerCase().includes(nombre.toLowerCase())
            ? `${u.camion} (${nombre})`
            : u.camion || nombre;
          if (txt) responsables.set(u.id, txt);
        }
      }
    } catch (e) {
      console.error("[/api/cajas/arqueo] responsables:", e instanceof Error ? e.message : e);
    }

    const cajas = cajasQ.rows.map((c) => {
      const movs = porCaja.get(c.id) ?? [];
      const apertura = num(c.monto_apertura);

      const ingresos = movs.filter((m) => m.tipo === "ingreso");
      const salidas = movs.filter((m) => m.tipo === "egreso" || m.tipo === "retiro");
      const ajustes = movs.filter((m) => m.tipo === "ajuste");

      const sumar = (lista: typeof movs, soloEfectivo: boolean) =>
        lista
          .filter((m) => !soloEfectivo || m.medio === "efectivo")
          .reduce((acc, m) => acc + num(m.total), 0);

      // `monto` se guarda siempre positivo y el signo lo da `tipo`.
      // El sencillo (cambio del cajero) está en el cajón aunque no entró por
      // una venta: suma al esperado.
      const sencillo = num(c.sencillo);
      const esperadoVivo =
        apertura + sencillo + sumar(ingresos, true) - sumar(salidas, true) + sumar(ajustes, true);
      // Una caja ya cerrada muestra el esperado que se guardó al cerrar: el
      // sencillo cargado al contar se guarda en la caja y, recalculando, se
      // sumaría de nuevo al esperado (diferencia que no cuadra con lo firmado).
      const esperadoEfectivo =
        c.estado === "cerrada" && c.monto_esperado_efectivo !== null
          ? num(c.monto_esperado_efectivo)
          : esperadoVivo;

      // Desglose de lo COBRADO POR VENTAS, por medio. Los ingresos cargados a
      // mano (la plata que trae un repartidor, por ejemplo) van aparte, en
      // movimientos_manuales: suman al esperado pero no son ventas.
      const ingresosVentas = ingresos.filter((m) => m.es_venta);
      const porMedio = new Map<string, { cantidad: number; total: number }>();
      for (const m of ingresosVentas) {
        const acc = porMedio.get(m.medio) ?? { cantidad: 0, total: 0 };
        acc.cantidad += num(m.cantidad);
        acc.total += num(m.total);
        porMedio.set(m.medio, acc);
      }

      const contado = c.monto_cierre_contado === null ? null : num(c.monto_cierre_contado);

      // Condición de venta (contado / crédito) por un lado; medio de cobro
      // (efectivo / transferencia) por otro: así nada se cuenta dos veces.
      const cond = condicion.get(c.id) ?? { contado: 0, credito: 0 };
      const cobroMedio = (medio: string) =>
        ingresosVentas.filter((m) => m.medio === medio).reduce((acc, m) => acc + num(m.total), 0);
      const cobroEfectivo = cobroMedio("efectivo");
      const cobroTransferencia = cobroMedio("transferencia");
      const desglose: DesgloseVentas = {
        total: cond.contado + cond.credito,
        contado: cond.contado,
        credito: cond.credito,
        cobro_efectivo: cobroEfectivo,
        cobro_transferencia: cobroTransferencia,
        cobro_otros: sumar(ingresosVentas, false) - cobroEfectivo - cobroTransferencia,
        efectivo_esperado: esperadoEfectivo,
      };

      return {
        id: c.id,
        numero_caja: Number(c.numero_caja),
        responsable: c.dueno ? (responsables.get(c.dueno) ?? null) : null,
        estado: c.estado === "cerrada" ? ("cerrada" as const) : ("abierta" as const),
        fecha_apertura: c.fecha_apertura,
        fecha_cierre: c.fecha_cierre,
        monto_apertura: apertura,
        sencillo,
        conteo: c.conteo ?? null,
        por_categoria: porCategoria.get(c.id) ?? [],
        por_producto: porProducto.get(c.id) ?? [],
        desglose,
        ingresos: {
          total: sumar(ingresosVentas, false),
          por_medio: [...porMedio.entries()]
            .map(([medio, v]) => ({ medio, label: etiquetaMedio(medio), ...v }))
            .sort((a, b) => b.total - a.total),
        },
        salidas: { total: sumar(salidas, false), cantidad: salidas.length },
        movimientos_manuales: (manualesPorCaja.get(c.id) ?? []).map((m) => ({
          tipo: m.tipo,
          concepto: m.concepto ?? "Sin concepto",
          medio: m.medio,
          label: etiquetaMedio(m.medio),
          monto: num(m.monto),
          fecha: m.fecha,
        })),
        ajustes: { total: sumar(ajustes, false), cantidad: ajustes.length },
        efectivo: {
          esperado: esperadoEfectivo,
          contado,
          // La diferencia guardada manda: es la que se firmó al cerrar.
          diferencia:
            c.diferencia !== null
              ? num(c.diferencia)
              : contado === null
                ? null
                : contado - esperadoEfectivo,
        },
      };
    });

    return NextResponse.json(successResponse({ arqueo: { disponible: true, fecha, alcance: todas ? "todas" : "mia", credito, cajas } }));
  } catch (err) {
    console.error("[/api/cajas/arqueo GET]", err instanceof Error ? err.message : err);
    return NextResponse.json(errorResponse("No se pudo calcular el arqueo."), { status: 500 });
  }
}
