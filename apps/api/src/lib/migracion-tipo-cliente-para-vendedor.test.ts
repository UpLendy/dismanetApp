// Prueba de la migración 20261203150311_tipo_cliente_para_vendedor: el
// backfill de datos (marcar "Revendedor" como paraVendedor) y el índice
// único parcial que la acompaña (a lo sumo un TipoCliente activo marcado
// por empresa). Ejecuta el mismo UPDATE de la migración directamente (no
// vía CLI de Prisma), igual que migracion-desactivar-tipo-cliente-promocion.test.ts.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";

import { prismaRaw } from "./prisma.ts";
import { Prisma } from "../generated/prisma/client.ts";
import { restriccionViolada } from "./errores.ts";

async function correrMigracionDeDatos() {
  await prismaRaw.$executeRaw`UPDATE "TipoCliente" SET "paraVendedor" = true WHERE "nombre" = 'Revendedor' AND "activo" = true`;
}

describe("Migración de datos — marcar TipoCliente 'Revendedor' como paraVendedor", () => {
  let empresaConRevendedorId: string;
  let empresaSinRevendedorId: string;
  let empresaConRevendedorInactivoId: string;
  let tipoRevendedorId: string;
  let tipoOtroId: string;
  let tipoRevendedorInactivoId: string;

  beforeAll(async () => {
    const empresaConRevendedor = await prismaRaw.empresa.create({
      data: { nombre: "Empresa con Revendedor (migracion-vendedor.test)", prefijoCodigo: "MVR" },
    });
    empresaConRevendedorId = empresaConRevendedor.id;

    const empresaSinRevendedor = await prismaRaw.empresa.create({
      data: { nombre: "Empresa sin Revendedor (migracion-vendedor.test)", prefijoCodigo: "MVS" },
    });
    empresaSinRevendedorId = empresaSinRevendedor.id;

    const empresaConRevendedorInactivo = await prismaRaw.empresa.create({
      data: { nombre: "Empresa con Revendedor inactivo (migracion-vendedor.test)", prefijoCodigo: "MVI" },
    });
    empresaConRevendedorInactivoId = empresaConRevendedorInactivo.id;

    const tipoRevendedor = await prismaRaw.tipoCliente.create({
      data: { empresaId: empresaConRevendedorId, nombre: "Revendedor", activo: true, paraVendedor: false },
    });
    tipoRevendedorId = tipoRevendedor.id;

    const tipoOtro = await prismaRaw.tipoCliente.create({
      data: { empresaId: empresaSinRevendedorId, nombre: "Cliente normal", activo: true, paraVendedor: false },
    });
    tipoOtroId = tipoOtro.id;

    // Un "Revendedor" INACTIVO no se marca: ya no es el tipo vigente, y el
    // UPDATE de la migración exige activo = true.
    const tipoRevendedorInactivo = await prismaRaw.tipoCliente.create({
      data: { empresaId: empresaConRevendedorInactivoId, nombre: "Revendedor", activo: false, paraVendedor: false },
    });
    tipoRevendedorInactivoId = tipoRevendedorInactivo.id;
  });

  afterAll(async () => {
    const empresaIds = [empresaConRevendedorId, empresaSinRevendedorId, empresaConRevendedorInactivoId];
    await prismaRaw.tipoCliente.deleteMany({ where: { empresaId: { in: empresaIds } } });
    await prismaRaw.empresa.deleteMany({ where: { id: { in: empresaIds } } });
  });

  it("marca paraVendedor=true en el 'Revendedor' activo", async () => {
    await correrMigracionDeDatos();

    const tipo = await prismaRaw.tipoCliente.findUniqueOrThrow({ where: { id: tipoRevendedorId } });
    expect(tipo.paraVendedor).toBe(true);
  });

  it("corre dos veces sin fallar y sin cambiar nada en la segunda corrida", async () => {
    await correrMigracionDeDatos();
    await correrMigracionDeDatos();

    const tipo = await prismaRaw.tipoCliente.findUniqueOrThrow({ where: { id: tipoRevendedorId } });
    expect(tipo.paraVendedor).toBe(true);
  });

  it("no toca una empresa que nunca tuvo un TipoCliente 'Revendedor'", async () => {
    await correrMigracionDeDatos();

    const tipo = await prismaRaw.tipoCliente.findUniqueOrThrow({ where: { id: tipoOtroId } });
    expect(tipo.paraVendedor).toBe(false);
  });

  it("no marca un 'Revendedor' que está desactivado", async () => {
    await correrMigracionDeDatos();

    const tipo = await prismaRaw.tipoCliente.findUniqueOrThrow({ where: { id: tipoRevendedorInactivoId } });
    expect(tipo.paraVendedor).toBe(false);
  });
});

describe("Índice único parcial — a lo sumo un TipoCliente activo marcado paraVendedor por empresa", () => {
  // Cada prueba crea y borra su propia empresa: la primera deja una fila
  // activa marcada, y si compartiera empresa con la segunda, esa fila
  // sobrante haría fallar al segundo "create" por la misma razón que prueba
  // el primer caso, no por la que dice probar.
  const empresaIds: string[] = [];

  afterAll(async () => {
    await prismaRaw.tipoCliente.deleteMany({ where: { empresaId: { in: empresaIds } } });
    await prismaRaw.empresa.deleteMany({ where: { id: { in: empresaIds } } });
  });

  it("rechaza con P2002 una segunda fila activa marcada en la misma empresa", async () => {
    const empresa = await prismaRaw.empresa.create({
      data: { nombre: "Empresa índice paraVendedor A (migracion-vendedor.test)", prefijoCodigo: "MVA" },
    });
    empresaIds.push(empresa.id);

    await prismaRaw.tipoCliente.create({
      data: { empresaId: empresa.id, nombre: "Revendedor A (migracion-vendedor.test)", activo: true, paraVendedor: true },
    });

    let errorCapturado: unknown;
    try {
      await prismaRaw.tipoCliente.create({
        data: { empresaId: empresa.id, nombre: "Revendedor B (migracion-vendedor.test)", activo: true, paraVendedor: true },
      });
    } catch (error) {
      errorCapturado = error;
    }

    expect(errorCapturado).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    const error = errorCapturado as Prisma.PrismaClientKnownRequestError;
    expect(error.code).toBe("P2002");
    expect(restriccionViolada(error)).toContain("tipoCliente_empresaId_paraVendedor_activo_key");
  });

  it("permite dos filas marcadas si una está inactiva (el índice es parcial, solo cubre activo=true)", async () => {
    const empresa = await prismaRaw.empresa.create({
      data: { nombre: "Empresa índice paraVendedor B (migracion-vendedor.test)", prefijoCodigo: "MVB" },
    });
    empresaIds.push(empresa.id);

    const activa = await prismaRaw.tipoCliente.create({
      data: { empresaId: empresa.id, nombre: "Revendedor activo (migracion-vendedor.test)", activo: true, paraVendedor: true },
    });
    const inactiva = await prismaRaw.tipoCliente.create({
      data: { empresaId: empresa.id, nombre: "Revendedor inactivo (migracion-vendedor.test)", activo: false, paraVendedor: true },
    });

    expect(activa.paraVendedor).toBe(true);
    expect(inactiva.paraVendedor).toBe(true);
  });
});
