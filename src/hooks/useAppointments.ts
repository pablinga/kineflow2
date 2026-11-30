"use client";

import { useCallback, useEffect, useState } from "react";
import { buildQueryCacheKey, readQueryCache, writeQueryCache } from "@/lib/query-cache";
import { seriesSessionNumbers } from "@/lib/appointment-series";
import type { DepositStatus } from "@/lib/deposits";
import { getSupabaseClient } from "@/lib/supabase";
import { formatDate } from "@/lib/format";
import { argentinaDateTimeToIso, getArgentinaDateTimeParts } from "@/lib/dates";
import { getFriendlyErrorMessage, mapSupabaseError } from "@/lib/error-messages";
import {
  appointmentSignatureBucketName,
  getAppointmentSignaturePath,
} from "@/lib/appointment-signatures";
import {
  type AppointmentStatusCode,
  appointmentStatusLabels,
} from "@/lib/appointment-ui";
import { useActiveClinic } from "@/hooks/useActiveClinic";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useRequireAuth } from "@/hooks/useRequireAuth";
import { getPatientChargeAmount } from "@/lib/coverage-billing";

export type Appointment = {
  id: string;
  ownerId: string;
  workspaceId: string | null;
  patientId: string;
  scheduledAt: string;
  durationMinutes: number;
  /** Si comparte el horario con otros turnos simultáneos (hasta el cupo). */
  allowsSimultaneous: boolean;
  /** Tipo de atención (catálogo de la clínica) y copia de su nombre al dar el turno. */
  attentionTypeId: string | null;
  attentionTypeName: string | null;
  date: string;
  time: string;
  patient: string;
  reason: string;
  conflictWarning: string | null;
  status: string;
  /** Estado tal como está en la base (para poder deshacer un cambio). */
  rawStatus: AppointmentStatusCode;
  modality: string;
  /** Turno a domicilio (modality = 'domicilio'). */
  isHomeVisit: boolean;
  duration: string;
  origin: AppointmentOrigin;
  clinicId: string | null;
  clinicProfessionalId: string | null;
  clinicName: string | null;
  originLabel: string;
  originColor: string;
  sessionNumber: number | null;
  treatmentId: string | null;
  insuranceProviderId: string | null;
  insuranceMemberNumber: string | null;
  artProviderId: string | null;
  paymentType: PaymentType;
  professionalName: string | null;
  amount: number;
  /** Coseguro de la obra social / ART copiado al dar el turno (o lo cobrado). */
  copayAmount: number | null;
  /** Lo que paga el paciente: la sesión (particular) o el coseguro (cobertura). */
  patientAmount: number;
  paymentStatus: PaymentStatus;
  paymentStatusLabel: string;
  paymentMethod: PaymentMethod | "";
  paymentMethodLabel: string;
  paidAt: string | null;
  paymentNotes: string;
  signaturePath: string | null;
  signedAt: string | null;
  /** Seña de la reserva online (null si el turno no tuvo seña). */
  depositAmount: number | null;
  depositStatus: DepositStatus | null;
};

export type AppointmentStatus =
  | "pending"
  | "attended"
  | "cancelled"
  | "no_show"
  | "rescheduled"
  | "awaiting_payment";

export type AppointmentOrigin = "independent" | "clinic";
export type AppointmentModality = "presencial" | "domicilio" | "virtual";
export type PaymentType = "PARTICULAR" | "OBRA_SOCIAL" | "ART";
export type PaymentStatus = "pending" | "paid" | "waived" | "not_applicable";
export type PaymentMethod =
  | "cash"
  | "transfer"
  | "mercado_pago"
  | "insurance"
  | "other";

export type NewAppointmentInput = {
  patientId: string;
  date: string;
  time: string;
  reason?: string;
  durationMinutes: number;
  modality: AppointmentModality;
  notes: string;
  sessionNumber?: number | null;
  treatmentId?: string;
  sessionAmount?: number | null;
  insuranceProviderId?: string | null;
  insuranceMemberNumber?: string | null;
  artProviderId?: string | null;
  paymentType?: PaymentType;
  /** Default false. */
  allowsSimultaneous?: boolean;
  attentionTypeId?: string | null;
  /** Snapshot del nombre: se conserva aunque el tipo se renombre o desactive. */
  attentionTypeName?: string | null;
  /**
   * Turnos en serie: fechas extra (YYYY-MM-DD) a la misma hora. Se guardan
   * todos en un solo insert (todo o nada) y solo el primero pide la
   * confirmación por WhatsApp. Los números de sesión se van sumando.
   */
  repeatDates?: string[];
};

export type NewClinicAppointmentInput = NewAppointmentInput & {
  clinicId: string;
  clinicProfessionalId: string;
  professionalId: string;
};

export type AppointmentPaymentInput = {
  amount: number;
  /**
   * "copay": turno de obra social / ART con coseguro; el monto se guarda como
   * coseguro cobrado y el valor de la sesión (lo que se factura) no cambia.
   */
  target?: "session" | "copay";
  paymentMethod: PaymentMethod | "";
  paymentNotes: string;
};

type AppointmentRow = {
  id: string;
  owner_id: string;
  workspace_id: string | null;
  patient_id: string;
  scheduled_at: string;
  duration_minutes: number;
  allows_simultaneous: boolean | null;
  attention_type_id: string | null;
  attention_type_name: string | null;
  modality: AppointmentModality;
  reason: string;
  status: AppointmentStatus | "confirmed" | "completed";
  appointment_origin: AppointmentOrigin | null;
  clinic_id: string | null;
  clinic_professional_id: string | null;
  session_amount: number | null;
  copay_amount?: number | string | null;
  payment_status: PaymentStatus | null;
  payment_method: PaymentMethod | null;
  paid_at: string | null;
  payment_notes: string | null;
  signature_path: string | null;
  signed_at: string | null;
  deposit_amount: number | string | null;
  deposit_status: DepositStatus | null;
  session_number: number | null;
  treatment_id: string | null;
  insurance_provider_id: string | null;
  insurance_member_number: string | null;
  art_provider_id: string | null;
  payment_type: PaymentType;
  patients: { full_name: string } | Array<{ full_name: string }> | null;
  clinics: { name: string; color: string } | Array<{ name: string; color: string }> | null;
  clinic_professionals:
    | {
        color: string;
        profiles: { full_name: string } | Array<{ full_name: string }> | null;
      }
    | Array<{
        color: string;
        profiles: { full_name: string } | Array<{ full_name: string }> | null;
      }>
    | null;
  workspaces:
    | { color: string }
    | Array<{ color: string }>
    | null;
};

type AvailabilityRow = {
  starts_at: string;
  ends_at: string;
  weekday: number;
  valid_from: string | null;
  valid_to: string | null;
  clinic_professionals:
    | {
        status: string;
        clinics: { name: string } | Array<{ name: string }> | null;
      }
    | Array<{
        status: string;
        clinics: { name: string } | Array<{ name: string }> | null;
      }>
    | null;
};

const modalityLabels: Record<AppointmentModality, string> = {
  presencial: "Presencial",
  domicilio: "Domicilio",
  virtual: "Virtual",
};

export const paymentStatusLabels: Record<PaymentStatus, string> = {
  pending: "Pendiente",
  paid: "Cobrado",
  waived: "Bonificado",
  not_applicable: "No corresponde",
};

export const paymentMethodLabels: Record<PaymentMethod, string> = {
  cash: "Efectivo",
  transfer: "Transferencia",
  mercado_pago: "Mercado Pago",
  insurance: "Obra social",
  other: "Otro",
};

function mapAppointment(row: AppointmentRow): Appointment {
  // Fecha y hora en Argentina, no en la zona del navegador: son los valores
  // que después se usan para reprogramar.
  const dateTime = getArgentinaDateTimeParts(row.scheduled_at);
  const patient = Array.isArray(row.patients) ? row.patients[0] : row.patients;
  const clinic = Array.isArray(row.clinics) ? row.clinics[0] : row.clinics;
  const clinicProfessional = Array.isArray(row.clinic_professionals)
    ? row.clinic_professionals[0]
    : row.clinic_professionals;
  const clinicProfessionalProfile = clinicProfessional
    ? Array.isArray(clinicProfessional.profiles)
      ? clinicProfessional.profiles[0]
      : clinicProfessional.profiles
    : null;
  const workspace = Array.isArray(row.workspaces)
    ? row.workspaces[0]
    : row.workspaces;
  const origin = row.appointment_origin ?? "independent";
  const copayAmount =
    row.copay_amount === null || row.copay_amount === undefined
      ? null
      : Number(row.copay_amount);

  return {
    id: row.id,
    ownerId: row.owner_id,
    workspaceId: row.workspace_id,
    patientId: row.patient_id,
    scheduledAt: row.scheduled_at,
    durationMinutes: row.duration_minutes,
    allowsSimultaneous: row.allows_simultaneous ?? false,
    attentionTypeId: row.attention_type_id ?? null,
    attentionTypeName: row.attention_type_name ?? null,
    date: formatDate(dateTime.date),
    time: dateTime.time,
    patient: patient?.full_name ?? "Paciente",
    reason: row.reason,
    conflictWarning: null,
    status: appointmentStatusLabels[row.status],
    rawStatus: row.status,
    modality: modalityLabels[row.modality],
    isHomeVisit: row.modality === "domicilio",
    duration: `${row.duration_minutes} min`,
    origin,
    clinicId: row.clinic_id,
    clinicProfessionalId: row.clinic_professional_id,
    clinicName: clinic?.name ?? null,
    originLabel: origin === "clinic" ? clinic?.name ?? "Consultorio" : "Propio",
    originColor:
      origin === "clinic"
        ? clinicProfessional?.color ?? clinic?.color ?? "#14b8a6"
        : workspace?.color ?? "#0b97dc",
    sessionNumber: row.session_number,
    treatmentId: row.treatment_id,
    insuranceProviderId: row.insurance_provider_id,
    insuranceMemberNumber: row.insurance_member_number,
    artProviderId: row.art_provider_id,
    paymentType: row.payment_type,
    professionalName: clinicProfessionalProfile?.full_name ?? null,
    amount: Number(row.session_amount ?? 0),
    copayAmount,
    patientAmount: getPatientChargeAmount({
      copayAmount,
      paymentType: row.payment_type,
      sessionAmount: Number(row.session_amount ?? 0),
    }),
    paymentStatus: row.payment_status ?? "pending",
    paymentStatusLabel: paymentStatusLabels[row.payment_status ?? "pending"],
    paymentMethod: row.payment_method ?? "",
    paymentMethodLabel: row.payment_method
      ? paymentMethodLabels[row.payment_method]
      : "Sin medio",
    paidAt: row.paid_at,
    paymentNotes: row.payment_notes ?? "",
    signaturePath: row.signature_path ?? null,
    signedAt: row.signed_at ?? null,
    depositAmount: row.deposit_amount === null || row.deposit_amount === undefined ? null : Number(row.deposit_amount),
    depositStatus: row.deposit_status ?? null,
  };
}

function getAppointmentEnd(appointment: Appointment) {
  return (
    new Date(appointment.scheduledAt).getTime() +
    appointment.durationMinutes * 60 * 1000
  );
}

function overlaps(
  leftStart: number,
  leftEnd: number,
  rightStart: number,
  rightEnd: number,
) {
  return leftStart < rightEnd && leftEnd > rightStart;
}

function formatTimeRange(start: Date, durationMinutes: number) {
  const end = new Date(start.getTime() + durationMinutes * 60 * 1000);
  const formatter = new Intl.DateTimeFormat("es-AR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "America/Argentina/Buenos_Aires",
  });

  return `${formatter.format(start)} a ${formatter.format(end)}`;
}

function parseTimeToMinutes(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function getClinicNameFromAvailability(row: AvailabilityRow) {
  const link = Array.isArray(row.clinic_professionals)
    ? row.clinic_professionals[0]
    : row.clinic_professionals;
  const clinic = Array.isArray(link?.clinics)
    ? link?.clinics[0]
    : link?.clinics;

  return clinic?.name ?? "el consultorio";
}

function getConflictMessage(conflict: Appointment) {
  const range = formatTimeRange(
    new Date(conflict.scheduledAt),
    conflict.durationMinutes,
  );

  if (conflict.origin === "clinic" && conflict.clinicName) {
    return `Hay otro turno de ${range} en ${conflict.clinicName}.`;
  }

  return `Hay otro turno asignado de ${range}.`;
}

export type AppointmentConflict =
  /** Superposición en el mismo workspace dentro del cupo (o sin superposición). */
  | { capacity: number; kind: "none"; simultaneousCount: number }
  /**
   * Superposición en el mismo workspace con un turno exclusivo:
   * "new_exclusive" = el turno evaluado no es simultáneo;
   * "existing_exclusive" = es simultáneo pero algún superpuesto no lo es.
   */
  | {
      appointment: Appointment;
      kind: "exclusive";
      reason: "new_exclusive" | "existing_exclusive";
    }
  /** Ya hay `count` turnos superpuestos en el mismo workspace y se alcanzó el cupo. */
  | { appointment: Appointment; capacity: number; count: number; kind: "capacity" }
  /** Se superpone con un turno de otro workspace: siempre se rechaza. */
  | { appointment: Appointment; kind: "other_workspace" };

/**
 * Misma regla que el trigger validate_appointment_schedule: solo cuentan los
 * turnos del mismo profesional (owner). En el mismo workspace un turno no
 * simultáneo ocupa el horario en exclusiva; los simultáneos conviven entre sí
 * hasta el cupo (max_simultaneous_appointments). En otro workspace, nunca.
 */
export function evaluateAppointmentConflict(
  appointments: Appointment[],
  params: {
    allowsSimultaneous: boolean;
    capacityByWorkspace: Map<string, number>;
    durationMinutes: number;
    ignoreAppointmentId?: string;
    ownerId: string;
    scheduledAt: string;
    workspaceId: string | null;
  },
): AppointmentConflict {
  const startTime = new Date(params.scheduledAt).getTime();
  const endTime = startTime + params.durationMinutes * 60 * 1000;
  const capacity = Math.max(
    1,
    (params.workspaceId && params.capacityByWorkspace.get(params.workspaceId)) || 1,
  );
  const overlapping = appointments
    .filter(
      (appointment) =>
        appointment.id !== params.ignoreAppointmentId &&
        appointment.status !== "Cancelado" &&
        appointment.ownerId === params.ownerId &&
        overlaps(
          startTime,
          endTime,
          new Date(appointment.scheduledAt).getTime(),
          getAppointmentEnd(appointment),
        ),
    )
    .sort(
      (left, right) =>
        new Date(left.scheduledAt).getTime() - new Date(right.scheduledAt).getTime(),
    );
  const sameWorkspace = overlapping.filter(
    (appointment) => appointment.workspaceId === params.workspaceId,
  );
  const otherWorkspace = overlapping.find(
    (appointment) => appointment.workspaceId !== params.workspaceId,
  );

  // Mismo orden que el trigger: exclusividad, cupo y después otro workspace.
  if (sameWorkspace.length > 0 && !params.allowsSimultaneous) {
    return { appointment: sameWorkspace[0], kind: "exclusive", reason: "new_exclusive" };
  }

  const exclusiveOverlap = sameWorkspace.find(
    (appointment) => !appointment.allowsSimultaneous,
  );

  if (exclusiveOverlap) {
    return {
      appointment: exclusiveOverlap,
      kind: "exclusive",
      reason: "existing_exclusive",
    };
  }

  if (sameWorkspace.length >= capacity) {
    return {
      appointment: sameWorkspace[0],
      capacity,
      count: sameWorkspace.length,
      kind: "capacity",
    };
  }

  if (otherWorkspace) {
    return { appointment: otherWorkspace, kind: "other_workspace" };
  }

  return { capacity, kind: "none", simultaneousCount: sameWorkspace.length };
}

function getConflictWarning(conflict: AppointmentConflict) {
  return conflict.kind === "none" ? null : getConflictMessage(conflict.appointment);
}

function markAppointmentConflicts(
  appointments: Appointment[],
  capacityByWorkspace: Map<string, number>,
) {
  return appointments.map((appointment) => ({
    ...appointment,
    conflictWarning: getConflictWarning(
      evaluateAppointmentConflict(appointments, {
        allowsSimultaneous: appointment.allowsSimultaneous,
        capacityByWorkspace,
        durationMinutes: appointment.durationMinutes,
        ignoreAppointmentId: appointment.id,
        ownerId: appointment.ownerId,
        scheduledAt: appointment.scheduledAt,
        workspaceId: appointment.workspaceId,
      }),
    ),
  }));
}

/** Cupo de turnos simultáneos por workspace; 1 si no hay dato. */
export function getWorkspaceCapacityMap(
  workspaces: Array<{ id: string; maxSimultaneousAppointments?: number | null }>,
) {
  return new Map(
    workspaces.map((workspace) => [
      workspace.id,
      workspace.maxSimultaneousAppointments ?? 1,
    ]),
  );
}

/** En una serie, la confirmación por WhatsApp sale solo para el primer turno. */
function requestFirstConfirmation(rows: unknown) {
  const first = ((rows ?? []) as Array<{ id: string; scheduled_at: string }>)
    .slice()
    .sort((left, right) => left.scheduled_at.localeCompare(right.scheduled_at))[0];

  if (first) {
    requestAppointmentConfirmation(first.id);
  }
}

/**
 * Pide la confirmación por WhatsApp del turno recién creado (solo se manda si
 * el paciente la aceptó y el turno es futuro: ver
 * /api/appointments/confirm-notification). No bloquea ni hace fallar el alta.
 */
function requestAppointmentConfirmation(appointmentId: string) {
  void (async () => {
    const { data } = await getSupabaseClient().auth.getSession();
    const accessToken = data.session?.access_token;

    if (!accessToken) {
      return;
    }

    await fetch("/api/appointments/confirm-notification", {
      body: JSON.stringify({ appointmentId }),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      keepalive: true,
      method: "POST",
    });
  })().catch((confirmationError) => {
    console.warn(
      "[appointments] confirmation request failed",
      confirmationError instanceof Error ? confirmationError.message : confirmationError,
    );
  });
}

export function useAppointments(
  patientId?: string,
  options: {
    unified?: boolean;
    /** Rango opcional de `scheduled_at` (ISO): desde (incluido) y hasta (excluido). */
    from?: string;
    to?: string;
  } = {},
) {
  const { accountType, user } = useRequireAuth();
  const {
    activeWorkspace,
    error: activeWorkspaceError,
    loaded: activeWorkspaceLoaded,
    workspaces,
  } = useActiveWorkspace();
  const { clinic: activeClinic } = useActiveClinic(
    accountType === "CONSULTORIO",
  );
  const unified = options.unified ?? false;
  const rangeFrom = options.from ?? null;
  const rangeTo = options.to ?? null;
  const workspaceIdsKey = workspaces.map((workspace) => workspace.id).join(",");
  const workspaceCapacityKey = workspaces
    .map((workspace) => `${workspace.id}:${workspace.maxSimultaneousAppointments ?? 1}`)
    .join(",");
  // Últimos turnos de esta misma consulta (ver src/lib/query-cache.ts): al
  // volver a la pantalla se muestran al instante y se actualizan por detrás.
  const cacheKey =
    user && activeWorkspaceLoaded && activeWorkspace?.id
      ? buildQueryCacheKey("appointments", [
          user.id,
          activeWorkspace.id,
          activeWorkspace.type,
          activeWorkspace.role,
          unified,
          workspaceCapacityKey,
          patientId ?? null,
          rangeFrom,
          rangeTo,
        ])
      : null;
  const [appointments, setAppointments] = useState<Appointment[]>(
    () => readQueryCache<Appointment[]>(cacheKey) ?? [],
  );
  const [loaded, setLoaded] = useState(() => readQueryCache(cacheKey) !== undefined);
  // Solo la primera carga bloquea la pantalla; las recargas después de marcar
  // asistencia o cobrar no desmontan la agenda (ni el aviso de "Deshacer").
  const [initialLoaded, setInitialLoaded] = useState(
    () => readQueryCache(cacheKey) !== undefined,
  );
  const [error, setError] = useState("");

  // Si la consulta cambia (otro rango, otro espacio) y ya había datos de esa
  // consulta, mostrarlos mientras se actualizan.
  useEffect(() => {
    const cached = readQueryCache<Appointment[]>(cacheKey);

    if (cached) {
      setAppointments(cached);
      setInitialLoaded(true);
    }
  }, [cacheKey]);

  const loadAppointments = useCallback(async (signal?: AbortSignal) => {
    if (!activeWorkspaceLoaded) {
      return;
    }

    setLoaded(false);
    setError("");

    try {
      const supabase = getSupabaseClient();

      if (!user) {
        throw new Error("No pudimos identificar al usuario.");
      }

      let query = supabase
        .from("appointments")
        .select(
          "id, owner_id, workspace_id, patient_id, scheduled_at, duration_minutes, allows_simultaneous, attention_type_id, attention_type_name, modality, reason, status, appointment_origin, clinic_id, clinic_professional_id, treatment_id, session_number, session_amount, copay_amount, insurance_provider_id, insurance_member_number, art_provider_id, payment_type, payment_status, payment_method, paid_at, payment_notes, signature_path, signed_at, deposit_amount, deposit_status, patients(full_name), clinics(name, color), clinic_professionals(color, profiles(full_name)), workspaces(color)",
        )
        .order("scheduled_at", { ascending: true });

      if (activeWorkspaceError) {
        setError(activeWorkspaceError);
        setAppointments([]);
        return;
      }

      if (!activeWorkspace?.id) {
        setError("No encontramos un espacio de trabajo activo.");
        setAppointments([]);
        return;
      }

      if (unified) {
        const unifiedWorkspaceIds = workspaceIdsKey
          ? workspaceIdsKey.split(",")
          : [];

        if (unifiedWorkspaceIds.length === 0) {
          setAppointments([]);
          return;
        }

        query = query
          .in("workspace_id", unifiedWorkspaceIds)
          .eq("owner_id", user.id);
      } else {
        query = query.eq("workspace_id", activeWorkspace.id);

        if (
          activeWorkspace.type === "PERSONAL" ||
          activeWorkspace.role === "KINESIOLOGO"
        ) {
          query = query.eq("owner_id", user.id);
        }
      }

      if (patientId) {
        query = query.eq("patient_id", patientId);
      }

      if (rangeFrom) {
        query = query.gte("scheduled_at", rangeFrom);
      }

      if (rangeTo) {
        query = query.lt("scheduled_at", rangeTo);
      }

      const abortableQuery = signal ? query.abortSignal(signal) : query;
      const { data, error: queryError } = await abortableQuery;

      if (signal?.aborted) {
        return;
      }

      if (queryError) {
        setError(mapSupabaseError(queryError));
        return;
      }

      const nextAppointments = markAppointmentConflicts(
        ((data ?? []) as unknown as AppointmentRow[]).map(mapAppointment),
        getWorkspaceCapacityMap(
          workspaceCapacityKey
            ? workspaceCapacityKey.split(",").map((entry) => {
                const [id, capacity] = entry.split(":");
                return { id, maxSimultaneousAppointments: Number(capacity) };
              })
            : [],
        ),
      );
      setAppointments(nextAppointments);
      writeQueryCache(cacheKey, nextAppointments);
    } catch (loadError) {
      if (signal?.aborted) {
        return;
      }

      setError(
        getFriendlyErrorMessage(loadError, "No pudimos cargar turnos."),
      );
    } finally {
      if (!signal?.aborted) {
        setLoaded(true);
        setInitialLoaded(true);
      }
    }
  }, [
    activeWorkspace?.id,
    activeWorkspace?.role,
    activeWorkspace?.type,
    activeWorkspaceError,
    activeWorkspaceLoaded,
    cacheKey,
    patientId,
    rangeFrom,
    rangeTo,
    unified,
    user,
    workspaceCapacityKey,
    workspaceIdsKey,
  ]);

  useEffect(() => {
    const controller = new AbortController();

    void loadAppointments(controller.signal);

    return () => {
      controller.abort();
    };
  }, [loadAppointments]);

  async function validateAppointmentSlot({
    allowsSimultaneous,
    durationMinutes,
    ignoreAppointmentId,
    ownerId,
    scheduledAt,
    workspaceId,
  }: {
    allowsSimultaneous: boolean;
    durationMinutes: number;
    ignoreAppointmentId?: string;
    ownerId: string;
    scheduledAt: string;
    workspaceId: string | null;
  }) {
    // Día y franja en hora de Argentina, como clinic_professional_availability.
    const startParts = getArgentinaDateTimeParts(scheduledAt);
    const conflictWarning = getConflictWarning(
      evaluateAppointmentConflict(appointments, {
        allowsSimultaneous,
        capacityByWorkspace: getWorkspaceCapacityMap(workspaces),
        durationMinutes,
        ignoreAppointmentId,
        ownerId,
        scheduledAt,
        workspaceId,
      }),
    );

    const weekday = startParts.weekday;
    const date = startParts.date;
    const startMinutes = startParts.minutesOfDay;
    const endMinutes = startMinutes + durationMinutes;
    const supabase = getSupabaseClient();
    const { data, error: availabilityError } = await supabase
      .from("clinic_professional_availability")
      .select(
        "weekday, starts_at, ends_at, valid_from, valid_to, clinic_professionals!inner(status, clinics(name))",
      )
      .eq("active", true)
      .eq("weekday", weekday);

    if (availabilityError) {
      return conflictWarning;
    }

    const reservedAvailability = ((data ?? []) as unknown as AvailabilityRow[])
      .find((availability) => {
        const link = Array.isArray(availability.clinic_professionals)
          ? availability.clinic_professionals[0]
          : availability.clinic_professionals;

        if (link?.status !== "active") {
          return false;
        }

        if (availability.valid_from && date < availability.valid_from) {
          return false;
        }

        if (availability.valid_to && date > availability.valid_to) {
          return false;
        }

        return overlaps(
          startMinutes,
          endMinutes,
          parseTimeToMinutes(availability.starts_at),
          parseTimeToMinutes(availability.ends_at),
        );
      });

    if (reservedAvailability) {
      throw new Error(
        `Este horario está reservado para ${getClinicNameFromAvailability(
          reservedAvailability,
        )}. En esta franja solo podés atender pacientes asignados por ese consultorio.`,
      );
    }

    return conflictWarning;
  }

  async function addAppointment(input: NewAppointmentInput) {
    const supabase = getSupabaseClient();
    const { data: sessionData, error: sessionError } =
      await supabase.auth.getUser();

    if (sessionError || !sessionData.user) {
      throw new Error("No pudimos identificar al usuario.");
    }

    if (!activeWorkspace?.id) {
      throw new Error("No encontramos un espacio de trabajo activo.");
    }

    const dates = [input.date, ...(input.repeatDates ?? [])];
    const sessionNumbers = seriesSessionNumbers(input.sessionNumber, dates.length);

    for (const date of dates) {
      await validateAppointmentSlot({
        allowsSimultaneous: input.allowsSimultaneous ?? false,
        durationMinutes: input.durationMinutes,
        ownerId: sessionData.user.id,
        scheduledAt: argentinaDateTimeToIso(date, input.time),
        workspaceId: activeWorkspace.id,
      });
    }

    const { data: inserted, error: insertError } = await supabase.from("appointments").insert(dates.map((date, index) => ({
      owner_id: sessionData.user.id,
      workspace_id: activeWorkspace.id,
      patient_id: input.patientId,
      scheduled_at: argentinaDateTimeToIso(date, input.time),
      duration_minutes: input.durationMinutes,
      modality: input.modality,
      reason: input.reason?.trim() || "Sesion",
      notes: input.notes || null,
      appointment_origin: "independent",
      allows_simultaneous: input.allowsSimultaneous ?? false,
      attention_type_id: input.attentionTypeId || null,
      attention_type_name: input.attentionTypeId ? input.attentionTypeName ?? null : null,
      treatment_id: input.treatmentId || null,
      session_number: sessionNumbers[index],
      session_amount: input.sessionAmount ?? 0,
      insurance_provider_id: input.insuranceProviderId ?? null,
      insurance_member_number: input.insuranceMemberNumber ?? null,
      art_provider_id: input.artProviderId ?? null,
      payment_type: input.paymentType ?? "PARTICULAR",
      status: "pending",
    }))).select("id, scheduled_at");

    if (insertError) {
      throw new Error(mapSupabaseError(insertError));
    }

    requestFirstConfirmation(inserted);
    await loadAppointments();
  }

  async function addClinicAppointment(input: NewClinicAppointmentInput) {
    const dates = [input.date, ...(input.repeatDates ?? [])];
    const supabase = getSupabaseClient();
    const { data: inserted, error: insertError } = await supabase.from("appointments").insert(dates.map((date) => ({
      owner_id: input.professionalId,
      workspace_id: activeWorkspace?.id ?? null,
      patient_id: input.patientId,
      scheduled_at: argentinaDateTimeToIso(date, input.time),
      duration_minutes: input.durationMinutes,
      modality: input.modality,
      reason: input.reason?.trim() || "Sesion",
      notes: input.notes || null,
      appointment_origin: "clinic",
      allows_simultaneous: input.allowsSimultaneous ?? false,
      attention_type_id: input.attentionTypeId || null,
      attention_type_name: input.attentionTypeId ? input.attentionTypeName ?? null : null,
      clinic_id: input.clinicId,
      clinic_professional_id: input.clinicProfessionalId,
      session_amount: input.sessionAmount ?? 0,
      insurance_provider_id: input.insuranceProviderId ?? null,
      insurance_member_number: input.insuranceMemberNumber ?? null,
      art_provider_id: input.artProviderId ?? null,
      payment_type: input.paymentType ?? "PARTICULAR",
      status: "pending",
    }))).select("id, scheduled_at");

    if (insertError) {
      throw new Error(mapSupabaseError(insertError));
    }

    requestFirstConfirmation(inserted);
    await loadAppointments();
  }

  async function updateAppointmentStatus(
    id: string,
    status: AppointmentStatus | "confirmed",
    options: { cancelledBy?: "patient" | "professional" } = {},
  ): Promise<{
    deposit?: { result: "refunded" | "refund_failed" | "retained" } | null;
    treatmentCompleted?: { totalSessions: number } | null;
  }> {
    const supabase = getSupabaseClient();
    const { data: sessionData, error: sessionError } =
      await supabase.auth.getSession();
    const accessToken = sessionData.session?.access_token;

    if (sessionError || !accessToken) {
      throw new Error("No pudimos identificar al usuario.");
    }

    const response = await fetch("/api/appointments/status", {
      body: JSON.stringify({ appointmentId: id, cancelledBy: options.cancelledBy, status }),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    });
    const result = await response.json();

    if (!response.ok) {
      throw new Error(
        getFriendlyErrorMessage(result.error, "No pudimos actualizar el turno."),
      );
    }

    await loadAppointments();
    return result;
  }

  /**
   * `allowsSimultaneous` y `attentionChanges` son opcionales: si no se pasan,
   * el turno conserva sus valores actuales (así lo usa la ficha del paciente).
   * `attentionChanges` cambia el tipo de atención y con él la duración (y el
   * monto, si se indica).
   */
  async function rescheduleAppointment(
    id: string,
    date: string,
    time: string,
    allowsSimultaneous?: boolean,
    attentionChanges?: {
      attentionTypeId: string | null;
      attentionTypeName: string | null;
      durationMinutes: number;
      sessionAmount?: number;
    },
  ) {
    const supabase = getSupabaseClient();
    const scheduledAt = argentinaDateTimeToIso(date, time);
    const currentAppointment = appointments.find(
      (appointment) => appointment.id === id,
    );
    const nextAllowsSimultaneous =
      allowsSimultaneous ?? currentAppointment?.allowsSimultaneous ?? false;

    if (currentAppointment?.origin === "independent") {
      await validateAppointmentSlot({
        allowsSimultaneous: nextAllowsSimultaneous,
        durationMinutes:
          attentionChanges?.durationMinutes ?? currentAppointment.durationMinutes,
        ignoreAppointmentId: id,
        ownerId: currentAppointment.ownerId,
        scheduledAt,
        workspaceId: currentAppointment.workspaceId,
      });
    }

    let query = supabase
      .from("appointments")
      .update({
        ...(allowsSimultaneous === undefined
          ? {}
          : { allows_simultaneous: allowsSimultaneous }),
        ...(attentionChanges
          ? {
              attention_type_id: attentionChanges.attentionTypeId,
              attention_type_name: attentionChanges.attentionTypeId
                ? attentionChanges.attentionTypeName
                : null,
              duration_minutes: attentionChanges.durationMinutes,
              ...(attentionChanges.sessionAmount === undefined
                ? {}
                : { session_amount: attentionChanges.sessionAmount }),
            }
          : {}),
        scheduled_at: scheduledAt,
        status: "rescheduled",
      })
      .eq("id", id);

    if (currentAppointment?.workspaceId) {
      query = query.eq("workspace_id", currentAppointment.workspaceId);
    } else if (accountType === "CONSULTORIO") {
      query = query.eq("clinic_id", activeClinic?.id ?? "");
    } else {
      const { data: sessionData, error: sessionError } =
        await supabase.auth.getUser();

      if (sessionError || !sessionData.user) {
        throw new Error("No pudimos identificar al usuario.");
      }

      query = query.eq("owner_id", sessionData.user.id);
    }

    const { error: updateError } = await query;

    if (updateError) {
      throw new Error(mapSupabaseError(updateError));
    }

    await loadAppointments();
  }

  async function updateAppointmentPayment(
    id: string,
    input: AppointmentPaymentInput,
  ) {
    const supabase = getSupabaseClient();
    let query = supabase
      .from("appointments")
      .update({
        ...(input.target === "copay"
          ? { copay_amount: input.amount || 0 }
          : { session_amount: input.amount || 0 }),
        payment_status: "paid",
        payment_method: input.paymentMethod || null,
        paid_at: new Date().toISOString(),
        payment_notes: input.paymentNotes || null,
      })
      .eq("id", id);

    const currentAppointment = appointments.find(
      (appointment) => appointment.id === id,
    );

    if (currentAppointment?.workspaceId) {
      query = query.eq("workspace_id", currentAppointment.workspaceId);
    } else if (accountType === "CONSULTORIO") {
      query = query.eq("clinic_id", activeClinic?.id ?? "");
    } else {
      const { data: sessionData, error: sessionError } =
        await supabase.auth.getUser();

      if (sessionError || !sessionData.user) {
        throw new Error("No pudimos identificar al usuario.");
      }

      query = query.eq("owner_id", sessionData.user.id);
    }

    const { error: updateError } = await query;

    if (updateError) {
      throw new Error(mapSupabaseError(updateError));
    }

    await loadAppointments();
  }

  // Deshace un cobro registrado: el turno vuelve a quedar pendiente de pago.
  async function markAppointmentUnpaid(id: string) {
    const currentAppointment = appointments.find(
      (appointment) => appointment.id === id,
    );

    if (!currentAppointment?.workspaceId) {
      throw new Error("No encontramos el turno.");
    }

    const { error: updateError } = await getSupabaseClient()
      .from("appointments")
      .update({
        paid_at: null,
        payment_method: null,
        payment_status: "pending",
      })
      .eq("id", id)
      .eq("workspace_id", currentAppointment.workspaceId);

    if (updateError) {
      throw new Error(mapSupabaseError(updateError));
    }

    await loadAppointments();
  }

  async function saveAppointmentSignature(
    appointment: Appointment,
    signatureBlob: Blob,
  ) {
    const supabase = getSupabaseClient();
    const { data: sessionData, error: sessionError } =
      await supabase.auth.getUser();

    if (sessionError || !sessionData.user) {
      throw new Error("No pudimos identificar al usuario.");
    }

    const storagePath = getAppointmentSignaturePath({
      appointmentId: appointment.id,
      clinicId: appointment.clinicId,
      ownerId: sessionData.user.id,
      patientId: appointment.patientId,
    });

    const { error: uploadError } = await supabase.storage
      .from(appointmentSignatureBucketName)
      .upload(storagePath, signatureBlob, {
        contentType: "image/png",
        upsert: true,
      });

    if (uploadError) {
      throw new Error(mapSupabaseError(uploadError));
    }

    const signedAt = new Date().toISOString();

    const { error: updateError } = await supabase
      .from("appointments")
      .update({ signature_path: storagePath, signed_at: signedAt })
      .eq("id", appointment.id);

    if (updateError) {
      throw new Error(mapSupabaseError(updateError));
    }

    await loadAppointments();
  }

  return {
    addAppointment,
    addClinicAppointment,
    appointments,
    error,
    initialLoaded,
    loaded,
    rescheduleAppointment,
    refreshAppointments: loadAppointments,
    saveAppointmentSignature,
    updateAppointmentStatus,
    markAppointmentUnpaid,
    updateAppointmentPayment,
  };
}
