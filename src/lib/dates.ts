export const ARGENTINA_TIME_ZONE = "America/Argentina/Buenos_Aires";

const argentinaDateFormatter = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  month: "2-digit",
  timeZone: ARGENTINA_TIME_ZONE,
  year: "numeric",
});

const argentinaDateTimeFormatter = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  month: "2-digit",
  second: "2-digit",
  timeZone: ARGENTINA_TIME_ZONE,
  year: "numeric",
});

const DATE_VALUE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_VALUE_PATTERN = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Fecha "YYYY-MM-DD" del instante dado en hora de Argentina. Usa la zona
 * explícita, así da lo mismo en el navegador que en el servidor (Vercel
 * corre en UTC). `toISOString().slice(0, 10)` da el día siguiente entre las
 * 21:00 y las 23:59 de Argentina.
 */
export function toArgentinaDateValue(date: Date | string | number = new Date()): string {
  const values = new Map(
    argentinaDateFormatter
      .formatToParts(date instanceof Date ? date : new Date(date))
      .map((part) => [part.type, part.value]),
  );

  return `${values.get("year")}-${values.get("month")}-${values.get("day")}`;
}

export type ArgentinaDateTimeParts = {
  /** "YYYY-MM-DD" en hora de Argentina. */
  date: string;
  /** "HH:MM" (24 h) en hora de Argentina. */
  time: string;
  /** 0 = domingo … 6 = sábado, del día en Argentina. */
  weekday: number;
  /** Minutos desde la medianoche de Argentina. */
  minutesOfDay: number;
};

function toDate(value: Date | string | number) {
  return value instanceof Date ? value : new Date(value);
}

function readParts(date: Date) {
  const values = new Map(
    argentinaDateTimeFormatter.formatToParts(date).map((part) => [part.type, part.value]),
  );

  return {
    day: Number(values.get("day")),
    hour: Number(values.get("hour")),
    minute: Number(values.get("minute")),
    month: Number(values.get("month")),
    second: Number(values.get("second")),
    year: Number(values.get("year")),
  };
}

/**
 * Fecha, hora, día de la semana y minutos del día de un instante, en hora de
 * Argentina. No depende de la zona del navegador ni del servidor.
 */
export function getArgentinaDateTimeParts(
  value: Date | string | number,
): ArgentinaDateTimeParts {
  const date = toDate(value);

  if (Number.isNaN(date.getTime())) {
    throw new Error("Fecha inválida.");
  }

  const parts = readParts(date);
  const pad = (number: number) => String(number).padStart(2, "0");

  return {
    date: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    minutesOfDay: parts.hour * 60 + parts.minute,
    time: `${pad(parts.hour)}:${pad(parts.minute)}`,
    weekday: new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay(),
  };
}

/** "HH:MM" del instante en hora de Argentina. */
export function formatArgentinaTime(value: Date | string | number): string {
  return getArgentinaDateTimeParts(value).time;
}

/** Diferencia (ms) entre la hora de pared de Argentina y UTC en ese instante. */
function argentinaOffsetMs(instantMs: number) {
  const parts = readParts(new Date(instantMs));
  const wallMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );

  return wallMs - Math.floor(instantMs / 1000) * 1000;
}

/**
 * Instante (ISO en UTC) de una fecha "YYYY-MM-DD" y hora "HH:MM" de Argentina.
 * Reemplaza a `new Date(`${date}T${time}`).toISOString()`, que interpreta la
 * hora en la zona del navegador: con el celular en otra zona el turno quedaba
 * corrido. Toma el offset de la base de zonas (hoy UTC-3 fijo, sin horario
 * de verano), así sigue bien si Argentina vuelve a cambiarlo.
 */
export function argentinaDateTimeToIso(dateValue: string, timeValue: string): string {
  const dateMatch = DATE_VALUE_PATTERN.exec(dateValue);
  const timeMatch = TIME_VALUE_PATTERN.exec(timeValue);

  if (!dateMatch || !timeMatch) {
    throw new Error("Fecha u hora inválida.");
  }

  const [, year, month, day] = dateMatch.map(Number);
  const [, hour, minute, second = 0] = timeMatch.map((part) => Number(part ?? 0));

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new Error("Fecha u hora inválida.");
  }

  const wallMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(wallMs);

  // 2026-02-31 y similares: Date.UTC los corre al mes siguiente.
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new Error("Fecha u hora inválida.");
  }

  // Dos pasadas: con el offset estimado y con el del instante resultante.
  let instantMs = wallMs - argentinaOffsetMs(wallMs);
  instantMs = wallMs - argentinaOffsetMs(instantMs);

  return new Date(instantMs).toISOString();
}

/** Igual que `argentinaDateTimeToIso`, pero devuelve null si la fecha u hora no son válidas. */
export function tryArgentinaDateTimeToIso(dateValue: string, timeValue: string): string | null {
  try {
    return argentinaDateTimeToIso(dateValue, timeValue);
  } catch {
    return null;
  }
}

/** Clave de día "YYYY-MM-DD" en Argentina de un instante (ISO, Date o ms). */
export function getArgentinaDateKey(value: Date | string | number): string {
  return getArgentinaDateTimeParts(value).date;
}

/** Minutos desde la medianoche de Argentina del instante. */
export function getArgentinaMinutesOfDay(value: Date | string | number): number {
  return getArgentinaDateTimeParts(value).minutesOfDay;
}

/** Hora (0–23) del instante en Argentina. */
export function getArgentinaHour(value: Date | string | number): number {
  return Math.floor(getArgentinaMinutesOfDay(value) / 60);
}

function parseDateValue(dateValue: string) {
  const match = DATE_VALUE_PATTERN.exec(dateValue);

  if (!match) {
    throw new Error("Fecha inválida.");
  }

  return { day: Number(match[3]), month: Number(match[2]), year: Number(match[1]) };
}

function utcToDateValue(date: Date) {
  return date.toISOString().slice(0, 10);
}

/** Suma días a una fecha "YYYY-MM-DD" (aritmética de calendario, sin zona). */
export function addDaysToDateValue(dateValue: string, days: number): string {
  const { day, month, year } = parseDateValue(dateValue);
  return utcToDateValue(new Date(Date.UTC(year, month - 1, day + days)));
}

/** Lunes de la semana (lunes a domingo) de una fecha "YYYY-MM-DD". */
export function getWeekStartDateValue(dateValue: string): string {
  const { day, month, year } = parseDateValue(dateValue);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return addDaysToDateValue(dateValue, weekday === 0 ? -6 : 1 - weekday);
}

/** Primer día del mes de una fecha "YYYY-MM-DD". */
export function getMonthStartDateValue(dateValue: string): string {
  return `${dateValue.slice(0, 7)}-01`;
}

/** Primer día del mes siguiente de una fecha "YYYY-MM-DD". */
export function getNextMonthStartDateValue(dateValue: string): string {
  const { month, year } = parseDateValue(dateValue);
  return utcToDateValue(new Date(Date.UTC(year, month, 1)));
}

export type ArgentinaInstantRange = {
  /** Inicio (incluido), ISO en UTC. */
  from: string;
  /** Fin (excluido), ISO en UTC. */
  to: string;
};

/** Desde/hasta (ISO) del día "YYYY-MM-DD" de Argentina: [00:00, 00:00 del día siguiente). */
export function getArgentinaDayRange(dateValue: string): ArgentinaInstantRange {
  return {
    from: argentinaDateTimeToIso(dateValue, "00:00"),
    to: argentinaDateTimeToIso(addDaysToDateValue(dateValue, 1), "00:00"),
  };
}

/** Desde/hasta (ISO) de la semana lunes–domingo de Argentina que contiene la fecha. */
export function getArgentinaWeekRange(dateValue: string): ArgentinaInstantRange {
  const start = getWeekStartDateValue(dateValue);

  return {
    from: argentinaDateTimeToIso(start, "00:00"),
    to: argentinaDateTimeToIso(addDaysToDateValue(start, 7), "00:00"),
  };
}

/** Desde/hasta (ISO) del mes de Argentina que contiene la fecha. */
export function getArgentinaMonthRange(dateValue: string): ArgentinaInstantRange {
  return {
    from: argentinaDateTimeToIso(getMonthStartDateValue(dateValue), "00:00"),
    to: argentinaDateTimeToIso(getNextMonthStartDateValue(dateValue), "00:00"),
  };
}

/*
 * "Fechas de calendario" de la agenda: un Date a la medianoche LOCAL cuyo
 * año/mes/día son los de una fecha de Argentina. Sirven para la grilla
 * (getDate, getDay, toLocaleDateString sin zona, sumar días) sin importar la
 * zona del navegador; nunca se comparan como instantes con un turno: el
 * turno se ubica con `getArgentinaDateKey` y se compara con
 * `calendarDateToValue`.
 */

/** Fecha de calendario (medianoche local) de una fecha "YYYY-MM-DD". */
export function dateValueToCalendarDate(dateValue: string): Date {
  const { day, month, year } = parseDateValue(dateValue);
  return new Date(year, month - 1, day);
}

/** "YYYY-MM-DD" de una fecha de calendario (lee año/mes/día locales). */
export function calendarDateToValue(date: Date): string {
  const pad = (number: number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** "Hoy" de Argentina como fecha de calendario. */
export function getArgentinaTodayCalendarDate(now: Date = new Date()): Date {
  return dateValueToCalendarDate(toArgentinaDateValue(now));
}

/** Fecha de calendario del día de Argentina en que cae el instante. */
export function getArgentinaCalendarDate(value: Date | string | number): Date {
  return dateValueToCalendarDate(getArgentinaDateKey(value));
}

/** `toLocaleDateString("es-AR", …)` de un instante, siempre en hora de Argentina. */
export function formatArgentinaDate(
  value: Date | string | number,
  options: Intl.DateTimeFormatOptions = { day: "2-digit", month: "2-digit", year: "numeric" },
): string {
  return toDate(value).toLocaleDateString("es-AR", { ...options, timeZone: ARGENTINA_TIME_ZONE });
}
