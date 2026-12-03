"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { es } from "date-fns/locale";
import { format, subDays } from "date-fns";
import { Receipt, Wallet, TrendingUp, MonitorPlay, ShoppingCart, CircleDollarSign, RefreshCw, RotateCcw } from "lucide-react";
import { api } from "@/lib/api";
import { contarCostosFaltantes, type CostosFaltantes } from "@/lib/costo-cero";
import { AvisoCostoFaltante } from "@/components/aviso-costo-faltante";
import { Tarjeta, TarjetaCabecera } from "@/components/ui/tarjeta";
import { TileDato } from "@/components/ui/tile-dato";
import { TarjetaAcceso } from "@/components/ui/tarjeta-acceso";
import { Aviso } from "@/components/ui/aviso";
import { PastillaEstado } from "@/components/ui/pastilla";
import { Boton } from "@/components/ui/boton";
import { GraficoBarras, type PuntoGrafico } from "@/components/ui/grafico-barras";
import { CargandoTiles, CargandoTarjeta, CargandoTabla } from "@/components/ui/cargando";
import { Tabla, TablaCabecera, TablaCuerpo, TablaFila, TablaCeldaCabecera, TablaCelda } from "@/components/ui/tabla";

interface VentaAdmin {
  id: string;
  codigoCompra: string;
  nombreItem: string;
  nombreTipoCliente: string;
  precioVenta: string;
  fechaVenta: string;
  anulada: boolean;
  vendedor: { id: string; nombre: string };
}

function formatearPesos(valor: string): string {
  const [entero, decimal] = valor.split(".");
  const conPuntos = entero.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return decimal ? `$${conPuntos},${decimal}` : `$${conPuntos}`;
}

function mensajeDeError(errorRespuesta: unknown): string {
  const valor = (errorRespuesta as { value?: { error?: { mensaje?: string } } } | undefined)?.value;
  return valor?.error?.mensaje ?? "No se pudo cargar el panel.";
}

export default function DashboardClientePanel() {
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [totalesHoy, setTotalesHoy] = useState<{
    numeroVentas: number;
    ingresos: string;
    utilidad: string;
    perdidaGarantias: string;
  } | null>(null);
  const [pantallasLibres, setPantallasLibres] = useState(0);
  const [cuentasPorReiniciar, setCuentasPorReiniciar] = useState(0);
  const [costosFaltantes, setCostosFaltantes] = useState<CostosFaltantes | null>(null);
  const [ultimasVentas, setUltimasVentas] = useState<VentaAdmin[]>([]);
  const [datosGrafico, setDatosGrafico] = useState<PuntoGrafico[]>([]);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);

    const hoy = format(new Date(), "yyyy-MM-dd");
    const desdeGrafico = format(subDays(new Date(), 6), "yyyy-MM-dd");

    const [resTotales, resDisponibilidad, resListado, resPorReiniciar, resIngresosPorDia, costosFaltantesCargados] =
      await Promise.all([
        api.ventas.totales.get(),
        api.disponibilidad.get(),
        // "Últimas ventas" (slice de 10): sin filtro de fecha, esto sí es lo
        // que la paginación debe darle — las más recientes de toda la
        // empresa, ordenadas desc por fechaVenta (F4.13).
        api.ventas.listado.get({ query: { take: 10 } }),
        api.cuentas["por-reiniciar"].get(),
        // Corrección de bug: el gráfico "Ingresos de los últimos 7 días" ya
        // NO sale de filtrar en el cliente una lista paginada — ventas.listado
        // solo trae 25 filas por página y con más ventas que eso en el rango,
        // los días más viejos quedaban en cero. Ahora es un endpoint
        // agregado en la base, un día por fila, con ceros incluidos.
        api.ventas["ingresos-por-dia"].get({ query: { desde: desdeGrafico, hasta: hoy } }),
        contarCostosFaltantes(),
      ]);

    if (resTotales.error || !resTotales.data) {
      setCargando(false);
      setError(mensajeDeError(resTotales.error));
      return;
    }
    if (resDisponibilidad.error || !resDisponibilidad.data) {
      setCargando(false);
      setError(mensajeDeError(resDisponibilidad.error));
      return;
    }
    if (resListado.error || !resListado.data) {
      setCargando(false);
      setError(mensajeDeError(resListado.error));
      return;
    }
    if (resIngresosPorDia.error || !resIngresosPorDia.data) {
      setCargando(false);
      setError(mensajeDeError(resIngresosPorDia.error));
      return;
    }

    setTotalesHoy(resTotales.data.hoy);
    setPantallasLibres(resDisponibilidad.data.disponibilidad.reduce((acc, p) => acc + p.libres, 0));
    // F4.11 — no bloquea el resto del dashboard si falla: es un badge
    // informativo, no una cifra financiera.
    setCuentasPorReiniciar(resPorReiniciar.data?.cuentas.length ?? 0);
    setUltimasVentas(resListado.data.ventas);
    setDatosGrafico(
      resIngresosPorDia.data.dias.map((d) => ({
        // "YYYY-MM-DDT00:00:00" sin "Z": JS lo parsea como medianoche LOCAL,
        // no UTC — con "Z" (o sin hora), un usuario al oeste de Bogotá vería
        // el día anterior.
        etiqueta: format(new Date(`${d.dia}T00:00:00`), "EEE d", { locale: es }),
        monto: Number(d.ingresos),
        numeroVentas: d.numeroVentas,
      })),
    );
    setCostosFaltantes(costosFaltantesCargados);

    setCargando(false);
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  if (error) {
    return (
      <div className="mx-auto max-w-lg space-y-4 py-8">
        <Aviso variante="critico" titulo="No se pudo cargar el panel">
          {error}
        </Aviso>
        <Boton variante="contorno" onClick={cargar}>
          <RefreshCw />
          Reintentar
        </Boton>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="titulo-pagina text-ink">Panel</h1>

      {cargando ? (
        <CargandoTiles cantidad={4} />
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <TileDato etiqueta="Ventas de hoy" valor={totalesHoy?.numeroVentas ?? 0} icono={Receipt} />
          <TileDato etiqueta="Ingresos de hoy" valor={formatearPesos(totalesHoy?.ingresos ?? "0")} icono={Wallet} />
          <TileDato
          etiqueta="Utilidad de hoy"
          valor={formatearPesos(totalesHoy?.utilidad ?? "0")}
          icono={TrendingUp}
          subInfo={
            totalesHoy && Number(totalesHoy.perdidaGarantias) > 0
              ? `Pérdida por garantías: ${formatearPesos(totalesHoy.perdidaGarantias)}`
              : null
          }
        />
          <TileDato etiqueta="Pantallas disponibles" valor={pantallasLibres} icono={MonitorPlay} />
        </div>
      )}

      {!cargando ? <AvisoCostoFaltante datos={costosFaltantes} /> : null}

      {cargando ? (
        <CargandoTarjeta />
      ) : (
        <Tarjeta>
          <GraficoBarras titulo="Ingresos de los últimos 7 días" datos={datosGrafico} />
        </Tarjeta>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <TarjetaAcceso href="/vender" icono={ShoppingCart} titulo="Vender" descripcion="Registrar una venta" tono="primario" />
        <TarjetaAcceso href="/panel/cuentas" icono={MonitorPlay} titulo="Cuentas" descripcion="Gestionar cuentas e inventario" />
        <TarjetaAcceso
          href="/panel/cuentas/por-reiniciar"
          icono={RotateCcw}
          titulo="Cuentas por reiniciar"
          descripcion="Pantallas vencidas esperando cambio de contraseña"
          badge={cuentasPorReiniciar}
        />
        <TarjetaAcceso href="/panel/precios" icono={CircleDollarSign} titulo="Precios" descripcion="Editar la matriz de precios" />
      </div>

      <Tarjeta>
        <TarjetaCabecera
          titulo="Últimas ventas"
          accion={
            <Link href="/ventas" className="cuerpo font-medium text-secundario hover:underline">
              Ver todas
            </Link>
          }
        />
        {cargando ? (
          <CargandoTabla filas={5} columnas={5} />
        ) : ultimasVentas.length === 0 ? (
          <p className="cuerpo py-6 text-center text-ink-muted">Aún no hay ventas registradas.</p>
        ) : (
          <Tabla>
            <TablaCabecera>
              <tr>
                <TablaCeldaCabecera>Código</TablaCeldaCabecera>
                <TablaCeldaCabecera>Producto</TablaCeldaCabecera>
                <TablaCeldaCabecera>Vendedor</TablaCeldaCabecera>
                <TablaCeldaCabecera className="text-right">Precio</TablaCeldaCabecera>
                <TablaCeldaCabecera>Estado</TablaCeldaCabecera>
              </tr>
            </TablaCabecera>
            <TablaCuerpo>
              {ultimasVentas.map((venta) => (
                <TablaFila key={venta.id}>
                  <TablaCelda className="font-medium text-ink">{venta.codigoCompra}</TablaCelda>
                  <TablaCelda>
                    {venta.nombreItem} · {venta.nombreTipoCliente}
                  </TablaCelda>
                  <TablaCelda>{venta.vendedor.nombre}</TablaCelda>
                  <TablaCelda className="text-right tabular-nums">{formatearPesos(venta.precioVenta)}</TablaCelda>
                  <TablaCelda>
                    <PastillaEstado estado={venta.anulada ? "anulada" : "activo"} />
                  </TablaCelda>
                </TablaFila>
              ))}
            </TablaCuerpo>
          </Tabla>
        )}
      </Tarjeta>
    </div>
  );
}
