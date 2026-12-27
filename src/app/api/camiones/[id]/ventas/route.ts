import { NextRequest, NextResponse } from "next/server";
import { getTenantSupabaseFromAuthWithRol } from "@/lib/supabase/tenant-api";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { successResponse, errorResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { alcanceVentas } from "@/lib/usuarios/server/alcance-ventas";
import { CamionError } from "@/lib/camiones/server/movimientos-camion";
import { ventasDelCamion } from "@/lib/camiones/server/ventas-camion";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hoyAsuncion(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Asuncion" }).format(new Date());
}

/**
 * GET /api/camiones/[id]/ventas?desde=AAAA-MM-DD
 * Ventas hechas desde este camión desde esa fecha, con sus productos,
 * cantidades e importes.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await getTenantSupabaseFromAuthWithRol(request);
    if (!ctx) return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });
    const { id } = await context.params;
    if (!UUID_RE.test(id)) return NextResponse.json(errorResponse("Camión inválido."), { status: 400 });
    const desde = request.nextUrl.searchParams.get("desde") || hoyAsuncion();
    const schema = await fetchDataSchemaForEmpresaId(ctx.auth.empresa_id);
    // Las ventas de un camión las ven el administrador y quien lo maneja.
    const alcance = await alcanceVentas(ctx.auth, schema);
    if (!alcance.todas) {
      const pool = getChatPostgresPool();
      if (!pool) return NextResponse.json(errorResponse("Pool no disponible."), { status: 500 });
      const mio = await pool.query(
        `SELECT 1 FROM ${quoteSchemaTable(schema, "camiones")}
          WHERE id = $1::uuid AND empresa_id = $2::uuid AND repartidor_id = ANY($3::uuid[])`,
        [id, ctx.auth.empresa_id, alcance.usuarioIds]
      );
      if (mio.rows.length === 0) {
        return NextResponse.json(errorResponse("Solo podés ver las ventas de tu camión."), { status: 403 });
      }
    }
    const data = await ventasDelCamion({ schema, empresaId: ctx.auth.empresa_id, camionId: id, desde });
    return NextResponse.json(successResponse(data));
  } catch (e) {
    if (e instanceof CamionError) return NextResponse.json(errorResponse(e.message), { status: e.status });
    console.error("[/api/camiones/[id]/ventas]", e instanceof Error ? e.message : e);
    return NextResponse.json(errorResponse("No se pudieron leer las ventas del camión."), { status: 500 });
  }
}
