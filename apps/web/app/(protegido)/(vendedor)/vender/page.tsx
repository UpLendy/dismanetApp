"use client";

import { useMotorVender } from "./motor-vender";
import VistaVendedor from "./vista-vendedor";
import VistaEmpleado from "./vista-empleado";

// F3.4 — despachador por rol: VENDEDOR ve el rediseño en tres pasos
// (vista-vendedor.tsx), EMPLEADO/ADMIN/SUPER_ADMIN ven la pantalla de
// siempre (vista-empleado.tsx) sin cambios de comportamiento. El estado y
// las operaciones comunes a ambas viven en motor-vender.tsx — este archivo
// no decide nada de negocio, solo cuál vista montar.
export default function PaginaVender() {
  const motor = useMotorVender();

  if (motor.rol === null) {
    return <p className="cuerpo text-ink-muted">Cargando…</p>;
  }

  return motor.rol === "VENDEDOR" ? <VistaVendedor motor={motor} /> : <VistaEmpleado motor={motor} />;
}
