/**
 * Reglas de POST /api/appointments/status (asistencia, cancelación y vuelta a
 * pendiente). Pura: la ruta carga el turno y la membresía con el service role
 * y decide acá, así las reglas se testean sin red.
 */

/** Estados que se pueden poner a mano. `awaiting_payment` lo maneja solo la seña. */
export const SETTABLE_APPOINTMENT_STATUSES = [
  "pending",
  "attended",
  "cancelled",
  "no_show",
  "rescheduled",
] as const;

export type SettableAppointmentStatus = (typeof SETTABLE_APPOINTMENT_STATUSES)[number];

export type CancelledBy = "patient" | "professional";

export type StatusChangeRequest = {
  appointmentId: string;
  cancelledBy: CancelledBy;
  status: SettableAppointmentStatus;
};

export type StatusDecision =
  | { ok: true }
  | { error: string; httpStatus: 400 | 403 | 404 | 409; ok: false };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Margen para la diferencia de reloj entre el celular y el servidor: la UI
 * habilita "Asistió" apenas empieza el turno (isFutureAppointment) y el
 * servidor no debería rechazarlo por unos segundos de diferencia.
 */
export const ATTENDANCE_CLOCK_SKEW_MS = 2 * 60 * 1000;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function isSettableAppointmentStatus(value: unknown): value is SettableAppointmentStatus {
  return (
    typeof value === "string" &&
    (SETTABLE_APPOINTMENT_STATUSES as readonly string[]).includes(value)
  );
}

/** Valida el body. Devuelve el pedido normalizado o el error (400). */
export function parseStatusChangeRequest(
  body: unknown,
): { ok: true; request: StatusChangeRequest } | { error: string; httpStatus: 400; ok: false } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "El pedido no tiene el formato esperado.", httpStatus: 400, ok: false };
  }

  const { appointmentId, cancelledBy, status } = body as Record<string, unknown>;

  if (appointmentId === undefined || appointmentId === null || appointmentId === "" || status === undefined || status === null || status === "") {
    return { error: "Faltan datos para actualizar el turno.", httpStatus: 400, ok: false };
  }

  if (!isUuid(appointmentId)) {
    return { error: "El identificador del turno no es válido.", httpStatus: 400, ok: false };
  }

  if (status === "awaiting_payment") {
    return {
      error: "El estado \"esperando la seña\" no se puede poner a mano.",
      httpStatus: 400,
      ok: false,
    };
  }

  if (!isSettableAppointmentStatus(status)) {
    return { error: "El estado del turno no es válido.", httpStatus: 400, ok: false };
  }

  if (cancelledBy !== undefined && cancelledBy !== null && cancelledBy !== "patient" && cancelledBy !== "professional") {
    return { error: "No reconocemos quién cancela el turno.", httpStatus: 400, ok: false };
  }

  return {
    ok: true,
    request: {
      appointmentId: appointmentId.toLowerCase(),
      cancelledBy: cancelledBy === "patient" ? "patient" : "professional",
      status,
    },
  };
}

export type StatusChangeContext = {
  actor: {
    /** Rol con status `accepted` en workspace_members del espacio del turno, o null. */
    membershipRole: string | null;
    userId: string;
  };
  appointment: {
    appointmentOrigin: string | null;
    ownerId: string;
    scheduledAt: string;
    status: string;
    workspaceId: string | null;
  } | null;
  now?: number;
  /** Tipo del espacio del turno (PERSONAL | CLINICA), o null si no se encontró. */
  workspaceType: string | null;
};

/** Staff = ADMIN, o RECEPCION en una clínica (igual que is_workspace_staff). */
export function isStatusWorkspaceStaff(membershipRole: string | null, workspaceType: string | null) {
  return (
    membershipRole === "ADMIN" ||
    (membershipRole === "RECEPCION" && workspaceType === "CLINICA")
  );
}

export function decideStatusChange(
  request: StatusChangeRequest,
  context: StatusChangeContext,
): StatusDecision {
  const { actor, appointment } = context;

  if (!appointment) {
    return { error: "No encontramos el turno.", httpStatus: 404, ok: false };
  }

  const isStaff = isStatusWorkspaceStaff(actor.membershipRole, context.workspaceType);
  const isOwner = appointment.ownerId === actor.userId;
  const isClinicAppointment = appointment.appointmentOrigin === "clinic";

  // El profesional de un turno de clínica solo puede tocarlo mientras siga en
  // el equipo (membresía aceptada); si lo dieron de baja, ya no.
  const ownerHasAccess = isOwner && (!isClinicAppointment || actor.membershipRole !== null);

  if (!isStaff && !ownerHasAccess) {
    if (isOwner) {
      return { error: "Ya no formás parte del equipo de esta clínica.", httpStatus: 403, ok: false };
    }

    // Alguien del mismo espacio sin permiso: 403. De otro espacio: 404, así no
    // confirmamos que el turno exista.
    return actor.membershipRole !== null
      ? { error: "No tenés permisos para actualizar este turno.", httpStatus: 403, ok: false }
      : { error: "No encontramos el turno.", httpStatus: 404, ok: false };
  }

  // En un turno de clínica, el profesional asignado solo registra asistencia;
  // cancelarlo o cambiarlo a otro estado le corresponde a la clínica (staff).
  if (
    isClinicAppointment &&
    !isStaff &&
    request.status !== "attended" &&
    request.status !== "no_show"
  ) {
    return {
      error: "Este turno lo gestiona la clínica: solo podés registrar la asistencia.",
      httpStatus: 403,
      ok: false,
    };
  }

  // Un turno esperando la seña solo se puede cancelar (o se libera solo al
  // vencer); la asistencia se registra cuando ya está confirmado.
  if (appointment.status === "awaiting_payment" && request.status !== "cancelled") {
    return { error: "Este turno todavía espera el pago de la seña.", httpStatus: 409, ok: false };
  }

  // Misma regla que la UI (isFutureAppointment): no se marca asistencia o
  // ausencia antes de que empiece el turno.
  if (request.status === "attended" || request.status === "no_show") {
    const startMs = new Date(appointment.scheduledAt).getTime();
    const now = context.now ?? Date.now();

    if (Number.isNaN(startMs) || startMs > now + ATTENDANCE_CLOCK_SKEW_MS) {
      return {
        error: "No se puede registrar asistencia o ausencia en un turno futuro.",
        httpStatus: 400,
        ok: false,
      };
    }
  }

  return { ok: true };
}
