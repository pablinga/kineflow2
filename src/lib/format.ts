import { formatArgentinaDate, formatArgentinaTime } from "./dates.ts";

/**
 * "dd/mm/aaaa".
 * - "YYYY-MM-DD": esa fecha tal cual.
 * - ISO con hora (ej. `scheduled_at`): el día en hora de Argentina, sin
 *   importar la zona del navegador.
 * - Date: se toma como fecha de calendario (año/mes/día locales), como las de
 *   la grilla de la agenda. Para un instante pasar el ISO, no un Date.
 */
export function formatDate(value: string | Date) {
  if (typeof value === "string" && value.includes("T")) {
    return formatArgentinaDate(value);
  }

  const date = value instanceof Date ? value : new Date(`${value}T00:00:00`);

  return date.toLocaleDateString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

/** "dd/mm/aaaa HH:MM" de un instante, en hora de Argentina. */
export function formatDateTime(value: string) {
  return `${formatArgentinaDate(value)} ${formatArgentinaTime(value)}`;
}

export function formatCurrency(value: number) {
  return `$ ${new Intl.NumberFormat("es-AR", {
    maximumFractionDigits: 0,
  }).format(value || 0)}`;
}

export const formatMonto = formatCurrency;

export function formatSessionAmount(value: number) {
  return value > 0 ? formatCurrency(value) : "Sin monto";
}
