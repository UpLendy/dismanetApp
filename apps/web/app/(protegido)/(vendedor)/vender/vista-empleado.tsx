"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, ShieldAlert, Trash2, Wallet } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { satisfaceRol } from "@/lib/rol";
import { Boton } from "@/components/ui/boton";
import { Tarjeta } from "@/components/ui/tarjeta";
import { Campo, EntradaCampo, SelectCampo, idUnico } from "@/components/ui/campo";
import { Aviso } from "@/components/ui/aviso";
import {
  CELULAR_VALIDO,
  PantallaVentaRealizada,
  formatearPesos,
  mensajeDeError,
  sumarPesos,
  type CuerpoVenta,
  type MotorVender,
} from "./motor-vender";

// Vista de EMPLEADO/ADMIN/SUPER_ADMIN (F3.4): la pantalla de /vender de
// siempre, sin cambios de comportamiento — solo el estado y las
// operaciones que comparte con la vista de VENDEDOR salieron a
// motor-vender.tsx. Multi-producto, descuento y Garantía siguen siendo
// exclusivos de este rol, igual que hoy (requiereRol(EMPLEADO) en el
// servidor); por eso esta vista nunca recibe rol === "VENDEDOR" y no
// necesita la rama que la pantalla única de antes sí tenía para ese caso.

interface PlataformaDisponible {
  id: string;
  nombre: string;
  condiciones: string | null;
  pantallasLibres: number;
  // F4.11 — pantallas vencidas esperando que ADMIN reinicie la cuenta. Sin
  // mostrar esto, una plataforma en 0 libres se ve igual que una sin
  // pantallas de verdad, y el vendedor no tiene forma de saber que es
  // temporal.
  pantallasPorReiniciar?: number;
  precioVenta: string;
}

interface PaqueteDisponible {
  id: string;
  nombre: string;
  precioVenta: string;
  esPromocion: boolean;
}

type ProductoDisponible = PlataformaDisponible | PaqueteDisponible;

function esPlataforma(p: ProductoDisponible): p is PlataformaDisponible {
  return "pantallasLibres" in p;
}

// F4.11 — una plataforma en 0 libres con pantallas por reiniciar no es
// "sin inventario": es temporal hasta que ADMIN reinicie la cuenta. Mostrar
// ambas cifras evita que el vendedor la confunda con un producto muerto.
function textoDisponibilidad(p: PlataformaDisponible): string {
  return p.pantallasPorReiniciar !== undefined && p.pantallasPorReiniciar > 0
    ? `${p.pantallasLibres} libre(s) · ${p.pantallasPorReiniciar} por reiniciar`
    : `${p.pantallasLibres} libre(s)`;
}

type Modo = "UNIDAD" | "PAQUETE" | "PROMOCION";

// Una fila = un servicio dentro de una venta UNIDAD (F4.4). Repetir la misma
// plataformaId en dos filas es válido (pide dos pantallas de esa
// plataforma) — por eso se identifican por `key`, no por `plataformaId`.
interface FilaUnidad {
  key: string;
  plataformaId: string;
}

function filaVacia(): FilaUnidad {
  return { key: idUnico("fila"), plataformaId: "" };
}

function PestanaModo({
  activo,
  deshabilitado,
  titulo,
  onClick,
  children,
}: {
  activo: boolean;
  deshabilitado?: boolean;
  titulo?: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={deshabilitado}
      aria-pressed={activo}
      title={titulo}
      className={cn(
        // 3 pestañas: en móvil, selector segmentado de ancho completo
        // (flex-1, mismo texto 14px) con menos padding horizontal que en
        // sm: para que "Promoción" no desborde.
        "flex-1 rounded-control border px-2 py-3 text-sm font-semibold transition-colors sm:flex-none sm:px-8",
        deshabilitado
          ? "cursor-not-allowed border-borde bg-superficie text-ink-muted opacity-60"
          : activo
            ? "border-primario-suave bg-primario-suave text-primario-texto"
            : "border-borde bg-superficie text-ink-2 hover:bg-black/4 dark:hover:bg-white/5",
      )}
    >
      {children}
    </button>
  );
}

export default function VistaEmpleado({ motor }: { motor: MotorVender }) {
  const router = useRouter();

  // Arranca en UNIDAD: es la pantalla de más prisa del sistema y abrir sin
  // modo deja al vendedor viendo tres pestañas, ningún formulario y un botón
  // muerto. Con dos pestañas venía seleccionado; se perdió al entrar la
  // tercera. El tipo sigue admitiendo null porque elegirModo lo usa.
  const [modo, setModo] = useState<Modo | null>("UNIDAD");
  const [tipoClienteId, setTipoClienteId] = useState("");
  const [duracionId, setDuracionId] = useState("");
  const [productoId, setProductoId] = useState("");

  // F4.4: solo para modo UNIDAD. Paquete y Promoción siguen con un único
  // producto (productoId) — esa parte del formulario no cambia.
  const [filasUnidad, setFilasUnidad] = useState<FilaUnidad[]>(() => [filaVacia()]);
  const [precioFinalTexto, setPrecioFinalTexto] = useState("");

  const [productos, setProductos] = useState<ProductoDisponible[]>([]);
  const [cargandoOpciones, setCargandoOpciones] = useState(false);

  // F4.6: Garantía es una operación, no un producto — NO entra en `Modo`
  // (ese tipo significa "qué categoría de producto"). Vive en su propio
  // estado: abierta/cerrada, la respuesta a "¿está en el sistema?" (null =
  // sin responder) y el valor del campo de búsqueda.
  const [garantiaAbierta, setGarantiaAbierta] = useState(false);
  const [garantiaEnSistema, setGarantiaEnSistema] = useState<boolean | null>(null);
  const [garantiaValor, setGarantiaValor] = useState("");

  // Paquete y Promoción son la misma categoría de producto a efectos de la
  // petición: un solo endpoint (`/ventas/paquetes`), una sola petición. El
  // frontend reparte el resultado por `esPromocion` (ver productosVisibles).
  // Esto también evita refetch al alternar entre esas dos pestañas.
  const categoria: "UNIDAD" | "PAQUETE" | null = modo === "UNIDAD" ? "UNIDAD" : modo ? "PAQUETE" : null;

  const cargarOpciones = useCallback(async () => {
    if (!categoria || !tipoClienteId || !duracionId) return;
    setCargandoOpciones(true);
    // NO limpiar el error acá. Esta función también se llama después de que
    // una venta falla, para refrescar cupos; si limpiara, borraría el mensaje
    // que vender() acaba de poner y la venta fallaría en silencio. Limpiar al
    // cambiar de selección es responsabilidad del efecto de abajo.
    const query = { duracionId, tipoClienteId };

    if (categoria === "UNIDAD") {
      const { data, error: errorRespuesta } = await api.ventas.plataformas.get({ query });
      setCargandoOpciones(false);
      if (errorRespuesta || !data) {
        motor.setError(mensajeDeError(errorRespuesta));
        return;
      }
      setProductos(data.plataformas);
    } else {
      const { data, error: errorRespuesta } = await api.ventas.paquetes.get({ query });
      setCargandoOpciones(false);
      if (errorRespuesta || !data) {
        motor.setError(mensajeDeError(errorRespuesta));
        return;
      }
      setProductos(data.paquetes);
    }
  }, [categoria, tipoClienteId, duracionId, motor]);

  useEffect(() => {
    setProductos([]);
    setProductoId("");
    setFilasUnidad([filaVacia()]);
    setPrecioFinalTexto("");
    motor.setError(null);
    cargarOpciones();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cargarOpciones]);

  function elegirModo(nuevoModo: Modo) {
    // Paquete <-> Promoción comparten categoría: conservar tipo de cliente,
    // duración y la lista ya cargada (no hace falta refetch ni vaciar el
    // formulario). Entrar o salir de Unidad sí reinicia todo.
    const mismaCategoria = modo !== null && modo !== "UNIDAD" && nuevoModo !== "UNIDAD";
    setModo(nuevoModo);
    setProductoId("");
    setFilasUnidad([filaVacia()]);
    setPrecioFinalTexto("");
    motor.setError(null);
    if (!mismaCategoria) {
      setTipoClienteId("");
      setDuracionId("");
      setProductos([]);
    }
  }

  // F4.6 — abre/cierra el tile de Garantía sin tocar `modo`: es una
  // operación distinta, no una cuarta pestaña de producto. Cerrarlo
  // (segundo clic) limpia la respuesta y el campo para la próxima vez.
  function alternarGarantia() {
    setGarantiaAbierta((abierta) => {
      const siguiente = !abierta;
      if (!siguiente) {
        setGarantiaEnSistema(null);
        setGarantiaValor("");
      }
      return siguiente;
    });
  }

  // La venta fue hecha por fuera del sistema: no hay fila que buscar, abre
  // directo el diálogo de garantía externa en /pantallas-vendidas.
  function elegirGarantiaExterna() {
    router.push("/pantallas-vendidas?garantiaExterna=1");
  }

  // Un solo campo para código de compra o correo de cuenta (spec F4.6): se
  // decide cuál enviar por la forma del valor, un correo siempre tiene '@'
  // y un código de compra nunca lo tiene. routes/garantias.ts ya acepta
  // ambos por `contains` insensible a mayúsculas.
  function continuarGarantiaEnSistema() {
    const valor = garantiaValor.trim();
    if (!valor) return;
    const parametro = valor.includes("@") ? "correoCuenta" : "codigoCompra";
    router.push(`/pantallas-vendidas?${parametro}=${encodeURIComponent(valor)}`);
  }

  // Un paquete aparece en una sola pestaña: Paquete lista esPromocion=false,
  // Promoción lista esPromocion=true. En Unidad, productos ya son solo
  // plataformas.
  const productosVisibles: ProductoDisponible[] =
    modo === "PAQUETE"
      ? productos.filter((p) => !esPlataforma(p) && !p.esPromocion)
      : modo === "PROMOCION"
        ? productos.filter((p) => !esPlataforma(p) && p.esPromocion)
        : productos;

  // Deshabilitar la pestaña Promoción solo cuando ya se intentó cargar la
  // categoría Paquete con un tipo de cliente y duración elegidos y el
  // resultado no trajo ninguna promoción: antes de eso no hay evidencia
  // para deshabilitarla (podría tenerla con otra combinación).
  const promocionSinOpciones =
    categoria === "PAQUETE" &&
    tipoClienteId !== "" &&
    duracionId !== "" &&
    !cargandoOpciones &&
    productos.some((p) => !esPlataforma(p)) &&
    !productos.some((p) => !esPlataforma(p) && p.esPromocion);

  // Misma regla, en sentido contrario: si el día que no haya paquetes
  // normales (solo promociones), la pestaña Paquete se deshabilita igual.
  const paqueteSinOpciones =
    categoria === "PAQUETE" &&
    tipoClienteId !== "" &&
    duracionId !== "" &&
    !cargandoOpciones &&
    productos.some((p) => !esPlataforma(p)) &&
    !productos.some((p) => !esPlataforma(p) && !p.esPromocion);

  // F4.4: "renglón" cuenta cada fila elegida, repetidos incluidos — es la
  // misma cuenta que hace el servidor para decidir plantilla UNIDAD vs
  // PAQUETE y para exigir 2+ antes de aceptar un precio final.
  const filasCompletas = filasUnidad.filter((f) => f.plataformaId !== "");
  const esMultiProducto = modo === "UNIDAD" && filasCompletas.length >= 2;
  const puedeDescuento = motor.rol !== null && satisfaceRol(motor.rol, "EMPLEADO");

  // F4.6: mismo mecanismo que puedeDescuento — nombre propio porque es una
  // decisión distinta (mostrar el tile de Garantía, no el campo de precio
  // final). Las garantías son requiereRol(EMPLEADO) en el servidor (R4),
  // esto es solo ocultar lo que ya rechazaría un 403.
  const puedeGarantia = motor.rol !== null && satisfaceRol(motor.rol, "EMPLEADO");

  function plataformaPorId(id: string): PlataformaDisponible | undefined {
    const p = productos.find((prod) => prod.id === id);
    return p && esPlataforma(p) ? p : undefined;
  }

  const totalSugeridoTexto = sumarPesos(filasCompletas.map((f) => plataformaPorId(f.plataformaId)?.precioVenta ?? "0"));

  // Vista de un solo producto: la misma tarjeta de siempre, ya sea un único
  // servicio en modo Unidad, un paquete o una promoción. En 2+ renglones de
  // Unidad no hay "un" producto que mostrar — ver el resumen más abajo.
  const productoSeleccionado: ProductoDisponible | null =
    modo === "UNIDAD"
      ? filasCompletas.length === 1
        ? productosVisibles.find((p) => p.id === filasCompletas[0]!.plataformaId) ?? null
        : null
      : (productosVisibles.find((p) => p.id === productoId) ?? null);

  const listoParaVender =
    modo === "UNIDAD" ? filasUnidad.length > 0 && filasUnidad.every((f) => f.plataformaId !== "") : !!productoSeleccionado;

  function agregarFila() {
    setFilasUnidad((filas) => [...filas, filaVacia()]);
  }

  function quitarFila(key: string) {
    // Nunca deja la lista en cero: siempre hay al menos una fila que llenar.
    setFilasUnidad((filas) => (filas.length > 1 ? filas.filter((f) => f.key !== key) : filas));
  }

  function actualizarFila(key: string, plataformaId: string) {
    setFilasUnidad((filas) => filas.map((f) => (f.key === key ? { ...f, plataformaId } : f)));
  }

  async function vender() {
    if (!listoParaVender) return;

    const celular = motor.celularCliente.trim() || undefined;
    const precioFinalRecortado = precioFinalTexto.trim();
    const incluirPrecioFinal = esMultiProducto && puedeDescuento && precioFinalRecortado !== "";

    const cuerpo: CuerpoVenta =
      modo === "UNIDAD"
        ? {
            tipoVenta: "UNIDAD",
            plataformas: filasCompletas.map((f) => f.plataformaId),
            duracionId,
            tipoClienteId,
            celularCliente: celular,
            ...(incluirPrecioFinal ? { precioFinal: precioFinalRecortado } : {}),
          }
        : {
            tipoVenta: "PAQUETE",
            paqueteId: (productoSeleccionado as PaqueteDisponible).id,
            duracionId,
            tipoClienteId,
            celularCliente: celular,
          };

    // Alguien pudo agotar el inventario entre que se cargó la lista y este
    // clic: si falla, refrescar para que la opción desaparezca o actualice
    // su contador en vez de quedar mostrando un cupo que ya no existe.
    await motor.enviarVenta(cuerpo, cargarOpciones);
  }

  function nuevaVenta() {
    motor.reiniciarComun();
    setModo(null);
    setTipoClienteId("");
    setDuracionId("");
    setProductoId("");
    setFilasUnidad([filaVacia()]);
    setPrecioFinalTexto("");
    setProductos([]);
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

      <div className="flex gap-2">
        <PestanaModo activo={modo === "UNIDAD"} onClick={() => elegirModo("UNIDAD")}>
          Unidad
        </PestanaModo>
        <PestanaModo
          activo={modo === "PAQUETE"}
          deshabilitado={paqueteSinOpciones}
          titulo={paqueteSinOpciones ? "No hay paquetes activos con precio para esta combinación." : undefined}
          onClick={() => elegirModo("PAQUETE")}
        >
          Paquete
        </PestanaModo>
        <PestanaModo
          activo={modo === "PROMOCION"}
          deshabilitado={promocionSinOpciones}
          titulo={promocionSinOpciones ? "No hay promociones activas con precio para esta combinación." : undefined}
          onClick={() => elegirModo("PROMOCION")}
        >
          Promoción
        </PestanaModo>
      </div>

      {promocionSinOpciones ? (
        <p className="text-xs text-ink-muted">
          No hay promociones activas con precio para el tipo de cliente y la duración elegidos.
        </p>
      ) : null}

      {puedeGarantia ? (
        <div className="space-y-3 border-t border-borde pt-4">
          <Boton variante="contorno" type="button" onClick={alternarGarantia} className="w-full sm:w-auto">
            <ShieldAlert className="size-4" />
            Garantía
          </Boton>

          {garantiaAbierta ? (
            <Tarjeta className="space-y-3">
              <p className="titulo-tarjeta text-ink">¿La venta está en el sistema?</p>
              {garantiaEnSistema === null ? (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Boton variante="contorno" type="button" onClick={() => setGarantiaEnSistema(true)} className="flex-1">
                    Sí
                  </Boton>
                  <Boton variante="contorno" type="button" onClick={elegirGarantiaExterna} className="flex-1">
                    No, fue una venta hecha por fuera
                  </Boton>
                </div>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    continuarGarantiaEnSistema();
                  }}
                  className="space-y-3"
                >
                  <Campo etiqueta="Código de compra o correo de la cuenta">
                    {(props) => (
                      <EntradaCampo
                        {...props}
                        type="text"
                        placeholder="DIS995865 o cuenta@correo.com"
                        value={garantiaValor}
                        onChange={(e) => setGarantiaValor(e.target.value)}
                      />
                    )}
                  </Campo>
                  <div className="flex gap-2">
                    <Boton variante="contorno" type="button" onClick={() => setGarantiaEnSistema(null)}>
                      Atrás
                    </Boton>
                    <Boton variante="secundario" type="submit" disabled={!garantiaValor.trim()} className="flex-1">
                      Buscar
                    </Boton>
                  </div>
                </form>
              )}
            </Tarjeta>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Campo etiqueta="Tipo de cliente">
            {(props) => (
              <SelectCampo {...props} value={tipoClienteId} onChange={(e) => setTipoClienteId(e.target.value)}>
                <option value="">Selecciona…</option>
                {motor.tiposCliente.map((tc) => (
                  <option key={tc.id} value={tc.id}>
                    {tc.nombre}
                  </option>
                ))}
              </SelectCampo>
            )}
          </Campo>

          <Campo etiqueta="Duración">
            {(props) => (
              <SelectCampo {...props} value={duracionId} onChange={(e) => setDuracionId(e.target.value)}>
                <option value="">Selecciona…</option>
                {motor.duraciones.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.nombre}
                  </option>
                ))}
              </SelectCampo>
            )}
          </Campo>
        </div>

        {modo === "UNIDAD" ? (
          <div className="space-y-3">
            {filasUnidad.map((fila, indice) => (
              <div key={fila.key} className="flex items-end gap-2">
                <Campo etiqueta={indice === 0 ? "Producto" : `Servicio ${indice + 1}`} className="flex-1">
                  {(props) => (
                    <SelectCampo
                      {...props}
                      value={fila.plataformaId}
                      disabled={!tipoClienteId || !duracionId || cargandoOpciones}
                      onChange={(e) => actualizarFila(fila.key, e.target.value)}
                    >
                      <option value="">{cargandoOpciones ? "Cargando…" : "Selecciona…"}</option>
                      {productosVisibles.map((p) => (
                        <option key={p.id} value={p.id} disabled={esPlataforma(p) && p.pantallasLibres === 0}>
                          {p.nombre}
                          {esPlataforma(p) ? ` — ${textoDisponibilidad(p)}` : ""}
                        </option>
                      ))}
                    </SelectCampo>
                  )}
                </Campo>
                {filasUnidad.length > 1 ? (
                  <Boton
                    variante="contorno"
                    type="button"
                    aria-label="Quitar servicio"
                    onClick={() => quitarFila(fila.key)}
                    className="h-10 shrink-0 px-3"
                  >
                    <Trash2 className="size-4" />
                  </Boton>
                ) : null}
              </div>
            ))}

            <Boton
              variante="contorno"
              type="button"
              disabled={!tipoClienteId || !duracionId || cargandoOpciones}
              onClick={agregarFila}
              className="w-full"
            >
              <Plus className="size-4" />
              Agregar otro servicio
            </Boton>
          </div>
        ) : (
          <Campo etiqueta="Producto">
            {(props) => (
              <SelectCampo
                {...props}
                value={productoId}
                disabled={!tipoClienteId || !duracionId || cargandoOpciones}
                onChange={(e) => setProductoId(e.target.value)}
              >
                <option value="">{cargandoOpciones ? "Cargando…" : "Selecciona…"}</option>
                {productosVisibles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.nombre}
                    {esPlataforma(p) ? ` — ${p.pantallasLibres} libre(s)` : ""}
                  </option>
                ))}
              </SelectCampo>
            )}
          </Campo>
        )}
      </div>

      {motor.error ? (
        <Aviso variante="critico" titulo="No se pudo completar la operación">
          {motor.error}
        </Aviso>
      ) : null}

      {modo && tipoClienteId && duracionId && !cargandoOpciones && productosVisibles.length === 0 ? (
        <Aviso variante="info">
          No hay {modo === "UNIDAD" ? "plataformas" : modo === "PROMOCION" ? "promociones" : "paquetes"} disponibles
          para esta combinación.
        </Aviso>
      ) : null}

      {esMultiProducto ? (
        <Tarjeta className="space-y-3">
          <ul className="space-y-1">
            {filasCompletas.map((fila) => {
              const plataforma = plataformaPorId(fila.plataformaId);
              if (!plataforma) return null;
              return (
                <li key={fila.key} className="flex items-center justify-between gap-3 text-sm">
                  <span className="text-ink">{plataforma.nombre}</span>
                  <span className="tabular-nums text-ink-2">{formatearPesos(plataforma.precioVenta)}</span>
                </li>
              );
            })}
          </ul>
          <div className="@container flex items-center justify-between gap-3 border-t border-borde pt-3">
            <p className="etiqueta-dato shrink-0">Total sugerido</p>
            <p className="valor-dato min-w-0 text-ink">{formatearPesos(totalSugeridoTexto)}</p>
          </div>
          {motor.saldoPropio?.usaSaldo ? (
            <div className="flex items-center justify-between border-t border-borde pt-3">
              <span className="flex items-center gap-1.5 text-sm text-ink-2">
                <Wallet className="size-4" />
                Tu saldo
              </span>
              <span className="tabular-nums text-sm font-medium text-ink">
                {formatearPesos(motor.saldoPropio.saldo ?? "0")}
              </span>
            </div>
          ) : null}
          {puedeDescuento ? (
            <div className="border-t border-borde pt-3">
              <Campo
                etiqueta="Precio final (opcional)"
                ayuda={`Déjalo vacío para cobrar el sugerido, ${formatearPesos(totalSugeridoTexto)}.`}
              >
                {(props) => (
                  <EntradaCampo
                    {...props}
                    type="text"
                    inputMode="decimal"
                    placeholder={totalSugeridoTexto}
                    value={precioFinalTexto}
                    onChange={(e) => setPrecioFinalTexto(e.target.value)}
                  />
                )}
              </Campo>
            </div>
          ) : null}
        </Tarjeta>
      ) : productoSeleccionado ? (
        <Tarjeta className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <p className="titulo-tarjeta text-ink">{productoSeleccionado.nombre}</p>
            {esPlataforma(productoSeleccionado) ? (
              <span className="shrink-0 text-xs text-ink-muted">{textoDisponibilidad(productoSeleccionado)}</span>
            ) : null}
          </div>
          {esPlataforma(productoSeleccionado) && productoSeleccionado.condiciones ? (
            <p className="cuerpo text-ink-2">{productoSeleccionado.condiciones}</p>
          ) : null}
          <div className="@container">
            <p className="etiqueta-dato">Precio</p>
            <p className="valor-dato text-ink">{formatearPesos(productoSeleccionado.precioVenta)}</p>
          </div>
          {motor.saldoPropio?.usaSaldo ? (
            <div className="flex items-center justify-between border-t border-borde pt-3">
              <span className="flex items-center gap-1.5 text-sm text-ink-2">
                <Wallet className="size-4" />
                Tu saldo
              </span>
              <span className="tabular-nums text-sm font-medium text-ink">
                {formatearPesos(motor.saldoPropio.saldo ?? "0")}
              </span>
            </div>
          ) : null}
        </Tarjeta>
      ) : null}

      {modo ? (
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
      ) : null}

      <Boton
        variante="principal"
        type="button"
        disabled={!listoParaVender || motor.vendiendo}
        onClick={vender}
        className="h-14 w-full text-base"
      >
        {motor.vendiendo ? "Vendiendo…" : "Vender"}
      </Boton>
    </div>
  );
}
