import { redirect } from "next/navigation";
import { obtenerSesion } from "@/lib/sesion";
import SaldosCliente from "./saldos-cliente";

// Pantalla propia de EMPLEADO (no panel/usuarios, que es administración
// completa de usuarios y es ADMIN-only): el (admin) layout ya deja pasar a
// EMPLEADO, así que aquí no hay guardia de rango mínimo — mismo criterio que
// panel/cuentas/page.tsx.
export default async function PaginaSaldos() {
  const sesion = await obtenerSesion();
  if (!sesion) redirect("/login");

  return <SaldosCliente />;
}
