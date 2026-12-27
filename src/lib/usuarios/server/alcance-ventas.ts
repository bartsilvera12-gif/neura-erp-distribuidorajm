import "server-only";
import type { UsuarioConEmpresaYRol } from "@/lib/middleware/auth";
import { esRolAdminEmpresaOGlobal } from "@/lib/auth/rol-empresa";
import { resolverUsuarioTenant } from "@/lib/usuarios/server/usuario-tenant";

/**
 * Qué ventas puede ver quien está logueado (pedido de Distribuidora JM).
 *
 * El administrador ve todas. El resto (salón y repartidores), solo las suyas:
 * las que entraron en una caja que abrió esa persona. Se mira la caja y no
 * `created_by` / `vendedor_nombre` / `reparto_id`, que en esta base están vacíos.
 *
 * Se filtra en el servidor: el total de la pantalla sale de esta misma lista.
 */
export type AlcanceVentas = { todas: true } | { todas: false; usuarioIds: string[] };

export const SOLO_ADMIN_VENTAS = "La información de ventas totales es solo para el administrador.";

export async function alcanceVentas(
  auth: UsuarioConEmpresaYRol,
  schema: string
): Promise<AlcanceVentas> {
  if (esRolAdminEmpresaOGlobal(auth.rol)) return { todas: true };
  const catalogId = auth.usuarioCatalogId ?? null;
  const yo = await resolverUsuarioTenant({
    schema,
    empresaId: auth.empresa_id,
    email: auth.user?.email,
    catalogId,
  });
  // La caja guarda el id del catálogo; el del tenant no siempre es el mismo.
  // Sin ninguno de los dos la lista queda vacía: ante la duda, no se muestra.
  const ids = [yo?.id, catalogId].filter((x): x is string => !!x);
  return { todas: false, usuarioIds: [...new Set(ids)] };
}
