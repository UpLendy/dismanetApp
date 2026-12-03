"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { api } from "@/lib/api";
import type { Rol } from "@/lib/rol";
import { Boton } from "@/components/ui/boton";
import { Tarjeta } from "@/components/ui/tarjeta";
import { Aviso } from "@/components/ui/aviso";
import { Pastilla } from "@/components/ui/pastilla";
import { EVENTO_SALDO_ACTUALIZADO } from "@/lib/eventos";

// Motor compartido de /vender (F3.4): lo que es idéntico entre la vista de
// EMPLEADO+ (hoy) y la de VENDEDOR (nueva, en tres pasos) — qué se carga al
// montar, cómo se envía una venta y cómo se muestra el resultado. Cada
// vista guarda aparte solo lo que de verdad difiere por rol (la selección
// del ítem, con filas múltiples y descuento para EMPLEADO+, con grilla de
// logos y tipo de cliente fijo para VENDEDOR).

interface Opcion {
  id: string;
  nombre: string;
}

interface VentaRealizada {
  codigoCompra: string;
  nombreItem: string;
  nombreDuracion: string;
  nombreTipoCliente: string;
  precioVenta: string;
  mensajeGenerado: string;
  costo?: string;
  utilidad?: string;
}

interface CuerpoVenta {
  tipoVenta: "UNIDAD" | "PAQUETE";
  plataformas?: string[];
  paqueteId?: string;
  duracionId: string;
  tipoClienteId: string;
  celularCliente?: string;
  precioFinal?: string;
}

// Validación suave (CLAUDE.md Entrega 10, punto 2): dígitos, espacios y '+',
// entre 7 y 15 caracteres. Solo avisa — nunca bloquea el botón VENDER.
const CELULAR_VALIDO = /^[\d\s+]{7,15}$/;

function mensajeDeError(errorRespuesta: unknown): string {
  const valor = (errorRespuesta as { value?: { error?: { mensaje?: string } } } | undefined)?.value;
  return valor?.error?.mensaje ?? "No se pudo completar la operación.";
}

// Solo manipulación de texto, nunca aritmética con number: precioVenta llega
// como string ("Dinero: Decimal... nunca number flotante" — CLAUDE.md).
function formatearPesos(valor: string): string {
  const [entero, decimal] = valor.split(".");
  const conPuntos = entero.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return decimal ? `$${conPuntos},${decimal}` : `$${conPuntos}`;
}

// Suma de precios en centavos (BigInt), nunca Number: dos decimales de
// redondeo flotante en una suma visible de varios servicios sería un bug de
// plata, no solo de estética (CLAUDE.md — dinero nunca number flotante).
// Solo la usa la vista de EMPLEADO+ (multi-producto); VENDEDOR vende un
// ítem a la vez y no necesita sumar nada.
function centavos(valor: string): bigint {
  const [entero, decimal = ""] = valor.split(".");
  const decimalCentavos = (decimal + "00").slice(0, 2) || "00";
  return BigInt(entero || "0") * BigInt(100) + BigInt(decimalCentavos);
}

function sumarPesos(valores: string[]): string {
  const totalCentavos = valores.reduce((suma, valor) => suma + centavos(valor), BigInt(0));
  const enteroTotal = totalCentavos / BigInt(100);
  const decimalTotal = (totalCentavos % BigInt(100)).toString().padStart(2, "0");
  return decimalTotal === "00" ? enteroTotal.toString() : `${enteroTotal.toString()}.${decimalTotal}`;
}

function useMotorVender() {
  const [rol, setRol] = useState<Rol | null>(null);
  const [tiposCliente, setTiposCliente] = useState<Opcion[]>([]);
  const [duraciones, setDuraciones] = useState<Opcion[]>([]);
  const [celularCliente, setCelularCliente] = useState("");

  const [vendiendo, setVendiendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ventaRealizada, setVentaRealizada] = useState<VentaRealizada | null>(null);
  const [avisoVenta, setAvisoVenta] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);

  // Saldo propio del revendedor (null si usaSaldo es false): visible antes
  // de confirmar la venta, no solo en la barra superior.
  const [saldoPropio, setSaldoPropio] = useState<{ usaSaldo: boolean; saldo: string | null } | null>(null);

  const cargarSaldoPropio = useCallback(async () => {
    const { data } = await api.perfil.saldo.get();
    if (data) setSaldoPropio({ usaSaldo: data.usaSaldo, saldo: data.saldo });
  }, []);

  // Guarda síncrona contra doble envío: el estado `vendiendo` se actualiza
  // en el siguiente render, pero esta referencia se lee y escribe de
  // inmediato, así que dos clics rápidos en VENDER antes de ese render
  // nunca producen dos ventas.
  const enviandoRef = useRef(false);

  useEffect(() => {
    api.ventas["tipos-cliente"].get().then(({ data, error: errorRespuesta }) => {
      if (data) setTiposCliente(data.tiposCliente);
      // R4 — un VENDEDOR sin tipo de cliente marcado para revendedor recibe
      // 409 acá: se muestra, no se traga en silencio.
      else if (errorRespuesta) setError(mensajeDeError(errorRespuesta));
    });
    api.ventas.duraciones.get().then(({ data }) => {
      if (data) setDuraciones(data.duraciones);
    });
    api.perfil.get().then(({ data }) => {
      if (data) setRol(data.usuario.rol);
    });
    cargarSaldoPropio();
  }, [cargarSaldoPropio]);

  // Envía la venta al servidor. `alFallar` corre solo ante un fallo real de
  // la API (nunca cuando el envío se descarta por `enviandoRef`) — cada
  // vista lo usa para refrescar sus propias opciones/cupos tras el fallo,
  // igual que hacía la pantalla de hoy.
  const enviarVenta = useCallback(
    async (cuerpo: CuerpoVenta, alFallar?: () => void | Promise<void>) => {
      if (enviandoRef.current) return;
      enviandoRef.current = true;
      setVendiendo(true);
      setError(null);

      const { data, error: errorRespuesta } = await api.ventas.post(cuerpo);

      enviandoRef.current = false;
      setVendiendo(false);

      // `"venta" in data`: mismo patrón que usuarios/page.tsx y
      // empresas/page.tsx — Elysia no logra correlacionar los `set.status`
      // manuales con el `response` declarado, así que el tipo inferido del
      // POST mezcla las formas de éxito y error bajo un 200 implícito.
      if (errorRespuesta || !data || !("venta" in data) || !data.venta) {
        setError(mensajeDeError(errorRespuesta));
        await alFallar?.();
        return;
      }

      setVentaRealizada(data.venta);
      // La venta sí se registró (201); el aviso solo informa que se usó un
      // mensaje de respaldo porque la empresa no configuró su plantilla —
      // no es un error del camino de venta, y no debe perderse en silencio.
      setAvisoVenta("aviso" in data && data.aviso ? data.aviso.mensaje : null);
      if (saldoPropio?.usaSaldo) {
        window.dispatchEvent(new Event(EVENTO_SALDO_ACTUALIZADO));
        await cargarSaldoPropio();
      }
    },
    [saldoPropio, cargarSaldoPropio],
  );

  async function copiarMensaje() {
    if (!ventaRealizada) return;
    await navigator.clipboard.writeText(ventaRealizada.mensajeGenerado);
    setCopiado(true);
    setTimeout(() => setCopiado(false), 2000);
  }

  // Limpia lo que es común a ambas vistas tras "Nueva venta"; cada vista
  // limpia aparte lo que es suyo (filas, ítem elegido, selección de modo).
  function reiniciarComun() {
    setVentaRealizada(null);
    setAvisoVenta(null);
    setError(null);
    setCopiado(false);
    setCelularCliente("");
  }

  return {
    rol,
    tiposCliente,
    duraciones,
    celularCliente,
    setCelularCliente,
    vendiendo,
    error,
    setError,
    ventaRealizada,
    avisoVenta,
    copiado,
    copiarMensaje,
    saldoPropio,
    enviarVenta,
    reiniciarComun,
  };
}

type MotorVender = ReturnType<typeof useMotorVender>;

// Pantalla de éxito tras vender — idéntica para las dos vistas (ninguna
// decisión de rol vive aquí: `costo`/`utilidad` ya llegan ausentes del
// servidor para VENDEDOR por R4, el `if` de abajo no necesita saberlo).
function PantallaVentaRealizada({
  ventaRealizada,
  avisoVenta,
  copiado,
  onCopiar,
  onNuevaVenta,
}: {
  ventaRealizada: VentaRealizada;
  avisoVenta: string | null;
  copiado: boolean;
  onCopiar: () => void;
  onNuevaVenta: () => void;
}) {
  return (
    <div className="mx-auto max-w-xl space-y-6">
      <h1 className="titulo-pagina text-ink">Venta registrada</h1>

      {avisoVenta ? <Aviso variante="aviso">{avisoVenta}</Aviso> : null}

      <Tarjeta className="space-y-3">
        <div>
          <p className="etiqueta-dato">Código de compra</p>
          <p className="titulo-seccion text-ink">{ventaRealizada.codigoCompra}</p>
        </div>
        <p className="cuerpo text-ink-2">
          {ventaRealizada.nombreItem} · {ventaRealizada.nombreDuracion} · {ventaRealizada.nombreTipoCliente}
        </p>
        <div className="@container">
          <p className="etiqueta-dato">Precio</p>
          <p className="valor-dato text-ink">{formatearPesos(ventaRealizada.precioVenta)}</p>
        </div>
        {ventaRealizada.costo && ventaRealizada.utilidad ? (
          <p className="cuerpo text-ink-muted">
            Costo: {formatearPesos(ventaRealizada.costo)} · Utilidad: {formatearPesos(ventaRealizada.utilidad)}
          </p>
        ) : null}
      </Tarjeta>

      <Tarjeta className="space-y-3 bg-plano">
        <p className="etiqueta-dato">Mensaje para WhatsApp</p>
        <pre className="whitespace-pre-wrap rounded-control border border-borde bg-superficie p-4 font-mono text-sm text-ink">
          {ventaRealizada.mensajeGenerado}
        </pre>
      </Tarjeta>

      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <Boton variante="principal" tamano="lg" type="button" onClick={onCopiar} className="h-14 flex-1">
            <Copy />
            Copiar mensaje
          </Boton>
          {copiado ? (
            <Pastilla tono="bien" icono={Check}>
              Copiado
            </Pastilla>
          ) : null}
        </div>
        <Boton variante="contorno" type="button" onClick={onNuevaVenta} className="w-full">
          Nueva venta
        </Boton>
      </div>
    </div>
  );
}

export {
  useMotorVender,
  PantallaVentaRealizada,
  mensajeDeError,
  formatearPesos,
  sumarPesos,
  CELULAR_VALIDO,
  type Opcion,
  type VentaRealizada,
  type CuerpoVenta,
  type MotorVender,
};
