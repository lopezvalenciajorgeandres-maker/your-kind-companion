/**
 * Horas en la zona del negocio, no en la del servidor.
 *
 * El problema que arregla este archivo: `new Date("2026-12-08T09:00:00")` (sin
 * la Z final) se interpreta en la zona horaria de la maquina que ejecuta el
 * codigo. En el portatil del dueño eso es Colombia, pero Vercel ejecuta en UTC,
 * asi que el servidor construia las 09:00 "UTC" y publicaba turnos que en
 * Colombia eran las 04:00 de la madrugada. Una clienta reservo a las 02:00 y la
 * cita nunca aparecio en la agenda del dia.
 *
 * Todas las funciones de aqui son explicitas: reciben la zona del negocio
 * (businesses.timezone) y nunca dependen de la zona del proceso.
 */

/** Zona que se usa cuando el negocio todavia no tiene una configurada. */
export const DEFAULT_TIMEZONE = "America/Bogota";

/** Zonas ofrecidas en Ajustes. Cubren los paises donde se vende ELEVA SYSTEM. */
export const TIMEZONES: Array<{ value: string; label: string }> = [
  { value: "America/Bogota", label: "Colombia (Bogotá)" },
  { value: "America/Mexico_City", label: "México (Ciudad de México)" },
  { value: "America/Lima", label: "Perú (Lima)" },
  { value: "America/Santiago", label: "Chile (Santiago)" },
  { value: "America/Argentina/Buenos_Aires", label: "Argentina (Buenos Aires)" },
  { value: "America/Guayaquil", label: "Ecuador (Guayaquil)" },
  { value: "America/Caracas", label: "Venezuela (Caracas)" },
  { value: "America/Panama", label: "Panamá" },
  { value: "America/Santo_Domingo", label: "República Dominicana" },
  { value: "America/New_York", label: "EE. UU. (Nueva York)" },
  { value: "America/Los_Angeles", label: "EE. UU. (Los Ángeles)" },
  { value: "Europe/Madrid", label: "España (Madrid)" },
];

/** Devuelve la zona valida mas cercana: la del negocio, o la de Colombia. */
export function safeTimezone(tz: string | null | undefined): string {
  if (!tz) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

const partsCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    partsCache.set(tz, f);
  }
  return f;
}

/** El reloj de pared de `at` en la zona `tz`, leido como si fuera UTC (en ms). */
function wallClockAsUtc(at: Date, tz: string): number {
  const parts: Record<string, string> = {};
  for (const p of partsFormatter(tz).formatToParts(at)) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  return Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  );
}

/** Minutos que la zona `tz` lleva de adelanto respecto a UTC en el instante `at`. */
export function offsetMinutes(tz: string, at: Date): number {
  const ms = at.getTime();
  return (wallClockAsUtc(at, tz) - (ms - (((ms % 1000) + 1000) % 1000))) / 60_000;
}

/**
 * Convierte una fecha y una hora **del negocio** en el instante UTC real.
 *
 * @param date    dia en formato YYYY-MM-DD, tal y como lo ve el negocio
 * @param minutes minutos desde la medianoche de ese dia (09:30 -> 570)
 * @param tz      zona del negocio
 */
export function zonedToUtc(date: string, minutes: number, tz: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  // Primero tratamos el reloj de pared como si fuera UTC y luego restamos el
  // desplazamiento real. Se repite una vez porque el propio desplazamiento
  // depende del instante (horario de verano en Madrid o Santiago).
  const naive = Date.UTC(y, m - 1, d, 0, minutes);
  let guess = new Date(naive - offsetMinutes(tz, new Date(naive)) * 60_000);
  guess = new Date(naive - offsetMinutes(tz, guess) * 60_000);
  return guess;
}

/** Fecha (YYYY-MM-DD) y minutos desde medianoche que marca el reloj del negocio. */
export function utcToZoned(at: Date, tz: string): { date: string; minutes: number } {
  const wall = new Date(wallClockAsUtc(at, tz));
  const date = `${wall.getUTCFullYear()}-${String(wall.getUTCMonth() + 1).padStart(2, "0")}-${String(wall.getUTCDate()).padStart(2, "0")}`;
  return { date, minutes: wall.getUTCHours() * 60 + wall.getUTCMinutes() };
}

/** Hoy, segun el reloj del negocio (YYYY-MM-DD). */
export function todayIn(tz: string): string {
  return utcToZoned(new Date(), tz).date;
}

/**
 * Dia de la semana de una fecha YYYY-MM-DD: 0 domingo ... 6 sabado.
 * Se ancla al mediodia UTC para que ninguna zona lo mueva de dia.
 */
export function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00.000Z`).getUTCDay();
}

/** "09:30" o "09:30:00" -> 570. Devuelve null si no se puede leer. */
export function timeToMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const [hh, mm] = value.split(":").map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  return hh * 60 + mm;
}

/** Formatea un instante con el reloj del negocio, nunca con el del visitante. */
export function formatInTimezone(
  at: Date | string,
  tz: string,
  options: Intl.DateTimeFormatOptions,
): string {
  const d = typeof at === "string" ? new Date(at) : at;
  return new Intl.DateTimeFormat("es-CO", { ...options, timeZone: safeTimezone(tz) }).format(d);
}
