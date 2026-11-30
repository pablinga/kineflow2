/**
 * Historia clínica inalterable (ley 26.529): una evolución o una evaluación
 * kinésica se puede corregir solo dentro de las 24 h desde que se creó.
 * La base lo hace cumplir con un trigger (`guard_clinical_record_change`,
 * migración 202612010080); esto es solo para la interfaz.
 */
import { formatArgentinaDate, formatArgentinaTime } from "./dates.ts";

export const CLINICAL_RECORD_EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;

export const CLINICAL_RECORD_LOCKED_TEXT = "Registro cerrado: pasadas 24 h no se modifica.";

function toMs(value: Date | string | number | null | undefined) {
  if (value === null || value === undefined || value === "") {
    return Number.NaN;
  }

  return (value instanceof Date ? value : new Date(value)).getTime();
}

/** Instante hasta el que se puede corregir el registro (null si no hay fecha válida). */
export function lockDeadline(createdAt: Date | string | number | null | undefined): Date | null {
  const created = toMs(createdAt);
  return Number.isFinite(created) ? new Date(created + CLINICAL_RECORD_EDIT_WINDOW_MS) : null;
}

/**
 * true si pasaron 24 h desde `createdAt`. Sin fecha válida se considera
 * cerrado (lo más seguro: la base decide igual).
 */
export function isClinicalRecordLocked(
  createdAt: Date | string | number | null | undefined,
  now: Date | string | number = new Date(),
): boolean {
  const deadline = lockDeadline(createdAt);
  const nowMs = toMs(now);

  if (!deadline || !Number.isFinite(nowMs)) {
    return true;
  }

  return nowMs >= deadline.getTime();
}

/** "Podés corregirla hasta el 01/12/2026 a las 14:30" (hora de Argentina). */
export function formatLockDeadline(createdAt: Date | string | number | null | undefined): string {
  const deadline = lockDeadline(createdAt);

  if (!deadline) {
    return "";
  }

  return `${formatArgentinaDate(deadline)} a las ${formatArgentinaTime(deadline)}`;
}
