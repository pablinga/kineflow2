// Feriados nacionales de Argentina.
//
// La fuente es la tabla public.holidays (202612010112, lectura pública); la
// carga con caché está en src/lib/holidays-server.ts. Esta lista es el
// respaldo si la tabla no responde y la semilla de la migración: si se
// cambia un feriado, actualizar las dos.
//
// 2027: feriados calculables; revisar traslados y puentes cuando salga el
// decreto del calendario oficial.

export type HolidayKind = "inamovible" | "trasladable" | "puente" | "otro";

export type Holiday = {
  date: string;
  kind: HolidayKind;
  name: string;
};

export const FALLBACK_ARGENTINA_HOLIDAYS: readonly Holiday[] = [
  { date: "2026-01-01", kind: "inamovible", name: "Año Nuevo" },
  { date: "2026-02-16", kind: "inamovible", name: "Carnaval" },
  { date: "2026-02-17", kind: "inamovible", name: "Carnaval" },
  { date: "2026-03-23", kind: "puente", name: "Día no laborable con fines turísticos" },
  { date: "2026-03-24", kind: "inamovible", name: "Día Nacional de la Memoria por la Verdad y la Justicia" },
  { date: "2026-04-02", kind: "inamovible", name: "Día del Veterano y de los Caídos en la Guerra de Malvinas" },
  { date: "2026-04-03", kind: "inamovible", name: "Viernes Santo" },
  { date: "2026-05-01", kind: "inamovible", name: "Día del Trabajador" },
  { date: "2026-05-25", kind: "inamovible", name: "Día de la Revolución de Mayo" },
  { date: "2026-06-15", kind: "trasladable", name: "Paso a la Inmortalidad del Gral. Martín Miguel de Güemes" },
  { date: "2026-06-20", kind: "inamovible", name: "Paso a la Inmortalidad del Gral. Manuel Belgrano" },
  { date: "2026-07-09", kind: "inamovible", name: "Día de la Independencia" },
  { date: "2026-07-10", kind: "puente", name: "Día no laborable con fines turísticos" },
  { date: "2026-08-17", kind: "trasladable", name: "Paso a la Inmortalidad del Gral. José de San Martín" },
  { date: "2026-10-12", kind: "trasladable", name: "Día del Respeto a la Diversidad Cultural" },
  { date: "2026-11-23", kind: "trasladable", name: "Día de la Soberanía Nacional" },
  { date: "2026-12-07", kind: "puente", name: "Día no laborable con fines turísticos" },
  { date: "2026-12-08", kind: "inamovible", name: "Inmaculada Concepción de María" },
  { date: "2026-12-25", kind: "inamovible", name: "Navidad" },
  { date: "2027-01-01", kind: "inamovible", name: "Año Nuevo" },
  { date: "2027-02-08", kind: "inamovible", name: "Carnaval" },
  { date: "2027-02-09", kind: "inamovible", name: "Carnaval" },
  { date: "2027-03-24", kind: "inamovible", name: "Día Nacional de la Memoria por la Verdad y la Justicia" },
  { date: "2027-03-26", kind: "inamovible", name: "Viernes Santo" },
  { date: "2027-04-02", kind: "inamovible", name: "Día del Veterano y de los Caídos en la Guerra de Malvinas" },
  { date: "2027-05-01", kind: "inamovible", name: "Día del Trabajador" },
  { date: "2027-05-25", kind: "inamovible", name: "Día de la Revolución de Mayo" },
  { date: "2027-06-20", kind: "inamovible", name: "Paso a la Inmortalidad del Gral. Manuel Belgrano" },
  { date: "2027-06-21", kind: "trasladable", name: "Paso a la Inmortalidad del Gral. Martín Miguel de Güemes" },
  { date: "2027-07-09", kind: "inamovible", name: "Día de la Independencia" },
  { date: "2027-08-16", kind: "trasladable", name: "Paso a la Inmortalidad del Gral. José de San Martín" },
  { date: "2027-10-11", kind: "trasladable", name: "Día del Respeto a la Diversidad Cultural" },
  { date: "2027-11-20", kind: "trasladable", name: "Día de la Soberanía Nacional" },
  { date: "2027-12-08", kind: "inamovible", name: "Inmaculada Concepción de María" },
  { date: "2027-12-25", kind: "inamovible", name: "Navidad" },
];

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Fechas (YYYY-MM-DD) de una lista de feriados, como conjunto. */
export function toHolidayDateSet(holidays: readonly Pick<Holiday, "date">[]) {
  return new Set(holidays.map((holiday) => holiday.date));
}

/** Feriados de la lista dentro del rango [from, to] (YYYY-MM-DD), ordenados. */
export function getHolidaysInRange(
  holidays: Iterable<string>,
  from: string,
  to: string,
) {
  return Array.from(new Set(holidays))
    .filter((date) => date >= from && date <= to)
    .sort();
}

/**
 * Filas leídas de la tabla → fechas válidas. Devuelve null si no hay ninguna
 * fila usable (tabla vacía o respuesta rara), así el llamador usa el respaldo.
 */
export function parseHolidayRows(rows: unknown): string[] | null {
  if (!Array.isArray(rows)) {
    return null;
  }

  const dates = rows
    .map((row) =>
      row && typeof row === "object" ? (row as { date?: unknown }).date : null,
    )
    .filter(
      (date): date is string => typeof date === "string" && DATE_PATTERN.test(date),
    );

  return dates.length > 0 ? Array.from(new Set(dates)).sort() : null;
}

/** Lista de respaldo como fechas. */
export function getFallbackHolidayDates() {
  return FALLBACK_ARGENTINA_HOLIDAYS.map((holiday) => holiday.date);
}
