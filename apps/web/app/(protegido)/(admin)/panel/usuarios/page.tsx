"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { Plus, Ban, RotateCcw, UserRound, Wallet, ChevronRight, KeyRound } from "lucide-react";
import { api } from "@/lib/api";
import { RANGO_ROL } from "@/lib/rol";
import { Boton } from "@/components/ui/boton";
import { Campo, EntradaCampo, SelectCampo } from "@/components/ui/campo";
import { Aviso } from "@/components/ui/aviso";
import { PastillaEstado, Pastilla } from "@/components/ui/pastilla";
import { PanelLateral } from "@/components/ui/panel-lateral";
import { Dialogo } from "@/components/ui/dialogo";
import { EstadoVacio } from "@/components/ui/estado-vacio";
import { CargandoTabla } from "@/components/ui/cargando";
import { Tabla, TablaCabecera, TablaCuerpo, TablaFila, TablaCeldaCabecera, TablaCelda } from "@/components/ui/tabla";

type Rol = "SUPER_ADMIN" | "ADMIN" | "EMPLEADO" | "VENDEDOR";

const AYUDA_ROL = "VENDEDOR revende con su propio saldo prepagado. EMPLEADO vende y crea cuentas sin saldo propio, como parte de tu equipo.";

interface Cargo {
  id: string;
  nombre: string;
  activo: boolean;
}

interface Usuario {
  id: string;
  nombre: string;
  email: string;
  rol: Rol;
  activo: boolean;
  usaSaldo: boolean;
  saldo: string;
  cargo: { id: string; nombre: string } | null;
}

function mensajeDeError(errorRespuesta: unknown): string {
  const valor = (errorRespuesta as { value?: { error?: { mensaje?: string } } } | undefined)?.value;
  return valor?.error?.mensaje ?? "No se pudo completar la operación.";
}

// Solo manipulación de texto, nunca aritmética con number (CLAUDE.md).
function formatearPesos(valor: string): string {
  const [entero, decimal] = valor.split(".");
  const conPuntos = entero.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return decimal ? `$${conPuntos},${decimal}` : `$${conPuntos}`;
}

export default function PaginaUsuarios() {
  const [usuarios, setUsuarios] = useState<Usuario[]>([]);
  const [cargandoLista, setCargandoLista] = useState(true);
  const [errorLista, setErrorLista] = useState<string | null>(null);
  const [errorFila, setErrorFila] = useState<string | null>(null);

  const [cargos, setCargos] = useState<Cargo[]>([]);

  const [panelAbierto, setPanelAbierto] = useState(false);
  const [nombre, setNombre] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [rol, setRol] = useState<Rol>("VENDEDOR");
  const [cargoId, setCargoId] = useState<string>("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [confirmandoDesactivar, setConfirmandoDesactivar] = useState<Usuario | null>(null);
  const [desactivando, setDesactivando] = useState(false);

  // Cargar saldo: el panel recoge monto + nota, y solo al confirmar en el
  // Dialogo (que nombra exactamente el monto y el destinatario) se llama al
  // API. Dos pasos a propósito — es dinero, no admite deshacer.
  const [cargandoSaldoPara, setCargandoSaldoPara] = useState<Usuario | null>(null);
  const [montoCarga, setMontoCarga] = useState("");
  const [notaCarga, setNotaCarga] = useState("");
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [confirmandoCarga, setConfirmandoCarga] = useState<{ usuario: Usuario; monto: string; nota: string } | null>(
    null,
  );
  const [cargandoCarga, setCargandoCarga] = useState(false);

  // Reasignar contraseña: quién soy yo decide a quién se le muestra el botón
  // (rango estrictamente mayor, nunca a mí mismo) — solo UX, el API ya hace
  // el control real (RANGO_INSUFICIENTE).
  const [actor, setActor] = useState<{ id: string; rol: Rol } | null>(null);

  const [reasignandoPasswordPara, setReasignandoPasswordPara] = useState<Usuario | null>(null);
  const [nuevaPassword, setNuevaPassword] = useState("");
  const [guardandoPassword, setGuardandoPassword] = useState(false);
  const [avisoEntregaPassword, setAvisoEntregaPassword] = useState<string | null>(null);

  async function cargarUsuarios() {
    setCargandoLista(true);
    setErrorLista(null);
    const { data, error: errorRespuesta } = await api.usuarios.get();
    setCargandoLista(false);
    if (errorRespuesta || !data) {
      setErrorLista(mensajeDeError(errorRespuesta));
      return;
    }
    setUsuarios(data.usuarios);
  }

  async function cargarCargos() {
    const { data } = await api.cargos.get();
    if (data) setCargos(data.cargos);
  }

  async function cargarActor() {
    const { data } = await api.auth.yo.get();
    if (data) setActor({ id: data.usuario.id, rol: data.usuario.rol });
  }

  useEffect(() => {
    cargarUsuarios();
    cargarCargos();
    cargarActor();
  }, []);

  function puedeReasignarPassword(usuario: Usuario): boolean {
    if (!actor || usuario.id === actor.id) return false;
    return RANGO_ROL[actor.rol] > RANGO_ROL[usuario.rol];
  }

  function abrirReasignarPassword(usuario: Usuario) {
    setNuevaPassword("");
    setReasignandoPasswordPara(usuario);
  }

  function cerrarReasignarPassword() {
    setNuevaPassword("");
    setReasignandoPasswordPara(null);
  }

  async function confirmarReasignarPassword() {
    if (!reasignandoPasswordPara) return;
    setGuardandoPassword(true);
    const { error: errorRespuesta } = await api
      .usuarios({ id: reasignandoPasswordPara.id })
      .contrasena.patch({ password: nuevaPassword });
    setGuardandoPassword(false);

    // Nunca queda en el input, haya ido bien o mal.
    const nombreObjetivo = reasignandoPasswordPara.nombre;
    setNuevaPassword("");
    setReasignandoPasswordPara(null);

    if (errorRespuesta) {
      setErrorFila(mensajeDeError(errorRespuesta));
      return;
    }

    setErrorFila(null);
    setAvisoEntregaPassword(
      `Contraseña reasignada para ${nombreObjetivo}. Entrégasela por fuera del sistema (de palabra, por teléfono o por un canal que no sea este panel) — no queda guardada ni visible aquí.`,
    );
    cargarUsuarios();
  }

  function abrirCrear() {
    setNombre("");
    setEmail("");
    setPassword("");
    setRol("VENDEDOR");
    setCargoId("");
    setError(null);
    setPanelAbierto(true);
  }

  async function crearUsuario(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    setGuardando(true);
    setError(null);
    const { data, error: errorRespuesta } = await api.usuarios.post({
      nombre,
      email,
      password,
      rol,
      cargoId: cargoId || null,
    });
    setGuardando(false);

    if (errorRespuesta || !data || !("usuario" in data) || !data.usuario) {
      setError(mensajeDeError(errorRespuesta));
      return;
    }

    setPanelAbierto(false);
    cargarUsuarios();
  }

  async function confirmarDesactivar() {
    if (!confirmandoDesactivar) return;
    setDesactivando(true);
    const { error: errorRespuesta } = await api.usuarios({ id: confirmandoDesactivar.id }).desactivar.patch();
    setDesactivando(false);
    if (errorRespuesta) {
      setErrorFila(mensajeDeError(errorRespuesta));
      setConfirmandoDesactivar(null);
      return;
    }
    setConfirmandoDesactivar(null);
    cargarUsuarios();
  }

  async function reactivar(id: string) {
    setErrorFila(null);
    const { error: errorRespuesta } = await api.usuarios({ id }).reactivar.patch();
    if (errorRespuesta) {
      setErrorFila(mensajeDeError(errorRespuesta));
      return;
    }
    cargarUsuarios();
  }

  async function cambiarRol(id: string, nuevoRol: Rol) {
    setErrorFila(null);
    const { error: errorRespuesta } = await api.usuarios({ id }).rol.patch({ rol: nuevoRol });
    if (errorRespuesta) {
      setErrorFila(mensajeDeError(errorRespuesta));
    }
    cargarUsuarios();
  }

  async function cambiarCargo(id: string, nuevoCargoId: string) {
    setErrorFila(null);
    const { error: errorRespuesta } = await api.usuarios({ id }).cargo.patch({ cargoId: nuevoCargoId || null });
    if (errorRespuesta) {
      setErrorFila(mensajeDeError(errorRespuesta));
    }
    cargarUsuarios();
  }

  // Siempre ofrece los cargos activos; si el usuario ya tiene asignado uno
  // que fue desactivado mientras tanto, se conserva en la lista para que no
  // desaparezca de su propia fila (desactivar un cargo no desasigna, F6.1).
  function opcionesCargoPara(usuario: Usuario): Cargo[] {
    if (usuario.cargo && !cargos.some((c) => c.id === usuario.cargo!.id)) {
      return [...cargos, { id: usuario.cargo.id, nombre: usuario.cargo.nombre, activo: false }];
    }
    return cargos;
  }

  function abrirCargarSaldo(usuario: Usuario) {
    setCargandoSaldoPara(usuario);
    setMontoCarga("");
    setNotaCarga("");
    setErrorCarga(null);
  }

  function pedirConfirmacionCarga(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (!cargandoSaldoPara) return;
    setConfirmandoCarga({ usuario: cargandoSaldoPara, monto: montoCarga, nota: notaCarga });
  }

  async function confirmarCarga() {
    if (!confirmandoCarga) return;
    setCargandoCarga(true);
    const { error: errorRespuesta } = await api
      .usuarios({ id: confirmandoCarga.usuario.id })
      .saldo.cargar.post({ monto: confirmandoCarga.monto, nota: confirmandoCarga.nota || undefined });
    setCargandoCarga(false);

    if (errorRespuesta) {
      setConfirmandoCarga(null);
      setErrorCarga(mensajeDeError(errorRespuesta));
      return;
    }

    setConfirmandoCarga(null);
    setCargandoSaldoPara(null);
    cargarUsuarios();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="titulo-pagina text-ink">Usuarios</h1>
          <p className="cuerpo text-ink-muted">Gestión de los ADMIN, EMPLEADO y VENDEDOR de la empresa.</p>
          <p className="text-xs text-ink-muted">{AYUDA_ROL}</p>
        </div>
        <Boton variante="principal" onClick={abrirCrear}>
          <Plus />
          Nuevo usuario
        </Boton>
      </div>

      {errorFila ? <Aviso variante="critico">{errorFila}</Aviso> : null}

      {avisoEntregaPassword ? (
        <Aviso variante="info" accion={<Boton variante="contorno" tamano="sm" onClick={() => setAvisoEntregaPassword(null)}>Entendido</Boton>}>
          {avisoEntregaPassword}
        </Aviso>
      ) : null}

      {errorLista ? (
        <Aviso
          variante="critico"
          titulo="No se pudo cargar los usuarios"
          accion={
            <Boton variante="contorno" onClick={cargarUsuarios}>
              Reintentar
            </Boton>
          }
        >
          {errorLista}
        </Aviso>
      ) : cargandoLista ? (
        <CargandoTabla filas={5} columnas={7} />
      ) : usuarios.length === 0 ? (
        <EstadoVacio
          icono={UserRound}
          titulo="Todavía no hay usuarios"
          descripcion="Crea el primer ADMIN, EMPLEADO o VENDEDOR de la empresa."
          accion={
            <Boton variante="principal" onClick={abrirCrear}>
              <Plus />
              Nuevo usuario
            </Boton>
          }
        />
      ) : (
        <Tabla>
          <TablaCabecera>
            <tr>
              <TablaCeldaCabecera className="sm:sticky sm:left-0 sm:z-20 sm:bg-superficie">Nombre</TablaCeldaCabecera>
              <TablaCeldaCabecera>Correo</TablaCeldaCabecera>
              <TablaCeldaCabecera>Rol</TablaCeldaCabecera>
              <TablaCeldaCabecera>Cargo</TablaCeldaCabecera>
              <TablaCeldaCabecera>Estado</TablaCeldaCabecera>
              <TablaCeldaCabecera>Saldo</TablaCeldaCabecera>
              <TablaCeldaCabecera></TablaCeldaCabecera>
            </tr>
          </TablaCabecera>
          <TablaCuerpo>
            {usuarios.map((usuario) => (
              <TablaFila key={usuario.id}>
                <TablaCelda className="font-medium text-ink sm:sticky sm:left-0 sm:z-10 sm:bg-superficie">
                  {usuario.nombre}
                </TablaCelda>
                <TablaCelda>{usuario.email}</TablaCelda>
                <TablaCelda>
                  {usuario.rol === "SUPER_ADMIN" ? (
                    <Pastilla tono="secundario">SUPER_ADMIN</Pastilla>
                  ) : (
                    <SelectCampo
                      value={usuario.rol}
                      onChange={(e) => cambiarRol(usuario.id, e.target.value as Rol)}
                      className="h-8 w-auto text-xs"
                    >
                      <option value="VENDEDOR">VENDEDOR</option>
                      <option value="EMPLEADO">EMPLEADO</option>
                      <option value="ADMIN">ADMIN</option>
                    </SelectCampo>
                  )}
                </TablaCelda>
                <TablaCelda>
                  <SelectCampo
                    value={usuario.cargo?.id ?? ""}
                    onChange={(e) => cambiarCargo(usuario.id, e.target.value)}
                    className="h-8 w-auto text-xs"
                  >
                    <option value="">Sin cargo</option>
                    {opcionesCargoPara(usuario).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.nombre}
                      </option>
                    ))}
                  </SelectCampo>
                </TablaCelda>
                <TablaCelda>
                  <PastillaEstado estado={usuario.activo ? "activo" : "inactivo"} />
                </TablaCelda>
                <TablaCelda>
                  {usuario.usaSaldo ? (
                    <span className="tabular-nums text-ink">{formatearPesos(usuario.saldo)}</span>
                  ) : (
                    <span className="text-ink-muted">—</span>
                  )}
                </TablaCelda>
                <TablaCelda>
                  <div className="flex justify-end gap-2">
                    {usuario.usaSaldo ? (
                      <>
                        <Boton variante="contorno" tamano="sm" onClick={() => abrirCargarSaldo(usuario)}>
                          <Wallet />
                          Cargar saldo
                        </Boton>
                        <Boton variante="contorno" tamano="sm" asChild>
                          <Link href={`/panel/usuarios/${usuario.id}`}>
                            Historial
                            <ChevronRight />
                          </Link>
                        </Boton>
                      </>
                    ) : null}
                    {puedeReasignarPassword(usuario) ? (
                      <Boton variante="contorno" tamano="sm" onClick={() => abrirReasignarPassword(usuario)}>
                        <KeyRound />
                        Reasignar contraseña
                      </Boton>
                    ) : null}
                    {usuario.activo ? (
                      <Boton variante="destructivo" tamano="sm" onClick={() => setConfirmandoDesactivar(usuario)}>
                        <Ban />
                        Desactivar
                      </Boton>
                    ) : (
                      <Boton variante="contorno" tamano="sm" onClick={() => reactivar(usuario.id)}>
                        <RotateCcw />
                        Reactivar
                      </Boton>
                    )}
                  </div>
                </TablaCelda>
              </TablaFila>
            ))}
          </TablaCuerpo>
        </Tabla>
      )}

      <PanelLateral abierto={panelAbierto} onCambiarAbierto={setPanelAbierto} titulo="Nuevo usuario">
        <form onSubmit={crearUsuario} className="space-y-4">
          {error ? <Aviso variante="critico">{error}</Aviso> : null}

          <Campo etiqueta="Nombre" required>
            {(props) => <EntradaCampo {...props} required value={nombre} onChange={(e) => setNombre(e.target.value)} />}
          </Campo>

          <Campo etiqueta="Correo" required>
            {(props) => (
              <EntradaCampo {...props} required type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            )}
          </Campo>

          <Campo etiqueta="Contraseña inicial" required>
            {(props) => (
              <EntradaCampo {...props} required type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
            )}
          </Campo>

          <Campo etiqueta="Rol" required ayuda={AYUDA_ROL}>
            {(props) => (
              <SelectCampo {...props} value={rol} onChange={(e) => setRol(e.target.value as Rol)}>
                <option value="VENDEDOR">VENDEDOR</option>
                <option value="EMPLEADO">EMPLEADO</option>
                <option value="ADMIN">ADMIN</option>
              </SelectCampo>
            )}
          </Campo>

          <Campo etiqueta="Cargo">
            {(props) => (
              <SelectCampo {...props} value={cargoId} onChange={(e) => setCargoId(e.target.value)}>
                <option value="">Sin cargo</option>
                {cargos
                  .filter((c) => c.activo)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.nombre}
                    </option>
                  ))}
              </SelectCampo>
            )}
          </Campo>

          <div className="flex gap-2 pt-2">
            <Boton type="submit" variante="principal" disabled={guardando} className="flex-1">
              {guardando ? "Creando…" : "Crear usuario"}
            </Boton>
          </div>
        </form>
      </PanelLateral>

      <PanelLateral
        abierto={!!cargandoSaldoPara}
        onCambiarAbierto={(abierto) => !abierto && setCargandoSaldoPara(null)}
        titulo="Cargar saldo"
        descripcion={cargandoSaldoPara ? `Saldo actual de ${cargandoSaldoPara.nombre}: ${formatearPesos(cargandoSaldoPara.saldo)}` : undefined}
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
            ? `Cargar ${formatearPesos(confirmandoCarga.monto)} al saldo de ${confirmandoCarga.usuario.nombre}`
            : ""
        }
        descripcion={
          confirmandoCarga
            ? `Saldo actual: ${formatearPesos(confirmandoCarga.usuario.saldo)}.${confirmandoCarga.nota ? ` Nota: ${confirmandoCarga.nota}.` : ""} Esta operación queda registrada y no se puede deshacer.`
            : undefined
        }
        textoConfirmar="Cargar saldo"
        varianteConfirmar="principal"
        confirmando={cargandoCarga}
        onConfirmar={confirmarCarga}
      />

      <Dialogo
        abierto={!!confirmandoDesactivar}
        onCambiarAbierto={(abierto) => !abierto && setConfirmandoDesactivar(null)}
        titulo={confirmandoDesactivar ? `Desactivar a ${confirmandoDesactivar.nombre}` : ""}
        descripcion="El usuario no podrá iniciar sesión hasta que lo reactives."
        textoConfirmar="Desactivar"
        confirmando={desactivando}
        onConfirmar={confirmarDesactivar}
      />

      <Dialogo
        abierto={!!reasignandoPasswordPara}
        onCambiarAbierto={(abierto) => !abierto && cerrarReasignarPassword()}
        titulo={reasignandoPasswordPara ? `Reasignar la contraseña de ${reasignandoPasswordPara.nombre}` : ""}
        descripcion="La contraseña anterior deja de funcionar de inmediato y las sesiones que esta persona tenga abiertas se cierran."
        textoConfirmar="Reasignar contraseña"
        varianteConfirmar="principal"
        confirmando={guardandoPassword}
        onConfirmar={confirmarReasignarPassword}
      >
        <Campo etiqueta="Contraseña nueva" required ayuda="Mínimo 8 caracteres. Entrégasela a la persona fuera de este sistema.">
          {(props) => (
            <EntradaCampo
              {...props}
              required
              minLength={8}
              type="password"
              autoComplete="new-password"
              value={nuevaPassword}
              onChange={(e) => setNuevaPassword(e.target.value)}
            />
          )}
        </Campo>
      </Dialogo>
    </div>
  );
}
