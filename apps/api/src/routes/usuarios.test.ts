import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import argon2 from "argon2";
// prismaRaw en este archivo: excepción explícita, igual que auth.test.ts —
// arma la fixture (empresas y usuarios de prueba) fuera de cualquier
// contexto de empresa autenticado, que es justo lo que no puede hacer un
// cliente ya restringido por R1.
import { prismaRaw } from "../lib/prisma.ts";
import { auth } from "./auth.ts";
import { usuarios } from "./usuarios.ts";
import { perfil } from "./perfil.ts";

const CONTRASENA = "Clave#Segura123";

async function iniciarSesion(email: string, password: string = CONTRASENA): Promise<string> {
  const respuesta = await auth.handle(
    new Request("http://local/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    }),
  );
  const setCookie = respuesta.headers.get("set-cookie");
  if (!setCookie) throw new Error(`Login falló para ${email}: ${await respuesta.text()}`);
  return setCookie.split(";")[0];
}

async function peticion(metodo: string, ruta: string, cookie: string, cuerpo?: unknown) {
  const respuesta = await usuarios.handle(
    new Request(`http://local${ruta}`, {
      method: metodo,
      headers: { "content-type": "application/json", cookie },
      body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
    }),
  );
  const texto = await respuesta.text();
  return { status: respuesta.status, cuerpo: texto ? JSON.parse(texto) : null };
}

// Probe de sesión ajena a /usuarios (que exige rol ADMIN): GET /perfil solo
// exige estar autenticado, así que sirve para confirmar si una cookie sigue
// siendo válida sin que un 403 por rol se confunda con un 401 por sesión
// invalidada. Mismo patrón que perfil.test.ts.
async function sesionSigueViva(cookie: string): Promise<boolean> {
  const respuesta = await perfil.handle(new Request("http://local/perfil", { headers: { cookie } }));
  return respuesta.status === 200;
}

describe("Reglas de negocio de /usuarios (c, d, f, g)", () => {
  let empresaUnAdminId: string;
  let adminUnicoId: string;
  let adminUnicoEmail: string;
  let cookieSuperAdmin: string;

  let empresaDosAdminsId: string;
  let adminAEmail: string;
  let adminBId: string;
  let adminBEmail: string;

  let empresaEscaladaId: string;
  let adminEscaladaEmail: string;

  const idsEmpresas: string[] = [];
  const emailsUsuarios: string[] = [];
  let emailSuperAdmin: string;

  beforeAll(async () => {
    const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });

    // SUPER_ADMIN: actúa DENTRO de "empresa un admin" vía la cookie
    // empresa_activa, sin ser él mismo el objetivo — así ULTIMO_ADMIN se
    // prueba sin confundirse con AUTO_MODIFICACION (que exige que el
    // objetivo sea el propio usuario autenticado).
    emailSuperAdmin = `superadmin-${randomUUID()}@test.local`;
    emailsUsuarios.push(emailSuperAdmin);
    await prismaRaw.usuario.create({
      data: { email: emailSuperAdmin, passwordHash: hash, nombre: "Super admin (usuarios.test)", rol: "SUPER_ADMIN" },
    });

    const empresaUnAdmin = await prismaRaw.empresa.create({
      data: { nombre: "Empresa un admin (usuarios.test)", prefijoCodigo: "UAD" },
    });
    empresaUnAdminId = empresaUnAdmin.id;
    idsEmpresas.push(empresaUnAdminId);

    adminUnicoEmail = `admin-unico-${randomUUID()}@test.local`;
    emailsUsuarios.push(adminUnicoEmail);
    const adminUnico = await prismaRaw.usuario.create({
      data: { empresaId: empresaUnAdminId, email: adminUnicoEmail, passwordHash: hash, nombre: "Admin único", rol: "ADMIN" },
    });
    adminUnicoId = adminUnico.id;

    const empresaDosAdmins = await prismaRaw.empresa.create({
      data: { nombre: "Empresa dos admins (usuarios.test)", prefijoCodigo: "DAD" },
    });
    empresaDosAdminsId = empresaDosAdmins.id;
    idsEmpresas.push(empresaDosAdminsId);

    adminAEmail = `admin-a-${randomUUID()}@test.local`;
    emailsUsuarios.push(adminAEmail);
    await prismaRaw.usuario.create({
      data: { empresaId: empresaDosAdminsId, email: adminAEmail, passwordHash: hash, nombre: "Admin A", rol: "ADMIN" },
    });

    adminBEmail = `admin-b-${randomUUID()}@test.local`;
    emailsUsuarios.push(adminBEmail);
    const adminB = await prismaRaw.usuario.create({
      data: { empresaId: empresaDosAdminsId, email: adminBEmail, passwordHash: hash, nombre: "Admin B", rol: "ADMIN" },
    });
    adminBId = adminB.id;

    const empresaEscalada = await prismaRaw.empresa.create({
      data: { nombre: "Empresa escalada de rol (usuarios.test)", prefijoCodigo: "ESC" },
    });
    empresaEscaladaId = empresaEscalada.id;
    idsEmpresas.push(empresaEscaladaId);

    adminEscaladaEmail = `admin-escalada-${randomUUID()}@test.local`;
    emailsUsuarios.push(adminEscaladaEmail);
    await prismaRaw.usuario.create({
      data: { empresaId: empresaEscaladaId, email: adminEscaladaEmail, passwordHash: hash, nombre: "Admin escalada", rol: "ADMIN" },
    });

    const cookieBase = await iniciarSesion(emailSuperAdmin);
    cookieSuperAdmin = `${cookieBase}; empresa_activa=${empresaUnAdminId}`;
  });

  afterAll(async () => {
    // MovimientoSaldo.creadoPorId no tiene cascade (el autor no es "dueño"
    // del movimiento): hay que borrarlos antes de borrar los usuarios de
    // prueba que actuaron como EMPLEADO/ADMIN en la nueva describe "h".
    const idsUsuarios = (
      await prismaRaw.usuario.findMany({ where: { email: { in: emailsUsuarios } }, select: { id: true } })
    ).map((u) => u.id);
    await prismaRaw.movimientoSaldo.deleteMany({
      where: { OR: [{ usuarioId: { in: idsUsuarios } }, { creadoPorId: { in: idsUsuarios } }] },
    });
    await prismaRaw.usuario.deleteMany({ where: { email: { in: emailsUsuarios } } });
    await prismaRaw.empresa.deleteMany({ where: { id: { in: idsEmpresas } } });
  });

  describe("c) protección del último ADMIN activo", () => {
    it("un único ADMIN activo: desactivarlo falla con ULTIMO_ADMIN", async () => {
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${adminUnicoId}/desactivar`, cookieSuperAdmin);
      expect(status).toBe(409);
      expect(cuerpo.error.codigo).toBe("ULTIMO_ADMIN");
    });

    it("un único ADMIN activo: cambiarle el rol a VENDEDOR falla con ULTIMO_ADMIN", async () => {
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${adminUnicoId}/rol`, cookieSuperAdmin, {
        rol: "VENDEDOR",
      });
      expect(status).toBe(409);
      expect(cuerpo.error.codigo).toBe("ULTIMO_ADMIN");
    });

    it("dos ADMIN activos: desactivar uno de ellos sí funciona", async () => {
      const cookieAdminA = await iniciarSesion(adminAEmail);
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${adminBId}/desactivar`, cookieAdminA);
      expect(status).toBe(200);
      expect(cuerpo.usuario.activo).toBe(false);

      // Se revierte para no afectar otras pruebas de este describe.
      await prismaRaw.usuario.update({ where: { id: adminBId }, data: { activo: true } });
    });

    it("dos ADMIN activos: cambiarle el rol a VENDEDOR a uno de ellos sí funciona", async () => {
      const cookieAdminA = await iniciarSesion(adminAEmail);
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${adminBId}/rol`, cookieAdminA, {
        rol: "VENDEDOR",
      });
      expect(status).toBe(200);
      expect(cuerpo.usuario.rol).toBe("VENDEDOR");

      // Se revierte para no afectar otras pruebas de este describe.
      await prismaRaw.usuario.update({ where: { id: adminBId }, data: { rol: "ADMIN" } });
    });
  });

  describe("d) un usuario no puede modificarse a sí mismo", () => {
    it("un ADMIN no puede desactivarse a sí mismo", async () => {
      const cookieAdminA = await iniciarSesion(adminAEmail);
      const admin = await prismaRaw.usuario.findUniqueOrThrow({ where: { email: adminAEmail } });
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${admin.id}/desactivar`, cookieAdminA);
      expect(status).toBe(403);
      expect(cuerpo.error.codigo).toBe("AUTO_MODIFICACION");
    });

    it("un ADMIN no puede cambiar su propio rol", async () => {
      const cookieAdminA = await iniciarSesion(adminAEmail);
      const admin = await prismaRaw.usuario.findUniqueOrThrow({ where: { email: adminAEmail } });
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${admin.id}/rol`, cookieAdminA, {
        rol: "VENDEDOR",
      });
      expect(status).toBe(403);
      expect(cuerpo.error.codigo).toBe("AUTO_MODIFICACION");
    });
  });

  describe("f) un ADMIN no puede otorgar el rol SUPER_ADMIN", () => {
    it("POST /usuarios con rol SUPER_ADMIN: 403", async () => {
      const cookieAdmin = await iniciarSesion(adminEscaladaEmail);
      const correoNuevo = `intento-superadmin-${randomUUID()}@test.local`;
      const { status, cuerpo } = await peticion("POST", "/usuarios", cookieAdmin, {
        nombre: "Intento de escalada",
        email: correoNuevo,
        password: CONTRASENA,
        rol: "SUPER_ADMIN",
      });
      expect(status).toBe(403);
      expect(cuerpo.error.codigo).toBe("ROL_NO_PERMITIDO");

      const creado = await prismaRaw.usuario.findUnique({ where: { email: correoNuevo } });
      expect(creado).toBeNull();
    });

    it("PATCH /usuarios/:id/rol con rol SUPER_ADMIN: 403", async () => {
      const cookieAdmin = await iniciarSesion(adminEscaladaEmail);
      const objetivoEmail = `objetivo-escalada-${randomUUID()}@test.local`;
      emailsUsuarios.push(objetivoEmail);
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      const objetivo = await prismaRaw.usuario.create({
        data: { empresaId: empresaEscaladaId, email: objetivoEmail, passwordHash: hash, nombre: "Objetivo", rol: "VENDEDOR" },
      });

      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${objetivo.id}/rol`, cookieAdmin, {
        rol: "SUPER_ADMIN",
      });
      expect(status).toBe(403);
      expect(cuerpo.error.codigo).toBe("ROL_NO_PERMITIDO");

      const sinCambios = await prismaRaw.usuario.findUniqueOrThrow({ where: { id: objetivo.id } });
      expect(sinCambios.rol).toBe("VENDEDOR");
    });
  });

  describe("g) reasignación de contraseña por un superior (PATCH /:id/contrasena)", () => {
    it("la contraseña nueva funciona para iniciar sesión y la vieja deja de funcionar", async () => {
      const objetivoEmail = `objetivo-password-${randomUUID()}@test.local`;
      emailsUsuarios.push(objetivoEmail);
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      const objetivo = await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: objetivoEmail, passwordHash: hash, nombre: "Objetivo password", rol: "VENDEDOR" },
      });

      const cookieAdminA = await iniciarSesion(adminAEmail);
      const nuevaContrasena = "ClaveReasignada#111";
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${objetivo.id}/contrasena`, cookieAdminA, {
        password: nuevaContrasena,
      });
      expect(status).toBe(200);

      await expect(iniciarSesion(objetivoEmail, CONTRASENA)).rejects.toThrow();
      const cookieNueva = await iniciarSesion(objetivoEmail, nuevaContrasena);
      expect(cookieNueva).toBeTruthy();
    });

    it("la respuesta nunca incluye la contraseña ni el hash", async () => {
      const objetivoEmail = `objetivo-respuesta-${randomUUID()}@test.local`;
      emailsUsuarios.push(objetivoEmail);
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      const objetivo = await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: objetivoEmail, passwordHash: hash, nombre: "Objetivo respuesta", rol: "EMPLEADO" },
      });

      const cookieAdminA = await iniciarSesion(adminAEmail);
      const nuevaContrasena = "ClaveQueNoDebeVerse#222";
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${objetivo.id}/contrasena`, cookieAdminA, {
        password: nuevaContrasena,
      });
      expect(status).toBe(200);
      expect(Object.keys(cuerpo)).toEqual(["ok"]);
      const textoRespuesta = JSON.stringify(cuerpo);
      expect(textoRespuesta).not.toContain(nuevaContrasena);
      expect(textoRespuesta.toLowerCase()).not.toContain("hash");
      expect(textoRespuesta.toLowerCase()).not.toContain("$argon2");
    });

    it("invalida la sesión abierta del objetivo (versionSesion), sin tocar la sesión del actor", async () => {
      const objetivoEmail = `objetivo-sesion-${randomUUID()}@test.local`;
      emailsUsuarios.push(objetivoEmail);
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      const objetivo = await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: objetivoEmail, passwordHash: hash, nombre: "Objetivo sesión", rol: "VENDEDOR" },
      });

      const cookieObjetivo = await iniciarSesion(objetivoEmail);
      const cookieAdminA = await iniciarSesion(adminAEmail);
      expect(await sesionSigueViva(cookieObjetivo)).toBe(true);

      const { status } = await peticion("PATCH", `/usuarios/${objetivo.id}/contrasena`, cookieAdminA, {
        password: "ClaveQueInvalida#333",
      });
      expect(status).toBe(200);

      expect(await sesionSigueViva(cookieObjetivo)).toBe(false);
      expect(await sesionSigueViva(cookieAdminA)).toBe(true);

      const versionActualizada = await prismaRaw.usuario.findUniqueOrThrow({ where: { id: objetivo.id } });
      expect(versionActualizada.versionSesion).toBeGreaterThan(1);
    });

    it("un ADMIN no puede reasignarle la contraseña a otro ADMIN de su misma empresa (mismo rango)", async () => {
      const cookieAdminA = await iniciarSesion(adminAEmail);
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${adminBId}/contrasena`, cookieAdminA, {
        password: "NoDeberiaAplicarse#444",
      });
      expect(status).toBe(403);
      expect(cuerpo.error.codigo).toBe("RANGO_INSUFICIENTE");
    });

    it("un ADMIN no puede reasignarle la contraseña a un SUPER_ADMIN", async () => {
      const cookieAdmin = await iniciarSesion(adminUnicoEmail);
      const superAdmin = await prismaRaw.usuario.findUniqueOrThrow({ where: { email: emailSuperAdmin } });
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${superAdmin.id}/contrasena`, cookieAdmin, {
        password: "NoDeberiaAplicarse#555",
      });
      // El SUPER_ADMIN no tiene empresaId: para el cliente R1-scoped del
      // ADMIN es como si no existiera, así que da 404 (igual que /:id/rol).
      expect(status).toBe(404);
      expect(cuerpo.error.codigo).toBe("USUARIO_NO_ENCONTRADO");
    });

    it("un SUPER_ADMIN sí puede reasignarle la contraseña a un ADMIN", async () => {
      const nuevaContrasena = "ClaveDesdeSuperAdmin#666";
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${adminUnicoId}/contrasena`, cookieSuperAdmin, {
        password: nuevaContrasena,
      });
      expect(status).toBe(200);

      const cookieNueva = await iniciarSesion(adminUnicoEmail, nuevaContrasena);
      expect(cookieNueva).toBeTruthy();

      // Se revierte para no afectar otras pruebas de este archivo.
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      await prismaRaw.usuario.update({ where: { id: adminUnicoId }, data: { passwordHash: hash } });
    });

    it("un ADMIN no puede reasignarse la contraseña a sí mismo", async () => {
      const cookieAdminA = await iniciarSesion(adminAEmail);
      const admin = await prismaRaw.usuario.findUniqueOrThrow({ where: { email: adminAEmail } });
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${admin.id}/contrasena`, cookieAdminA, {
        password: "NoDeberiaAplicarse#777",
      });
      expect(status).toBe(403);
      expect(cuerpo.error.codigo).toBe("AUTO_MODIFICACION");
    });

    it("un EMPLEADO recibe 403 (PATCH /:id/contrasena sigue exigiendo rol ADMIN)", async () => {
      const empleadoEmail = `empleado-contrasena-${randomUUID()}@test.local`;
      emailsUsuarios.push(empleadoEmail);
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: empleadoEmail, passwordHash: hash, nombre: "Empleado", rol: "EMPLEADO" },
      });

      const cookieEmpleado = await iniciarSesion(empleadoEmail);
      const { status } = await peticion("PATCH", `/usuarios/${adminBId}/contrasena`, cookieEmpleado, {
        password: "NoDeberiaAplicarse#888",
      });
      expect(status).toBe(403);
    });

    it("un VENDEDOR recibe 403 (PATCH /:id/contrasena sigue exigiendo rol ADMIN)", async () => {
      const vendedorEmail = `vendedor-contrasena-${randomUUID()}@test.local`;
      emailsUsuarios.push(vendedorEmail);
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: vendedorEmail, passwordHash: hash, nombre: "Vendedor", rol: "VENDEDOR" },
      });

      const cookieVendedor = await iniciarSesion(vendedorEmail);
      const { status } = await peticion("PATCH", `/usuarios/${adminBId}/contrasena`, cookieVendedor, {
        password: "NoDeberiaAplicarse#999",
      });
      expect(status).toBe(403);
    });

    it("menos de 8 caracteres: 422", async () => {
      const cookieAdminA = await iniciarSesion(adminAEmail);
      const { status } = await peticion("PATCH", `/usuarios/${adminBId}/contrasena`, cookieAdminA, {
        password: "corta",
      });
      expect(status).toBe(422);
    });

    it("R1: un ADMIN no puede reasignar la contraseña de un usuario de otra empresa", async () => {
      const objetivoEmail = `objetivo-r1-${randomUUID()}@test.local`;
      emailsUsuarios.push(objetivoEmail);
      const hashObjetivo = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      const objetivo = await prismaRaw.usuario.create({
        data: { empresaId: empresaEscaladaId, email: objetivoEmail, passwordHash: hashObjetivo, nombre: "Objetivo R1", rol: "VENDEDOR" },
      });

      const cookieAdminA = await iniciarSesion(adminAEmail);
      const { status, cuerpo } = await peticion("PATCH", `/usuarios/${objetivo.id}/contrasena`, cookieAdminA, {
        password: "NoDeberiaAplicarse#000",
      });
      expect(status).toBe(404);
      expect(cuerpo.error.codigo).toBe("USUARIO_NO_ENCONTRADO");

      const sinCambios = await prismaRaw.usuario.findUniqueOrThrow({ where: { id: objetivo.id } });
      expect(sinCambios.passwordHash).toBe(hashObjetivo);
    });
  });

  describe("h) recarga de saldo: EMPLEADO en adelante, todo lo demás sigue solo ADMIN", () => {
    it("un EMPLEADO recarga a un VENDEDOR: el saldo sube y el movimiento queda con su id en creadoPorId", async () => {
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      const empleadoEmail = `empleado-recarga-${randomUUID()}@test.local`;
      emailsUsuarios.push(empleadoEmail);
      const empleado = await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: empleadoEmail, passwordHash: hash, nombre: "Empleado recarga", rol: "EMPLEADO" },
      });

      const vendedorEmail = `vendedor-recarga-${randomUUID()}@test.local`;
      emailsUsuarios.push(vendedorEmail);
      const vendedor = await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: vendedorEmail, passwordHash: hash, nombre: "Vendedor recarga", rol: "VENDEDOR" },
      });

      const cookieEmpleado = await iniciarSesion(empleadoEmail);
      const { status, cuerpo } = await peticion("POST", `/usuarios/${vendedor.id}/saldo/cargar`, cookieEmpleado, {
        monto: "150.00",
      });
      expect(status).toBe(200);
      expect(cuerpo.usuario.saldo).toBe("150");

      const movimiento = await prismaRaw.movimientoSaldo.findFirstOrThrow({
        where: { usuarioId: vendedor.id },
        orderBy: { createdAt: "desc" },
      });
      expect(movimiento.tipo).toBe("CARGA");
      expect(movimiento.creadoPorId).toBe(empleado.id);
    });

    it("un EMPLEADO recibe 403 en crear usuario, cambiar rol, cambiar cargo, desactivar, reasignar contraseña y ajuste de saldo", async () => {
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      const empleadoEmail = `empleado-permisos-${randomUUID()}@test.local`;
      emailsUsuarios.push(empleadoEmail);
      await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: empleadoEmail, passwordHash: hash, nombre: "Empleado permisos", rol: "EMPLEADO" },
      });

      const vendedorEmail = `vendedor-permisos-${randomUUID()}@test.local`;
      emailsUsuarios.push(vendedorEmail);
      const vendedor = await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: vendedorEmail, passwordHash: hash, nombre: "Vendedor permisos", rol: "VENDEDOR" },
      });

      const cookieEmpleado = await iniciarSesion(empleadoEmail);

      const crear = await peticion("POST", "/usuarios", cookieEmpleado, {
        nombre: "Intento creado por empleado",
        email: `intento-crear-${randomUUID()}@test.local`,
        password: CONTRASENA,
        rol: "VENDEDOR",
      });
      expect(crear.status).toBe(403);

      const rol = await peticion("PATCH", `/usuarios/${vendedor.id}/rol`, cookieEmpleado, { rol: "EMPLEADO" });
      expect(rol.status).toBe(403);

      const cargo = await peticion("PATCH", `/usuarios/${vendedor.id}/cargo`, cookieEmpleado, { cargoId: null });
      expect(cargo.status).toBe(403);

      const desactivar = await peticion("PATCH", `/usuarios/${vendedor.id}/desactivar`, cookieEmpleado);
      expect(desactivar.status).toBe(403);

      const contrasena = await peticion("PATCH", `/usuarios/${vendedor.id}/contrasena`, cookieEmpleado, {
        password: "OtraClave#Nueva123",
      });
      expect(contrasena.status).toBe(403);

      const ajuste = await peticion("POST", `/usuarios/${vendedor.id}/saldo/ajuste`, cookieEmpleado, {
        monto: "10.00",
        nota: "intento de ajuste por empleado",
      });
      expect(ajuste.status).toBe(403);
    });

    it("un EMPLEADO intentando recargarle a otro EMPLEADO o a un ADMIN: 409", async () => {
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      const empleadoEmail = `empleado-409-${randomUUID()}@test.local`;
      emailsUsuarios.push(empleadoEmail);
      await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: empleadoEmail, passwordHash: hash, nombre: "Empleado 409", rol: "EMPLEADO" },
      });

      const otroEmpleadoEmail = `empleado-objetivo-409-${randomUUID()}@test.local`;
      emailsUsuarios.push(otroEmpleadoEmail);
      const otroEmpleado = await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: otroEmpleadoEmail, passwordHash: hash, nombre: "Otro empleado", rol: "EMPLEADO" },
      });

      const cookieEmpleado = await iniciarSesion(empleadoEmail);

      const aEmpleado = await peticion("POST", `/usuarios/${otroEmpleado.id}/saldo/cargar`, cookieEmpleado, {
        monto: "10.00",
      });
      expect(aEmpleado.status).toBe(409);
      expect(aEmpleado.cuerpo.error.codigo).toBe("USUARIO_SIN_SALDO");

      const aAdmin = await peticion("POST", `/usuarios/${adminBId}/saldo/cargar`, cookieEmpleado, {
        monto: "10.00",
      });
      expect(aAdmin.status).toBe(409);
      expect(aAdmin.cuerpo.error.codigo).toBe("USUARIO_SIN_SALDO");
    });

    it("un VENDEDOR recibe 403 al intentar recargar saldo", async () => {
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      const vendedorEmail = `vendedor-403-${randomUUID()}@test.local`;
      emailsUsuarios.push(vendedorEmail);
      await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: vendedorEmail, passwordHash: hash, nombre: "Vendedor 403", rol: "VENDEDOR" },
      });

      const otroVendedorEmail = `vendedor-objetivo-403-${randomUUID()}@test.local`;
      emailsUsuarios.push(otroVendedorEmail);
      const otroVendedor = await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: otroVendedorEmail, passwordHash: hash, nombre: "Otro vendedor", rol: "VENDEDOR" },
      });

      const cookieVendedor = await iniciarSesion(vendedorEmail);
      const { status } = await peticion("POST", `/usuarios/${otroVendedor.id}/saldo/cargar`, cookieVendedor, {
        monto: "10.00",
      });
      expect(status).toBe(403);
    });

    it("GET /usuarios/vendedores: solo usuarios VENDEDOR, solo id/nombre/saldo", async () => {
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      const empleadoEmail = `empleado-listado-${randomUUID()}@test.local`;
      emailsUsuarios.push(empleadoEmail);
      await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: empleadoEmail, passwordHash: hash, nombre: "Empleado listado", rol: "EMPLEADO" },
      });

      const vendedorEmail = `vendedor-listado-${randomUUID()}@test.local`;
      emailsUsuarios.push(vendedorEmail);
      await prismaRaw.usuario.create({
        data: {
          empresaId: empresaDosAdminsId,
          email: vendedorEmail,
          passwordHash: hash,
          nombre: "Vendedor listado",
          rol: "VENDEDOR",
          saldo: "25.50",
        },
      });

      const cookieEmpleado = await iniciarSesion(empleadoEmail);
      const { status, cuerpo } = await peticion("GET", "/usuarios/vendedores", cookieEmpleado);
      expect(status).toBe(200);
      expect(cuerpo.vendedores.length).toBeGreaterThan(0);
      for (const v of cuerpo.vendedores) {
        expect(Object.keys(v).sort()).toEqual(["id", "nombre", "saldo"]);
      }
      // Ni adminA ni adminB (ambos ADMIN de la misma empresa) aparecen en el listado.
      expect(cuerpo.vendedores.some((v: { id: string }) => v.id === adminBId)).toBe(false);
      const encontrado = cuerpo.vendedores.find((v: { nombre: string }) => v.nombre === "Vendedor listado");
      expect(encontrado.saldo).toBe("25.5");
    });

    it("GET /usuarios/:id/saldo/movimientos incluye el nombre de quien hizo cada movimiento", async () => {
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      const empleadoEmail = `empleado-nombre-${randomUUID()}@test.local`;
      emailsUsuarios.push(empleadoEmail);
      const empleado = await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: empleadoEmail, passwordHash: hash, nombre: "Empleado con nombre", rol: "EMPLEADO" },
      });

      const vendedorEmail = `vendedor-nombre-${randomUUID()}@test.local`;
      emailsUsuarios.push(vendedorEmail);
      const vendedor = await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: vendedorEmail, passwordHash: hash, nombre: "Vendedor con nombre", rol: "VENDEDOR" },
      });

      const cookieEmpleado = await iniciarSesion(empleadoEmail);
      const carga = await peticion("POST", `/usuarios/${vendedor.id}/saldo/cargar`, cookieEmpleado, { monto: "20.00" });
      expect(carga.status).toBe(200);

      const cookieAdminA = await iniciarSesion(adminAEmail);
      const { status, cuerpo } = await peticion("GET", `/usuarios/${vendedor.id}/saldo/movimientos`, cookieAdminA);
      expect(status).toBe(200);
      expect(cuerpo.movimientos[0].creadoPorId).toBe(empleado.id);
      expect(cuerpo.movimientos[0].creadoPorNombre).toBe("Empleado con nombre");
    });

    it("R1: un EMPLEADO no ve ni puede recargar a un VENDEDOR de otra empresa", async () => {
      const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
      const empleadoEmail = `empleado-r1-${randomUUID()}@test.local`;
      emailsUsuarios.push(empleadoEmail);
      await prismaRaw.usuario.create({
        data: { empresaId: empresaDosAdminsId, email: empleadoEmail, passwordHash: hash, nombre: "Empleado R1", rol: "EMPLEADO" },
      });

      const vendedorOtraEmpresaEmail = `vendedor-otra-empresa-${randomUUID()}@test.local`;
      emailsUsuarios.push(vendedorOtraEmpresaEmail);
      const vendedorOtraEmpresa = await prismaRaw.usuario.create({
        data: { empresaId: empresaEscaladaId, email: vendedorOtraEmpresaEmail, passwordHash: hash, nombre: "Vendedor otra empresa", rol: "VENDEDOR" },
      });

      const cookieEmpleado = await iniciarSesion(empleadoEmail);

      const recarga = await peticion("POST", `/usuarios/${vendedorOtraEmpresa.id}/saldo/cargar`, cookieEmpleado, {
        monto: "10.00",
      });
      expect(recarga.status).toBe(404);
      expect(recarga.cuerpo.error.codigo).toBe("USUARIO_NO_ENCONTRADO");

      const listado = await peticion("GET", "/usuarios/vendedores", cookieEmpleado);
      expect(listado.status).toBe(200);
      expect(listado.cuerpo.vendedores.some((v: { id: string }) => v.id === vendedorOtraEmpresa.id)).toBe(false);
    });
  });
});
