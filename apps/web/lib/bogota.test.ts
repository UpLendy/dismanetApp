import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { etiquetaDiaBogota, fechaIsoDeApi, fechaLocalDeApi } from "./bogota.ts";

describe("etiquetaDiaBogota", () => {
  let tzOriginal: string | undefined;

  // El bug solo se reproduce con el proceso en una zona de desplazamiento
  // negativo: "1 de noviembre" en UTC medianoche cae en "31 de octubre,
  // 19:00" en hora local de Bogotá. Con TZ=UTC (frecuente en CI) la
  // medianoche local coincide con la UTC y el bug queda invisible — por
  // eso la zona del proceso se fuerza aquí, no se deja al entorno.
  beforeAll(() => {
    tzOriginal = process.env.TZ;
    process.env.TZ = "America/Bogota";
  });

  afterAll(() => {
    process.env.TZ = tzOriginal;
  });

  it("el 1 de noviembre se etiqueta como 'nov', no como 'oct'", () => {
    // Mediodía en Bogotá del 1 de noviembre (no medianoche UTC): el día
    // calendario en Bogotá ya es inequívocamente el 1 de noviembre, así
    // que cualquier corrimiento a "oct." solo puede venir del paso de
    // formateo del nombre del mes, que es justo el que tenía el bug.
    expect(etiquetaDiaBogota("2026-11-01T17:00:00.000Z")).toBe("1 nov.");
  });
});

// Reproduce el "RangeError: Invalid time value" del panel de admin
// (dashboard-cliente.tsx): Eden Treaty revive por su cuenta, con una
// regex sobre el JSON crudo, cualquier string con forma de fecha ISO
// -- sin mirar el esquema del backend -- así que GET /ventas/ingresos-por-dia
// (que declara `dia` como t.String()) le puede llegar al cliente como
// string "2026-11-27" o como Date, según si Eden lo reconoció. La prueba
// que faltaba: ejercitar las DOS formas y exigir la misma etiqueta.
describe("fechaIsoDeApi / fechaLocalDeApi", () => {
  it("fechaIsoDeApi devuelve el mismo string sin importar si el valor es string o Date", () => {
    expect(fechaIsoDeApi("2026-11-27")).toBe("2026-11-27");
    expect(fechaIsoDeApi(new Date("2026-11-27"))).toBe("2026-11-27T00:00:00.000Z");
  });

  it("fechaLocalDeApi construye el mismo día de calendario para string y para Date", () => {
    const deString = fechaLocalDeApi("2026-11-27");
    const deDate = fechaLocalDeApi(new Date("2026-11-27"));

    expect(deString.getFullYear()).toBe(2026);
    expect(deString.getMonth()).toBe(10);
    expect(deString.getDate()).toBe(27);
    expect(deDate.getTime()).toBe(deString.getTime());
  });

  it("la etiqueta del gráfico de ingresos sale igual si el 'dia' llega como string o como Date", () => {
    const etiquetaDesdeString = format(fechaLocalDeApi("2026-11-27"), "EEE d", { locale: es });
    const etiquetaDesdeDate = format(fechaLocalDeApi(new Date("2026-11-27")), "EEE d", { locale: es });

    expect(etiquetaDesdeDate).toBe(etiquetaDesdeString);
    expect(etiquetaDesdeString).toBe("vie 27");
  });
});
