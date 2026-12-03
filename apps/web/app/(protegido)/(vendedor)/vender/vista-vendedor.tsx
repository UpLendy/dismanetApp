"use client";

import { useCallback, useState } from "react";
import { Package, Tag, Tv } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Boton } from "@/components/ui/boton";
import { Tarjeta } from "@/components/ui/tarjeta";
import { Campo, EntradaCampo, SelectCampo } from "@/components/ui/campo";
import { Aviso } from "@/components/ui/aviso";
import { Dialogo } from "@/components/ui/dialogo";
import { LogoPlataforma } from "@/components/ui/logo-plataforma";
import {
  CELULAR_VALIDO,
  PantallaVentaRealizada,
  formatearPesos,
  mensajeDeError,
  type CuerpoVenta,
  type MotorVender,
} from "./motor-vender";

// Vista de VENDEDOR (F3.4): rediseño en tres pasos — modo, ítem (grilla con
// logo y disponibilidad), duración/precio. A diferencia de la vista de
// EMPLEADO+, aquí el tipo de cliente nunca se elige: el servidor ya lo
// resuelve siempre al tipo marcado paraVendedor=true (tipoClienteParaContexto,
// ver ventas.ts), así que motor.tiposCliente trae un único elemento — ese es
// el texto fijo del paso 3 (2.3). Tampoco hay descuento ni Garantía: ambos
// son requiereRol(EMPLEADO) en el servidor y no tienen lugar en este flujo.

interface PlataformaGrid {
  id: string;
  nombre: string;
  condiciones: string | null;
  logoUrl: string | null;
  pantallasLibres: number;
  tienePrecio: boolean;
}

interface ComponenteGrid {
  plataformaId: string;
  nombrePlataforma: string;
  logoUrl: string | null;
}

interface PaqueteGrid {
  id: string;
  nombre: string;
  esPromocion: boolean;
  componentes: ComponenteGrid[];
  armable: boolean;
  tienePrecio: boolean;
}

interface OpcionPrecio {
  duracionId: string;
  precioVenta: string;
}

type ItemSeleccionado =
  | { tipo: "UNIDAD"; id: string; nombre: string; logoUrl: string | null; condiciones: string | null; pantallasLibres: number }
  | { tipo: "PAQUETE"; id: string; nombre: string; componentes: ComponenteGrid[] };

type Modo = "UNIDAD" | "PAQUETE" | "PROMOCION";

const TONO_PILDORA = {
  UNIDAD: "border-primario-suave bg-primario-suave text-primario-texto",
  PAQUETE: "border-categoria-paquete-suave bg-categoria-paquete-suave text-categoria-paquete-texto",
  PROMOCION: "border-categoria-promocion-suave bg-categoria-promocion-suave text-categoria-promocion-texto",
} as const;

// Paso 1 (DISENO.md — "Tonos de categoría — /vender, paso 1"): pastilla
// grande con ícono + nombre + conteo. UNIDAD reutiliza el rojo de marca a
// propósito — es el tipo de venta más frecuente. PAQUETE/PROMOCIÓN usan los
// tonos de categoría nuevos, nunca los tokens de estado (--bien/--aviso/etc).
function PildoraModo({
  modo,
  icono: Icono,
  nombre,
  conteo,
  onClick,
}: {
  modo: Modo;
  icono: React.ComponentType<{ className?: string }>;
  nombre: string;
  conteo: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex flex-col items-center gap-2 rounded-tarjeta border px-4 py-6 text-center transition-opacity hover:opacity-80",
        TONO_PILDORA[modo],
      )}
    >
      <Icono className="size-8" />
      <span className="titulo-tarjeta">{nombre}</span>
      <span className="text-xs opacity-80">{conteo} disponible(s)</span>
    </button>
  );
}

// Paso 2 — tarjeta de la grilla (modo UNIDAD). Deshabilitada-con-motivo, no
// oculta (2.4): sin pantallas libres o sin precio configurado se ve, pero no
// se puede elegir.
function TarjetaPlataforma({ plataforma, onElegir }: { plataforma: PlataformaGrid; onElegir: () => void }) {
  const deshabilitada = plataforma.pantallasLibres === 0 || !plataforma.tienePrecio;
  const motivo = plataforma.pantallasLibres === 0 ? "Sin pantallas libres" : !plataforma.tienePrecio ? "Sin precio configurado" : null;

  return (
    <button
      type="button"
      disabled={deshabilitada}
      onClick={onElegir}
      title={motivo ?? undefined}
      className={cn(
        "flex flex-col items-center gap-1.5 rounded-tarjeta border border-borde p-2 text-center transition-colors",
        deshabilitada ? "cursor-not-allowed opacity-50" : "hover:bg-black/4 dark:hover:bg-white/5",
      )}
    >
      <LogoPlataforma logoUrl={plataforma.logoUrl} nombre={plataforma.nombre} className="size-10" />
      <span className="text-xs font-medium text-ink-muted">{plataforma.nombre}</span>
      <span className="text-xs text-ink-muted">{motivo ?? `${plataforma.pantallasLibres} libre(s)`}</span>
    </button>
  );
}

// Paso 2 — tarjeta de la grilla (modo PAQUETE/PROMOCIÓN). `armable` es
// independiente de la duración (lib/paquetes.ts): esta grilla nunca pregunta
// duración para decidir si mostrar el paquete.
function TarjetaPaquete({ paquete, onElegir }: { paquete: PaqueteGrid; onElegir: () => void }) {
  const deshabilitada = !paquete.armable || !paquete.tienePrecio;
  const motivo = !paquete.armable ? "Sin inventario para armarlo" : !paquete.tienePrecio ? "Sin precio configurado" : null;

  return (
    <button
      type="button"
      disabled={deshabilitada}
      onClick={onElegir}
      title={motivo ?? undefined}
      className={cn(
        "flex flex-col items-center gap-1.5 rounded-tarjeta border border-borde p-2 text-center transition-colors",
        deshabilitada ? "cursor-not-allowed opacity-50" : "hover:bg-black/4 dark:hover:bg-white/5",
      )}
    >
      <div className="flex -space-x-2">
        {paquete.componentes.map((c) => (
          <LogoPlataforma
            key={c.plataformaId}
            logoUrl={c.logoUrl}
            nombre={c.nombrePlataforma}
            className="size-10 border-2 border-superficie"
          />
        ))}
      </div>
      <span className="text-xs font-medium text-ink-muted">{paquete.nombre}</span>
      <span className="text-xs text-ink-muted">{motivo ?? "Disponible"}</span>
    </button>
  );
}

export default function VistaVendedor({ motor }: { motor: MotorVender }) {
  const [modo, setModo] = useState<Modo | null>(null);
  const [modalAbierto, setModalAbierto] = useState(false);
  const [busquedaModal, setBusquedaModal] = useState("");

  const [plataformasGrid, setPlataformasGrid] = useState<PlataformaGrid[]>([]);
  const [paquetesGrid, setPaquetesGrid] = useState<PaqueteGrid[]>([]);
  const [cargandoGrid, setCargandoGrid] = useState(true);

  const [itemSeleccionado, setItemSeleccionado] = useState<ItemSeleccionado | null>(null);
  const [opciones, setOpciones] = useState<OpcionPrecio[]>([]);
  const [cargandoOpciones, setCargandoOpciones] = useState(false);
  const [duracionId, setDuracionId] = useState("");

  const cargarGrid = useCallback(async () => {
    setCargandoGrid(true);
    const [plataformas, paquetes] = await Promise.all([api.ventas.plataformas.grid.get(), api.ventas.paquetes.grid.get()]);
    if (plataformas.data) setPlataformasGrid(plataformas.data.plataformas);
    if (paquetes.data) setPaquetesGrid(paquetes.data.paquetes);
    setCargandoGrid(false);
  }, []);

  // Carga la grilla una sola vez, en el primer clic a una pastilla —
  // evita una petición que el vendedor puede no llegar a usar si solo
  // entró a mirar, y así no compite con la carga de tipos-cliente/
  // duraciones/perfil/saldo que motor-vender.tsx ya dispara al montar.
  const [grillaCargada, setGrillaCargada] = useState(false);

  function elegirModo(nuevoModo: Modo) {
    setModo(nuevoModo);
    setModalAbierto(true);
    setBusquedaModal("");
    if (!grillaCargada) {
      setGrillaCargada(true);
      cargarGrid();
    }
  }

  // Tipo de cliente forzado (2.3): el servidor siempre resuelve al marcado
  // paraVendedor=true sin importar qué se mande, así que motor.tiposCliente
  // trae un único elemento — este es ese tipo, mostrado como texto fijo.
  const tipoClienteForzado = motor.tiposCliente[0] ?? null;

  const cargarOpciones = useCallback(
    async (item: ItemSeleccionado) => {
      if (!tipoClienteForzado) return;
      setCargandoOpciones(true);
      // NO limpiar el error acá: también se llama tras un fallo de venta,
      // para refrescar precios/cupos — limpiarlo borraría el mensaje que
      // vender() acaba de poner.
      const query = { tipoClienteId: tipoClienteForzado.id };
      const { data, error: errorRespuesta } =
        item.tipo === "UNIDAD"
          ? await api.ventas.plataformas({ id: item.id }).opciones.get({ query })
          : await api.ventas.paquetes({ id: item.id }).opciones.get({ query });
      setCargandoOpciones(false);
      if (errorRespuesta || !data) {
        motor.setError(mensajeDeError(errorRespuesta));
        return;
      }
      setOpciones(data.opciones);
    },
    [tipoClienteForzado, motor],
  );

  function elegirPlataforma(p: PlataformaGrid) {
    const item: ItemSeleccionado = {
      tipo: "UNIDAD",
      id: p.id,
      nombre: p.nombre,
      logoUrl: p.logoUrl,
      condiciones: p.condiciones,
      pantallasLibres: p.pantallasLibres,
    };
    setItemSeleccionado(item);
    setModalAbierto(false);
    setOpciones([]);
    setDuracionId("");
    motor.setCelularCliente("");
    motor.setError(null);
    cargarOpciones(item);
  }

  function elegirPaquete(p: PaqueteGrid) {
    const item: ItemSeleccionado = { tipo: "PAQUETE", id: p.id, nombre: p.nombre, componentes: p.componentes };
    setItemSeleccionado(item);
    setModalAbierto(false);
    setOpciones([]);
    setDuracionId("");
    motor.setCelularCliente("");
    motor.setError(null);
    cargarOpciones(item);
  }

  function volverAPaso1() {
    setItemSeleccionado(null);
    setOpciones([]);
    setDuracionId("");
    motor.setCelularCliente("");
    motor.setError(null);
  }

  const itemsDelModal: (PlataformaGrid | PaqueteGrid)[] =
    modo === "UNIDAD" ? plataformasGrid : modo === "PAQUETE" ? paquetesGrid.filter((p) => !p.esPromocion) : modo === "PROMOCION" ? paquetesGrid.filter((p) => p.esPromocion) : [];

  const itemsFiltrados = busquedaModal.trim()
    ? itemsDelModal.filter((i) => i.nombre.toLowerCase().includes(busquedaModal.trim().toLowerCase()))
    : itemsDelModal;

  // Paso 3: la duración solo muestra las que de verdad tienen un precio
  // activo para el ítem elegido (ya resuelto al tipo de cliente forzado) —
  // nunca la lista completa del catálogo, que llevaría a un callejón sin
  // salida.
  const duracionIdsConPrecio = new Set(opciones.map((o) => o.duracionId));
  const duracionesDisponibles = motor.duraciones.filter((d) => duracionIdsConPrecio.has(d.id));
  const opcionElegida = opciones.find((o) => o.duracionId === duracionId) ?? null;

  const listoParaVender = !!itemSeleccionado && !!opcionElegida && !!tipoClienteForzado;

  async function vender() {
    if (!itemSeleccionado || !opcionElegida || !tipoClienteForzado) return;

    const celular = motor.celularCliente.trim() || undefined;
    const cuerpo: CuerpoVenta =
      itemSeleccionado.tipo === "UNIDAD"
        ? {
            tipoVenta: "UNIDAD",
            plataformas: [itemSeleccionado.id],
            duracionId,
            tipoClienteId: tipoClienteForzado.id,
            celularCliente: celular,
          }
        : {
            tipoVenta: "PAQUETE",
            paqueteId: itemSeleccionado.id,
            duracionId,
            tipoClienteId: tipoClienteForzado.id,
            celularCliente: celular,
          };

    // Alguien pudo agotar el inventario o desactivar el precio entre que se
    // cargó /opciones y este clic: si falla, refrescar para que la
    // combinación desaparezca o actualice su precio en vez de quedar
    // mostrando una que ya no existe.
    await motor.enviarVenta(cuerpo, () => cargarOpciones(itemSeleccionado));
  }

  function nuevaVenta() {
    motor.reiniciarComun();
    setModo(null);
    setItemSeleccionado(null);
    setOpciones([]);
    setDuracionId("");
  }

  if (motor.ventaRealizada) {
    return (
      <PantallaVentaRealizada
        ventaRealizada={motor.ventaRealizada}
        avisoVenta={motor.avisoVenta}
        copiado={motor.copiado}
        onCopiar={motor.copiarMensaje}
        onNuevaVenta={nuevaVenta}
      />
    );
  }

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <h1 className="titulo-pagina text-ink">Vender</h1>
        <p className="cuerpo text-ink-muted">El celular del cliente final es opcional.</p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <PildoraModo modo="UNIDAD" icono={Tv} nombre="Unidad" conteo={plataformasGrid.length} onClick={() => elegirModo("UNIDAD")} />
        <PildoraModo
          modo="PAQUETE"
          icono={Package}
          nombre="Paquete"
          conteo={paquetesGrid.filter((p) => !p.esPromocion).length}
          onClick={() => elegirModo("PAQUETE")}
        />
        <PildoraModo
          modo="PROMOCION"
          icono={Tag}
          nombre="Promoción"
          conteo={paquetesGrid.filter((p) => p.esPromocion).length}
          onClick={() => elegirModo("PROMOCION")}
        />
      </div>

      {itemSeleccionado ? (
        <Tarjeta className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            {itemSeleccionado.tipo === "UNIDAD" ? (
              <LogoPlataforma logoUrl={itemSeleccionado.logoUrl} nombre={itemSeleccionado.nombre} />
            ) : (
              <div className="flex -space-x-2">
                {itemSeleccionado.componentes.map((c) => (
                  <LogoPlataforma
                    key={c.plataformaId}
                    logoUrl={c.logoUrl}
                    nombre={c.nombrePlataforma}
                    className="size-8 border-2 border-superficie"
                  />
                ))}
              </div>
            )}
            <div>
              <p className="titulo-tarjeta text-ink">{itemSeleccionado.nombre}</p>
              {itemSeleccionado.tipo === "UNIDAD" ? (
                <p className="text-xs text-ink-muted">{itemSeleccionado.pantallasLibres} libre(s)</p>
              ) : null}
            </div>
          </div>
          <Boton variante="fantasma" tamano="sm" type="button" onClick={volverAPaso1}>
            Cambiar
          </Boton>
        </Tarjeta>
      ) : null}

      <Dialogo
        abierto={modalAbierto}
        onCambiarAbierto={setModalAbierto}
        titulo={modo === "UNIDAD" ? "Elige una plataforma" : modo === "PROMOCION" ? "Elige una promoción" : "Elige un paquete"}
        tamano="ancho"
        ocultarConfirmar
        onConfirmar={() => setModalAbierto(false)}
        // Siempre visible, en la fila del título: con la grilla dentro de la
        // zona con scroll, el buscador no puede vivir ahí o desaparecería al
        // bajar. No depende de itemsDelModal.length — un picker de productos
        // típico siempre ofrece buscar, no solo a partir de un umbral.
        extraTitulo={
          <EntradaCampo
            autoFocus
            value={busquedaModal}
            onChange={(e) => setBusquedaModal(e.target.value)}
            placeholder="Buscar…"
          />
        }
      >
        {cargandoGrid ? (
          <p className="cuerpo text-ink-muted">Cargando…</p>
        ) : itemsFiltrados.length === 0 ? (
          <p className="cuerpo text-ink-muted">
            {itemsDelModal.length === 0
              ? modo === "UNIDAD"
                ? "No hay plataformas activas."
                : modo === "PROMOCION"
                  ? "No hay promociones activas."
                  : "No hay paquetes activos."
              : "Ninguna coincide con la búsqueda."}
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {modo === "UNIDAD"
              ? (itemsFiltrados as PlataformaGrid[]).map((p) => (
                  <TarjetaPlataforma key={p.id} plataforma={p} onElegir={() => elegirPlataforma(p)} />
                ))
              : (itemsFiltrados as PaqueteGrid[]).map((p) => <TarjetaPaquete key={p.id} paquete={p} onElegir={() => elegirPaquete(p)} />)}
          </div>
        )}
      </Dialogo>

      {motor.error ? (
        <Aviso variante="critico" titulo="No se pudo completar la operación">
          {motor.error}
        </Aviso>
      ) : null}

      {itemSeleccionado ? (
        cargandoOpciones ? (
          <p className="cuerpo text-ink-muted">Cargando combinaciones de precio…</p>
        ) : opciones.length === 0 ? (
          <Aviso variante="info">
            {itemSeleccionado.tipo === "UNIDAD" ? "Esta plataforma" : "Este paquete"} no tiene combinaciones de precio
            configuradas.
          </Aviso>
        ) : (
          <>
            <Campo etiqueta="Tipo de cliente">
              {(props) => (
                <EntradaCampo {...props} type="text" value={tipoClienteForzado?.nombre ?? ""} disabled readOnly />
              )}
            </Campo>

            <Campo etiqueta="Duración">
              {(props) => (
                <SelectCampo {...props} value={duracionId} onChange={(e) => setDuracionId(e.target.value)}>
                  <option value="">Selecciona…</option>
                  {duracionesDisponibles.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.nombre}
                    </option>
                  ))}
                </SelectCampo>
              )}
            </Campo>

            {duracionId && !opcionElegida ? (
              <p className="text-xs text-ink-muted">No hay precio configurado para esa duración.</p>
            ) : null}

            {opcionElegida ? (
              <Tarjeta className="space-y-3">
                <div className="@container">
                  <p className="etiqueta-dato">Precio</p>
                  <p className="valor-dato text-ink">{formatearPesos(opcionElegida.precioVenta)}</p>
                </div>
                {motor.saldoPropio?.usaSaldo ? (
                  <div className="flex items-center justify-between border-t border-borde pt-3">
                    <span className="text-sm text-ink-2">Tu saldo</span>
                    <span className="tabular-nums text-sm font-medium text-ink">
                      {formatearPesos(motor.saldoPropio.saldo ?? "0")}
                    </span>
                  </div>
                ) : null}
              </Tarjeta>
            ) : null}

            <Campo
              etiqueta="Celular del cliente (opcional)"
              error={
                motor.celularCliente.trim() && !CELULAR_VALIDO.test(motor.celularCliente.trim())
                  ? "Revisa el formato: solo dígitos, espacios y '+', entre 7 y 15 caracteres."
                  : null
              }
            >
              {(props) => (
                <EntradaCampo
                  {...props}
                  type="tel"
                  placeholder="Ej. 3001234567"
                  value={motor.celularCliente}
                  onChange={(e) => motor.setCelularCliente(e.target.value)}
                />
              )}
            </Campo>

            <Boton
              variante="principal"
              type="button"
              disabled={!listoParaVender || motor.vendiendo}
              onClick={vender}
              className="h-14 w-full text-base"
            >
              {motor.vendiendo ? "Vendiendo…" : "Vender"}
            </Boton>
          </>
        )
      ) : null}
    </div>
  );
}
