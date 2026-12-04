import { Prisma } from "../generated/prisma/client.ts";
import { inicioDeFechaBogota, finDeFechaBogota } from "./periodos.ts";

// ---------------------------------------------------------------------------
// Dashboard del admin — "Ingresos de los últimos 7 días" (corrección de bug).
//
// Antes, el gráfico se armaba en el frontend filtrando ventas7Dias, que sale
// de GET /ventas/listado SIN `take`: desde F4.13 ese endpoint pagina con
// TAKE_POR_DEFECTO = 25, así que con más de 25 ventas en el rango las más
// viejas del rango nunca llegan al cliente y sus días quedan en cero. Subir
// el `take` solo movería el mismo bug a un número más grande.
//
// La corrección: UNA consulta agregada en la base, agrupada por el día de
// Bogotá de fechaVenta. Prisma.groupBy no puede agrupar por una columna
// derivada (el día ya desplazado a hora Bogotá) — solo por columnas
// literales — así que esto usa $queryRaw con empresaId escrito a mano,
// parametrizado, en el WHERE (R1: $queryRaw no pasa por la extensión de
// aislamiento de prismaParaEmpresa; ver prisma-raw-lista-blanca.test.ts).
// ---------------------------------------------------------------------------

export interface IngresoDia {
  /** "YYYY-MM-DD", calendario de Bogotá. */
  dia: string;
  numeroVentas: number;
  ingresos: string;
}

/** Enumera, como "YYYY-MM-DD", cada día de calendario entre desdeISO y
 * hastaISO (ambos inclusive), para rellenar con cero los días que la
 * consulta agregada no devuelve por no tener ventas. Mismo truco de Date
 * UTC ficticio que ya usa periodos.ts para parsear "YYYY-MM-DD" — no es
 * aritmética de huso horario nueva, solo recorrer el número de día. */
function enumerarDiasBogota(desdeISO: string, hastaISO: string): string[] {
  const [anioDesde, mesDesde, diaDesde] = desdeISO.split("-").map(Number);
  const [anioHasta, mesHasta, diaHasta] = hastaISO.split("-").map(Number);

  const cursor = new Date(0);
  cursor.setUTCFullYear(anioDesde, mesDesde - 1, diaDesde);
  const limite = new Date(0);
  limite.setUTCFullYear(anioHasta, mesHasta - 1, diaHasta);

  const dias: string[] = [];
  while (cursor.getTime() <= limite.getTime()) {
    dias.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dias;
}

/**
 * Ingresos por día de Bogotá entre desdeISO y hastaISO ("YYYY-MM-DD", ambos
 * inclusive), para la empresa `empresaId`. Excluye ventas anuladas y ventas
 * externas (F4.3: una venta externa no es un ingreso real — precioVenta ya
 * es cero — pero sí inflaría numeroVentas si no se excluyera, igual que en
 * totalesDesde de routes/ventas.ts). R4: el select no pide costo ni
 * utilidad en ningún punto.
 *
 * Siempre devuelve una fila POR DÍA del rango, con cero en los días sin
 * ventas — el rellenado de ceros ocurre aquí, sobre el resultado YA
 * agregado por la base (un arreglo de a lo sumo un día por fila), nunca
 * sobre filas de Venta sin agregar.
 */
export async function ingresosPorDiaBogota(
  cliente: Prisma.TransactionClient,
  empresaId: string,
  desdeISO: string,
  hastaISO: string,
): Promise<IngresoDia[]> {
  const desde = inicioDeFechaBogota(desdeISO);
  const hasta = finDeFechaBogota(hastaISO);

  // El desplazamiento de 5 horas es el mismo DESPLAZAMIENTO_BOGOTA_MS de
  // periodos.ts (Colombia no tiene horario de verano, así que es un número
  // fijo también escrito en SQL): resta 5 horas a fechaVenta (UTC) para
  // truncar al día de pared de Bogotá, no al día UTC.
  const filas = await cliente.$queryRaw<{ dia: Date; numeroVentas: bigint; ingresos: Prisma.Decimal | null }[]>(
    Prisma.sql`
      SELECT
        (date_trunc('day', "fechaVenta" - interval '5 hours'))::date AS dia,
        COUNT(*)::bigint AS "numeroVentas",
        COALESCE(SUM("precioVenta"), 0) AS ingresos
      FROM "Venta"
      WHERE "empresaId" = ${empresaId}
        AND "anulada" = false
        AND "esExterna" = false
        AND "fechaVenta" >= ${desde}
        AND "fechaVenta" < ${hasta}
      GROUP BY 1
    `,
  );

  const porDia = new Map(
    filas.map((fila) => [
      fila.dia.toISOString().slice(0, 10),
      { numeroVentas: Number(fila.numeroVentas), ingresos: (fila.ingresos ?? new Prisma.Decimal(0)).toString() },
    ]),
  );

  return enumerarDiasBogota(desdeISO, hastaISO).map((dia) => {
    const agregado = porDia.get(dia);
    return { dia, numeroVentas: agregado?.numeroVentas ?? 0, ingresos: agregado?.ingresos ?? "0" };
  });
}
