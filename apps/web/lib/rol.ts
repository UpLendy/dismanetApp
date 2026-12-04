export type Rol = "VENDEDOR" | "EMPLEADO" | "ADMIN" | "SUPER_ADMIN";

// Exportado: la pantalla de usuarios lo reutiliza para decidir cuándo
// mostrar "Reasignar contraseña" (rango estrictamente mayor, ver
// PATCH /:id/contrasena en el API) — ocultar el botón es solo UX, el API
// ya hace el control real.
export const RANGO_ROL: Record<Rol, number> = { VENDEDOR: 0, EMPLEADO: 1, ADMIN: 2, SUPER_ADMIN: 3 };

/**
 * Jerarquía, no lista cerrada de roles — igual que requiereRol en el API.
 *
 * Separado de sesion.ts (que importa next/headers) porque esta función se
 * usa también desde componentes de cliente (app-shell.tsx, nav.ts): si
 * vive junto a next/headers, el bundler arrastra ese import al cliente y
 * Next lo rechaza en build.
 */
export function satisfaceRol(rol: Rol, rolMinimo: Rol): boolean {
  return RANGO_ROL[rol] >= RANGO_ROL[rolMinimo];
}

/** La pantalla propia de cada rol — a dónde mandar a quien no califica para la ruta que pidió. */
export function inicioParaRol(rol: Rol): string {
  return rol === "VENDEDOR" || rol === "EMPLEADO" ? "/vender" : "/panel";
}
