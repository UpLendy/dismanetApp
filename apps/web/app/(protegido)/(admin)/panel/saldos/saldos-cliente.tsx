"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Wallet } from "lucide-react";
import { api } from "@/lib/api";
import { Boton } from "@/components/ui/boton";
import { Campo, EntradaCampo } from "@/components/ui/campo";
import { Aviso } from "@/components/ui/aviso";
import { PanelLateral } from "@/components/ui/panel-lateral";
import { Dialogo } from "@/components/ui/dialogo";
import { EstadoVacio } from "@/components/ui/estado-vacio";
import { CargandoTabla } from "@/components/ui/cargando";
import { Tabla, TablaCabecera, TablaCuerpo, TablaFila, TablaCeldaCabecera, TablaCelda } from "@/components/ui/tabla";

interface Vendedor {
  id: string;
  nombre: string;
  saldo: string;
}

function mensajeDeError(errorRespuesta: unknown): string {
  const valor = (errorRespuesta as { value?: { error?: { mensaje?: string } } } | undefined)?.value;
  return valor?.error?.mensaje ?? "No se pudo completar la operación.";
}

// Solo manipulación de texto, nunca aritmética con number (CLAUDE.md).
// Duplicado a propósito, igual patrón que panel/usuarios/page.tsx.
function formatearPesos(valor: string): string {
  const [entero, decimal] = valor.split(".");
  const conPuntos = entero.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return decimal ? `$${conPuntos},${decimal}` : `$${conPuntos}`;
}

export default function SaldosCliente() {
  const [vendedores, setVendedores] = useState<Vendedor[]>([]);
  const [cargandoLista, setCargandoLista] = useState(true);
  const [errorLista, setErrorLista] = useState<string | null>(null);

  // Mismo flujo en dos pasos que panel/usuarios/page.tsx: el panel recoge
  // monto + nota, y solo al confirmar en el Dialogo (que nombra el monto y
  // el destinatario) se llama al API. Es dinero, no admite deshacer.
  const [cargandoSaldoPara, setCargandoSaldoPara] = useState<Vendedor | null>(null);
  const [montoCarga, setMontoCarga] = useState("");
  const [notaCarga, setNotaCarga] = useState("");
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [confirmandoCarga, setConfirmandoCarga] = useState<{ vendedor: Vendedor; monto: string; nota: string } | null>(
    null,
  );
  const [cargandoCarga, setCargandoCarga] = useState(false);

  async function cargarVendedores() {
    setCargandoLista(true);
    setErrorLista(null);
    const { data, error: errorRespuesta } = await api.usuarios.vendedores.get();
    setCargandoLista(false);
    if (errorRespuesta || !data) {
      setErrorLista(mensajeDeError(errorRespuesta));
      return;
    }
    setVendedores(data.vendedores);
  }

  useEffect(() => {
    cargarVendedores();
  }, []);

  function abrirCargarSaldo(vendedor: Vendedor) {
    setCargandoSaldoPara(vendedor);
    setMontoCarga("");
    setNotaCarga("");
    setErrorCarga(null);
  }

  function pedirConfirmacionCarga(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (!cargandoSaldoPara) return;
    setConfirmandoCarga({ vendedor: cargandoSaldoPara, monto: montoCarga, nota: notaCarga });
  }

  async function confirmarCarga() {
    if (!confirmandoCarga) return;
    setCargandoCarga(true);
    const { error: errorRespuesta } = await api
      .usuarios({ id: confirmandoCarga.vendedor.id })
      .saldo.cargar.post({ monto: confirmandoCarga.monto, nota: confirmandoCarga.nota || undefined });
    setCargandoCarga(false);

    if (errorRespuesta) {
      setConfirmandoCarga(null);
      setErrorCarga(mensajeDeError(errorRespuesta));
      return;
    }

    setConfirmandoCarga(null);
    setCargandoSaldoPara(null);
    cargarVendedores();
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="titulo-pagina text-ink">Recargar saldo</h1>
        <p className="cuerpo text-ink-muted">Revendedores de tu empresa y su saldo actual.</p>
      </div>

      {errorLista ? (
        <Aviso
          variante="critico"
          titulo="No se pudo cargar los revendedores"
          accion={
            <Boton variante="contorno" onClick={cargarVendedores}>
              Reintentar
            </Boton>
          }
        >
          {errorLista}
        </Aviso>
      ) : cargandoLista ? (
        <CargandoTabla filas={5} columnas={3} />
      ) : vendedores.length === 0 ? (
        <EstadoVacio icono={Wallet} titulo="No hay revendedores" descripcion="Todavía no hay ningún VENDEDOR en tu empresa." />
      ) : (
        <Tabla>
          <TablaCabecera>
            <tr>
              <TablaCeldaCabecera>Nombre</TablaCeldaCabecera>
              <TablaCeldaCabecera>Saldo</TablaCeldaCabecera>
              <TablaCeldaCabecera></TablaCeldaCabecera>
            </tr>
          </TablaCabecera>
          <TablaCuerpo>
            {vendedores.map((vendedor) => (
              <TablaFila key={vendedor.id}>
                <TablaCelda className="font-medium text-ink">{vendedor.nombre}</TablaCelda>
                <TablaCelda className="tabular-nums text-ink">{formatearPesos(vendedor.saldo)}</TablaCelda>
                <TablaCelda>
                  <div className="flex justify-end">
                    <Boton variante="contorno" tamano="sm" onClick={() => abrirCargarSaldo(vendedor)}>
                      <Wallet />
                      Cargar saldo
                    </Boton>
                  </div>
                </TablaCelda>
              </TablaFila>
            ))}
          </TablaCuerpo>
        </Tabla>
      )}

      <PanelLateral
        abierto={!!cargandoSaldoPara}
        onCambiarAbierto={(abierto) => !abierto && setCargandoSaldoPara(null)}
        titulo="Cargar saldo"
        descripcion={
          cargandoSaldoPara ? `Saldo actual de ${cargandoSaldoPara.nombre}: ${formatearPesos(cargandoSaldoPara.saldo)}` : undefined
        }
      >
        <form onSubmit={pedirConfirmacionCarga} className="space-y-4">
          {errorCarga ? <Aviso variante="critico">{errorCarga}</Aviso> : null}

          <Campo etiqueta="Monto a cargar" required ayuda="Se suma al saldo actual.">
            {(props) => (
              <EntradaCampo
                {...props}
                required
                inputMode="decimal"
                placeholder="50000"
                value={montoCarga}
                onChange={(e) => setMontoCarga(e.target.value)}
              />
            )}
          </Campo>

          <Campo etiqueta="Nota" ayuda="Opcional: de dónde viene este dinero.">
            {(props) => <EntradaCampo {...props} value={notaCarga} onChange={(e) => setNotaCarga(e.target.value)} />}
          </Campo>

          <div className="flex gap-2 pt-2">
            <Boton type="submit" variante="principal" className="flex-1">
              Continuar
            </Boton>
          </div>
        </form>
      </PanelLateral>

      <Dialogo
        abierto={!!confirmandoCarga}
        onCambiarAbierto={(abierto) => !abierto && setConfirmandoCarga(null)}
        titulo={
          confirmandoCarga
            ? `Cargar ${formatearPesos(confirmandoCarga.monto)} al saldo de ${confirmandoCarga.vendedor.nombre}`
            : ""
        }
        descripcion={
          confirmandoCarga
            ? `Saldo actual: ${formatearPesos(confirmandoCarga.vendedor.saldo)}.${confirmandoCarga.nota ? ` Nota: ${confirmandoCarga.nota}.` : ""} Esta operación queda registrada y no se puede deshacer.`
            : undefined
        }
        textoConfirmar="Cargar saldo"
        varianteConfirmar="principal"
        confirmando={cargandoCarga}
        onConfirmar={confirmarCarga}
      />
    </div>
  );
}
