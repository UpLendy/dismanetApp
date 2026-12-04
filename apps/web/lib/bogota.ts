/**
 * Conversión entre hora local de Bogotá y los instantes absolutos (UTC)
 * que esperan los formularios de turnos y horas adicionales. Bogotá no
 * tiene horario de verano: el desplazamiento es un número fijo, igual que
 * en apps/api/src/lib/periodos.ts.
 */
const DESPLAZAMIENTO_BOGOTA_MS = 5 * 60 * 60 * 1000;

export function hoyBogotaISO(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
}

export function fechaBogotaDeInstante(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date(iso));
}

export function horaBogotaDeInstante(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Bogota",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

/** Suma días de calendario a una fecha "YYYY-MM-DD" — aritmética de fecha, no de zona horaria. */
export function sumarDiasISO(fechaISO: string, dias: number): string {
  const [anio, mes, dia] = fechaISO.split("-").map(Number);
  const utc = new Date(Date.UTC(anio, mes - 1, dia + dias));
  return utc.toISOString().slice(0, 10);
}

/** "DD mon" (Bogotá) de un instante ISO — para tablas de comisiones por día. */
export function etiquetaDiaBogota(iso: string): string {
  const fecha = fechaBogotaDeInstante(iso);
  const [, mes, dia] = fecha.split("-").map(Number);
  const nombreMes = new Date(Date.UTC(2000, mes - 1, 1)).toLocaleDateString("es-CO", { month: "short", timeZone: "UTC" });
  return `${dia} ${nombreMes}`;
}

/** Hora de Bogotá (HH:mm) + fecha de calendario (Bogotá) -> instante UTC absoluto. */
export function bogotaAInstanteUTC(fechaISO: string, horaHHmm: string): string {
  const [anio, mes, dia] = fechaISO.split("-").map(Number);
  const [h, m] = horaHHmm.split(":").map(Number);
  const ficticio = Date.UTC(anio, mes - 1, dia, h, m, 0, 0);
  return new Date(ficticio + DESPLAZAMIENTO_BOGOTA_MS).toISOString();
}

/**
 * Normaliza un campo fecha que viene de la API a su string ISO. Eden
 * Treaty revive por su cuenta, con una regex sobre el JSON crudo de la
 * respuesta, cualquier string con forma de fecha ISO -- tanto
 * "YYYY-MM-DD" como un datetime completo -- sin mirar el esquema del
 * backend: un campo que el backend declara t.String() puede llegarle al
 * front como string o como Date según el VALOR, no según el tipo
 * declarado. Date.prototype.toISOString() reproduce exactamente el mismo
 * string que ya viajó en el JSON, así que a partir de este punto da lo
 * mismo si Eden revivió el campo o no.
 *
 * NUNCA construir una fecha a partir de este campo con una plantilla de
 * texto (`${valor}T00:00:00`): si Eden ya lo revivió como Date, el
 * template usa su toString() por defecto ("Thu Nov 27 2026 00:00:00
 * GMT-0500 (...)") y arma una fecha inválida (RangeError: Invalid time
 * value). Pasar siempre por este helper primero.
 */
export function fechaIsoDeApi(valor: string | Date): string {
  return valor instanceof Date ? valor.toISOString() : valor;
}

/**
 * Fecha LOCAL (no UTC) a partir de un campo fecha de la API, aceptando
 * tanto "YYYY-MM-DD"/datetime completo como el Date que Eden puede haber
 * revivido (ver fechaIsoDeApi). new Date("YYYY-MM-DD") parsea como
 * medianoche UTC, que en Bogotá (UTC-5) muestra el día anterior; construir
 * año/mes/día por separado evita ese corrimiento además de evitar el
 * parseo de plantillas de texto.
 */
export function fechaLocalDeApi(valor: string | Date): Date {
  const [anio, mes, dia] = fechaIsoDeApi(valor).slice(0, 10).split("-").map(Number);
  return new Date(anio, mes - 1, dia);
}
