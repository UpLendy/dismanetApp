"use client";

import * as React from "react";
import { AlertDialog } from "radix-ui";
import { cn } from "@/lib/utils";
import { Boton } from "@/components/ui/boton";

// Dialogo — DISENO.md §4. Confirmación de una acción que no admite deshacer.
// El título nombra exactamente lo que se va a hacer (nunca "¿Estás seguro?"
// suelto). `varianteConfirmar` es "destructivo" (contorno + texto primario)
// para desactivar/anular/eliminar, o "principal" (sólido) para una acción
// irreversible que no es destructiva, como cargar saldo.
function Dialogo({
  abierto,
  onCambiarAbierto,
  titulo,
  descripcion,
  textoConfirmar = "Confirmar",
  textoCancelar = "Cancelar",
  varianteConfirmar = "destructivo",
  confirmando = false,
  // F3.4 — el picker de ítems de VENDEDOR (paso 2 de /vender) reusa este
  // componente, pero ahí la selección ocurre al hacer clic en una tarjeta
  // de la grilla, no en un botón de confirmación aparte: con el footer de
  // siempre quedaría un "Confirmar" que no confirma nada. Puramente
  // aditivo — default false preserva el comportamiento de los 18 llamadores
  // existentes.
  ocultarConfirmar = false,
  tamano = "normal",
  extraTitulo,
  onConfirmar,
  children,
}: {
  abierto: boolean;
  onCambiarAbierto: (abierto: boolean) => void;
  titulo: string;
  /**
   * La frase que explica la acción. Es lo que un lector de pantalla anuncia
   * como descripción del diálogo, así que va texto, no interfaz: un campo o
   * un aviso van en `children`.
   */
  descripcion?: React.ReactNode;
  /** Contenido debajo de la descripción: campos, avisos. Si no cabe en
   * `max-h-[85vh]`, esta es la única zona con scroll — título y botones se
   * quedan siempre visibles. */
  children?: React.ReactNode;
  textoConfirmar?: string;
  textoCancelar?: string;
  varianteConfirmar?: "destructivo" | "principal";
  confirmando?: boolean;
  ocultarConfirmar?: boolean;
  /** "normal" (default, max-w-md) conserva el ancho de los 18 llamadores
   * existentes. "ancho" es solo para el picker de ítems de /vender —
   * una grilla de muchas columnas necesita más que una columna angosta. */
  tamano?: "normal" | "ancho";
  /** Contenido en la misma fila del título — p.ej. un buscador — que debe
   * quedar siempre visible y por eso vive fuera de la zona con scroll. */
  extraTitulo?: React.ReactNode;
  onConfirmar: () => void;
}) {
  return (
    <AlertDialog.Root open={abierto} onOpenChange={onCambiarAbierto}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/40 data-[state=open]:animate-in data-[state=open]:fade-in" />
        <AlertDialog.Content
          className={cn(
            // flex-col + max-h-[85vh]: con contenido más alto que la pantalla
            // (p.ej. 17 plataformas), antes el diálogo se desbordaba por
            // arriba y por abajo y el título/buscador quedaban fuera de
            // vista. Ahora solo el bloque de children hace scroll interno
            // (min-h-0 en el flex item es lo que permite que overflow-y-auto
            // funcione en vez de estirar el contenedor); título y botones
            // quedan fijos. Sin prop para esto: un diálogo corto no se
            // entera, y cualquiera con mucho contenido tenía este defecto
            // latente.
            "fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-tarjeta border border-borde bg-superficie shadow-tarjeta",
            tamano === "ancho" ? "max-w-4xl" : "max-w-md",
          )}
        >
          <div className="shrink-0 p-6 pb-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <AlertDialog.Title className="titulo-seccion text-ink">{titulo}</AlertDialog.Title>
              {extraTitulo ? <div className="w-full sm:w-72 sm:shrink-0">{extraTitulo}</div> : null}
            </div>
            {/* asChild + <div>: por defecto Radix renderiza la descripción como un
                <p>, y entonces cualquier bloque que le pase el llamador —otro
                <p>, un Aviso, un Campo— es HTML inválido y revienta la
                hidratación. Un <div> acepta lo que sea y conserva el
                aria-describedby. */}
            {descripcion ? (
              <AlertDialog.Description asChild>
                <div className="cuerpo mt-2 text-ink-2">{descripcion}</div>
              </AlertDialog.Description>
            ) : null}
          </div>
          {children ? <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 pb-2">{children}</div> : null}
          <div className="flex shrink-0 justify-end gap-2 p-6 pt-4">
            <AlertDialog.Cancel asChild>
              <Boton variante="contorno" type="button">
                {textoCancelar}
              </Boton>
            </AlertDialog.Cancel>
            {ocultarConfirmar ? null : (
              <Boton variante={varianteConfirmar} type="button" disabled={confirmando} onClick={onConfirmar}>
                {confirmando ? "Procesando…" : textoConfirmar}
              </Boton>
            )}
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export { Dialogo };
