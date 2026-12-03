import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import argon2 from "argon2";
// prismaRaw en este archivo: excepción explícita — arma la fixture fuera de
// cualquier contexto de empresa autenticado, igual que cuentas.test.ts.
import { prismaRaw } from "../lib/prisma.ts";
import { Prisma } from "../generated/prisma/client.ts";
import { cifrar } from "../lib/cifrado.ts";
import { auth } from "./auth.ts";
import { ventas } from "./ventas.ts";

const CONTRASENA = "Clave#Segura123";

async function iniciarSesion(email: string): Promise<string> {
  const respuesta = await auth.handle(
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

describe("Rutas de ventas (venta rápida)", () => {
  let empresaId: string;
  let cookieAdmin: string;
  let cookieVendedor: string;
  let plataformaId: string;
  let duracionId: string;
  let tipoClienteId: string;

  beforeAll(async () => {
    const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });

    const empresa = await prismaRaw.empresa.create({
      data: { nombre: "Empresa ventas-ruta (ventas.test)", prefijoCodigo: "VTR" },
    });
    empresaId = empresa.id;

    const adminEmail = `admin-ventas-ruta-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({
      data: { empresaId, email: adminEmail, passwordHash: hash, nombre: "Admin", rol: "ADMIN" },
    });
    cookieAdmin = await iniciarSesion(adminEmail);

    const vendedorEmail = `empleado-ventas-ruta-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({
      data: { empresaId, email: vendedorEmail, passwordHash: hash, nombre: "Empleado", rol: "EMPLEADO" },
    });
    cookieVendedor = await iniciarSesion(vendedorEmail);

    const plataforma = await prismaRaw.plataforma.create({
      data: { empresaId, nombre: "Netflix (ventas-ruta.test)", capacidadPantallas: 1, usaPerfilPin: false },
    });
    plataformaId = plataforma.id;

    const cuenta = await prismaRaw.cuenta.create({
      data: { empresaId, plataformaId, correo: "netflix@ventas-ruta.test", password: cifrar("clave"), capacidadPantallas: 2 },
    });
    await prismaRaw.pantalla.create({ data: { empresaId, cuentaId: cuenta.id, numero: 1 } });
    await prismaRaw.pantalla.create({ data: { empresaId, cuentaId: cuenta.id, numero: 2 } });

    const duracion = await prismaRaw.duracion.create({
      data: { empresaId, nombre: "30 días (ventas-ruta.test)", cantidad: 30, unidad: "DIAS" },
    });
    duracionId = duracion.id;

    const tipoCliente = await prismaRaw.tipoCliente.create({ data: { empresaId, nombre: "Nuevo (ventas-ruta.test)" } });
    tipoClienteId = tipoCliente.id;

    await prismaRaw.precio.create({
      data: { empresaId, plataformaId, duracionId, tipoClienteId, precioVenta: "15000", costo: "8000" },
    });

    // El costo real que realizarVenta consulta ya no sale de Precio.costo —
    // ver CostoPlataforma (lib/ventas.ts, camino del dinero).
    await prismaRaw.costoPlataforma.create({
      data: { empresaId, plataformaId, duracionId, costo: "8000" },
    });

    await prismaRaw.plantillaMensaje.create({
      data: { empresaId, tipo: "UNIDAD", contenido: "Código {{codigoCompra}} - {{correo}} - {{clave}}" },
    });
    await prismaRaw.plantillaMensaje.create({
      data: { empresaId, tipo: "PAQUETE", contenido: "Código {{codigoCompra}} - {{paquete}}\n{{listaCuentas}}" },
    });
  });

  afterAll(async () => {
    await prismaRaw.ventaDetalle.deleteMany({ where: { empresaId } });
    await prismaRaw.venta.deleteMany({ where: { empresaId } });
    await prismaRaw.plantillaMensaje.deleteMany({ where: { empresaId } });
    await prismaRaw.costoPlataforma.deleteMany({ where: { empresaId } });
    await prismaRaw.precio.deleteMany({ where: { empresaId } });
    await prismaRaw.tipoCliente.deleteMany({ where: { empresaId } });
    await prismaRaw.duracion.deleteMany({ where: { empresaId } });
    await prismaRaw.pantalla.deleteMany({ where: { empresaId } });
    await prismaRaw.cuenta.deleteMany({ where: { empresaId } });
    await prismaRaw.plataforma.deleteMany({ where: { empresaId } });
    await prismaRaw.usuario.deleteMany({ where: { empresaId } });
    await prismaRaw.empresa.delete({ where: { id: empresaId } });
  });

  async function get(ruta: string, cookie: string) {
    return ventas.handle(new Request(`http://local${ruta}`, { headers: { cookie } }));
  }

  async function post(body: unknown, cookie: string) {
    return ventas.handle(
      new Request("http://local/ventas", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      }),
    );
  }

  it("un EMPLEADO ve la plataforma en el selector /ventas/plataformas con precio pero sin costo", async () => {
    const respuesta = await get(`/ventas/plataformas?duracionId=${duracionId}&tipoClienteId=${tipoClienteId}`, cookieVendedor);
    expect(respuesta.status).toBe(200);
    const cuerpo = (await respuesta.json()) as { plataformas: Array<{ id: string; precioVenta: string }> };
    const fila = cuerpo.plataformas.find((p) => p.id === plataformaId);
    expect(fila).toBeDefined();
    expect(fila?.precioVenta).toBe("15000");
    expect(JSON.stringify(fila)).not.toContain("costo");
  });

  it("R4: un EMPLEADO que vende UNIDAD recibe el mensaje pero NUNCA costo/utilidad; un ADMIN sí los recibe", async () => {
    const respuestaVendedor = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId },
      cookieVendedor,
    );
    expect(respuestaVendedor.status).toBe(201);
    const cuerpoVendedor = (await respuestaVendedor.json()) as { venta: Record<string, unknown> };
    expect(cuerpoVendedor.venta.mensajeGenerado).toBeString();
    expect(cuerpoVendedor.venta.costo).toBeUndefined();
    expect(cuerpoVendedor.venta.utilidad).toBeUndefined();

    const respuestaAdmin = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId },
      cookieAdmin,
    );
    expect(respuestaAdmin.status).toBe(201);
    const cuerpoAdmin = (await respuestaAdmin.json()) as { venta: { costo: string; utilidad: string } };
    expect(cuerpoAdmin.venta.costo).toBe("8000");
    expect(cuerpoAdmin.venta.utilidad).toBe("7000");
  });

  it("sin pantallas libres (ambas ya vendidas por las dos pruebas anteriores), responde 409 INVENTARIO_INSUFICIENTE", async () => {
    const respuesta = await post({ tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId }, cookieVendedor);
    expect(respuesta.status).toBe(409);
    const cuerpo = (await respuesta.json()) as { error: { codigo: string } };
    expect(cuerpo.error.codigo).toBe("INVENTARIO_INSUFICIENTE");
  });

  it("precio inexistente para la combinación responde 409 ITEM_NO_DISPONIBLE, no 500", async () => {
    const otraDuracion = await prismaRaw.duracion.create({
      data: { empresaId, nombre: "14 días sin precio (ventas-ruta.test)", cantidad: 14, unidad: "DIAS" },
    });

    const respuesta = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId: otraDuracion.id, tipoClienteId },
      cookieVendedor,
    );
    expect(respuesta.status).toBe(409);
    const cuerpo = (await respuesta.json()) as { error: { codigo: string } };
    expect(cuerpo.error.codigo).toBe("ITEM_NO_DISPONIBLE");

    await prismaRaw.duracion.delete({ where: { id: otraDuracion.id } });
  });
});

// ---------------------------------------------------------------------------
// Saldo — pruebas a nivel de ruta, porque la lógica de DEVOLUCION vive
// inline en el handler PATCH /:id/anular (no hay una función de lib/
// reutilizable para llamar directamente, a diferencia de realizarVenta). Las
// pruebas de concurrencia/deadlock/rollback que SÍ pueden ejercer
// realizarVenta directamente viven en lib/ventas-saldo.test.ts.
//
// Los distintos it() de este describe comparten estado (el saldo del mismo
// vendedor va avanzando de una prueba a la siguiente, igual que el
// inventario compartido del describe de arriba) — el comentario de cada
// prueba deja explícito el saldo esperado en cada paso.
// ---------------------------------------------------------------------------

describe("Rutas de ventas (Saldo) — mensaje de saldo insuficiente y devolución al anular", () => {
  let empresaId: string;
  let cookieAdmin: string;
  let cookieVendedor: string;
  let vendedorId: string;
  let plataformaId: string;
  let duracionId: string;
  let tipoClienteId: string;

  const SALDO_INICIAL = "30000";

  beforeAll(async () => {
    const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });

    const empresa = await prismaRaw.empresa.create({
      data: { nombre: "Empresa ventas-saldo-ruta (ventas.test)", prefijoCodigo: "VSR" },
    });
    empresaId = empresa.id;

    const adminEmail = `admin-ventas-saldo-ruta-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({
      data: { empresaId, email: adminEmail, passwordHash: hash, nombre: "Admin", rol: "ADMIN" },
    });
    cookieAdmin = await iniciarSesion(adminEmail);

    const vendedorEmail = `vendedor-ventas-saldo-ruta-${randomUUID()}@test.local`;
    const vendedor = await prismaRaw.usuario.create({
      data: {
        empresaId,
        email: vendedorEmail,
        passwordHash: hash,
        nombre: "Revendedor",
        rol: "VENDEDOR",
        usaSaldo: true,
        saldo: SALDO_INICIAL,
      },
    });
    vendedorId = vendedor.id;
    cookieVendedor = await iniciarSesion(vendedorEmail);

    const plataforma = await prismaRaw.plataforma.create({
      data: { empresaId, nombre: "Netflix (ventas-saldo-ruta.test)", capacidadPantallas: 1, usaPerfilPin: false },
    });
    plataformaId = plataforma.id;

    const cuenta = await prismaRaw.cuenta.create({
      data: {
        empresaId,
        plataformaId,
        correo: "netflix@ventas-saldo-ruta.test",
        password: cifrar("clave"),
        capacidadPantallas: 3,
      },
    });
    await Promise.all(
      [1, 2, 3].map((numero) => prismaRaw.pantalla.create({ data: { empresaId, cuentaId: cuenta.id, numero } })),
    );

    const duracion = await prismaRaw.duracion.create({
      data: { empresaId, nombre: "30 días (ventas-saldo-ruta.test)", cantidad: 30, unidad: "DIAS" },
    });
    duracionId = duracion.id;

    // paraVendedor:true — desde F6.11 un VENDEDOR solo vende al tipo marcado
    // de su empresa; esta prueba usa VENDEDOR, así que tiene que ser este.
    const tipoCliente = await prismaRaw.tipoCliente.create({
      data: { empresaId, nombre: "Nuevo (ventas-saldo-ruta.test)", paraVendedor: true },
    });
    tipoClienteId = tipoCliente.id;

    await prismaRaw.precio.create({
      data: { empresaId, plataformaId, duracionId, tipoClienteId, precioVenta: "10000", costo: "4000" },
    });

    await prismaRaw.plantillaMensaje.create({
      data: { empresaId, tipo: "UNIDAD", contenido: "Código {{codigoCompra}} - {{correo}} - {{clave}}" },
    });
  });

  afterAll(async () => {
    await prismaRaw.movimientoSaldo.deleteMany({ where: { empresaId } });
    await prismaRaw.ventaDetalle.deleteMany({ where: { empresaId } });
    await prismaRaw.venta.deleteMany({ where: { empresaId } });
    await prismaRaw.plantillaMensaje.deleteMany({ where: { empresaId } });
    await prismaRaw.precio.deleteMany({ where: { empresaId } });
    await prismaRaw.tipoCliente.deleteMany({ where: { empresaId } });
    await prismaRaw.duracion.deleteMany({ where: { empresaId } });
    await prismaRaw.pantalla.deleteMany({ where: { empresaId } });
    await prismaRaw.cuenta.deleteMany({ where: { empresaId } });
    await prismaRaw.plataforma.deleteMany({ where: { empresaId } });
    await prismaRaw.usuario.deleteMany({ where: { empresaId } });
    await prismaRaw.empresa.delete({ where: { id: empresaId } });
  });

  async function post(body: unknown, cookie: string) {
    return ventas.handle(
      new Request("http://local/ventas", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      }),
    );
  }

  async function anular(id: string, cookie: string) {
    return ventas.handle(new Request(`http://local/ventas/${id}/anular`, { method: "PATCH", headers: { cookie } }));
  }

  it("409 SALDO_INSUFICIENTE: el mensaje dice cuánto cuesta, cuánto tiene y cuánto le falta — no un 'saldo insuficiente' sin números", async () => {
    // Deja el saldo deliberadamente por debajo del precio (10000), con un
    // sobrante (7000) que no coincide con el propio saldo (3000) para que
    // la prueba no pueda confundir un número con otro por coincidencia.
    await prismaRaw.usuario.update({ where: { id: vendedorId }, data: { saldo: "3000" } });

    const respuesta = await post({ tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId }, cookieVendedor);
    expect(respuesta.status).toBe(409);
    const cuerpo = (await respuesta.json()) as { error: { codigo: string; mensaje: string } };
    expect(cuerpo.error.codigo).toBe("SALDO_INSUFICIENTE");
    expect(cuerpo.error.mensaje).toContain("10000"); // cuánto cuesta
    expect(cuerpo.error.mensaje).toContain("3000"); // cuánto tiene
    expect(cuerpo.error.mensaje).toContain("7000"); // cuánto le falta

    // Nada se escribió: ni venta, ni movimiento, ni cambio de saldo.
    const usuarioTrasRechazo = await prismaRaw.usuario.findUniqueOrThrow({ where: { id: vendedorId } });
    expect(new Prisma.Decimal(usuarioTrasRechazo.saldo).equals(3000)).toBe(true);
    const movimientosTrasRechazo = await prismaRaw.movimientoSaldo.findMany({ where: { usuarioId: vendedorId } });
    expect(movimientosTrasRechazo).toHaveLength(0);

    await prismaRaw.usuario.update({ where: { id: vendedorId }, data: { saldo: SALDO_INICIAL } });
  });

  it("doble anulación concurrente (misma venta, dos peticiones PATCH en paralelo reales): devuelve el saldo exactamente una vez, nunca dos", async () => {
    // Saldo al entrar: 30000. Vende una unidad (10000) -> 20000.
    const respuestaVenta = await post({ tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId }, cookieVendedor);
    expect(respuestaVenta.status).toBe(201);
    const cuerpoVenta = (await respuestaVenta.json()) as { venta: { id: string } };
    const ventaId = cuerpoVenta.venta.id;

    const usuarioTrasVenta = await prismaRaw.usuario.findUniqueOrThrow({ where: { id: vendedorId } });
    expect(new Prisma.Decimal(usuarioTrasVenta.saldo).equals(20000)).toBe(true);

    // Dos PATCH /:id/anular EN PARALELO sobre la MISMA venta — cada uno es
    // su propia petición HTTP contra la app real, cada una abre su propia
    // transacción de Postgres (Promise.all, no llamadas secuenciales
    // disfrazadas). El bloqueo de la fila de Usuario (ver CLAUDE.md,
    // lib/bloqueo-usuario.ts) serializa las dos: la primera en obtener el
    // lock devuelve el saldo y marca `anulada`; la segunda, al obtener el
    // lock después, relee la venta y la ve ya anulada.
    const [r1, r2] = await Promise.all([anular(ventaId, cookieAdmin), anular(ventaId, cookieAdmin)]);
    const estados = [r1.status, r2.status].sort((a, b) => a - b);
    expect(estados).toEqual([200, 409]);

    const usuarioTrasAnular = await prismaRaw.usuario.findUniqueOrThrow({ where: { id: vendedorId } });
    // Devuelto UNA sola vez: saldo vuelve a 30000, nunca a 40000.
    expect(new Prisma.Decimal(usuarioTrasAnular.saldo).equals(30000)).toBe(true);

    const movimientosDeEstaVenta = await prismaRaw.movimientoSaldo.findMany({
      where: { ventaId },
      orderBy: { createdAt: "asc" },
    });
    expect(movimientosDeEstaVenta).toHaveLength(2); // 1 CONSUMO + 1 DEVOLUCION, nunca 2 DEVOLUCION
    expect(movimientosDeEstaVenta[0]?.tipo).toBe("CONSUMO");
    expect(movimientosDeEstaVenta[1]?.tipo).toBe("DEVOLUCION");
    expect(new Prisma.Decimal(movimientosDeEstaVenta[1]!.monto).equals(10000)).toBe(true);
  });

  it("cuadre de ledger a través de venta + anulación: dos ventas más, anular solo una, saldo final == saldo inicial + suma de TODOS los movimientos del vendedor", async () => {
    // Saldo al entrar: 30000 (restaurado al final de la prueba anterior).
    const respuestaA = await post({ tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId }, cookieVendedor);
    expect(respuestaA.status).toBe(201);
    const ventaAId = ((await respuestaA.json()) as { venta: { id: string } }).venta.id;

    const respuestaB = await post({ tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId }, cookieVendedor);
    expect(respuestaB.status).toBe(201);

    // 30000 - 10000 - 10000 = 10000.
    const usuarioTrasDosVentas = await prismaRaw.usuario.findUniqueOrThrow({ where: { id: vendedorId } });
    expect(new Prisma.Decimal(usuarioTrasDosVentas.saldo).equals(10000)).toBe(true);

    // Anula solo la primera de las dos: 10000 + 10000 (devolución) = 20000.
    const respuestaAnular = await anular(ventaAId, cookieAdmin);
    expect(respuestaAnular.status).toBe(200);

    const usuarioFinal = await prismaRaw.usuario.findUniqueOrThrow({ where: { id: vendedorId } });
    expect(new Prisma.Decimal(usuarioFinal.saldo).equals(20000)).toBe(true);

    // Cuadre de ledger (CLAUDE.md R3 — un movimiento nunca se reescribe):
    // el saldo vigente de la fila tiene que ser exactamente el saldo con el
    // que arrancó este describe más la suma firmada de absolutamente todos
    // los movimientos de este vendedor, incluidos los de la prueba
    // anterior (doble anulación) — no solo los de esta prueba.
    const todosLosMovimientos = await prismaRaw.movimientoSaldo.findMany({
      where: { usuarioId: vendedorId },
      orderBy: { createdAt: "asc" },
    });
    expect(todosLosMovimientos).toHaveLength(5); // CONSUMO+DEVOLUCION (prueba anterior) + CONSUMO+CONSUMO+DEVOLUCION (esta)

    const sumaMovimientos = todosLosMovimientos.reduce((acc, m) => acc.plus(m.monto), new Prisma.Decimal(0));
    expect(new Prisma.Decimal(SALDO_INICIAL).plus(sumaMovimientos).equals(usuarioFinal.saldo)).toBe(true);

    // El saldoResultante del ÚLTIMO movimiento (por orden cronológico) es
    // exactamente el saldo vigente de la fila: la auditoría y el valor en
    // vivo nunca pueden desincronizarse.
    const ultimo = todosLosMovimientos[todosLosMovimientos.length - 1]!;
    expect(new Prisma.Decimal(ultimo.saldoResultante).equals(usuarioFinal.saldo)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// F4.4 Parte 3 — ajuste manual del precio final. R4: la validación de rol y
// de "2+ renglones" vive en el servidor (routes/ventas.ts), nunca solo en el
// frontend. Las pruebas de 403/409 fallan ANTES de tocar inventario, así que
// comparten las mismas plataformas; las que sí completan la venta (ausente,
// recargo) usan plataformas dedicadas para no pelear por cupo entre sí.
// ---------------------------------------------------------------------------

describe("Rutas de ventas (F4.4) — descuento manual del precio final", () => {
  let empresaId: string;
  let cookieAdmin: string;
  let cookieEmpleado: string;
  let cookieVendedor: string;
  let duracionId: string;
  let tipoClienteId: string;

  let plataformaAId: string;
  let plataformaBId: string;
  let plataformaUnicaId: string;
  let plataformaAusenteAId: string;
  let plataformaAusenteBId: string;
  let plataformaRecargoAId: string;
  let plataformaRecargoBId: string;

  async function crearPlataformaConCupo(nombre: string, precioVenta: string, costo: string) {
    const plataforma = await prismaRaw.plataforma.create({
      data: { empresaId, nombre, capacidadPantallas: 1, usaPerfilPin: false },
    });
    const slug = nombre.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const cuenta = await prismaRaw.cuenta.create({
      data: { empresaId, plataformaId: plataforma.id, correo: `${slug}@test.local`, password: cifrar("clave"), capacidadPantallas: 1 },
    });
    await prismaRaw.pantalla.create({ data: { empresaId, cuentaId: cuenta.id, numero: 1 } });
    await prismaRaw.precio.create({
      data: { empresaId, plataformaId: plataforma.id, duracionId, tipoClienteId, precioVenta, costo },
    });
    await prismaRaw.costoPlataforma.create({ data: { empresaId, plataformaId: plataforma.id, duracionId, costo } });
    return plataforma.id;
  }

  beforeAll(async () => {
    const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });

    const empresa = await prismaRaw.empresa.create({
      data: { nombre: "Empresa ventas-descuento-ruta (ventas.test)", prefijoCodigo: "VDR" },
    });
    empresaId = empresa.id;

    const adminEmail = `admin-ventas-descuento-ruta-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({ data: { empresaId, email: adminEmail, passwordHash: hash, nombre: "Admin", rol: "ADMIN" } });
    cookieAdmin = await iniciarSesion(adminEmail);

    const empleadoEmail = `empleado-ventas-descuento-ruta-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({ data: { empresaId, email: empleadoEmail, passwordHash: hash, nombre: "Empleado", rol: "EMPLEADO" } });
    cookieEmpleado = await iniciarSesion(empleadoEmail);

    const vendedorEmail = `vendedor-ventas-descuento-ruta-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({ data: { empresaId, email: vendedorEmail, passwordHash: hash, nombre: "Vendedor", rol: "VENDEDOR" } });
    cookieVendedor = await iniciarSesion(vendedorEmail);

    const duracion = await prismaRaw.duracion.create({
      data: { empresaId, nombre: "30 días (ventas-descuento-ruta.test)", cantidad: 30, unidad: "DIAS" },
    });
    duracionId = duracion.id;

    const tipoCliente = await prismaRaw.tipoCliente.create({ data: { empresaId, nombre: "Nuevo (ventas-descuento-ruta.test)" } });
    tipoClienteId = tipoCliente.id;

    // 403/409 fallan antes de tocar inventario: estas dos se reutilizan en
    // varias pruebas sin agotarse.
    plataformaAId = await crearPlataformaConCupo("Netflix (ventas-descuento-ruta.test)", "15000", "8000");
    plataformaBId = await crearPlataformaConCupo("Disney+ (ventas-descuento-ruta.test)", "12000", "5000");
    plataformaUnicaId = await crearPlataformaConCupo("HBO (ventas-descuento-ruta.test)", "10000", "4000");

    plataformaAusenteAId = await crearPlataformaConCupo("Netflix ausente (ventas-descuento-ruta.test)", "15000", "8000");
    plataformaAusenteBId = await crearPlataformaConCupo("Disney+ ausente (ventas-descuento-ruta.test)", "12000", "5000");

    plataformaRecargoAId = await crearPlataformaConCupo("Netflix recargo (ventas-descuento-ruta.test)", "15000", "8000");
    plataformaRecargoBId = await crearPlataformaConCupo("Disney+ recargo (ventas-descuento-ruta.test)", "12000", "5000");

    await prismaRaw.plantillaMensaje.create({
      data: { empresaId, tipo: "UNIDAD", contenido: "Código {{codigoCompra}} - {{correo}} - {{clave}}" },
    });
    await prismaRaw.plantillaMensaje.create({
      data: { empresaId, tipo: "PAQUETE", contenido: "Código {{codigoCompra}}\n{{listaCuentas}}" },
    });
  });

  afterAll(async () => {
    await prismaRaw.ventaDetalle.deleteMany({ where: { empresaId } });
    await prismaRaw.venta.deleteMany({ where: { empresaId } });
    await prismaRaw.plantillaMensaje.deleteMany({ where: { empresaId } });
    await prismaRaw.costoPlataforma.deleteMany({ where: { empresaId } });
    await prismaRaw.precio.deleteMany({ where: { empresaId } });
    await prismaRaw.tipoCliente.deleteMany({ where: { empresaId } });
    await prismaRaw.duracion.deleteMany({ where: { empresaId } });
    await prismaRaw.pantalla.deleteMany({ where: { empresaId } });
    await prismaRaw.cuenta.deleteMany({ where: { empresaId } });
    await prismaRaw.plataforma.deleteMany({ where: { empresaId } });
    await prismaRaw.usuario.deleteMany({ where: { empresaId } });
    await prismaRaw.empresa.delete({ where: { id: empresaId } });
  });

  async function post(body: unknown, cookie: string) {
    return ventas.handle(
      new Request("http://local/ventas", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      }),
    );
  }

  it("403 DESCUENTO_NO_PERMITIDO: un VENDEDOR no puede ajustar el precio final, ni en una venta de 2 renglones", async () => {
    const respuesta = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaAId, plataformaBId], duracionId, tipoClienteId, precioFinal: "20000" },
      cookieVendedor,
    );
    expect(respuesta.status).toBe(403);
    const cuerpo = (await respuesta.json()) as { error: { codigo: string } };
    expect(cuerpo.error.codigo).toBe("DESCUENTO_NO_PERMITIDO");

    // La venta nunca se intentó: nada quedó consumido.
    const detalles = await prismaRaw.ventaDetalle.findMany({ where: { empresaId, plataformaId: plataformaAId } });
    expect(detalles).toHaveLength(0);
  });

  it("409 DESCUENTO_SOLO_MULTIPRODUCTO: un EMPLEADO no puede ajustar el precio final de una venta de un solo renglón", async () => {
    const respuesta = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaUnicaId], duracionId, tipoClienteId, precioFinal: "5000" },
      cookieEmpleado,
    );
    expect(respuesta.status).toBe(409);
    const cuerpo = (await respuesta.json()) as { error: { codigo: string } };
    expect(cuerpo.error.codigo).toBe("DESCUENTO_SOLO_MULTIPRODUCTO");

    const detalles = await prismaRaw.ventaDetalle.findMany({ where: { empresaId, plataformaId: plataformaUnicaId } });
    expect(detalles).toHaveLength(0);
  });

  it("409 PRECIO_FINAL_INVALIDO: un precioFinal <= 0 se rechaza, aunque el rol y el número de renglones sean válidos", async () => {
    const respuesta = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaAId, plataformaBId], duracionId, tipoClienteId, precioFinal: "0" },
      cookieAdmin,
    );
    expect(respuesta.status).toBe(409);
    const cuerpo = (await respuesta.json()) as { error: { codigo: string } };
    expect(cuerpo.error.codigo).toBe("PRECIO_FINAL_INVALIDO");
  });

  it("precioFinal ausente: se cobra el precio sugerido (suma de catálogo), sin que nadie tenga que mandarlo explícito", async () => {
    const respuesta = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaAusenteAId, plataformaAusenteBId], duracionId, tipoClienteId },
      cookieEmpleado,
    );
    expect(respuesta.status).toBe(201);
    const cuerpo = (await respuesta.json()) as { venta: { precioVenta: string; precioSugerido: string } };
    expect(cuerpo.venta.precioSugerido).toBe("27000"); // 15000 + 12000
    expect(cuerpo.venta.precioVenta).toBe("27000");
  });

  it("recargo: un precioFinal por encima del sugerido se acepta igual, lo cobra tal cual lo mandó el EMPLEADO", async () => {
    const respuesta = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaRecargoAId, plataformaRecargoBId], duracionId, tipoClienteId, precioFinal: "40000" },
      cookieEmpleado,
    );
    expect(respuesta.status).toBe(201);
    const cuerpo = (await respuesta.json()) as { venta: { precioVenta: string; precioSugerido: string } };
    expect(cuerpo.venta.precioSugerido).toBe("27000");
    expect(cuerpo.venta.precioVenta).toBe("40000");
  });
});

// ---------------------------------------------------------------------------
// F6.11 — un VENDEDOR es un revendedor externo: siempre compra al TipoCliente
// marcado paraVendedor=true de su empresa, sin importar qué tipoClienteId
// mande el body/query (tipoClienteParaContexto, lib/tipo-cliente-vendedor.ts).
// EMPLEADO y ADMIN no se ven afectados: eligen el tipo que quieran, en las
// tres rutas. Las pruebas de GET corren antes que las de POST para no
// competir por el inventario compartido de la plataforma.
// ---------------------------------------------------------------------------

describe("Rutas de ventas (F6.11) — tipo de cliente forzado para VENDEDOR", () => {
  let empresaId: string;
  let cookieAdmin: string;
  let cookieEmpleado: string;
  let cookieVendedor: string;
  let duracionId: string;
  let tipoNormalId: string;
  let tipoRevendedorId: string;
  let plataformaId: string;
  let paqueteId: string;

  beforeAll(async () => {
    const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });

    const empresa = await prismaRaw.empresa.create({
      data: { nombre: "Empresa ventas-tipo-vendedor (ventas.test)", prefijoCodigo: "VTV" },
    });
    empresaId = empresa.id;

    const adminEmail = `admin-ventas-tipo-vendedor-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({ data: { empresaId, email: adminEmail, passwordHash: hash, nombre: "Admin", rol: "ADMIN" } });
    cookieAdmin = await iniciarSesion(adminEmail);

    const empleadoEmail = `empleado-ventas-tipo-vendedor-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({ data: { empresaId, email: empleadoEmail, passwordHash: hash, nombre: "Empleado", rol: "EMPLEADO" } });
    cookieEmpleado = await iniciarSesion(empleadoEmail);

    // Todo VENDEDOR cobra contra su saldo (lib/ventas.ts bloquearUsuarioParaVenta),
    // sin importar usaSaldo: sin saldo cargado, hasta la venta al precio
    // correcto de revendedor fallaría con SALDO_INSUFICIENTE.
    const vendedorEmail = `vendedor-ventas-tipo-vendedor-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({
      data: { empresaId, email: vendedorEmail, passwordHash: hash, nombre: "Vendedor", rol: "VENDEDOR", saldo: "100000" },
    });
    cookieVendedor = await iniciarSesion(vendedorEmail);

    const duracion = await prismaRaw.duracion.create({
      data: { empresaId, nombre: "30 días (ventas-tipo-vendedor.test)", cantidad: 30, unidad: "DIAS" },
    });
    duracionId = duracion.id;

    // "Cliente normal" (paraVendedor:false) y "Revendedor" (paraVendedor:true,
    // más barato: así cualquier prueba que reciba el precio equivocado se
    // nota de inmediato, nunca por coincidencia numérica).
    const tipoNormal = await prismaRaw.tipoCliente.create({
      data: { empresaId, nombre: "Cliente normal (ventas-tipo-vendedor.test)", paraVendedor: false },
    });
    tipoNormalId = tipoNormal.id;

    const tipoRevendedor = await prismaRaw.tipoCliente.create({
      data: { empresaId, nombre: "Revendedor (ventas-tipo-vendedor.test)", paraVendedor: true },
    });
    tipoRevendedorId = tipoRevendedor.id;

    const plataforma = await prismaRaw.plataforma.create({
      data: { empresaId, nombre: "Netflix (ventas-tipo-vendedor.test)", capacidadPantallas: 1, usaPerfilPin: false },
    });
    plataformaId = plataforma.id;

    const cuenta = await prismaRaw.cuenta.create({
      data: { empresaId, plataformaId, correo: "netflix@ventas-tipo-vendedor.test", password: cifrar("clave"), capacidadPantallas: 5 },
    });
    await Promise.all(
      [1, 2, 3, 4, 5].map((numero) => prismaRaw.pantalla.create({ data: { empresaId, cuentaId: cuenta.id, numero } })),
    );

    await prismaRaw.precio.create({
      data: { empresaId, plataformaId, duracionId, tipoClienteId: tipoNormalId, precioVenta: "20000", costo: "10000" },
    });
    await prismaRaw.precio.create({
      data: { empresaId, plataformaId, duracionId, tipoClienteId: tipoRevendedorId, precioVenta: "12000", costo: "10000" },
    });
    await prismaRaw.costoPlataforma.create({ data: { empresaId, plataformaId, duracionId, costo: "10000" } });

    const paquete = await prismaRaw.paquete.create({
      data: { empresaId, nombre: "Combo (ventas-tipo-vendedor.test)" },
    });
    paqueteId = paquete.id;
    await prismaRaw.paquetePlataforma.create({
      data: { empresaId, paqueteId, plataformaId, cantidadPantallas: 1 },
    });
    await prismaRaw.precio.create({
      data: { empresaId, paqueteId, duracionId, tipoClienteId: tipoNormalId, precioVenta: "25000", costo: "10000" },
    });
    await prismaRaw.precio.create({
      data: { empresaId, paqueteId, duracionId, tipoClienteId: tipoRevendedorId, precioVenta: "15000", costo: "10000" },
    });

    await prismaRaw.plantillaMensaje.create({
      data: { empresaId, tipo: "UNIDAD", contenido: "Código {{codigoCompra}} - {{correo}} - {{clave}}" },
    });
  });

  afterAll(async () => {
    await prismaRaw.ventaDetalle.deleteMany({ where: { empresaId } });
    await prismaRaw.movimientoSaldo.deleteMany({ where: { empresaId } });
    await prismaRaw.venta.deleteMany({ where: { empresaId } });
    await prismaRaw.plantillaMensaje.deleteMany({ where: { empresaId } });
    await prismaRaw.costoPlataforma.deleteMany({ where: { empresaId } });
    await prismaRaw.precio.deleteMany({ where: { empresaId } });
    await prismaRaw.paquetePlataforma.deleteMany({ where: { empresaId } });
    await prismaRaw.paquete.deleteMany({ where: { empresaId } });
    await prismaRaw.tipoCliente.deleteMany({ where: { empresaId } });
    await prismaRaw.duracion.deleteMany({ where: { empresaId } });
    await prismaRaw.pantalla.deleteMany({ where: { empresaId } });
    await prismaRaw.cuenta.deleteMany({ where: { empresaId } });
    await prismaRaw.plataforma.deleteMany({ where: { empresaId } });
    await prismaRaw.usuario.deleteMany({ where: { empresaId } });
    await prismaRaw.empresa.delete({ where: { id: empresaId } });
  });

  async function get(ruta: string, cookie: string) {
    return ventas.handle(new Request(`http://local${ruta}`, { headers: { cookie } }));
  }

  async function post(body: unknown, cookie: string) {
    return ventas.handle(
      new Request("http://local/ventas", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      }),
    );
  }

  it("GET /ventas/tipos-cliente: un VENDEDOR recibe exactamente una fila, la marcada paraVendedor", async () => {
    const respuesta = await get("/ventas/tipos-cliente", cookieVendedor);
    expect(respuesta.status).toBe(200);
    const cuerpo = (await respuesta.json()) as { tiposCliente: Array<{ id: string; nombre: string }> };
    expect(cuerpo.tiposCliente).toHaveLength(1);
    expect(cuerpo.tiposCliente[0]?.id).toBe(tipoRevendedorId);
  });

  it("GET /ventas/tipos-cliente: un EMPLEADO y un ADMIN siguen viendo ambos tipos activos", async () => {
    for (const cookie of [cookieEmpleado, cookieAdmin]) {
      const respuesta = await get("/ventas/tipos-cliente", cookie);
      expect(respuesta.status).toBe(200);
      const cuerpo = (await respuesta.json()) as { tiposCliente: Array<{ id: string }> };
      const ids = cuerpo.tiposCliente.map((t) => t.id);
      expect(ids).toContain(tipoNormalId);
      expect(ids).toContain(tipoRevendedorId);
    }
  });

  it("GET /ventas/plataformas: un VENDEDOR que manda el tipoClienteId de 'Cliente normal' recibe igual el precio de revendedor", async () => {
    const respuesta = await get(
      `/ventas/plataformas?duracionId=${duracionId}&tipoClienteId=${tipoNormalId}`,
      cookieVendedor,
    );
    expect(respuesta.status).toBe(200);
    const cuerpo = (await respuesta.json()) as { plataformas: Array<{ id: string; precioVenta: string }> };
    const fila = cuerpo.plataformas.find((p) => p.id === plataformaId);
    expect(fila?.precioVenta).toBe("12000"); // precio de Revendedor, NUNCA el de Cliente normal (20000)
  });

  it("GET /ventas/plataformas: un EMPLEADO y un ADMIN sí reciben el precio del tipo que efectivamente pidieron", async () => {
    const comoEmpleado = await get(
      `/ventas/plataformas?duracionId=${duracionId}&tipoClienteId=${tipoNormalId}`,
      cookieEmpleado,
    );
    const filaEmpleado = ((await comoEmpleado.json()) as { plataformas: Array<{ id: string; precioVenta: string }> }).plataformas.find(
      (p) => p.id === plataformaId,
    );
    expect(filaEmpleado?.precioVenta).toBe("20000");

    const comoAdmin = await get(
      `/ventas/plataformas?duracionId=${duracionId}&tipoClienteId=${tipoRevendedorId}`,
      cookieAdmin,
    );
    const filaAdmin = ((await comoAdmin.json()) as { plataformas: Array<{ id: string; precioVenta: string }> }).plataformas.find(
      (p) => p.id === plataformaId,
    );
    expect(filaAdmin?.precioVenta).toBe("12000");
  });

  it("GET /ventas/plataformas: el JSON crudo no trae pantallasPorReiniciar para VENDEDOR, pero sí para EMPLEADO", async () => {
    const comoVendedor = await get(
      `/ventas/plataformas?duracionId=${duracionId}&tipoClienteId=${tipoRevendedorId}`,
      cookieVendedor,
    );
    const textoVendedor = await comoVendedor.text();
    expect(textoVendedor).not.toContain("pantallasPorReiniciar");

    const comoEmpleado = await get(
      `/ventas/plataformas?duracionId=${duracionId}&tipoClienteId=${tipoNormalId}`,
      cookieEmpleado,
    );
    const textoEmpleado = await comoEmpleado.text();
    expect(textoEmpleado).toContain("pantallasPorReiniciar");
  });

  it("GET /ventas/paquetes: un EMPLEADO y un ADMIN eligen libremente el tipo de cliente, cada uno con su propio precio", async () => {
    const comoEmpleado = await get(`/ventas/paquetes?duracionId=${duracionId}&tipoClienteId=${tipoNormalId}`, cookieEmpleado);
    const filaEmpleado = ((await comoEmpleado.json()) as { paquetes: Array<{ id: string; precioVenta: string }> }).paquetes.find(
      (p) => p.id === paqueteId,
    );
    expect(filaEmpleado?.precioVenta).toBe("25000");

    const comoAdmin = await get(`/ventas/paquetes?duracionId=${duracionId}&tipoClienteId=${tipoRevendedorId}`, cookieAdmin);
    const filaAdmin = ((await comoAdmin.json()) as { paquetes: Array<{ id: string; precioVenta: string }> }).paquetes.find(
      (p) => p.id === paqueteId,
    );
    expect(filaAdmin?.precioVenta).toBe("15000");
  });

  it("POST /ventas — LA PRUEBA IMPORTANTE: un VENDEDOR que manda el tipoClienteId de 'Cliente normal' registra la venta con el tipo Y EL PRECIO de revendedor", async () => {
    const respuesta = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId: tipoNormalId },
      cookieVendedor,
    );
    expect(respuesta.status).toBe(201);
    const cuerpo = (await respuesta.json()) as { venta: { nombreTipoCliente: string; precioVenta: string } };
    expect(cuerpo.venta.nombreTipoCliente).toBe("Revendedor (ventas-tipo-vendedor.test)");
    expect(cuerpo.venta.precioVenta).toBe("12000"); // precio de Revendedor, nunca 20000 (Cliente normal)
  });

  it("POST /ventas: un EMPLEADO y un ADMIN sí pueden elegir explícitamente cualquier tipo de cliente", async () => {
    const comoEmpleadoEligeRevendedor = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId: tipoRevendedorId },
      cookieEmpleado,
    );
    expect(comoEmpleadoEligeRevendedor.status).toBe(201);
    const cuerpoEmpleado = (await comoEmpleadoEligeRevendedor.json()) as { venta: { precioVenta: string } };
    expect(cuerpoEmpleado.venta.precioVenta).toBe("12000");

    const comoAdminEligeNormal = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaId], duracionId, tipoClienteId: tipoNormalId },
      cookieAdmin,
    );
    expect(comoAdminEligeNormal.status).toBe(201);
    const cuerpoAdmin = (await comoAdminEligeNormal.json()) as { venta: { precioVenta: string } };
    expect(cuerpoAdmin.venta.precioVenta).toBe("20000");
  });
});

// ---------------------------------------------------------------------------
// F6.11 — si una empresa no tiene ningún TipoCliente marcado paraVendedor, un
// VENDEDOR no puede vender a ciegas a cualquier tipo: 409, nunca 500 ni un
// fallback silencioso. Un EMPLEADO de la MISMA empresa, en cambio, sigue
// vendiendo normal (R4 no lo afecta). Incluye el caso R1: una empresa
// hermana SÍ tiene un tipo marcado, y ese marcado nunca se usa para la
// empresa sin marca — prismaParaEmpresa debe filtrar el findFirst por
// empresaId igual que cualquier otra consulta.
// ---------------------------------------------------------------------------

describe("Rutas de ventas (F6.11) — empresa sin TipoCliente marcado para VENDEDOR", () => {
  let empresaSinMarcaId: string;
  let cookieEmpleadoSinMarca: string;
  let cookieVendedorSinMarca: string;
  let duracionSinMarcaId: string;
  let tipoClienteSinMarcaId: string;
  let plataformaSinMarcaId: string;
  let paqueteSinMarcaId: string;

  let empresaConMarcaId: string;

  beforeAll(async () => {
    const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });

    const empresaSinMarca = await prismaRaw.empresa.create({
      data: { nombre: "Empresa sin marca revendedor (ventas.test)", prefijoCodigo: "VSM" },
    });
    empresaSinMarcaId = empresaSinMarca.id;

    const empleadoEmail = `empleado-sin-marca-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({
      data: { empresaId: empresaSinMarcaId, email: empleadoEmail, passwordHash: hash, nombre: "Empleado", rol: "EMPLEADO" },
    });
    cookieEmpleadoSinMarca = await iniciarSesion(empleadoEmail);

    const vendedorEmail = `vendedor-sin-marca-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({
      data: { empresaId: empresaSinMarcaId, email: vendedorEmail, passwordHash: hash, nombre: "Vendedor", rol: "VENDEDOR" },
    });
    cookieVendedorSinMarca = await iniciarSesion(vendedorEmail);

    const duracion = await prismaRaw.duracion.create({
      data: { empresaId: empresaSinMarcaId, nombre: "30 días (ventas-sin-marca.test)", cantidad: 30, unidad: "DIAS" },
    });
    duracionSinMarcaId = duracion.id;

    // Ningún TipoCliente de esta empresa tiene paraVendedor=true.
    const tipoCliente = await prismaRaw.tipoCliente.create({
      data: { empresaId: empresaSinMarcaId, nombre: "Cliente normal (ventas-sin-marca.test)", paraVendedor: false },
    });
    tipoClienteSinMarcaId = tipoCliente.id;

    const plataforma = await prismaRaw.plataforma.create({
      data: { empresaId: empresaSinMarcaId, nombre: "Netflix (ventas-sin-marca.test)", capacidadPantallas: 1, usaPerfilPin: false },
    });
    plataformaSinMarcaId = plataforma.id;

    const cuenta = await prismaRaw.cuenta.create({
      data: { empresaId: empresaSinMarcaId, plataformaId: plataforma.id, correo: "netflix@ventas-sin-marca.test", password: cifrar("clave"), capacidadPantallas: 1 },
    });
    await prismaRaw.pantalla.create({ data: { empresaId: empresaSinMarcaId, cuentaId: cuenta.id, numero: 1 } });

    await prismaRaw.precio.create({
      data: {
        empresaId: empresaSinMarcaId,
        plataformaId: plataformaSinMarcaId,
        duracionId: duracionSinMarcaId,
        tipoClienteId: tipoClienteSinMarcaId,
        precioVenta: "18000",
        costo: "9000",
      },
    });
    await prismaRaw.costoPlataforma.create({
      data: { empresaId: empresaSinMarcaId, plataformaId: plataformaSinMarcaId, duracionId: duracionSinMarcaId, costo: "9000" },
    });

    // F3.4 — paquete de esta misma empresa sin marca, para probar que
    // GET /ventas/paquetes/:id/opciones también responde 409 (no solo el
    // de plataformas): no necesita Precio propio, tipoClienteParaContexto
    // ya corta antes de llegar a esa consulta.
    const paqueteSinMarca = await prismaRaw.paquete.create({
      data: { empresaId: empresaSinMarcaId, nombre: "Combo (ventas-sin-marca.test)" },
    });
    paqueteSinMarcaId = paqueteSinMarca.id;
    await prismaRaw.paquetePlataforma.create({
      data: { empresaId: empresaSinMarcaId, paqueteId: paqueteSinMarcaId, plataformaId: plataformaSinMarcaId, cantidadPantallas: 1 },
    });

    await prismaRaw.plantillaMensaje.create({
      data: { empresaId: empresaSinMarcaId, tipo: "UNIDAD", contenido: "Código {{codigoCompra}} - {{correo}} - {{clave}}" },
    });

    // R1 — empresa hermana con un tipo SÍ marcado: su marca nunca debe
    // "prestarse" a la empresa sin marca de arriba.
    const empresaConMarca = await prismaRaw.empresa.create({
      data: { nombre: "Empresa hermana con marca revendedor (ventas.test)", prefijoCodigo: "VCM" },
    });
    empresaConMarcaId = empresaConMarca.id;
    await prismaRaw.tipoCliente.create({
      data: { empresaId: empresaConMarcaId, nombre: "Revendedor (ventas-con-marca.test)", paraVendedor: true },
    });
  });

  afterAll(async () => {
    await prismaRaw.ventaDetalle.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.venta.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.plantillaMensaje.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.costoPlataforma.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.paquetePlataforma.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.paquete.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.precio.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.tipoCliente.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.duracion.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.pantalla.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.cuenta.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.plataforma.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.usuario.deleteMany({ where: { empresaId: empresaSinMarcaId } });
    await prismaRaw.empresa.delete({ where: { id: empresaSinMarcaId } });

    await prismaRaw.tipoCliente.deleteMany({ where: { empresaId: empresaConMarcaId } });
    await prismaRaw.empresa.delete({ where: { id: empresaConMarcaId } });
  });

  async function get(ruta: string, cookie: string) {
    return ventas.handle(new Request(`http://local${ruta}`, { headers: { cookie } }));
  }

  async function post(body: unknown, cookie: string) {
    return ventas.handle(
      new Request("http://local/ventas", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      }),
    );
  }

  it("GET /ventas/tipos-cliente: un VENDEDOR sin tipo marcado recibe 409, nunca la marca de otra empresa", async () => {
    const respuesta = await get("/ventas/tipos-cliente", cookieVendedorSinMarca);
    expect(respuesta.status).toBe(409);
    const cuerpo = (await respuesta.json()) as { error: { codigo: string } };
    expect(cuerpo.error.codigo).toBe("TIPO_CLIENTE_REVENDEDOR_NO_MARCADO");
  });

  it("GET /ventas/plataformas: un VENDEDOR sin tipo marcado recibe 409", async () => {
    const respuesta = await get(
      `/ventas/plataformas?duracionId=${duracionSinMarcaId}&tipoClienteId=${tipoClienteSinMarcaId}`,
      cookieVendedorSinMarca,
    );
    expect(respuesta.status).toBe(409);
    const cuerpo = (await respuesta.json()) as { error: { codigo: string } };
    expect(cuerpo.error.codigo).toBe("TIPO_CLIENTE_REVENDEDOR_NO_MARCADO");
  });

  it("POST /ventas: un VENDEDOR sin tipo marcado recibe 409 y no consume inventario", async () => {
    const respuesta = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaSinMarcaId], duracionId: duracionSinMarcaId, tipoClienteId: tipoClienteSinMarcaId },
      cookieVendedorSinMarca,
    );
    expect(respuesta.status).toBe(409);
    const cuerpo = (await respuesta.json()) as { error: { codigo: string } };
    expect(cuerpo.error.codigo).toBe("TIPO_CLIENTE_REVENDEDOR_NO_MARCADO");

    const detalles = await prismaRaw.ventaDetalle.findMany({ where: { empresaId: empresaSinMarcaId, plataformaId: plataformaSinMarcaId } });
    expect(detalles).toHaveLength(0);
  });

  it("un EMPLEADO de la misma empresa sin marca sigue vendiendo normal (R4 no lo afecta)", async () => {
    const respuesta = await post(
      { tipoVenta: "UNIDAD", plataformas: [plataformaSinMarcaId], duracionId: duracionSinMarcaId, tipoClienteId: tipoClienteSinMarcaId },
      cookieEmpleadoSinMarca,
    );
    expect(respuesta.status).toBe(201);
    const cuerpo = (await respuesta.json()) as { venta: { precioVenta: string } };
    expect(cuerpo.venta.precioVenta).toBe("18000");
  });

  // F3.4, Parte 3 — los dos endpoints nuevos de /opciones resuelven el tipo
  // de cliente con el mismo tipoClienteParaContexto que /plataformas,
  // /paquetes y POST /: deben cortar en 409 igual, no un 500 ni un fallback.
  it("GET /ventas/plataformas/:id/opciones: un VENDEDOR sin tipo marcado recibe 409, nunca la marca de otra empresa", async () => {
    const respuesta = await get(
      `/ventas/plataformas/${plataformaSinMarcaId}/opciones?tipoClienteId=${tipoClienteSinMarcaId}`,
      cookieVendedorSinMarca,
    );
    expect(respuesta.status).toBe(409);
    const cuerpo = (await respuesta.json()) as { error: { codigo: string } };
    expect(cuerpo.error.codigo).toBe("TIPO_CLIENTE_REVENDEDOR_NO_MARCADO");
  });

  it("GET /ventas/paquetes/:id/opciones: un VENDEDOR sin tipo marcado recibe 409, nunca la marca de otra empresa", async () => {
    const respuesta = await get(
      `/ventas/paquetes/${paqueteSinMarcaId}/opciones?tipoClienteId=${tipoClienteSinMarcaId}`,
      cookieVendedorSinMarca,
    );
    expect(respuesta.status).toBe(409);
    const cuerpo = (await respuesta.json()) as { error: { codigo: string } };
    expect(cuerpo.error.codigo).toBe("TIPO_CLIENTE_REVENDEDOR_NO_MARCADO");
  });

  it("GET .../opciones: un EMPLEADO de la misma empresa sin marca no se ve afectado por R4 — recibe 200 (puede pedir el tipo que quiera)", async () => {
    const plataformaOpciones = await get(
      `/ventas/plataformas/${plataformaSinMarcaId}/opciones?tipoClienteId=${tipoClienteSinMarcaId}`,
      cookieEmpleadoSinMarca,
    );
    expect(plataformaOpciones.status).toBe(200);

    const paqueteOpciones = await get(
      `/ventas/paquetes/${paqueteSinMarcaId}/opciones?tipoClienteId=${tipoClienteSinMarcaId}`,
      cookieEmpleadoSinMarca,
    );
    expect(paqueteOpciones.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// F3.4 — grid de selección (paso 2 del nuevo /vender, solo VENDEDOR en el
// front) y las opciones de duración/precio de un ítem puntual del grid
// (paso 3). Mismo criterio de precio forzado que F6.11: lo que importa de
// verdad es que /opciones nunca deje a un VENDEDOR comprar al tipo que él
// mande, no la forma del grid en sí. El grid muestra TODO lo activo,
// deshabilitado-con-motivo en vez de oculto (sin stock, sin precio, o un
// paquete no armable) — eso se prueba aparte.
// ---------------------------------------------------------------------------

describe("Rutas de ventas (F3.4) — grid de selección y opciones de duración/precio", () => {
  let empresaId: string;
  let cookieAdmin: string;
  let cookieEmpleado: string;
  let cookieVendedor: string;
  let duracionId: string;
  let tipoNormalId: string;
  let tipoRevendedorId: string;
  let plataformaArmableId: string;
  let plataformaSinStockId: string;
  let plataformaSinPrecioId: string;
  let paqueteArmableId: string;
  let paqueteNoArmableId: string;

  let empresaHermanaId: string;
  let plataformaHermanaId: string;
  let tipoClienteHermanaId: string;

  beforeAll(async () => {
    const hash = await argon2.hash(CONTRASENA, { type: argon2.argon2id });

    const empresa = await prismaRaw.empresa.create({
      data: { nombre: "Empresa ventas-grid-opciones (ventas.test)", prefijoCodigo: "VGO" },
    });
    empresaId = empresa.id;

    const adminEmail = `admin-ventas-grid-opciones-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({ data: { empresaId, email: adminEmail, passwordHash: hash, nombre: "Admin", rol: "ADMIN" } });
    cookieAdmin = await iniciarSesion(adminEmail);

    const empleadoEmail = `empleado-ventas-grid-opciones-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({ data: { empresaId, email: empleadoEmail, passwordHash: hash, nombre: "Empleado", rol: "EMPLEADO" } });
    cookieEmpleado = await iniciarSesion(empleadoEmail);

    const vendedorEmail = `vendedor-ventas-grid-opciones-${randomUUID()}@test.local`;
    await prismaRaw.usuario.create({ data: { empresaId, email: vendedorEmail, passwordHash: hash, nombre: "Vendedor", rol: "VENDEDOR" } });
    cookieVendedor = await iniciarSesion(vendedorEmail);

    const duracion = await prismaRaw.duracion.create({
      data: { empresaId, nombre: "30 días (ventas-grid-opciones.test)", cantidad: 30, unidad: "DIAS" },
    });
    duracionId = duracion.id;

    // "Cliente normal" (paraVendedor:false) y "Revendedor" (paraVendedor:true,
    // más barato: así cualquier prueba que reciba el precio equivocado se
    // nota de inmediato, nunca por coincidencia numérica) — mismo criterio
    // que F6.11.
    const tipoNormal = await prismaRaw.tipoCliente.create({
      data: { empresaId, nombre: "Cliente normal (ventas-grid-opciones.test)", paraVendedor: false },
    });
    tipoNormalId = tipoNormal.id;

    const tipoRevendedor = await prismaRaw.tipoCliente.create({
      data: { empresaId, nombre: "Revendedor (ventas-grid-opciones.test)", paraVendedor: true },
    });
    tipoRevendedorId = tipoRevendedor.id;

    // Plataforma "normal": 2 pantallas libres, con precio para ambos tipos —
    // la que se usa para la prueba importante y para "armable" del paquete.
    const plataformaArmable = await prismaRaw.plataforma.create({
      data: {
        empresaId,
        nombre: "Netflix (ventas-grid-opciones.test)",
        condiciones: "No comparte con otros dispositivos",
        capacidadPantallas: 2,
        usaPerfilPin: false,
      },
    });
    plataformaArmableId = plataformaArmable.id;
    const cuentaArmable = await prismaRaw.cuenta.create({
      data: { empresaId, plataformaId: plataformaArmableId, correo: "netflix@ventas-grid-opciones.test", password: cifrar("clave"), capacidadPantallas: 2 },
    });
    await Promise.all(
      [1, 2].map((numero) => prismaRaw.pantalla.create({ data: { empresaId, cuentaId: cuentaArmable.id, numero } })),
    );
    await prismaRaw.precio.create({
      data: { empresaId, plataformaId: plataformaArmableId, duracionId, tipoClienteId: tipoNormalId, precioVenta: "20000", costo: "10000" },
    });
    await prismaRaw.precio.create({
      data: { empresaId, plataformaId: plataformaArmableId, duracionId, tipoClienteId: tipoRevendedorId, precioVenta: "12000", costo: "10000" },
    });

    // Sin stock (0 pantallas creadas) pero SÍ con precio: el grid debe
    // mostrarla deshabilitada por falta de stock, nunca oculta.
    const plataformaSinStock = await prismaRaw.plataforma.create({
      data: { empresaId, nombre: "HBO Max (ventas-grid-opciones.test)", capacidadPantallas: 1, usaPerfilPin: false },
    });
    plataformaSinStockId = plataformaSinStock.id;
    await prismaRaw.precio.create({
      data: { empresaId, plataformaId: plataformaSinStockId, duracionId, tipoClienteId: tipoRevendedorId, precioVenta: "9000", costo: "4000" },
    });

    // Con stock pero SIN ningún precio activo: el grid debe mostrarla
    // deshabilitada por falta de precio, nunca oculta.
    const plataformaSinPrecio = await prismaRaw.plataforma.create({
      data: { empresaId, nombre: "Disney+ (ventas-grid-opciones.test)", capacidadPantallas: 1, usaPerfilPin: false },
    });
    plataformaSinPrecioId = plataformaSinPrecio.id;
    const cuentaSinPrecio = await prismaRaw.cuenta.create({
      data: { empresaId, plataformaId: plataformaSinPrecioId, correo: "disney@ventas-grid-opciones.test", password: cifrar("clave"), capacidadPantallas: 1 },
    });
    await prismaRaw.pantalla.create({ data: { empresaId, cuentaId: cuentaSinPrecio.id, numero: 1 } });

    // Paquete armable (1 pantalla de plataformaArmable, hay 2 libres) y uno
    // no armable (pide 5, nunca puede armarse con 2 libres) — ambos con
    // precio, el no armable debe seguir apareciendo deshabilitado.
    const paqueteArmable = await prismaRaw.paquete.create({ data: { empresaId, nombre: "Combo armable (ventas-grid-opciones.test)" } });
    paqueteArmableId = paqueteArmable.id;
    await prismaRaw.paquetePlataforma.create({
      data: { empresaId, paqueteId: paqueteArmableId, plataformaId: plataformaArmableId, cantidadPantallas: 1 },
    });
    await prismaRaw.precio.create({
      data: { empresaId, paqueteId: paqueteArmableId, duracionId, tipoClienteId: tipoNormalId, precioVenta: "25000", costo: "10000" },
    });
    await prismaRaw.precio.create({
      data: { empresaId, paqueteId: paqueteArmableId, duracionId, tipoClienteId: tipoRevendedorId, precioVenta: "15000", costo: "10000" },
    });

    const paqueteNoArmable = await prismaRaw.paquete.create({ data: { empresaId, nombre: "Combo no armable (ventas-grid-opciones.test)" } });
    paqueteNoArmableId = paqueteNoArmable.id;
    await prismaRaw.paquetePlataforma.create({
      data: { empresaId, paqueteId: paqueteNoArmableId, plataformaId: plataformaArmableId, cantidadPantallas: 5 },
    });
    await prismaRaw.precio.create({
      data: { empresaId, paqueteId: paqueteNoArmableId, duracionId, tipoClienteId: tipoRevendedorId, precioVenta: "30000", costo: "20000" },
    });

    await prismaRaw.plantillaMensaje.create({
      data: { empresaId, tipo: "UNIDAD", contenido: "Código {{codigoCompra}} - {{correo}} - {{clave}}" },
    });

    // R1 — empresa hermana con su propia plataforma, tipoCliente marcado y
    // precio: sus ids nunca deben filtrar precios hacia la empresa de arriba
    // a través de /opciones, aunque alguien los mande por query/params.
    const empresaHermana = await prismaRaw.empresa.create({
      data: { nombre: "Empresa hermana grid-opciones (ventas.test)", prefijoCodigo: "VGH" },
    });
    empresaHermanaId = empresaHermana.id;
    const plataformaHermana = await prismaRaw.plataforma.create({
      data: { empresaId: empresaHermanaId, nombre: "Netflix hermana (ventas-grid-opciones.test)", capacidadPantallas: 1, usaPerfilPin: false },
    });
    plataformaHermanaId = plataformaHermana.id;
    const tipoClienteHermana = await prismaRaw.tipoCliente.create({
      data: { empresaId: empresaHermanaId, nombre: "Revendedor hermana (ventas-grid-opciones.test)", paraVendedor: true },
    });
    tipoClienteHermanaId = tipoClienteHermana.id;
    await prismaRaw.precio.create({
      data: { empresaId: empresaHermanaId, plataformaId: plataformaHermanaId, duracionId, tipoClienteId: tipoClienteHermanaId, precioVenta: "77777", costo: "1000" },
    });
  });

  afterAll(async () => {
    await prismaRaw.precio.deleteMany({ where: { empresaId: empresaHermanaId } });
    await prismaRaw.tipoCliente.deleteMany({ where: { empresaId: empresaHermanaId } });
    await prismaRaw.plataforma.deleteMany({ where: { empresaId: empresaHermanaId } });
    await prismaRaw.empresa.delete({ where: { id: empresaHermanaId } });

    await prismaRaw.plantillaMensaje.deleteMany({ where: { empresaId } });
    await prismaRaw.precio.deleteMany({ where: { empresaId } });
    await prismaRaw.paquetePlataforma.deleteMany({ where: { empresaId } });
    await prismaRaw.paquete.deleteMany({ where: { empresaId } });
    await prismaRaw.tipoCliente.deleteMany({ where: { empresaId } });
    await prismaRaw.duracion.deleteMany({ where: { empresaId } });
    await prismaRaw.pantalla.deleteMany({ where: { empresaId } });
    await prismaRaw.cuenta.deleteMany({ where: { empresaId } });
    await prismaRaw.plataforma.deleteMany({ where: { empresaId } });
    await prismaRaw.usuario.deleteMany({ where: { empresaId } });
    await prismaRaw.empresa.delete({ where: { id: empresaId } });
  });

  async function get(ruta: string, cookie: string) {
    return ventas.handle(new Request(`http://local${ruta}`, { headers: { cookie } }));
  }

  it("GET /ventas/plataformas/grid: trae todas las activas con pantallasLibres y tienePrecio, incluidas sin-stock y sin-precio (deshabilitadas con motivo, nunca ocultas)", async () => {
    const respuesta = await get("/ventas/plataformas/grid", cookieVendedor);
    expect(respuesta.status).toBe(200);
    const cuerpo = (await respuesta.json()) as {
      plataformas: Array<{ id: string; pantallasLibres: number; tienePrecio: boolean }>;
    };

    const armable = cuerpo.plataformas.find((p) => p.id === plataformaArmableId);
    expect(armable).toBeDefined();
    expect(armable?.pantallasLibres).toBe(2);
    expect(armable?.tienePrecio).toBe(true);

    const sinStock = cuerpo.plataformas.find((p) => p.id === plataformaSinStockId);
    expect(sinStock).toBeDefined(); // deshabilitada por falta de stock, nunca oculta
    expect(sinStock?.pantallasLibres).toBe(0);
    expect(sinStock?.tienePrecio).toBe(true);

    const sinPrecio = cuerpo.plataformas.find((p) => p.id === plataformaSinPrecioId);
    expect(sinPrecio).toBeDefined(); // deshabilitada por falta de precio, nunca oculta
    expect(sinPrecio?.pantallasLibres).toBe(1);
    expect(sinPrecio?.tienePrecio).toBe(false);
  });

  it("GET /ventas/plataformas/grid: el JSON crudo nunca contiene pantallasPorReiniciar, costo ni utilidad", async () => {
    const respuesta = await get("/ventas/plataformas/grid", cookieVendedor);
    const texto = await respuesta.text();
    expect(texto).not.toContain("pantallasPorReiniciar");
    expect(texto).not.toContain("costo");
    expect(texto).not.toContain("utilidad");
  });

  it("GET /ventas/paquetes/grid: trae todos los activos con componentes (nombrePlataforma + logoUrl), armable y tienePrecio, incluido el no armable (deshabilitado con motivo, nunca oculto)", async () => {
    const respuesta = await get("/ventas/paquetes/grid", cookieVendedor);
    expect(respuesta.status).toBe(200);
    const cuerpo = (await respuesta.json()) as {
      paquetes: Array<{
        id: string;
        armable: boolean;
        tienePrecio: boolean;
        componentes: Array<{ plataformaId: string; nombrePlataforma: string; logoUrl: string | null }>;
      }>;
    };

    const armable = cuerpo.paquetes.find((p) => p.id === paqueteArmableId);
    expect(armable).toBeDefined();
    expect(armable?.armable).toBe(true);
    expect(armable?.tienePrecio).toBe(true);
    expect(armable?.componentes).toHaveLength(1);
    expect(armable?.componentes[0]?.plataformaId).toBe(plataformaArmableId);
    expect(armable?.componentes[0]?.nombrePlataforma).toBe("Netflix (ventas-grid-opciones.test)");

    const noArmable = cuerpo.paquetes.find((p) => p.id === paqueteNoArmableId);
    expect(noArmable).toBeDefined(); // deshabilitado por falta de stock suficiente, nunca oculto
    expect(noArmable?.armable).toBe(false);
    expect(noArmable?.tienePrecio).toBe(true);
  });

  it("GET /ventas/paquetes/grid: el JSON crudo nunca contiene costo ni utilidad", async () => {
    const respuesta = await get("/ventas/paquetes/grid", cookieVendedor);
    const texto = await respuesta.text();
    expect(texto).not.toContain("costo");
    expect(texto).not.toContain("utilidad");
  });

  it("GET /ventas/plataformas/:id/opciones — LA PRUEBA IMPORTANTE: un VENDEDOR que manda el tipoClienteId de 'Cliente normal' recibe igual el precio de revendedor", async () => {
    const respuesta = await get(
      `/ventas/plataformas/${plataformaArmableId}/opciones?tipoClienteId=${tipoNormalId}`,
      cookieVendedor,
    );
    expect(respuesta.status).toBe(200);
    const cuerpo = (await respuesta.json()) as { opciones: Array<{ duracionId: string; precioVenta: string }> };
    expect(cuerpo.opciones).toHaveLength(1);
    expect(cuerpo.opciones[0]?.duracionId).toBe(duracionId);
    expect(cuerpo.opciones[0]?.precioVenta).toBe("12000"); // precio de Revendedor, NUNCA el de Cliente normal (20000)
  });

  it("GET /ventas/paquetes/:id/opciones — misma prueba importante para paquetes", async () => {
    const respuesta = await get(
      `/ventas/paquetes/${paqueteArmableId}/opciones?tipoClienteId=${tipoNormalId}`,
      cookieVendedor,
    );
    expect(respuesta.status).toBe(200);
    const cuerpo = (await respuesta.json()) as { opciones: Array<{ duracionId: string; precioVenta: string }> };
    expect(cuerpo.opciones).toHaveLength(1);
    expect(cuerpo.opciones[0]?.precioVenta).toBe("15000"); // precio de Revendedor, NUNCA el de Cliente normal (25000)
  });

  it("GET .../opciones: un EMPLEADO y un ADMIN sí reciben el precio del tipo que efectivamente pidieron", async () => {
    const plataformaComoEmpleado = await get(
      `/ventas/plataformas/${plataformaArmableId}/opciones?tipoClienteId=${tipoNormalId}`,
      cookieEmpleado,
    );
    const opcionesEmpleado = (await plataformaComoEmpleado.json()) as { opciones: Array<{ precioVenta: string }> };
    expect(opcionesEmpleado.opciones[0]?.precioVenta).toBe("20000");

    const plataformaComoAdmin = await get(
      `/ventas/plataformas/${plataformaArmableId}/opciones?tipoClienteId=${tipoRevendedorId}`,
      cookieAdmin,
    );
    const opcionesAdmin = (await plataformaComoAdmin.json()) as { opciones: Array<{ precioVenta: string }> };
    expect(opcionesAdmin.opciones[0]?.precioVenta).toBe("12000");

    const paqueteComoEmpleado = await get(
      `/ventas/paquetes/${paqueteArmableId}/opciones?tipoClienteId=${tipoNormalId}`,
      cookieEmpleado,
    );
    const paqueteOpcionesEmpleado = (await paqueteComoEmpleado.json()) as { opciones: Array<{ precioVenta: string }> };
    expect(paqueteOpcionesEmpleado.opciones[0]?.precioVenta).toBe("25000");

    const paqueteComoAdmin = await get(
      `/ventas/paquetes/${paqueteArmableId}/opciones?tipoClienteId=${tipoRevendedorId}`,
      cookieAdmin,
    );
    const paqueteOpcionesAdmin = (await paqueteComoAdmin.json()) as { opciones: Array<{ precioVenta: string }> };
    expect(paqueteOpcionesAdmin.opciones[0]?.precioVenta).toBe("15000");
  });

  it("GET .../opciones: el JSON crudo nunca contiene costo ni utilidad, para ningún rol", async () => {
    for (const [ruta, cookie] of [
      [`/ventas/plataformas/${plataformaArmableId}/opciones?tipoClienteId=${tipoRevendedorId}`, cookieVendedor],
      [`/ventas/paquetes/${paqueteArmableId}/opciones?tipoClienteId=${tipoNormalId}`, cookieEmpleado],
      [`/ventas/plataformas/${plataformaArmableId}/opciones?tipoClienteId=${tipoNormalId}`, cookieAdmin],
    ] as const) {
      const texto = await (await get(ruta, cookie)).text();
      expect(texto).not.toContain("costo");
      expect(texto).not.toContain("utilidad");
    }
  });

  // R1 — un id de otra empresa (plataforma/paquete, o tipoCliente) jamás debe
  // hacer que /opciones devuelva el precio de la empresa hermana: al estar
  // scopeado por prismaParaEmpresa, el Precio de la hermana simplemente no
  // puede coincidir con la empresa propia, así que el resultado correcto es
  // una lista vacía — nunca un error que revele que el recurso existe en
  // otra empresa, y nunca su precio.
  it("GET .../opciones: aislamiento R1 — un plataformaId, paqueteId o tipoClienteId de la empresa hermana nunca filtra su precio", async () => {
    const conPlataformaHermana = await get(
      `/ventas/plataformas/${plataformaHermanaId}/opciones?tipoClienteId=${tipoRevendedorId}`,
      cookieEmpleado,
    );
    expect(conPlataformaHermana.status).toBe(200);
    const cuerpoConPlataformaHermana = (await conPlataformaHermana.json()) as { opciones: unknown[] };
    expect(cuerpoConPlataformaHermana.opciones).toHaveLength(0);

    const conTipoClienteHermana = await get(
      `/ventas/plataformas/${plataformaArmableId}/opciones?tipoClienteId=${tipoClienteHermanaId}`,
      cookieEmpleado,
    );
    expect(conTipoClienteHermana.status).toBe(200);
    const cuerpoConTipoClienteHermana = (await conTipoClienteHermana.json()) as { opciones: unknown[] };
    expect(cuerpoConTipoClienteHermana.opciones).toHaveLength(0);

    const textoConPlataformaHermana = await (
      await get(`/ventas/plataformas/${plataformaHermanaId}/opciones?tipoClienteId=${tipoRevendedorId}`, cookieEmpleado)
    ).text();
    expect(textoConPlataformaHermana).not.toContain("77777"); // precio de la empresa hermana, nunca debe aparecer
  });
});
