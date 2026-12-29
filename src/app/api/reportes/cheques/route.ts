import { NextRequest, NextResponse } from "next/server";
import { getTenantSupabaseFromAuth } from "@/lib/supabase/tenant-api";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";
import { queryWithRetry } from "@/lib/supabase/pg-retry";
import { successResponse, errorResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TZ = "America/Asuncion";

type FilaCheque = {
  id: string;
  numero_cheque: string | null;
  titular: string | null;
  cliente: string | null;
  concepto: string | null;
  fecha_recepcion: string | null;
  tipo: "al_dia" | "diferido";
  fecha_pago: string | null;
  monto: number;
  /** vencido | por_vencer | recibido | cobrado */
  estado: string;
  dias_para_vencer: number | null;
};

/**
 * GET /api/reportes/cheques?estado=todos|por_vencer|vencidos|cobrados
 * Lista los cheques recibidos (caja_movimientos con medio_pago = cheque), ordenados por
 * fecha de pago. Los diferidos pendientes quedan "por vencer" (fecha de pago de hoy en
 * adelante) o "vencidos" (fecha de pago ya pasada y sin marcar como cobrado).
 */
export async function GET(request: NextRequest) {
  try {
    const ctx = await getTenantSupabaseFromAuth(request);
    if (!ctx) return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });
    const empresaId = ctx.auth.empresa_id;
    const schema = assertAllowedChatDataSchema(await fetchDataSchemaForEmpresaId(empresaId));
    const pool = getChatPostgresPool();
    if (!pool) return NextResponse.json(errorResponse("Pool no disponible."), { status: 500 });

    const filtro = request.nextUrl.searchParams.get("estado") ?? "todos";
    const tM = quoteSchemaTable(schema, "caja_movimientos");
    const tV = quoteSchemaTable(schema, "ventas");
    const tC = quoteSchemaTable(schema, "clientes");

    const { rows } = await queryWithRetry<{
      id: string;
      numero_cheque: string | null;
      titular: string | null;
      cliente: string | null;
      concepto: string | null;
      fecha_recepcion: string | null;
      tipo: string | null;
      fecha_pago: string | null;
      monto: string;
      cobrado: boolean;
      dias: number | null;
    }>(
      pool,
      `SELECT m.id::text AS id, m.numero_cheque, m.cheque_titular AS titular, c.nombre AS cliente, m.concepto,
              to_char(COALESCE(m.cheque_fecha_recepcion, (m.created_at AT TIME ZONE $2)::date), 'YYYY-MM-DD') AS fecha_recepcion,
              m.cheque_tipo AS tipo,
              to_char(m.fecha_cobro_cheque, 'YYYY-MM-DD') AS fecha_pago,
              m.monto::text AS monto,
              (m.cheque_estado = 'cobrado') AS cobrado,
              (m.fecha_cobro_cheque - (now() AT TIME ZONE $2)::date) AS dias
         FROM ${tM} m
         LEFT JOIN ${tV} v ON v.id = m.venta_id
         LEFT JOIN ${tC} c ON c.id = v.cliente_id
        WHERE m.empresa_id = $1::uuid
          AND m.tipo = 'ingreso'
          AND m.anulado_at IS NULL
          AND lower(btrim(COALESCE(m.medio_pago, ''))) = 'cheque'
        ORDER BY m.fecha_cobro_cheque ASC NULLS LAST, m.created_at DESC
        LIMIT 2000`,
      [empresaId, TZ]
    );

    const todas: FilaCheque[] = rows.map((r) => {
      const diferido = r.tipo ? r.tipo === "diferido" : r.fecha_pago != null;
      let estado = "recibido";
      if (r.cobrado) estado = "cobrado";
      else if (diferido && r.dias != null) estado = r.dias < 0 ? "vencido" : "por_vencer";
      return {
        id: r.id,
        numero_cheque: r.numero_cheque,
        titular: r.titular,
        cliente: r.cliente,
        concepto: r.concepto,
        fecha_recepcion: r.fecha_recepcion,
        tipo: diferido ? "diferido" : "al_dia",
        fecha_pago: diferido ? r.fecha_pago : null,
        monto: Number(r.monto) || 0,
        estado,
        dias_para_vencer: diferido ? r.dias : null,
      };
    });

    const mapa: Record<string, string> = { por_vencer: "por_vencer", vencidos: "vencido", cobrados: "cobrado" };
    const filas = mapa[filtro] ? todas.filter((f) => f.estado === mapa[filtro]) : todas;
    const suma = (est: string) => todas.filter((f) => f.estado === est).reduce((a, f) => a + f.monto, 0);
    const cant = (est: string) => todas.filter((f) => f.estado === est).length;

    return NextResponse.json(
      successResponse({
        filas,
        resumen: {
          por_vencer: { cantidad: cant("por_vencer"), total: suma("por_vencer") },
          vencidos: { cantidad: cant("vencido"), total: suma("vencido") },
          recibidos: { cantidad: cant("recibido"), total: suma("recibido") },
          cobrados: { cantidad: cant("cobrado"), total: suma("cobrado") },
        },
      })
    );
  } catch (e) {
    console.error("[/api/reportes/cheques GET]", e instanceof Error ? e.message : e);
    return NextResponse.json(errorResponse("No se pudo generar el reporte de cheques."), { status: 500 });
  }
}

/** POST /api/reportes/cheques { id, cobrado?: boolean } — marca un cheque como cobrado (o lo vuelve a pendiente). */
export async function POST(request: NextRequest) {
  try {
    const ctx = await getTenantSupabaseFromAuth(request);
    if (!ctx) return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });
    const empresaId = ctx.auth.empresa_id;
    const schema = assertAllowedChatDataSchema(await fetchDataSchemaForEmpresaId(empresaId));
    const pool = getChatPostgresPool();
    if (!pool) return NextResponse.json(errorResponse("Pool no disponible."), { status: 500 });

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const id = String(body.id ?? "");
    if (!UUID_RE.test(id)) return NextResponse.json(errorResponse("Cheque inválido."), { status: 400 });
    const estado = body.cobrado === false ? "recibido" : "cobrado";

    const tM = quoteSchemaTable(schema, "caja_movimientos");
    const r = await queryWithRetry(
      pool,
      `UPDATE ${tM} SET cheque_estado = $3
        WHERE id = $1::uuid AND empresa_id = $2::uuid AND lower(btrim(COALESCE(medio_pago, ''))) = 'cheque'
        RETURNING id`,
      [id, empresaId, estado]
    );
    if (r.rows.length === 0) return NextResponse.json(errorResponse("No se encontró el cheque."), { status: 404 });
    return NextResponse.json(successResponse({ id, estado }));
  } catch (e) {
    console.error("[/api/reportes/cheques POST]", e instanceof Error ? e.message : e);
    return NextResponse.json(errorResponse("No se pudo actualizar el cheque."), { status: 500 });
  }
}
