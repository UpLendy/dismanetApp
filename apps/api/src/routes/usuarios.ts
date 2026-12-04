import { Elysia, t } from "elysia";
import argon2 from "argon2";
import type { prismaRaw } from "../lib/prisma.ts";
import { prismaParaEmpresa, datosSinEmpresa } from "../lib/prisma-empresa.ts";
import { Prisma, Rol, TipoMovimientoSaldo } from "../generated/prisma/client.ts";
import { restriccionViolada } from "../lib/errores.ts";
import { requiereRol, RANGO_ROL } from "../plugins/guardas.ts";
import { bloquearUsuarioParaVenta } from "../lib/bloqueo-usuario.ts";

const esquemaError = t.Object({
  error: t.Object({ codigo: t.String(), mensaje: t.String() }),
});

// Dinero como string decimal (CLAUDE.md: nunca number flotante). Igual
// patrón que precios.ts, duplicado a propósito — son archivos sin relación.
const PATRON_DINERO_POSITIVO = /^\d+(\.\d{1,2})?$/;
const PATRON_DINERO_CON_SIGNO = /^-?\d+(\.\d{1,2})?$/;
const dineroPositivo = t.String({ pattern: PATRON_DINERO_POSITIVO.source });
const dineroConSigno = t.String({ pattern: PATRON_DINERO_CON_SIGNO.source });

const esquemaCargoAsignado = t.Union([t.Object({ id: t.String(), nombre: t.String() }), t.Null()]);

// Compartido por POST / (contraseña inicial) y PATCH /:id/contrasena
// (reasignación) — una sola regla de longitud, nunca duplicada.
const esquemaPassword = t.String({ minLength: 8 });

const esquemaUsuario = t.Object({
  id: t.String(),
  nombre: t.String(),
  email: t.String(),
  rol: t.Enum(Rol),
  activo: t.Boolean(),
  usaSaldo: t.Boolean(),
  saldo: t.String(),
  cargo: esquemaCargoAsignado,
  // F6.2: derivado (existe un turno suyo con inicio <= ahora < fin), nunca
  // una columna de la base — ver lib/turnos.ts. Opcional porque solo
  // GET /usuarios lo calcula; las demás rutas que devuelven esquemaUsuario
  // operan sobre un solo registro y no necesitan el estado "ahora mismo".
  enTurno: t.Optional(t.Boolean()),
});

// usaSaldo en la respuesta se deriva del rol, nunca de la columna Usuario.usaSaldo
// (que ya no se lee en código): el saldo es exclusivo de VENDEDOR desde que
// EMPLEADO existe como rol separado.
const respuestaUsuario = (
  usuario: {
    id: string;
    nombre: string;
    email: string;
    rol: Rol;
    activo: boolean;
    saldo: Prisma.Decimal;
    cargo: { id: string; nombre: string } | null;
  },
  enTurno?: boolean,
) => ({
  id: usuario.id,
  nombre: usuario.nombre,
  email: usuario.email,
  rol: usuario.rol,
  activo: usuario.activo,
  usaSaldo: usuario.rol === Rol.VENDEDOR,
  saldo: usuario.saldo.toString(),
  cargo: usuario.cargo,
  ...(enTurno !== undefined ? { enTurno } : {}),
});

const SELECT_CARGO = { cargo: { select: { id: true, nombre: true } } } as const;

// El cargo es el oficio, no el Rol — no concede ningún permiso (CLAUDE.md,
// F6.1). "Válido" significa: existe, de la misma empresa (prismaParaEmpresa
// ya lo garantiza al filtrar por empresaId) y activo al momento de
// asignarlo. Un cargo desactivado solo deja de ofrecerse para asignaciones
// NUEVAS; el que ya lo tiene no se ve afectado por esta función.
async function cargoEsValido(
  cliente: ReturnType<typeof prismaParaEmpresa<typeof prismaRaw>>,
  cargoId: string,
): Promise<boolean> {
  const cargo = await cliente.cargo.findFirst({ where: { id: cargoId, activo: true }, select: { id: true } });
  return cargo !== null;
}

const esquemaMovimientoSaldo = t.Object({
  id: t.String(),
  tipo: t.Enum(TipoMovimientoSaldo),
  monto: t.String(),
  saldoResultante: t.String(),
  ventaId: t.Union([t.String(), t.Null()]),
  nota: t.Union([t.String(), t.Null()]),
  creadoPorId: t.String(),
  // Nombre de quien hizo el movimiento: sin esto, un ADMIN revisando el
  // historial solo ve un cuid ilegible, y "queda registrado" no sirve como
  // control real de quién entregó la plata. Null solo si el autor queda
  // fuera del alcance R1 de esta empresa (p. ej. un SUPER_ADMIN, que no
  // tiene empresaId propio) — mismo caso límite que ya existía.
  creadoPorNombre: t.Union([t.String(), t.Null()]),
  createdAt: t.String(),
});

const respuestaMovimientoSaldo = (
  movimiento: {
    id: string;
    tipo: TipoMovimientoSaldo;
    monto: Prisma.Decimal;
    saldoResultante: Prisma.Decimal;
    ventaId: string | null;
    nota: string | null;
    creadoPorId: string;
    createdAt: Date;
  },
  creadoPorNombre: string | null,
) => ({
  id: movimiento.id,
  tipo: movimiento.tipo,
  monto: movimiento.monto.toString(),
  saldoResultante: movimiento.saldoResultante.toString(),
  ventaId: movimiento.ventaId,
  nota: movimiento.nota,
  creadoPorId: movimiento.creadoPorId,
  creadoPorNombre,
  createdAt: movimiento.createdAt.toISOString(),
});

// Un ADMIN nunca puede dejar su empresa sin ningún ADMIN activo: ni
// desactivando al último, ni cambiándole el rol a VENDEDOR. `excluirId` es
// el usuario sobre el que se está operando (se excluye del conteo de "los
// demás admins activos").
async function quedaSinAdminActivo(
  cliente: ReturnType<typeof prismaParaEmpresa<typeof prismaRaw>>,
  excluirId: string,
): Promise<boolean> {
  const otrosAdminsActivos = await cliente.usuario.count({
    where: { rol: Rol.ADMIN, activo: true, id: { not: excluirId } },
  });
  return otrosAdminsActivos === 0;
}

export const usuarios = new Elysia({ prefix: "/usuarios" })
  // El router abre en EMPLEADO para dos rutas mínimas (recargar saldo a un
  // VENDEDOR, y el listado acotado que esa pantalla necesita para
  // poblarse) y escala a ADMIN más abajo para todo lo demás — mismo
  // patrón de escalada a mitad de cadena que cuentas.ts y ventas.ts. Un
  // EMPLEADO NUNCA debe llegar a crear usuarios, cambiar roles/cargos,
  // desactivar o reasignar contraseñas: por eso esas rutas van después de
  // la segunda guarda, no antes.
  .use(requiereRol(Rol.EMPLEADO))
  .onBeforeHandle(({ contexto, set }) => {
    if (!contexto.empresaId) {
      set.status = 400;
      return {
        error: {
          codigo: "SIN_EMPRESA_ACTIVA",
          mensaje: "Selecciona una empresa antes de gestionar sus usuarios.",
        },
      };
    }
  })
  // Listado mínimo para la pantalla de recarga de un EMPLEADO: solo
  // VENDEDOR (los únicos con saldo) y solo los tres campos que esa
  // pantalla necesita. Nunca reutiliza GET /, que es ADMIN y devuelve
  // todo (email, rol, cargo, estado) de cualquier usuario de la empresa.
  .get(
    "/vendedores",
    async ({ contexto }) => {
      const cliente = prismaParaEmpresa(contexto.empresaId);
      const filas = await cliente.usuario.findMany({
        where: { rol: Rol.VENDEDOR },
        orderBy: { nombre: "asc" },
        select: { id: true, nombre: true, saldo: true },
      });
      return { vendedores: filas.map((f) => ({ id: f.id, nombre: f.nombre, saldo: f.saldo.toString() })) };
    },
    {
      response: {
        200: t.Object({
          vendedores: t.Array(t.Object({ id: t.String(), nombre: t.String(), saldo: t.String() })),
        }),
      },
    },
  )
  // Cargar saldo: mueve plata a favor del revendedor — plata que entró de
  // verdad, a diferencia del ajuste (corrección arbitraria, sigue siendo
  // solo ADMIN más abajo). Misma disciplina de bloqueo que la venta
  // (lib/bloqueo-usuario.ts) — bloquear la fila de Usuario antes de leer
  // su saldo, para no perder una carga concurrente con una venta o con
  // otra carga sobre el mismo usuario.
  //
  // "Nadie se recarga a sí mismo" no necesita un chequeo aparte: el
  // destinatario tiene que ser VENDEDOR (más abajo) y quien llega hasta
  // aquí es EMPLEADO o ADMIN — ningún usuario tiene los dos roles a la
  // vez, así que recargarse a sí mismo ya cae en USUARIO_SIN_SALDO.
  .post(
    "/:id/saldo/cargar",
    async ({ params, body, contexto, set }) => {
      const monto = new Prisma.Decimal(body.monto);
      if (!monto.greaterThan(0)) {
        set.status = 400;
        return { error: { codigo: "MONTO_INVALIDO", mensaje: "El monto a cargar debe ser mayor que cero." } };
      }

      const cliente = prismaParaEmpresa(contexto.empresaId);
      const resultado = await cliente.$transaction(async (tx) => {
        const usuarioBloqueado = await bloquearUsuarioParaVenta(tx, contexto.empresaId!, params.id);
        if (!usuarioBloqueado) return { tipo: "no_encontrado" as const };
        if (usuarioBloqueado.rol !== Rol.VENDEDOR) return { tipo: "sin_saldo" as const };

        const saldoResultante = usuarioBloqueado.saldo.plus(monto);
        await tx.movimientoSaldo.create({
          data: datosSinEmpresa<Prisma.MovimientoSaldoUncheckedCreateInput>({
            usuarioId: params.id,
            tipo: "CARGA",
            monto,
            saldoResultante,
            nota: body.nota,
            creadoPorId: contexto.usuarioId!,
          }),
        });
        const usuario = await tx.usuario.update({
          where: { id: params.id },
          data: { saldo: saldoResultante },
          include: SELECT_CARGO,
        });
        return { tipo: "ok" as const, usuario };
      });

      if (resultado.tipo === "no_encontrado") {
        set.status = 404;
        return { error: { codigo: "USUARIO_NO_ENCONTRADO", mensaje: "El usuario no existe." } };
      }
      if (resultado.tipo === "sin_saldo") {
        set.status = 409;
        return {
          error: { codigo: "USUARIO_SIN_SALDO", mensaje: "Solo los revendedores (VENDEDOR) tienen saldo." },
        };
      }
      return { usuario: respuestaUsuario(resultado.usuario) };
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({ monto: dineroPositivo, nota: t.Optional(t.String()) }),
      response: {
        200: t.Object({ usuario: esquemaUsuario }),
        400: esquemaError,
        404: esquemaError,
        409: esquemaError,
      },
    },
  )

  // Todo lo demás (listar completo, crear, rol, cargo, desactivar,
  // reactivar, contraseña, ajuste de saldo, historial de movimientos)
  // sigue siendo exclusivo de ADMIN — mismo patrón de escalada de rol que
  // cuentas.ts y ventas.ts.
  .use(requiereRol(Rol.ADMIN))
  .get(
    "/",
    async ({ contexto }) => {
      const cliente = prismaParaEmpresa(contexto.empresaId);
      const filas = await cliente.usuario.findMany({ orderBy: { createdAt: "asc" }, include: SELECT_CARGO });

      // F6.2, Parte 3: "está de turno ahora" no se guarda, se deriva — un
      // turno suyo con inicio <= ahora < fin. Una sola consulta para todos
      // los usuarios de la página, no una por fila.
      const ahora = new Date();
      const turnosActivos = await cliente.turno.findMany({
        where: { usuarioId: { in: filas.map((f) => f.id) }, inicio: { lte: ahora }, fin: { gt: ahora } },
        select: { usuarioId: true },
      });
      const idsEnTurno = new Set(turnosActivos.map((t) => t.usuarioId));

      return { usuarios: filas.map((f) => respuestaUsuario(f, idsEnTurno.has(f.id))) };
    },
    { response: { 200: t.Object({ usuarios: t.Array(esquemaUsuario) }) } },
  )
  .post(
    "/",
    async ({ body, contexto, set }) => {
      if (body.rol === Rol.SUPER_ADMIN) {
        set.status = 403;
        return {
          error: { codigo: "ROL_NO_PERMITIDO", mensaje: "Un ADMIN no puede crear usuarios con rol SUPER_ADMIN." },
        };
      }

      if (body.cargoId && !(await cargoEsValido(prismaParaEmpresa(contexto.empresaId), body.cargoId))) {
        set.status = 404;
        return { error: { codigo: "CARGO_INVALIDO", mensaje: "El cargo no existe, no es de esta empresa o está desactivado." } };
      }

      const passwordHash = await argon2.hash(body.password, { type: argon2.argon2id });
      const cliente = prismaParaEmpresa(contexto.empresaId);

      try {
        const usuario = await cliente.usuario.create({
          data: {
            email: body.email,
            passwordHash,
            nombre: body.nombre,
            rol: body.rol,
            cargoId: body.cargoId ?? null,
          },
          include: SELECT_CARGO,
        });
        set.status = 201;
        return { usuario: respuestaUsuario(usuario) };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          const objetivo = restriccionViolada(error);
          if (objetivo.includes("email")) {
            set.status = 409;
            return {
              error: { codigo: "CORREO_EN_USO", mensaje: "Ya existe un usuario registrado con ese correo." },
            };
          }
        }
        throw error;
      }
    },
    {
      body: t.Object({
        nombre: t.String({ minLength: 1 }),
        email: t.String({ format: "email" }),
        password: esquemaPassword,
        rol: t.Enum(Rol),
        cargoId: t.Optional(t.Union([t.String(), t.Null()])),
      }),
      response: {
        201: t.Object({ usuario: esquemaUsuario }),
        403: esquemaError,
        404: esquemaError,
        409: esquemaError,
      },
    },
  )
  .patch(
    "/:id/desactivar",
    async ({ params, contexto, set }) => {
      if (params.id === contexto.usuarioId) {
        set.status = 403;
        return { error: { codigo: "AUTO_MODIFICACION", mensaje: "No puedes desactivar tu propio usuario." } };
      }

      const cliente = prismaParaEmpresa(contexto.empresaId);
      const usuario = await cliente.usuario.findUnique({ where: { id: params.id } });
      if (!usuario) {
        set.status = 404;
        return { error: { codigo: "USUARIO_NO_ENCONTRADO", mensaje: "El usuario no existe." } };
      }

      if (usuario.rol === Rol.ADMIN && usuario.activo && (await quedaSinAdminActivo(cliente, usuario.id))) {
        set.status = 409;
        return {
          error: {
            codigo: "ULTIMO_ADMIN",
            mensaje: "No puedes desactivar al único ADMIN activo de la empresa.",
          },
        };
      }

      const actualizado = await cliente.usuario.update({
        where: { id: params.id },
        data: { activo: false },
        include: SELECT_CARGO,
      });
      return { usuario: respuestaUsuario(actualizado) };
    },
    {
      params: t.Object({ id: t.String() }),
      response: {
        200: t.Object({ usuario: esquemaUsuario }),
        403: esquemaError,
        404: esquemaError,
        409: esquemaError,
      },
    },
  )
  .patch(
    "/:id/reactivar",
    async ({ params, contexto, set }) => {
      const cliente = prismaParaEmpresa(contexto.empresaId);
      try {
        const actualizado = await cliente.usuario.update({
          where: { id: params.id },
          data: { activo: true },
          include: SELECT_CARGO,
        });
        return { usuario: respuestaUsuario(actualizado) };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
          set.status = 404;
          return { error: { codigo: "USUARIO_NO_ENCONTRADO", mensaje: "El usuario no existe." } };
        }
        throw error;
      }
    },
    {
      params: t.Object({ id: t.String() }),
      response: { 200: t.Object({ usuario: esquemaUsuario }), 404: esquemaError },
    },
  )
  .patch(
    "/:id/rol",
    async ({ params, body, contexto, set }) => {
      if (params.id === contexto.usuarioId) {
        set.status = 403;
        return { error: { codigo: "AUTO_MODIFICACION", mensaje: "No puedes cambiar tu propio rol." } };
      }

      if (body.rol === Rol.SUPER_ADMIN) {
        set.status = 403;
        return {
          error: { codigo: "ROL_NO_PERMITIDO", mensaje: "Un ADMIN no puede asignar el rol SUPER_ADMIN." },
        };
      }

      const cliente = prismaParaEmpresa(contexto.empresaId);
      const usuario = await cliente.usuario.findUnique({ where: { id: params.id } });
      if (!usuario) {
        set.status = 404;
        return { error: { codigo: "USUARIO_NO_ENCONTRADO", mensaje: "El usuario no existe." } };
      }

      const dejaDeSerAdmin = usuario.rol === Rol.ADMIN && usuario.activo && body.rol !== Rol.ADMIN;
      if (dejaDeSerAdmin && (await quedaSinAdminActivo(cliente, usuario.id))) {
        set.status = 409;
        return {
          error: {
            codigo: "ULTIMO_ADMIN",
            mensaje: "No puedes quitarle el rol de ADMIN al único ADMIN activo de la empresa.",
          },
        };
      }

      const actualizado = await cliente.usuario.update({
        where: { id: params.id },
        data: { rol: body.rol },
        include: SELECT_CARGO,
      });
      return { usuario: respuestaUsuario(actualizado) };
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({ rol: t.Enum(Rol) }),
      response: {
        200: t.Object({ usuario: esquemaUsuario }),
        403: esquemaError,
        404: esquemaError,
        409: esquemaError,
      },
    },
  )
  // Reasignación de contraseña por un superior — hoy cada persona solo
  // puede cambiar su PROPIA contraseña (PUT /perfil/contrasena) y para eso
  // necesita la actual; si quien la creó se la puso mal, queda bloqueada
  // para siempre, sin salida desde el panel. Esto desbloquea ese caso.
  //
  // Jerarquía MÁS ESTRICTA que la de /:id/rol a propósito, aunque reutiliza
  // el mismo RANGO_ROL: cambiarle el rol a alguien es visible para él y
  // reversible; reasignarle la contraseña es entrar a su cuenta y actuar en
  // su nombre. Una es una etiqueta, la otra es suplantación. Por eso aquí
  // "mismo rango" también se rechaza (un ADMIN no puede con otro ADMIN),
  // mientras que en /:id/rol sí se permite hoy.
  //
  // "Estrictamente menor" y no "menor que el rol mínimo exigido por esta
  // ruta" (que sería lo mismo que excluir solo igual-o-mayor-al-mínimo):
  // así un SUPER_ADMIN puede desbloquear a un ADMIN que quedó bloqueado.
  // Con "ADMIN no toca ADMIN" resuelto como regla aparte en vez de con el
  // rango numérico, nadie podría destrabar a un ADMIN y el problema que
  // esto resuelve reaparecería un nivel más arriba. Usar el número de
  // RANGO_ROL (en vez de una lista de pares prohibidos) también hace que
  // esto se generalice solo si algún día aparece un rol nuevo entre ADMIN y
  // SUPER_ADMIN, sin tocar este archivo.
  //
  // DEUDA (fuera de esta entrega, a validar con el cliente): /:id/rol sí
  // deja que un ADMIN le cambie el rol a otro ADMIN de su misma empresa —
  // incluso degradarlo a VENDEDOR — y probablemente eso también está mal,
  // pero es una decisión distinta.
  .patch(
    "/:id/contrasena",
    async ({ params, body, contexto, set }) => {
      if (params.id === contexto.usuarioId) {
        set.status = 403;
        return {
          error: {
            codigo: "AUTO_MODIFICACION",
            mensaje: "No puedes reasignarte la contraseña a ti mismo; cámbiala desde tu perfil.",
          },
        };
      }

      const cliente = prismaParaEmpresa(contexto.empresaId);
      const usuario = await cliente.usuario.findUnique({ where: { id: params.id } });
      if (!usuario) {
        set.status = 404;
        return { error: { codigo: "USUARIO_NO_ENCONTRADO", mensaje: "El usuario no existe." } };
      }

      if (RANGO_ROL[contexto.rol!] <= RANGO_ROL[usuario.rol]) {
        set.status = 403;
        return {
          error: {
            codigo: "RANGO_INSUFICIENTE",
            mensaje: "Solo puedes reasignar la contraseña de alguien de rango menor al tuyo.",
          },
        };
      }

      const passwordHash = await argon2.hash(body.password, { type: argon2.argon2id });
      // Igual que PUT /perfil/contrasena: subir versionSesion es lo que
      // invalida cualquier sesión abierta con la contraseña vieja (ver
      // plugins/contexto.ts). A diferencia de ese endpoint, aquí el actor
      // NO es el usuario afectado, así que no hay un JWT propio que
      // resignar — la sesión de quien reasigna no se toca.
      await cliente.usuario.update({
        where: { id: params.id },
        data: { passwordHash, versionSesion: { increment: 1 } },
      });

      // Nunca el hash ni la contraseña en la respuesta.
      return { ok: true };
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({ password: esquemaPassword }),
      response: {
        200: t.Object({ ok: t.Boolean() }),
        403: esquemaError,
        404: esquemaError,
      },
    },
  )
  // Asignación de cargo (F6.1): no es una guarda de permisos, es el oficio.
  // cargoId: null limpia la asignación. Mismo patrón que /:id/rol.
  .patch(
    "/:id/cargo",
    async ({ params, body, contexto, set }) => {
      const cliente = prismaParaEmpresa(contexto.empresaId);

      if (body.cargoId && !(await cargoEsValido(cliente, body.cargoId))) {
        set.status = 404;
        return { error: { codigo: "CARGO_INVALIDO", mensaje: "El cargo no existe, no es de esta empresa o está desactivado." } };
      }

      try {
        const actualizado = await cliente.usuario.update({
          where: { id: params.id },
          data: { cargoId: body.cargoId },
          include: SELECT_CARGO,
        });
        return { usuario: respuestaUsuario(actualizado) };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
          set.status = 404;
          return { error: { codigo: "USUARIO_NO_ENCONTRADO", mensaje: "El usuario no existe." } };
        }
        throw error;
      }
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({ cargoId: t.Union([t.String(), t.Null()]) }),
      response: {
        200: t.Object({ usuario: esquemaUsuario }),
        404: esquemaError,
      },
    },
  )
  // Ajuste: corrección manual del saldo, con nota obligatoria (R3 — los
  // movimientos nunca se editan ni se borran; un error se corrige con un
  // movimiento nuevo, nunca modificando uno existente). Monto con signo:
  // positivo suma, negativo resta.
  .post(
    "/:id/saldo/ajuste",
    async ({ params, body, contexto, set }) => {
      const monto = new Prisma.Decimal(body.monto);
      if (monto.isZero()) {
        set.status = 400;
        return { error: { codigo: "MONTO_INVALIDO", mensaje: "El monto del ajuste no puede ser cero." } };
      }

      const cliente = prismaParaEmpresa(contexto.empresaId);
      const resultado = await cliente.$transaction(async (tx) => {
        const usuarioBloqueado = await bloquearUsuarioParaVenta(tx, contexto.empresaId!, params.id);
        if (!usuarioBloqueado) return { tipo: "no_encontrado" as const };
        if (usuarioBloqueado.rol !== Rol.VENDEDOR) return { tipo: "sin_saldo" as const };

        const saldoResultante = usuarioBloqueado.saldo.plus(monto);
        await tx.movimientoSaldo.create({
          data: datosSinEmpresa<Prisma.MovimientoSaldoUncheckedCreateInput>({
            usuarioId: params.id,
            tipo: "AJUSTE",
            monto,
            saldoResultante,
            nota: body.nota,
            creadoPorId: contexto.usuarioId!,
          }),
        });
        const actualizado = await tx.usuario.update({
          where: { id: params.id },
          data: { saldo: saldoResultante },
          include: SELECT_CARGO,
        });
        return { tipo: "ok" as const, usuario: actualizado };
      });

      if (resultado.tipo === "no_encontrado") {
        set.status = 404;
        return { error: { codigo: "USUARIO_NO_ENCONTRADO", mensaje: "El usuario no existe." } };
      }
      if (resultado.tipo === "sin_saldo") {
        set.status = 409;
        return {
          error: { codigo: "USUARIO_SIN_SALDO", mensaje: "Solo los revendedores (VENDEDOR) tienen saldo." },
        };
      }
      return { usuario: respuestaUsuario(resultado.usuario) };
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({ monto: dineroConSigno, nota: t.String({ minLength: 1 }) }),
      response: {
        200: t.Object({ usuario: esquemaUsuario }),
        400: esquemaError,
        404: esquemaError,
        409: esquemaError,
      },
    },
  )
  .get(
    "/:id/saldo/movimientos",
    async ({ params, contexto, set }) => {
      const cliente = prismaParaEmpresa(contexto.empresaId);
      const usuario = await cliente.usuario.findUnique({ where: { id: params.id }, include: SELECT_CARGO });
      if (!usuario) {
        set.status = 404;
        return { error: { codigo: "USUARIO_NO_ENCONTRADO", mensaje: "El usuario no existe." } };
      }

      const movimientos = await cliente.movimientoSaldo.findMany({
        where: { usuarioId: params.id },
        orderBy: { createdAt: "desc" },
      });

      // Un solo lookup por lote para todos los autores del historial, no
      // uno por movimiento — mismo criterio que turnosActivos en GET /.
      // R1-scoped (prismaParaEmpresa): si el autor fue un SUPER_ADMIN (sin
      // empresaId propio), no aparece aquí y su nombre queda en null.
      const idsAutores = [...new Set(movimientos.map((m) => m.creadoPorId))];
      const autores = await cliente.usuario.findMany({
        where: { id: { in: idsAutores } },
        select: { id: true, nombre: true },
      });
      const nombrePorAutor = new Map(autores.map((a) => [a.id, a.nombre]));

      return {
        usuario: respuestaUsuario(usuario),
        movimientos: movimientos.map((m) => respuestaMovimientoSaldo(m, nombrePorAutor.get(m.creadoPorId) ?? null)),
      };
    },
    {
      params: t.Object({ id: t.String() }),
      response: {
        200: t.Object({ usuario: esquemaUsuario, movimientos: t.Array(esquemaMovimientoSaldo) }),
        404: esquemaError,
      },
    },
  );
