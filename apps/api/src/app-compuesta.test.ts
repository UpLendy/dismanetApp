import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import argon2 from "argon2";
import { Elysia } from "elysia";
import { prismaRaw } from "./lib/prisma.ts";
import { cifrar } from "./lib/cifrado.ts";
import { Prisma } from "./generated/prisma/client.ts";
import { auth } from "./routes/auth.ts";
import { empresas } from "./routes/empresas.ts";
import { usuarios } from "./routes/usuarios.ts";
import { plataformas } from "./routes/plataformas.ts";
import { duraciones } from "./routes/duraciones.ts";
import { tiposCliente } from "./routes/tipos-cliente.ts";
import { cargos } from "./routes/cargos.ts";
import { paquetes } from "./routes/paquetes.ts";
import { precios } from "./routes/precios.ts";
import { cuentas } from "./routes/cuentas.ts";
import { disponibilidad } from "./routes/disponibilidad.ts";
import { ventas } from "./routes/ventas.ts";
import { garantias } from "./routes/garantias.ts";
import { plantillas } from "./routes/plantillas.ts";
import { perfil } from "./routes/perfil.ts";
import { turnos } from "./routes/turnos.ts";
import { festivos } from "./routes/festivos.ts";
import { horasAdicionales } from "./routes/horas-adicionales.ts";
import { reportes } from "./routes/reportes.ts";
import { comisiones } from "./routes/comisiones.ts";
import { instrucciones } from "./routes/instrucciones.ts";
import { panelEmpleado } from "./routes/panel-empleado.ts";

/** Forma de error del API: `{ error: { codigo, mensaje } }` (CLAUDE.md). */
type RespuestaError = { error: { codigo: string; mensaje: string } };

// Regresión: `empresas.ts` aplica requiereRol(ADMIN) para crear y
// requiereRol(SUPER_ADMIN) para el resto, dentro de la MISMA app compuesta
// que usuarios/plataformas/duraciones/tipos-cliente. Si las guardas de
// guardas.ts usan scope "global" en vez de "scoped", el onBeforeHandle de
// SUPER_ADMIN de empresas.ts se filtra a TODAS las rutas registradas
// después en la app compuesta, bloqueando a un ADMIN legítimo con 403 en
// endpoints que solo exigen ADMIN. Las pruebas por router (.handle() sobre
// un sub-app aislado) nunca detectan esto porque cada router se prueba
// solo, sin la app compuesta real de index.ts. Esta prueba monta la app
// exactamente como index.ts para que la fuga sea detectable.
const app = new Elysia()
  .use(auth)
  .use(empresas)
  .use(usuarios)
  .use(plataformas)
  .use(duraciones)
  .use(tiposCliente)
  .use(cargos)
  .use(paquetes)
  .use(precios)
  .use(cuentas)
  .use(disponibilidad)
  .use(ventas)
  .use(garantias)
  .use(plantillas)
  .use(perfil)
  .use(turnos)
  .use(festivos)
  .use(horasAdicionales)
  .use(reportes)
  .use(comisiones)
  .use(instrucciones)
  .use(panelEmpleado);

const CONTRASENA = "Clave#Segura123";

async function iniciarSesion(email: string): Promise<string> {
  const respuesta = await app.handle(
    new Request("http://local/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: CONTRASENA }),
    }),
  );
  const setCookie = respuesta.headers.get("set-cookie");
  if (!setCookie) throw new Error(`Login falló para ${email}: ${await respuesta.text()}`);
  return setCookie.split(";")[0];
}

describe("App compuesta — las guardas de un router no se filtran a otros (regresión scope)", () => {
  let empresaId: string;
  let cookieAdmin: string;
  let cookieVendedor: string;
  let vendedorId: string;
  let cookieEmpleado: string;
  let empleadoId: string;
  let plataformaId: string;
  let duracionId: string;
  let tipoClienteId: string;

  const idsEmpresas: string[] = [];
  const emailsUsuarios: string[] = [];

  beforeAll(async () => {
    const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });

    const empresa = await prismaRaw.empresa.create({
      data: { nombre: "Empresa app compuesta (app-compuesta.test)", prefijoCodigo: "ACP" },
    });
    empresaId = empresa.id;
    idsEmpresas.push(empresaId);

    const adminEmail = `admin-app-compuesta-${randomUUID()}@test.local`;
    emailsUsuarios.push(adminEmail);
    await prismaRaw.usuario.create({
      data: { empresaId, email: adminEmail, passwordHash: hash, nombre: "Admin", rol: "ADMIN" },
    });
    cookieAdmin = await iniciarSesion(adminEmail);

    const vendedorEmail = `vendedor-app-compuesta-${randomUUID()}@test.local`;
    emailsUsuarios.push(vendedorEmail);
    const vendedor = await prismaRaw.usuario.create({
      // saldo precargado: desde la división VENDEDOR/EMPLEADO, VENDEDOR es
      // siempre un revendedor-con-saldo (rol-driven, ver lib/ventas.ts) —
      // este fixture se reutiliza en pruebas de "Entrega 9/10" que no son
      // sobre saldo, pero necesitan que la venta se complete de verdad. La
      // prueba dedicada a saldo más abajo usa su propio usuario, sin tocar
      // este.
      data: { empresaId, email: vendedorEmail, passwordHash: hash, nombre: "Vendedor", rol: "VENDEDOR", saldo: "1000000" },
    });
    vendedorId = vendedor.id;
    cookieVendedor = await iniciarSesion(vendedorEmail);

    const empleadoEmail = `empleado-app-compuesta-${randomUUID()}@test.local`;
    emailsUsuarios.push(empleadoEmail);
    const empleado = await prismaRaw.usuario.create({
      data: { empresaId, email: empleadoEmail, passwordHash: hash, nombre: "Empleado", rol: "EMPLEADO" },
    });
    empleadoId = empleado.id;
    cookieEmpleado = await iniciarSesion(empleadoEmail);

    const plataforma = await prismaRaw.plataforma.create({
      data: { empresaId, nombre: "Netflix (app-compuesta.test)", capacidadPantallas: 1, usaPerfilPin: false },
    });
    plataformaId = plataforma.id;

    const cuenta = await prismaRaw.cuenta.create({
      data: { empresaId, plataformaId, correo: "netflix@app-compuesta.test", password: cifrar("clave"), capacidadPantallas: 1 },
    });
    await prismaRaw.pantalla.create({ data: { empresaId, cuentaId: cuenta.id, numero: 1 } });

    // POST /cuentas ahora copia la plantilla de la plataforma (Parte 1 y 2
    // del encargo "plantilla de pantallas"): sin esto, el POST del test de
    // EMPLEADO más abajo fallaría con PLANTILLA_NO_CONFIGURADA.
    await prismaRaw.plataformaPantalla.create({
      data: { empresaId, plataformaId, numero: 1, perfil: null, pin: null },
    });

    const duracion = await prismaRaw.duracion.create({
      data: { empresaId, nombre: "30 días (app-compuesta.test)", cantidad: 30, unidad: "DIAS" },
    });
    duracionId = duracion.id;
    // paraVendedor:true — desde F6.11 un VENDEDOR solo vende al tipo marcado
    // de su empresa; este fixture se comparte con pruebas de VENDEDOR que
    // venden de verdad (Entrega 9/10, selectores de /ventas), así que tiene
    // que ser este.
    const tipoCliente = await prismaRaw.tipoCliente.create({
      data: { empresaId, nombre: "Nuevo (app-compuesta.test)", paraVendedor: true },
    });
    tipoClienteId = tipoCliente.id;
    await prismaRaw.precio.create({
      data: { empresaId, plataformaId, duracionId, tipoClienteId, precioVenta: "15000", costo: "8000" },
    });
    await prismaRaw.plantillaMensaje.create({
      data: { empresaId, tipo: "UNIDAD", contenido: "Código {{codigoCompra}} - {{correo}} - {{clave}}" },
    });
  });

  afterAll(async () => {
    await prismaRaw.configuracionComision.deleteMany({ where: { empresaId } });
    await prismaRaw.movimientoSaldo.deleteMany({ where: { empresaId } });
    await prismaRaw.ventaDetalle.deleteMany({ where: { empresaId } });
    await prismaRaw.venta.deleteMany({ where: { empresaId } });
    await prismaRaw.plantillaMensaje.deleteMany({ where: { empresaId } });
    await prismaRaw.precio.deleteMany({ where: { empresaId } });
    await prismaRaw.tipoCliente.deleteMany({ where: { empresaId } });
    await prismaRaw.duracion.deleteMany({ where: { empresaId } });
    await prismaRaw.pantalla.deleteMany({ where: { empresaId } });
    await prismaRaw.cuenta.deleteMany({ where: { empresaId } });
    await prismaRaw.plataformaPantalla.deleteMany({ where: { empresaId } });
    await prismaRaw.plataforma.deleteMany({ where: { empresaId } });
    await prismaRaw.usuario.deleteMany({ where: { email: { in: emailsUsuarios } } });
    await prismaRaw.empresa.deleteMany({ where: { id: { in: idsEmpresas } } });
  });

  async function get(ruta: string, cookie: string = cookieAdmin) {
    return app.handle(new Request(`http://local${ruta}`, { headers: { cookie } }));
  }

  async function post(ruta: string, body: unknown, cookie: string = cookieAdmin) {
    return app.handle(
      new Request(`http://local${ruta}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      }),
    );
  }

  async function patch(ruta: string, cookie: string = cookieAdmin) {
    return app.handle(new Request(`http://local${ruta}`, { method: "PATCH", headers: { cookie } }));
  }

  async function patchBody(ruta: string, body: unknown, cookie: string = cookieAdmin) {
    return app.handle(
      new Request(`http://local${ruta}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      }),
    );
  }

  async function put(ruta: string, body: unknown, cookie: string = cookieAdmin) {
    return app.handle(
      new Request(`http://local${ruta}`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      }),
    );
  }

  async function del(ruta: string, cookie: string = cookieAdmin) {
    return app.handle(new Request(`http://local${ruta}`, { method: "DELETE", headers: { cookie } }));
  }

  it("un ADMIN puede usar /usuarios, /plataformas, /duraciones, /tipos-cliente, /cargos y /paquetes aunque /empresas también esté montado", async () => {
    for (const ruta of ["/usuarios", "/plataformas", "/duraciones", "/tipos-cliente", "/cargos", "/paquetes"]) {
      const respuesta = await get(ruta);
      expect(respuesta.status).toBe(200);
    }
  });

  // F6.1: /cargos es ADMIN-only, igual que el resto del catálogo — esta
  // guarda tiene que llegar hasta aquí sin filtrarse a otros routers
  // montados después (ver CLAUDE.md, "scope de las guardas de Elysia").
  it("EMPLEADO y VENDEDOR reciben 403 en todas las rutas de /cargos", async () => {
    for (const cookie of [cookieEmpleado, cookieVendedor]) {
      expect((await get("/cargos", cookie)).status).toBe(403);
      expect((await post("/cargos", { nombre: "Cargo de prueba" }, cookie)).status).toBe(403);
    }
  });

  it("un ADMIN puede usar /precios/unidades aunque /empresas también esté montado", async () => {
    const respuesta = await get(`/precios/unidades?plataformaId=${plataformaId}`);
    expect(respuesta.status).toBe(200);
  });

  it("un ADMIN sigue sin poder listar /empresas (exclusivo de SUPER_ADMIN)", async () => {
    const respuesta = await get("/empresas");
    expect(respuesta.status).toBe(403);
  });

  // F4.7, arreglo 4 — /empresas/diagnostico-cuentas es el camino que el
  // ADMIN sí puede usar (acotado a su propia empresa), distinto de
  // /:id/diagnostico que sigue siendo exclusivo de SUPER_ADMIN.
  it("un ADMIN puede usar /empresas/diagnostico-cuentas aunque el resto de /empresas sea de SUPER_ADMIN", async () => {
    const respuesta = await get("/empresas/diagnostico-cuentas");
    expect(respuesta.status).toBe(200);
    const cuerpo = (await respuesta.json()) as { cuentasConPinInconsistente: unknown[] };
    expect(Array.isArray(cuerpo.cuentasConPinInconsistente)).toBe(true);
  });

  it("un EMPLEADO recibe 403 en /empresas/diagnostico-cuentas, y sin sesión también", async () => {
    const respuestaEmpleado = await get("/empresas/diagnostico-cuentas", cookieEmpleado);
    expect(respuestaEmpleado.status).toBe(403);

    const sinCookie = await app.handle(new Request("http://local/empresas/diagnostico-cuentas"));
    expect(sinCookie.status).toBe(403);
  });

  it("un ADMIN puede usar /cuentas y /disponibilidad aunque /empresas también esté montado", async () => {
    const respuestaCuentas = await get("/cuentas");
    expect(respuestaCuentas.status).toBe(200);
    const respuestaDisponibilidad = await get("/disponibilidad");
    expect(respuestaDisponibilidad.status).toBe(200);
  });

  // F4.11 — /cuentas/por-reiniciar y /cuentas/:id/reiniciar son rutas
  // nuevas del mismo router que /cuentas: la guarda de rol que ya protege
  // ese router debe alcanzarlas igual, dentro de la app compuesta (no solo
  // montado solo, que es lo único que cubre cuentas.test.ts).
  it("un ADMIN puede usar /cuentas/por-reiniciar aunque /empresas también esté montado", async () => {
    const respuesta = await get("/cuentas/por-reiniciar");
    expect(respuesta.status).toBe(200);
  });

  it("un VENDEDOR puede usar /disponibilidad pero recibe 403 en /cuentas y en /cuentas/por-reiniciar", async () => {
    const respuestaDisponibilidad = await get("/disponibilidad", cookieVendedor);
    expect(respuestaDisponibilidad.status).toBe(200);
    const respuestaCuentas = await get("/cuentas", cookieVendedor);
    expect(respuestaCuentas.status).toBe(403);
    const respuestaPorReiniciar = await get("/cuentas/por-reiniciar", cookieVendedor);
    expect(respuestaPorReiniciar.status).toBe(403);
  });

  it("un VENDEDOR puede usar los selectores de /ventas aunque /empresas y /cuentas también estén montados", async () => {
    for (const ruta of ["/ventas/tipos-cliente", "/ventas/duraciones"]) {
      const respuesta = await get(ruta, cookieVendedor);
      expect(respuesta.status).toBe(200);
    }
  });

  // F3.4 — /plataformas/grid, /paquetes/grid y /plataformas/:id/opciones son
  // rutas nuevas del mismo router (mismo nivel de guarda VENDEDOR ya probado
  // arriba, no una guarda nueva): confirma que tampoco se filtran con el
  // resto de la app compuesta montada.
  it("F3.4: un VENDEDOR también puede usar /ventas/plataformas/grid, /ventas/paquetes/grid y /ventas/plataformas/:id/opciones aunque /empresas y /cuentas también estén montados", async () => {
    for (const ruta of ["/ventas/plataformas/grid", "/ventas/paquetes/grid"]) {
      const respuesta = await get(ruta, cookieVendedor);
      expect(respuesta.status).toBe(200);
    }

    const respuestaOpciones = await get(`/ventas/plataformas/${plataformaId}/opciones?tipoClienteId=${tipoClienteId}`, cookieVendedor);
    expect(respuestaOpciones.status).toBe(200);
    const cuerpoOpciones = (await respuestaOpciones.json()) as { opciones: Array<{ duracionId: string; precioVenta: string }> };
    expect(cuerpoOpciones.opciones.find((o) => o.duracionId === duracionId)?.precioVenta).toBe("15000");

    const respuestaOpcionesAdmin = await get(
      `/ventas/plataformas/${plataformaId}/opciones?tipoClienteId=${tipoClienteId}`,
      cookieAdmin,
    );
    expect(respuestaOpcionesAdmin.status).toBe(200);
  });

  it("un ADMIN también puede usar /ventas (jerarquía de rol, no lista cerrada)", async () => {
    const respuesta = await get("/ventas/tipos-cliente", cookieAdmin);
    expect(respuesta.status).toBe(200);
  });

  it("división VENDEDOR/EMPLEADO: un VENDEDOR recibe 403 en /garantias/pantallas-vendidas; un EMPLEADO y un ADMIN sí entran", async () => {
    const respuestaVendedor = await get("/garantias/pantallas-vendidas", cookieVendedor);
    expect(respuestaVendedor.status).toBe(403);
    const respuestaEmpleado = await get("/garantias/pantallas-vendidas", cookieEmpleado);
    expect(respuestaEmpleado.status).toBe(200);
    const respuestaAdmin = await get("/garantias/pantallas-vendidas", cookieAdmin);
    expect(respuestaAdmin.status).toBe(200);
  });

  // Fecha en el pasado a propósito: la guarda de rol se prueba sin tocar el
  // inventario compartido de este fixture (otras pruebas de este archivo
  // dependen de esa única pantalla libre). Si la guarda bloqueara, el
  // resultado sería 403 ANTES de llegar a la validación de fecha — por eso
  // 400 (no 403) confirma que EMPLEADO/ADMIN sí atraviesan la guarda.
  it("división VENDEDOR/EMPLEADO: un VENDEDOR recibe 403 en POST /garantias/externa; un EMPLEADO y un ADMIN sí entran a la guarda (y llegan a la validación de fecha)", async () => {
    const cuerpo = { plataformaId, duracionId, fechaVencimiento: "2000-01-01T00:00:00.000Z" };
    const respuestaVendedor = await post("/garantias/externa", cuerpo, cookieVendedor);
    expect(respuestaVendedor.status).toBe(403);
    const respuestaEmpleado = await post("/garantias/externa", cuerpo, cookieEmpleado);
    expect(respuestaEmpleado.status).toBe(400);
    expect(((await respuestaEmpleado.json()) as RespuestaError).error.codigo).toBe("FECHA_INVALIDA");
    const respuestaAdmin = await post("/garantias/externa", cuerpo, cookieAdmin);
    expect(respuestaAdmin.status).toBe(400);
  });

  // F4.7, arreglo 2 — /garantias/costo-externo es cifra financiera (R4):
  // un EMPLEADO puede todo lo demás de este router (lo prueba arriba) pero
  // no esto.
  it("división EMPLEADO/ADMIN: un EMPLEADO recibe 403 en /garantias/costo-externo; un ADMIN sí entra", async () => {
    const respuestaEmpleado = await get(
      `/garantias/costo-externo?plataformaId=${plataformaId}&duracionId=${duracionId}`,
      cookieEmpleado,
    );
    expect(respuestaEmpleado.status).toBe(403);
    const respuestaAdmin = await get(
      `/garantias/costo-externo?plataformaId=${plataformaId}&duracionId=${duracionId}`,
      cookieAdmin,
    );
    expect(respuestaAdmin.status).toBe(200);
  });

  it("división VENDEDOR/EMPLEADO: un EMPLEADO puede crear una cuenta (POST /cuentas) pero recibe 403 en el resto de /cuentas", async () => {
    const crear = await post(
      "/cuentas",
      {
        plataformaId,
        correo: `empleado-cuenta-${randomUUID()}@test.local`,
        password: "clave-cuenta-empleado",
      },
      cookieEmpleado,
    );
    expect(crear.status).toBe(201);
    const cuerpoCreada = (await crear.json()) as { cuenta: { id: string } };
    const cuentaCreadaId = cuerpoCreada.cuenta.id;

    const listar = await get("/cuentas", cookieEmpleado);
    expect(listar.status).toBe(403);
    const verUna = await get(`/cuentas/${cuentaCreadaId}`, cookieEmpleado);
    expect(verUna.status).toBe(403);
    const verCredenciales = await get(`/cuentas/${cuentaCreadaId}/credenciales`, cookieEmpleado);
    expect(verCredenciales.status).toBe(403);
    const editar = await patchBody(`/cuentas/${cuentaCreadaId}`, { correo: "otro@test.local" }, cookieEmpleado);
    expect(editar.status).toBe(403);
    const desactivar = await patchBody(`/cuentas/${cuentaCreadaId}/desactivar`, {}, cookieEmpleado);
    expect(desactivar.status).toBe(403);
    const activar = await patchBody(`/cuentas/${cuentaCreadaId}/activar`, {}, cookieEmpleado);
    expect(activar.status).toBe(403);

    // F4.2 parte 2.2 — PATCH /cuentas/:id/pantallas/:pantallaId es ruta
    // nueva en este router, bajo la misma guarda ADMIN ya probada arriba.
    const pantallaCreada = await prismaRaw.pantalla.findFirstOrThrow({ where: { cuentaId: cuentaCreadaId } });
    const editarPantalla = await patchBody(
      `/cuentas/${cuentaCreadaId}/pantallas/${pantallaCreada.id}`,
      { pin: "1234" },
      cookieEmpleado,
    );
    expect(editarPantalla.status).toBe(403);

    await prismaRaw.pantalla.deleteMany({ where: { cuentaId: cuentaCreadaId } });
    await prismaRaw.cuenta.deleteMany({ where: { id: cuentaCreadaId } });
  });

  it("división VENDEDOR/EMPLEADO: un EMPLEADO recibe 403 en /usuarios, /empresas, /ventas/listado, /ventas/totales y /precios (ADMIN en adelante)", async () => {
    for (const ruta of ["/usuarios", "/empresas", "/ventas/listado", "/ventas/totales", "/precios/unidades?plataformaId=x"]) {
      const respuesta = await get(ruta, cookieEmpleado);
      expect(respuesta.status).toBe(403);
    }
  });

  // F4.5 — estadísticas segmentadas: montada después de la misma escalada
  // de rol que /listado y /totales, así que hereda su guarda — esta prueba
  // confirma que de verdad lo hace, no solo que el código "se parece".
  it("F4.5: /ventas/estadisticas es solo de ADMIN en adelante (VENDEDOR y EMPLEADO reciben 403, sin cookie también — mismo comportamiento que /cuentas, /disponibilidad, etc.)", async () => {
    const sinCookie = await app.handle(new Request("http://local/ventas/estadisticas"));
    expect(sinCookie.status).toBe(403);

    const respuestaVendedor = await get("/ventas/estadisticas", cookieVendedor);
    expect(respuestaVendedor.status).toBe(403);

    const respuestaEmpleado = await get("/ventas/estadisticas", cookieEmpleado);
    expect(respuestaEmpleado.status).toBe(403);

    const respuestaAdmin = await get("/ventas/estadisticas", cookieAdmin);
    expect(respuestaAdmin.status).toBe(200);
    const cuerpo = (await respuestaAdmin.json()) as {
      periodo: { desde: string; hasta: string };
      resumen: { numeroVentas: number };
      porTipo: unknown[];
      porPaquete: unknown[];
      porVendedor: unknown[];
      porPlataforma: unknown[];
    };
    expect(typeof cuerpo.periodo.desde).toBe("string");
    expect(typeof cuerpo.resumen.numeroVentas).toBe("number");
    expect(Array.isArray(cuerpo.porTipo)).toBe(true);
    expect(Array.isArray(cuerpo.porPaquete)).toBe(true);
    expect(Array.isArray(cuerpo.porVendedor)).toBe(true);
    expect(Array.isArray(cuerpo.porPlataforma)).toBe(true);
  });

  it("F4.5: /ventas/estadisticas con 'desde' sin 'hasta' (rango libre a medias) responde 409, no 200 con un rango adivinado", async () => {
    const respuesta = await get("/ventas/estadisticas?desde=2026-01-01", cookieAdmin);
    expect(respuesta.status).toBe(409);
  });

  it("nadie pierde la capacidad de vender: VENDEDOR y EMPLEADO venden y ven /ventas/mias", async () => {
    for (const cookie of [cookieVendedor, cookieEmpleado]) {
      const tiposCliente = await get("/ventas/tipos-cliente", cookie);
      expect(tiposCliente.status).toBe(200);
      const mias = await get("/ventas/mias", cookie);
      expect(mias.status).toBe(200);
    }
  });

  it("Entrega 9: un VENDEDOR vende y ve /ventas/mias, pero recibe 403 en /listado, /totales y al anular; un ADMIN sí puede usar esas rutas", async () => {
    const respuestaVenta = await post("/ventas", { tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId }, cookieVendedor);
    expect(respuestaVenta.status).toBe(201);
    const cuerpoVenta = (await respuestaVenta.json()) as { venta: { id: string } };
    const ventaId = cuerpoVenta.venta.id;

    const respuestaMias = await get("/ventas/mias", cookieVendedor);
    expect(respuestaMias.status).toBe(200);

    const respuestaListadoVendedor = await get("/ventas/listado", cookieVendedor);
    expect(respuestaListadoVendedor.status).toBe(403);
    const respuestaTotalesVendedor = await get("/ventas/totales", cookieVendedor);
    expect(respuestaTotalesVendedor.status).toBe(403);
    const respuestaAnularVendedor = await patch(`/ventas/${ventaId}/anular`, cookieVendedor);
    expect(respuestaAnularVendedor.status).toBe(403);

    const respuestaListadoAdmin = await get("/ventas/listado", cookieAdmin);
    expect(respuestaListadoAdmin.status).toBe(200);
    const respuestaTotalesAdmin = await get("/ventas/totales", cookieAdmin);
    expect(respuestaTotalesAdmin.status).toBe(200);
    const respuestaAnularAdmin = await patch(`/ventas/${ventaId}/anular`, cookieAdmin);
    expect(respuestaAnularAdmin.status).toBe(200);
  });

  // Entrega 10: /ventas/codigos se montó después de la guarda de ADMIN de la
  // línea de /listado. Esta prueba existe porque el endpoint devuelve los
  // códigos de TODA la empresa sin paginar: si la guarda se moviera de nivel,
  // un VENDEDOR se llevaría las compras de sus compañeros en una sola llamada.
  it("Entrega 10: /ventas/codigos es solo de ADMIN, trae el conjunto filtrado completo y deja fuera las anuladas", async () => {
    const respuestaVenta = await post("/ventas", { tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId }, cookieVendedor);
    expect(respuestaVenta.status).toBe(201);
    const { venta } = (await respuestaVenta.json()) as { venta: { id: string; codigoCompra: string } };

    const respuestaVendedor = await get("/ventas/codigos", cookieVendedor);
    expect(respuestaVendedor.status).toBe(403);

    const respuestaAdmin = await get("/ventas/codigos", cookieAdmin);
    expect(respuestaAdmin.status).toBe(200);
    const { codigos } = (await respuestaAdmin.json()) as { codigos: string[] };
    expect(codigos).toContain(venta.codigoCompra);

    const respuestaAnular = await patch(`/ventas/${venta.id}/anular`, cookieAdmin);
    expect(respuestaAnular.status).toBe(200);

    const despues = await get("/ventas/codigos", cookieAdmin);
    const { codigos: codigosDespues } = (await despues.json()) as { codigos: string[] };
    expect(codigosDespues).not.toContain(venta.codigoCompra);
  });

  // Saldo: desde la división VENDEDOR/EMPLEADO, todo VENDEDOR usa saldo y
  // todo EMPLEADO nunca lo usa — sin ningún paso de activación intermedio,
  // es 100% consecuencia del rol. Un ADMIN le carga saldo al VENDEDOR, y
  // desde ese momento sus ventas lo consumen. Cubre además R4 (los
  // endpoints de administración de saldo son solo de ADMIN) montado junto
  // al resto de la app compuesta.
  it("Saldo: un VENDEDOR nuevo ya ve saldo propio en cero sin ningún paso de activación (es rol-driven); un EMPLEADO nunca lo ve; ADMIN carga saldo, y la venta del VENDEDOR lo consume", async () => {
    // Fixture propio, aislado del vendedorId/cookieVendedor compartido (ese
    // viene precargado con saldo para las pruebas de "Entrega 9/10" — ver el
    // comentario en beforeAll): este necesita arrancar en cero de verdad.
    const email = `vendedor-saldo-cero-app-compuesta-${randomUUID()}@test.local`;
    emailsUsuarios.push(email);
    const hashLocal = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
    const vendedorSaldoCero = await prismaRaw.usuario.create({
      data: { empresaId, email, passwordHash: hashLocal, nombre: "Vendedor saldo cero", rol: "VENDEDOR" },
    });
    const cookieVendedorSaldoCero = await iniciarSesion(email);

    const propioAntes = await get("/perfil/saldo", cookieVendedorSaldoCero);
    expect(propioAntes.status).toBe(200);
    expect(await propioAntes.json()).toEqual({ usaSaldo: true, saldo: "0" });

    const historialAntes = await get("/perfil/saldo/movimientos", cookieVendedorSaldoCero);
    expect(historialAntes.status).toBe(200);
    expect(await historialAntes.json()).toEqual({ movimientos: [] });

    // Un EMPLEADO no tiene saldo bajo ninguna circunstancia (rol-driven).
    const propioEmpleado = await get("/perfil/saldo", cookieEmpleado);
    expect(propioEmpleado.status).toBe(200);
    expect(await propioEmpleado.json()).toEqual({ usaSaldo: false, saldo: null });

    // Un VENDEDOR no puede administrar saldo, ni el propio ni el de otros.
    const cargarDesdeVendedor = await post(
      `/usuarios/${vendedorSaldoCero.id}/saldo/cargar`,
      { monto: "50000" },
      cookieVendedorSaldoCero,
    );
    expect(cargarDesdeVendedor.status).toBe(403);

    const carga = await post(`/usuarios/${vendedorSaldoCero.id}/saldo/cargar`, { monto: "50000" }, cookieAdmin);
    expect(carga.status).toBe(200);
    const { usuario: usuarioCargado } = (await carga.json()) as { usuario: { saldo: string } };
    expect(new Prisma.Decimal(usuarioCargado.saldo).equals(50000)).toBe(true);

    const propioDespuesDeCargar = await get("/perfil/saldo", cookieVendedorSaldoCero);
    const { usaSaldo: usaSaldoDespuesDeCargar, saldo: saldoDespuesDeCargar } = (await propioDespuesDeCargar.json()) as {
      usaSaldo: boolean;
      saldo: string;
    };
    expect(usaSaldoDespuesDeCargar).toBe(true);
    expect(new Prisma.Decimal(saldoDespuesDeCargar).equals(50000)).toBe(true);

    const respuestaVenta = await post(
      "/ventas",
      { tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId },
      cookieVendedorSaldoCero,
    );
    expect(respuestaVenta.status).toBe(201);
    const { venta } = (await respuestaVenta.json()) as { venta: { id: string; precioVenta: string } };

    const propioDespuesDeVender = await get("/perfil/saldo", cookieVendedorSaldoCero);
    const { saldo: saldoDespuesDeVender } = (await propioDespuesDeVender.json()) as { saldo: string };
    expect(new Prisma.Decimal(saldoDespuesDeVender).equals(new Prisma.Decimal("50000").minus(venta.precioVenta))).toBe(
      true,
    );

    // El VENDEDOR ve su propio historial; un ADMIN ve el historial de
    // cualquiera de su empresa desde /usuarios.
    const historialPropio = await get("/perfil/saldo/movimientos", cookieVendedorSaldoCero);
    const { movimientos: movimientosPropios } = (await historialPropio.json()) as { movimientos: unknown[] };
    expect(movimientosPropios.length).toBe(2); // CARGA + CONSUMO

    const historialDesdeAdmin = await get(`/usuarios/${vendedorSaldoCero.id}/saldo/movimientos`, cookieAdmin);
    expect(historialDesdeAdmin.status).toBe(200);
    const { movimientos: movimientosDesdeAdmin } = (await historialDesdeAdmin.json()) as { movimientos: unknown[] };
    expect(movimientosDesdeAdmin.length).toBe(2);

    const historialDesdeVendedorSobreSiMismo = await get(
      `/usuarios/${vendedorSaldoCero.id}/saldo/movimientos`,
      cookieVendedorSaldoCero,
    );
    expect(historialDesdeVendedorSobreSiMismo.status).toBe(403);
  });

  // Regresión: paquetes.ts, precios.ts, cuentas.ts, disponibilidad.ts y
  // ventas.ts declaraban su propio onBeforeHandle de SIN_EMPRESA_ACTIVA con
  // { as: "scoped" } directamente sobre la instancia exportada que index.ts
  // monta sobre app. "scoped" sube exactamente un nivel — y como esa
  // instancia se monta directo sobre app, ese nivel ES app, así que el hook
  // se aplicaba a TODA la app compuesta. Para cualquier request sin empresa
  // activa (sin cookie o con versionSesion vencida), paquetes.ts respondía
  // primero (es el primero de los cinco en montarse) y tapaba el 401/403
  // real de /cuentas, /disponibilidad, /plantillas y /perfil con un 400
  // SIN_EMPRESA_ACTIVA ajeno. Las pruebas por router nunca lo detectan
  // porque cada router se prueba con sesión válida o aislado con .handle().
  it("una petición sin cookie recibe el 401/403 propio de cada router, no un SIN_EMPRESA_ACTIVA filtrado desde paquetes/precios/cuentas/disponibilidad/ventas", async () => {
    const sinCookie = async (ruta: string) => app.handle(new Request(`http://local${ruta}`));

    const respuestaPerfil = await sinCookie("/perfil");
    expect(respuestaPerfil.status).toBe(401);
    expect(((await respuestaPerfil.json()) as RespuestaError).error.codigo).toBe("NO_AUTENTICADO");

    for (const ruta of ["/perfil/saldo", "/perfil/saldo/movimientos"]) {
      const respuesta = await sinCookie(ruta);
      expect(respuesta.status).toBe(401);
      expect(((await respuesta.json()) as RespuestaError).error.codigo).toBe("NO_AUTENTICADO");
    }

    for (const ruta of [
      "/cuentas",
      "/cuentas/por-reiniciar",
      "/disponibilidad",
      "/plantillas",
      "/paquetes",
      "/garantias/pantallas-vendidas",
      "/garantias/catalogo-externa",
      "/garantias/costo-externo?plataformaId=cualquier-id&duracionId=cualquier-id",
      "/plataformas/cualquier-id/pantallas",
      // F6.2 — mismo escalón base que /cuentas y /disponibilidad.
      "/turnos?desde=2026-01-01&hasta=2026-01-07",
      "/festivos?anio=2026",
    ]) {
      const respuesta = await sinCookie(ruta);
      expect(respuesta.status).toBe(403);
      expect(((await respuesta.json()) as RespuestaError).error.codigo).toBe("PERMISO_DENEGADO");
    }

    // PUT /plataformas/:id/pantallas — misma guarda ADMIN, con cuerpo válido
    // para que la validación del esquema no tape el 403 real (ver comentario
    // debajo sobre sinCookieConMetodo).
    const respuestaPutPlantilla = await app.handle(
      new Request("http://local/plataformas/cualquier-id/pantallas", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pantallas: [] }),
      }),
    );
    expect(respuestaPutPlantilla.status).toBe(403);
    expect(((await respuestaPutPlantilla.json()) as RespuestaError).error.codigo).toBe("PERMISO_DENEGADO");

    // Cuerpo válido en cada caso: la validación del esquema corre antes que
    // la guarda de autenticación, así que un cuerpo vacío daría 422 por la
    // razón equivocada, no 401 por falta de sesión.
    const sinCookieConMetodo = async (metodo: string, ruta: string, cuerpo?: unknown) =>
      app.handle(
        new Request(`http://local${ruta}`, {
          method: metodo,
          headers: cuerpo !== undefined ? { "content-type": "application/json" } : {},
          body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
        }),
      );

    // Mismo comportamiento que /cuentas, /disponibilidad, etc. en esta app
    // compuesta: 403 PERMISO_DENEGADO, no 401 (ver el bloque anterior).
    for (const [metodo, ruta, cuerpo] of [
      ["POST", `/usuarios/${vendedorId}/saldo/cargar`, { monto: "1000" }],
      ["POST", `/usuarios/${vendedorId}/saldo/ajuste`, { monto: "1000", nota: "x" }],
      ["GET", `/usuarios/${vendedorId}/saldo/movimientos`, undefined],
      [
        "POST",
        "/garantias/externa",
        { plataformaId: "cualquier-id", duracionId: "cualquier-id", fechaVencimiento: "2099-01-01T00:00:00.000Z" },
      ],
      // F4.11 — misma guarda ADMIN que el resto de /cuentas.
      ["POST", "/cuentas/cualquier-id/reiniciar", { password: "Lo#Que#Sea1" }],
    ] as const) {
      const respuesta = await sinCookieConMetodo(metodo, ruta, cuerpo);
      expect(respuesta.status).toBe(403);
      expect(((await respuesta.json()) as RespuestaError).error.codigo).toBe("PERMISO_DENEGADO");
    }
  });

  // contexto.ts lee rol desde la BD en cada petición (igual que
  // versionSesion), no del JWT firmado al iniciar sesión: cambiar el rol de
  // un usuario debe surtir efecto en su SIGUIENTE petición, con la misma
  // cookie, sin que tenga que volver a iniciar sesión.
  it("el rol se lee de la BD en cada petición: subir a un usuario de VENDEDOR a EMPLEADO le abre /garantias/pantallas-vendidas sin volver a iniciar sesión", async () => {
    const email = `rol-dinamico-app-compuesta-${randomUUID()}@test.local`;
    emailsUsuarios.push(email);
    const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });
    const usuario = await prismaRaw.usuario.create({
      data: { empresaId, email, passwordHash: hash, nombre: "Rol dinámico", rol: "VENDEDOR" },
    });
    const cookie = await iniciarSesion(email);

    const antes = await get("/garantias/pantallas-vendidas", cookie);
    expect(antes.status).toBe(403);

    const cambioRol = await patchBody(`/usuarios/${usuario.id}/rol`, { rol: "EMPLEADO" }, cookieAdmin);
    expect(cambioRol.status).toBe(200);

    // Misma cookie de antes: si el rol viniera del JWT, esto seguiría en 403.
    const despues = await get("/garantias/pantallas-vendidas", cookie);
    expect(despues.status).toBe(200);
  });

  // F6.2 — /turnos y /festivos son routers nuevos, montados al final de la
  // cadena: esta prueba confirma que su guarda base llega hasta aquí sin
  // que nada de lo montado antes la contamine, y que escala a ADMIN
  // exactamente donde el router lo hace (misma mecánica que /cuentas y
  // /disponibilidad arriba). /festivos sigue en VENDEDOR en adelante;
  // /turnos subió a EMPLEADO en F6.3 (ver bloque de abajo).
  it("un ADMIN puede usar /turnos y /festivos aunque el resto de la app compuesta también esté montado", async () => {
    const respuestaTurnos = await get("/turnos?desde=2026-01-01&hasta=2026-01-07");
    expect(respuestaTurnos.status).toBe(200);
    const respuestaFestivos = await get("/festivos?anio=2026");
    expect(respuestaFestivos.status).toBe(200);
  });

  it("un EMPLEADO puede listar /turnos y /festivos (forzado a sus propios turnos), pero recibe 403 en las rutas de administración de ambos", async () => {
    const listadoTurnos = await get("/turnos?desde=2026-01-01&hasta=2026-01-07", cookieEmpleado);
    expect(listadoTurnos.status).toBe(200);
    const listadoFestivos = await get("/festivos?anio=2026", cookieEmpleado);
    expect(listadoFestivos.status).toBe(200);

    expect(
      (
        await post(
          "/turnos",
          { usuarioId: vendedorId, inicio: "2026-01-05T08:00:00.000Z", fin: "2026-01-05T12:00:00.000Z" },
          cookieEmpleado,
        )
      ).status,
    ).toBe(403);
    expect((await get("/turnos/horas?desde=2026-01-01&hasta=2026-01-07", cookieEmpleado)).status).toBe(403);
    expect((await post("/festivos/generar", { anio: 2026 }, cookieEmpleado)).status).toBe(403);
    expect((await post("/festivos", { fecha: "2026-01-02", nombre: "Festivo de prueba" }, cookieEmpleado)).status).toBe(
      403,
    );
  });

  // F6.3, parte 0.2: un VENDEDOR es un revendedor externo con saldo
  // prepago, no tiene turno laboral — corrige el error de F6.2 que dejaba
  // /turnos visible desde VENDEDOR. /festivos no cambió: sigue siendo una
  // tabla de referencia de lectura abierta a VENDEDOR en adelante.
  it("un VENDEDOR recibe 403 en todas las rutas de /turnos (F6.3: planta, no revendedores), pero sigue pudiendo listar /festivos", async () => {
    expect((await get("/turnos?desde=2026-01-01&hasta=2026-01-07", cookieVendedor)).status).toBe(403);
    expect(
      (
        await post(
          "/turnos",
          { usuarioId: vendedorId, inicio: "2026-01-05T08:00:00.000Z", fin: "2026-01-05T12:00:00.000Z" },
          cookieVendedor,
        )
      ).status,
    ).toBe(403);
    expect((await get("/turnos/horas?desde=2026-01-01&hasta=2026-01-07", cookieVendedor)).status).toBe(403);

    const listadoFestivos = await get("/festivos?anio=2026", cookieVendedor);
    expect(listadoFestivos.status).toBe(200);
  });

  // F6.3 — /horas-adicionales es un router nuevo, montado al final de la
  // cadena: misma prueba de scope que /turnos y /festivos arriba. EMPLEADO
  // entra a la base (lista/crea las suyas) pero no a aprobar/rechazar ni al
  // resumen (ADMIN en adelante); VENDEDOR no entra a nada del router.
  it("un ADMIN puede usar /horas-adicionales y su resumen aunque el resto de la app compuesta también esté montado", async () => {
    const respuestaLista = await get("/horas-adicionales?desde=2026-01-01&hasta=2026-01-07");
    expect(respuestaLista.status).toBe(200);
    const respuestaResumen = await get("/horas-adicionales/resumen?desde=2026-01-01&hasta=2026-01-07");
    expect(respuestaResumen.status).toBe(200);
  });

  it("un EMPLEADO puede listar y crear sus propias /horas-adicionales, pero recibe 403 en aprobar/rechazar y en el resumen", async () => {
    const listado = await get("/horas-adicionales?desde=2026-01-01&hasta=2026-01-07", cookieEmpleado);
    expect(listado.status).toBe(200);

    const creada = await post(
      "/horas-adicionales",
      { inicio: "2026-01-05T20:00:00.000Z", fin: "2026-01-05T22:00:00.000Z" },
      cookieEmpleado,
    );
    expect(creada.status).toBe(201);
    const { horaAdicional } = (await creada.json()) as { horaAdicional: { id: string } };

    expect((await patch(`/horas-adicionales/${horaAdicional.id}/aprobar`, cookieEmpleado)).status).toBe(403);
    expect((await patch(`/horas-adicionales/${horaAdicional.id}/rechazar`, cookieEmpleado)).status).toBe(403);
    expect((await get("/horas-adicionales/resumen?desde=2026-01-01&hasta=2026-01-07", cookieEmpleado)).status).toBe(
      403,
    );

    await prismaRaw.horaAdicional.delete({ where: { id: horaAdicional.id } });
  });

  it("un VENDEDOR recibe 403 en todas las rutas de /horas-adicionales (F6.3: planta, no revendedores)", async () => {
    expect((await get("/horas-adicionales?desde=2026-01-01&hasta=2026-01-07", cookieVendedor)).status).toBe(403);
    expect(
      (await post("/horas-adicionales", { inicio: "2026-01-05T20:00:00.000Z", fin: "2026-01-05T22:00:00.000Z" }, cookieVendedor))
        .status,
    ).toBe(403);
    expect((await get("/horas-adicionales/resumen?desde=2026-01-01&hasta=2026-01-07", cookieVendedor)).status).toBe(
      403,
    );
  });

  // F6.4 — /reportes es un router nuevo, montado al final de la cadena:
  // misma prueba de scope que los anteriores. EMPLEADO entra a /mio (lo
  // suyo) pero no a la lista ni a /faltantes (ADMIN en adelante); VENDEDOR
  // no entra a nada del router (mismo criterio que F6.3: no reporta).
  // La semana usada es la actual real (Bogotá), porque PUT /mio solo acepta
  // la semana actual o la anterior.
  const semanaActualISO = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());

  it("un ADMIN puede usar /reportes/mio, /reportes y /reportes/faltantes aunque el resto de la app compuesta también esté montado", async () => {
    const guardado = await put(
      "/reportes/mio",
      { semana: semanaActualISO, pendientes: "Nada", fallas: "", oportunidades: "" },
      cookieAdmin,
    );
    expect(guardado.status).toBe(200);
    const { reporte } = (await guardado.json()) as { reporte: { id: string } };

    expect((await get(`/reportes/mio?semana=${semanaActualISO}`)).status).toBe(200);
    expect((await get(`/reportes?semana=${semanaActualISO}`)).status).toBe(200);
    expect((await get(`/reportes/faltantes?semana=${semanaActualISO}`)).status).toBe(200);

    await prismaRaw.reporteSemanal.delete({ where: { id: reporte.id } });
  });

  it("un EMPLEADO puede leer y escribir su propio /reportes/mio, pero recibe 403 en /reportes y /reportes/faltantes", async () => {
    const guardado = await put(
      "/reportes/mio",
      { semana: semanaActualISO, pendientes: "", fallas: "Ninguna", oportunidades: "" },
      cookieEmpleado,
    );
    expect(guardado.status).toBe(200);
    const { reporte } = (await guardado.json()) as { reporte: { id: string } };

    expect((await get(`/reportes/mio?semana=${semanaActualISO}`, cookieEmpleado)).status).toBe(200);
    expect((await get(`/reportes?semana=${semanaActualISO}`, cookieEmpleado)).status).toBe(403);
    expect((await get(`/reportes/faltantes?semana=${semanaActualISO}`, cookieEmpleado)).status).toBe(403);

    await prismaRaw.reporteSemanal.delete({ where: { id: reporte.id } });
  });

  it("un VENDEDOR recibe 403 en todas las rutas de /reportes (F6.4: planta, no revendedores)", async () => {
    expect((await get(`/reportes/mio?semana=${semanaActualISO}`, cookieVendedor)).status).toBe(403);
    expect(
      (
        await put(
          "/reportes/mio",
          { semana: semanaActualISO, pendientes: "x", fallas: "", oportunidades: "" },
          cookieVendedor,
        )
      ).status,
    ).toBe(403);
    expect((await get(`/reportes?semana=${semanaActualISO}`, cookieVendedor)).status).toBe(403);
    expect((await get(`/reportes/faltantes?semana=${semanaActualISO}`, cookieVendedor)).status).toBe(403);
  });

  // F6.5 — /comisiones es un router nuevo, montado al final de la cadena:
  // misma prueba de scope que los anteriores. F6.6 le agregó /mias (EMPLEADO
  // en adelante) y /resumen (ADMIN) — configuracion/historial/simulacion
  // siguen ADMIN-only (política + cifras financieras, R4).
  it("un ADMIN puede usar las rutas de /comisiones aunque el resto de la app compuesta también esté montado", async () => {
    const guardado = await put(
      "/comisiones/configuracion",
      { modo: "FIJO_POR_PANTALLA", valor: "1000", umbralCantidad: 10, umbralAmbito: "TOTAL", umbralPeriodo: "DIA" },
      cookieAdmin,
    );
    expect(guardado.status).toBe(201);

    expect((await get("/comisiones/configuracion")).status).toBe(200);
    expect((await get("/comisiones/configuracion/historial")).status).toBe(200);

    const simulacion = await post("/comisiones/simulacion", {
      desde: "2026-01-01",
      hasta: "2026-01-31",
      modo: "FIJO_POR_PANTALLA",
      valor: "1000",
      umbralCantidad: 10,
      umbralAmbito: "TOTAL",
      umbralPeriodo: "DIA",
    });
    expect(simulacion.status).toBe(200);

    expect((await get("/comisiones/mias?desde=2026-01-01&hasta=2026-01-31")).status).toBe(200);
    expect((await get("/comisiones/resumen?desde=2026-01-01&hasta=2026-01-31")).status).toBe(200);
  });

  it("un EMPLEADO puede usar /comisiones/mias pero recibe 403 en el resto; un VENDEDOR recibe 403 en todas (F6.6)", async () => {
    expect((await get("/comisiones/mias?desde=2026-01-01&hasta=2026-01-31", cookieEmpleado)).status).toBe(200);
    expect((await get("/comisiones/resumen?desde=2026-01-01&hasta=2026-01-31", cookieEmpleado)).status).toBe(403);
    expect((await get("/comisiones/configuracion", cookieEmpleado)).status).toBe(403);
    expect((await get("/comisiones/configuracion/historial", cookieEmpleado)).status).toBe(403);

    expect((await get("/comisiones/mias?desde=2026-01-01&hasta=2026-01-31", cookieVendedor)).status).toBe(403);

    for (const cookie of [cookieEmpleado, cookieVendedor]) {
      expect((await get("/comisiones/configuracion", cookie)).status).toBe(403);
      expect((await get("/comisiones/configuracion/historial", cookie)).status).toBe(403);
      expect(
        (
          await put(
            "/comisiones/configuracion",
            { modo: "FIJO_POR_PANTALLA", valor: "1000", umbralCantidad: 10, umbralAmbito: "TOTAL", umbralPeriodo: "DIA" },
            cookie,
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await post(
            "/comisiones/simulacion",
            {
              desde: "2026-01-01",
              hasta: "2026-01-31",
              modo: "FIJO_POR_PANTALLA",
              valor: "1000",
              umbralCantidad: 10,
              umbralAmbito: "TOTAL",
              umbralPeriodo: "DIA",
            },
            cookie,
          )
        ).status,
      ).toBe(403);
      expect((await get("/comisiones/resumen?desde=2026-01-01&hasta=2026-01-31", cookie)).status).toBe(403);
    }
  });

  // F6.7 — /instrucciones es un router nuevo, montado al final de la
  // cadena (después de /comisiones). Mezcla dos niveles de guarda en la
  // misma instancia, igual que /reportes y /turnos: EMPLEADO en adelante
  // para leer y marcar cumplida, ADMIN en adelante para administrar. Un
  // VENDEDOR no entra a nada (mismo criterio que F6.3/F6.4: no recibe
  // instrucciones de operación).
  it("un ADMIN puede crear, publicar, listar, consultar cumplimiento y borrar en /instrucciones aunque el resto de la app compuesta también esté montado", async () => {
    const creada = await post("/instrucciones", { titulo: "Instrucción de prueba", semana: semanaActualISO });
    expect(creada.status).toBe(201);
    const { instruccion } = (await creada.json()) as { instruccion: { id: string } };

    expect((await patch(`/instrucciones/${instruccion.id}/publicar`)).status).toBe(200);
    expect((await get(`/instrucciones?semana=${semanaActualISO}`)).status).toBe(200);
    expect((await get(`/instrucciones/${instruccion.id}/cumplimiento`)).status).toBe(200);
    // F6.8: sin videos, el propio progreso del ADMIN viene vacío.
    expect((await get(`/instrucciones/${instruccion.id}/progreso`)).status).toBe(200);

    // Publicada: no se borra (409) hasta despublicarla.
    expect((await del(`/instrucciones/${instruccion.id}`)).status).toBe(409);
    expect((await patch(`/instrucciones/${instruccion.id}/despublicar`)).status).toBe(200);

    // Corrección manual de duracionSegundos (hueco F6.7/F6.8): la guarda de
    // ADMIN deja pasar aunque "alguno" no sea un archivo real.
    expect((await patchBody(`/instrucciones/${instruccion.id}/archivos/alguno`, { duracionSegundos: 60 })).status).toBe(404);

    expect((await del(`/instrucciones/${instruccion.id}`)).status).toBe(200);
  });

  it("un EMPLEADO puede leer /instrucciones y marcar cumplida, pero recibe 403 en las rutas de administración", async () => {
    const creada = await post("/instrucciones", { titulo: "Instrucción para empleados", semana: semanaActualISO });
    const { instruccion } = (await creada.json()) as { instruccion: { id: string } };
    await patch(`/instrucciones/${instruccion.id}/publicar`);

    expect((await get(`/instrucciones?semana=${semanaActualISO}`, cookieEmpleado)).status).toBe(200);
    expect((await post(`/instrucciones/${instruccion.id}/completar`, {}, cookieEmpleado)).status).toBe(200);

    expect((await post("/instrucciones", { titulo: "x", semana: semanaActualISO }, cookieEmpleado)).status).toBe(403);
    expect((await patch(`/instrucciones/${instruccion.id}/publicar`, cookieEmpleado)).status).toBe(403);
    expect((await patch(`/instrucciones/${instruccion.id}/despublicar`, cookieEmpleado)).status).toBe(403);
    expect((await del(`/instrucciones/${instruccion.id}`, cookieEmpleado)).status).toBe(403);
    expect(
      (
        await post(
          `/instrucciones/${instruccion.id}/archivos/url-subida`,
          { nombre: "a.png", contentType: "image/png", bytes: 100 },
          cookieEmpleado,
        )
      ).status,
    ).toBe(403);
    expect((await get(`/instrucciones/${instruccion.id}/cumplimiento`, cookieEmpleado)).status).toBe(403);
    expect(
      (await patchBody(`/instrucciones/${instruccion.id}/archivos/alguno`, { duracionSegundos: 60 }, cookieEmpleado)).status,
    ).toBe(403);

    // F6.8: EMPLEADO atraviesa la guarda (llega a la lógica de negocio, que
    // responde 404 porque "alguno" no es un archivo real) — distinto del
    // 403 de VENDEDOR en el mismo caso, abajo.
    expect(
      (await post(`/instrucciones/${instruccion.id}/archivos/alguno/progreso`, { desde: 0, hasta: 1 }, cookieEmpleado)).status,
    ).toBe(404);
    expect((await get(`/instrucciones/${instruccion.id}/progreso`, cookieEmpleado)).status).toBe(200);

    await patch(`/instrucciones/${instruccion.id}/despublicar`);
    await del(`/instrucciones/${instruccion.id}`);
  });

  it("un VENDEDOR recibe 403 en todas las rutas de /instrucciones (F6.7: mismo criterio que F6.3/F6.4, no recibe instrucciones)", async () => {
    const creada = await post("/instrucciones", { titulo: "Instrucción para vendedor", semana: semanaActualISO });
    const { instruccion } = (await creada.json()) as { instruccion: { id: string } };
    await patch(`/instrucciones/${instruccion.id}/publicar`);

    expect((await get(`/instrucciones?semana=${semanaActualISO}`, cookieVendedor)).status).toBe(403);
    expect((await post(`/instrucciones/${instruccion.id}/completar`, {}, cookieVendedor)).status).toBe(403);
    expect(
      (await get(`/instrucciones/${instruccion.id}/archivos/alguno/url`, cookieVendedor)).status,
    ).toBe(403);
    expect((await post("/instrucciones", { titulo: "x", semana: semanaActualISO }, cookieVendedor)).status).toBe(403);
    expect(
      (await patchBody(`/instrucciones/${instruccion.id}/archivos/alguno`, { duracionSegundos: 60 }, cookieVendedor)).status,
    ).toBe(403);
    // F6.8: la guarda de rol bloquea antes de llegar a buscar el archivo.
    expect(
      (await post(`/instrucciones/${instruccion.id}/archivos/alguno/progreso`, { desde: 0, hasta: 1 }, cookieVendedor)).status,
    ).toBe(403);
    expect((await get(`/instrucciones/${instruccion.id}/progreso`, cookieVendedor)).status).toBe(403);

    await patch(`/instrucciones/${instruccion.id}/despublicar`);
    await del(`/instrucciones/${instruccion.id}`);
  });

  // F6.9 — /panel-empleado es un router nuevo, montado al final de la
  // cadena (después de /instrucciones). Mezcla dos niveles de guarda en la
  // misma instancia: EMPLEADO en adelante para el propio panel, ADMIN en
  // adelante para el de cualquier empleado. Un VENDEDOR no entra a nada
  // (R1/R4 y las 8 pruebas completas viven en panel-empleado.test.ts; aquí
  // solo se verifica que la guarda de rol sobrevive montada junto al resto
  // de la app).
  it("un ADMIN puede ver su propio panel y el de cualquier empleado aunque el resto de la app compuesta también esté montado", async () => {
    expect((await get("/panel-empleado")).status).toBe(200);
    expect((await get(`/panel-empleado/${empleadoId}`)).status).toBe(200);
  });

  it("un EMPLEADO puede ver su propio panel, pero recibe 403 al pedir el de otro usuario", async () => {
    expect((await get("/panel-empleado", cookieEmpleado)).status).toBe(200);
    expect((await get(`/panel-empleado/${empleadoId}`, cookieEmpleado)).status).toBe(403);
  });

  it("un VENDEDOR recibe 403 en las dos rutas de /panel-empleado (F6.9: mismo criterio que F6.3/F6.4/F6.7)", async () => {
    expect((await get("/panel-empleado", cookieVendedor)).status).toBe(403);
    expect((await get(`/panel-empleado/${empleadoId}`, cookieVendedor)).status).toBe(403);
  });
});
