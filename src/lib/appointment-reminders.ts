// Recordatorios de turnos de 24 h (cron /api/cron/appointment-reminders).
//
// Antes de enviar, el cron inserta una fila reminder "pending" en
// appointment_notifications. Un índice único parcial (202612010111) permite
// una sola fila reminder pending/sent por turno: si otra corrida ya la
// insertó, Postgres responde 23505 y este proceso no envía.

export type ReminderClaimOutcome = "claimed" | "taken" | "error";

export function interpretReminderClaim(
  error: { code?: string | null } | null | undefined,
): ReminderClaimOutcome {
  if (!error) {
    return "claimed";
  }

  return error.code === "23505" ? "taken" : "error";
}
