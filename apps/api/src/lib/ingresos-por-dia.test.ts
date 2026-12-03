import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
// prismaRaw: arma la fixture (empresa, vendedor, duración) y crea Venta
// directamente con fechas y montos exactos, fuera de cualquier contexto de
// empresa autenticado — mismo patrón que estadisticas-ventas.test.ts.
// ingresosPorDiaBogota() en sí siempre corre sobre prismaParaEmpresa().
import { prismaRaw } from "./prisma.ts";
import { prismaParaEmpresa } from "./prisma-empresa.ts";
import { ingresosPorDiaBogota } from "./ingresos-por-dia.ts";
import { inicioDeFechaBogota } from "./periodos.ts";

interface Fixture {
  empresaId: string;
  vendedorId: string;
  duracionId: string;
}

async function crearFixture(etiqueta: string): Promise<Fixture> {
  const prefijo = randomUUID().slice(0, 3).toUpperCase();
  const empresa = await prismaRaw.empresa.create({
    data: { nombre: `Empresa ingresos-por-dia ${etiqueta}`, prefijoCodigo: prefijo },
  });
  const empresaId = empresa.id;

  const vendedor = await prismaRaw.usuario.create({
    data: { empresaId, email: `vendedor-${randomUUID()}@test.local`, passwordHash: "hash", nombre: "Vendedor", rol: "VENDEDOR" },
  });

  const duracion = await prismaRaw.duracion.create({
    data: { empresaId, nombre: `30 días (${prefijo})`, cantidad: 30, unidad: "DIAS" },
  });

  return { empresaId, vendedorId: vendedor.id, duracionId: duracion.id };
}

async function borrarFixture(empresaId: string) {
  await prismaRaw.venta.deleteMany({ where: { empresaId } });
  await prismaRaw.duracion.deleteMany({ where: { empresaId } });
  await prismaRaw.usuario.deleteMany({ where: { empresaId } });
  await prismaRaw.empresa.delete({ where: { id: empresaId } });
}

interface OpcionesVenta {
  vendedorId: string;
  duracionId: string;
  precioVenta: string;
  fechaVenta: Date;
  anulada?: boolean;
  esExterna?: boolean;
}

async function crearVenta(empresaId: string, opciones: OpcionesVenta) {
  return prismaRaw.venta.create({
    data: {
      empresaId,
      vendedorId: opciones.vendedorId,
      codigoCompra: `IPD-${randomUUID().slice(0, 8)}`,
      tipoVenta: "UNIDAD",
      duracionId: opciones.duracionId,
      esExterna: opciones.esExterna ?? false,
      anulada: opciones.anulada ?? false,
      nombreItem: "Item de prueba",
      nombreDuracion: "30 días",
      cantidadDuracion: 30,
      unidadDuracion: "DIAS",
      nombreTipoCliente: "Nuevo",
      precioSugerido: opciones.precioVenta,
      precioVenta: opciones.precioVenta,
      costo: "0",
      utilidad: opciones.precioVenta,
      fechaVenta: opciones.fechaVenta,
      fechaVencimientoMax: new Date(opciones.fechaVenta.getTime() + 30 * 24 * 60 * 60 * 1000),
      mensajeGenerado: "Mensaje de prueba",
    },
  });
}

describe("ingresosPorDiaBogota", () => {
  let empresaId: string;
  let vendedorId: string;
  let duracionId: string;

  beforeAll(async () => {
    const fixture = await crearFixture("principal");
    empresaId = fixture.empresaId;
    vendedorId = fixture.vendedorId;
    duracionId = fixture.duracionId;
  });

  afterAll(async () => {
    await borrarFixture(empresaId);
  });

  // Fija la prueba de regresión: con más ventas que una página de
  // /ventas/listado (25) repartidas en varios días, el bug original
  // filtraba esa página en el cliente y los días más viejos quedaban en
  // cero. Esta prueba crea 30 ventas HOY y 5 AYER: si el endpoint volviera
  // a construirse sobre una lista paginada, "ayer" daría 0 en vez de 5.
  it("con 30 ventas hoy y 5 ayer, devuelve el total correcto de CADA día (no se pierden tras una página de 25)", async () => {
    const hoy = inicioDeFechaBogota(new Date().toISOString().slice(0, 10));
    const medioDiaHoy = new Date(hoy.getTime() + 12 * 60 * 60 * 1000);
    const ayer = new Date(hoy.getTime() - 24 * 60 * 60 * 1000);
    const medioDiaAyer = new Date(ayer.getTime() + 12 * 60 * 60 * 1000);

    for (let i = 0; i < 30; i++) {
      await crearVenta(empresaId, { vendedorId, duracionId, precioVenta: "1000", fechaVenta: medioDiaHoy });
    }
    for (let i = 0; i < 5; i++) {
      await crearVenta(empresaId, { vendedorId, duracionId, precioVenta: "2000", fechaVenta: medioDiaAyer });
    }

    const desdeISO = ayer.toISOString().slice(0, 10);
    const hastaISO = hoy.toISOString().slice(0, 10);
    const cliente = prismaParaEmpresa(empresaId);
    const dias = await ingresosPorDiaBogota(cliente, empresaId, desdeISO, hastaISO);

    const diaAyer = dias.find((d) => d.dia === desdeISO);
    const diaHoy = dias.find((d) => d.dia === hastaISO);

    expect(diaAyer?.numeroVentas).toBe(5);
    expect(diaAyer?.ingresos).toBe("10000");
    expect(diaHoy?.numeroVentas).toBe(30);
    expect(diaHoy?.ingresos).toBe("30000");
  });

  it("un día sin ventas del rango aparece en el arreglo con cero, no ausente", async () => {
    // Rango de 5 días que no toca las ventas de la prueba anterior (está
    // dentro del mismo mes/año salvo que la prueba corra el día 1-4, caso
    // extremo no relevante para esta fixture de un solo mes de margen).
    const base = inicioDeFechaBogota(new Date().toISOString().slice(0, 10));
    const haceDiez = new Date(base.getTime() - 10 * 24 * 60 * 60 * 1000);
    const haceSeis = new Date(base.getTime() - 6 * 24 * 60 * 60 * 1000);

    const desdeISO = haceDiez.toISOString().slice(0, 10);
    const hastaISO = haceSeis.toISOString().slice(0, 10);
    const cliente = prismaParaEmpresa(empresaId);
    const dias = await ingresosPorDiaBogota(cliente, empresaId, desdeISO, hastaISO);

    expect(dias).toHaveLength(5);
    for (const dia of dias) {
      expect(dia.numeroVentas).toBe(0);
      expect(dia.ingresos).toBe("0");
    }
  });

  it("frontera Bogotá: una venta a las 23:00 cuenta en ese día, no en el siguiente", async () => {
    const diaISO = "2025-06-10";
    const siguienteISO = "2025-06-11";
    // 23:00 hora Bogotá del 10 de junio = medianoche Bogotá del 10 + 23h.
    const fechaVenta = new Date(inicioDeFechaBogota(diaISO).getTime() + 23 * 60 * 60 * 1000);

    await crearVenta(empresaId, { vendedorId, duracionId, precioVenta: "5000", fechaVenta });

    const cliente = prismaParaEmpresa(empresaId);
    const dias = await ingresosPorDiaBogota(cliente, empresaId, diaISO, siguienteISO);

    const diaDeLaVenta = dias.find((d) => d.dia === diaISO);
    const diaSiguiente = dias.find((d) => d.dia === siguienteISO);

    expect(diaDeLaVenta?.numeroVentas).toBe(1);
    expect(diaDeLaVenta?.ingresos).toBe("5000");
    expect(diaSiguiente?.numeroVentas).toBe(0);
  });

  it("las ventas anuladas no suman", async () => {
    const diaISO = "2025-07-01";
    const fechaVenta = new Date(inicioDeFechaBogota(diaISO).getTime() + 10 * 60 * 60 * 1000);

    await crearVenta(empresaId, { vendedorId, duracionId, precioVenta: "9000", fechaVenta, anulada: true });
    await crearVenta(empresaId, { vendedorId, duracionId, precioVenta: "1000", fechaVenta });

    const cliente = prismaParaEmpresa(empresaId);
    const dias = await ingresosPorDiaBogota(cliente, empresaId, diaISO, diaISO);

    expect(dias).toHaveLength(1);
    expect(dias[0].numeroVentas).toBe(1);
    expect(dias[0].ingresos).toBe("1000");
  });
});
