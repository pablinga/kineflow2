import type { SupabaseClient } from "@supabase/supabase-js";
import { loadArgentinaHolidayDates } from "@/lib/holidays-server";
import { DEFAULT_SESSION_DURATION_MINUTES } from "@/lib/session-defaults";
import { normalizeTravelMinutes, overlapsHomeVisitTravel } from "@/lib/home-visits";
import {
  type ProfileLocality,
  type PublicProfileView,
  normalizeProfileFields,
} from "@/lib/public-profile";

export type WorkspaceType = "PERSONAL" | "CLINICA";

export type PublicBookingWorkspace = {
  address: string | null;
  default_session_duration_minutes: number | null;
  default_session_price: number | null;
  email: string | null;
  id: string;
  max_simultaneous_appointments: number | null;
  name: string;
  owner_id: string | null;
  phone: string | null;
  source_clinic_id: string | null;
  type: WorkspaceType;
};

export type PublicInsuranceProvider = {
  id: string;
  name: string;
};

export type PublicArtProvider = {
  id: string;
  name: string;
};

export type PublicBookingProfessional = {
  id: string;
  name: string;
};

export type BookingContext = {
  clinicId: string | null;
  clinicProfessionalId: string | null;
  origin: "independent" | "clinic";
  ownerId: string;
  professional: PublicBookingProfessional;
  workspace: PublicBookingWorkspace;
};

type ProfileRow = {
  full_name: string | null;
};

type ClinicProfessionalRow = {
  id: string;
  professional_email: string;
  professional_id: string | null;
  profiles: ProfileRow | ProfileRow[] | null;
};

type AvailabilityRow = {
  active: boolean;
  ends_at: string;
  starts_at: string;
  valid_from: string | null;
  valid_to: string | null;
  weekday: number;
};

type AppointmentSlotRow = {
  allows_simultaneous: boolean | null;
  duration_minutes: number;
  modality: string | null;
  scheduled_at: string;
  workspace_id: string | null;
};

type WorkspaceBlockedDateRow = {
  blocked_date: string;
};

export type FreeSlot = {
  date: string;
  end: string;
  endTime: string;
  start: string;
  startTime: string;
};

export const PUBLIC_BOOKING_UNAVAILABLE_MESSAGE =
  "Este profesional no está aceptando reservas en este momento.";

export const ANY_PROFESSIONAL_ID = "any";

const DEFAULT_DURATION_MINUTES = DEFAULT_SESSION_DURATION_MINUTES;
const VALID_DURATIONS = new Set([30, 45, 60, 90]);
const TIME_ZONE_OFFSET = "-03:00";
// awaiting_payment: reserva con seña sin pagar, ocupa el horario hasta que vence.
const ACTIVE_APPOINTMENT_STATUSES = ["pending", "confirmed", "rescheduled", "awaiting_payment"];

// Feriados: tabla public.holidays con caché de un día (src/lib/holidays-server.ts)
// y respaldo en el código (src/lib/holidays.ts). getFreeSlots los recibe como
// parámetro; si no vienen, los carga.

function normalizeTime(value: string) {
  return value.slice(0, 5);
}

function parseTimeToMinutes(value: string) {
  const [hours = "0", minutes = "0"] = normalizeTime(value).split(":");

  return Number(hours) * 60 + Number(minutes);
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function formatDateValue(date: Date) {
  return date.toISOString().slice(0, 10);
}

function formatTimeValue(date: Date) {
  return date.toLocaleTimeString("es-AR", {
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
    timeZone: "America/Argentina/Buenos_Aires",
  });
}

function getWeekday(dateValue: string) {
  return new Date(`${dateValue}T00:00:00${TIME_ZONE_OFFSET}`).getUTCDay();
}

function buildLocalIso(dateValue: string, minutes: number) {
  const hours = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mins = String(minutes % 60).padStart(2, "0");

  return new Date(`${dateValue}T${hours}:${mins}:00${TIME_ZONE_OFFSET}`).toISOString();
}

function overlaps(
  leftStart: number,
  leftEnd: number,
  rightStart: number,
  rightEnd: number,
) {
  return leftStart < rightEnd && leftEnd > rightStart;
}

function getProfileName(profile: ProfileRow | ProfileRow[] | null) {
  const row = Array.isArray(profile) ? profile[0] : profile;
  return row?.full_name?.trim() || null;
}

function formatArgentinaDateValue(date: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
  }).formatToParts(date);
  const values = new Map(parts.map((part) => [part.type, part.value]));

  return `${values.get("year")}-${values.get("month")}-${values.get("day")}`;
}

export { normalizeDocumentNumber } from "@/lib/document-number";

export function normalizeDuration(
  value: unknown,
  workspaceDefault?: number | null,
) {
  const duration = Number(value);

  if (VALID_DURATIONS.has(duration)) {
    return duration;
  }

  if (
    typeof workspaceDefault === "number" &&
    Number.isInteger(workspaceDefault) &&
    workspaceDefault > 0 &&
    duration === workspaceDefault
  ) {
    return duration;
  }

  return DEFAULT_DURATION_MINUTES;
}

export async function getWorkspace(
  admin: SupabaseClient,
  workspaceId: string,
) {
  const { data, error } = await admin
    .from("workspaces")
    .select(
      "id, name, address, phone, email, owner_id, source_clinic_id, type, default_session_price, default_session_duration_minutes, max_simultaneous_appointments",
    )
    .eq("id", workspaceId)
    .maybeSingle();

  if (error) {
    throw new Error("No pudimos cargar el espacio de trabajo.");
  }

  return data as PublicBookingWorkspace | null;
}

export async function getActiveInsuranceProviders(
  admin: SupabaseClient,
  workspaceId: string,
): Promise<PublicInsuranceProvider[]> {
  const { data, error } = await admin
    .from("insurance_providers")
    .select("id, name")
    .eq("workspace_id", workspaceId)
    .eq("active", true)
    .order("name", { ascending: true });

  if (error) {
    throw new Error("No pudimos cargar las obras sociales.");
  }

  return (data ?? []) as PublicInsuranceProvider[];
}

export async function getActiveArtProviders(
  admin: SupabaseClient,
  workspaceId: string,
): Promise<PublicArtProvider[]> {
  const { data, error } = await admin
    .from("art_providers")
    .select("id, name")
    .eq("workspace_id", workspaceId)
    .eq("active", true)
    .order("name", { ascending: true });

  if (error) {
    throw new Error("No pudimos cargar las ART.");
  }

  return (data ?? []) as PublicArtProvider[];
}

export async function getPublicProfessionals(
  admin: SupabaseClient,
  workspace: PublicBookingWorkspace,
): Promise<PublicBookingProfessional[]> {
  if (workspace.type === "PERSONAL") {
    if (!workspace.owner_id) {
      return [];
    }

    const { data: profile } = await admin
      .from("profiles")
      .select("full_name")
      .eq("id", workspace.owner_id)
      .maybeSingle();

    return [
      {
        id: workspace.owner_id,
        name: ((profile as ProfileRow | null)?.full_name ?? workspace.name).trim(),
      },
    ];
  }

  if (!workspace.source_clinic_id) {
    return [];
  }

  const { data, error } = await admin
    .from("clinic_professionals")
    .select("id, professional_id, professional_email, profiles(full_name)")
    .eq("clinic_id", workspace.source_clinic_id)
    .eq("status", "active")
    .not("professional_id", "is", null)
    .order("professional_email", { ascending: true });

  if (error) {
    throw new Error("No pudimos cargar los profesionales.");
  }

  return ((data ?? []) as ClinicProfessionalRow[]).map((professional) => ({
    id: professional.id,
    name:
      getProfileName(professional.profiles) ??
      professional.professional_email.split("@")[0] ??
      "Profesional",
  }));
}

/**
 * Los turnos reservados online son simultáneos si el workspace es una clínica
 * o tiene cupo > 1 (el paciente no elige).
 */
export function getPublicBookingAllowsSimultaneous(workspace: PublicBookingWorkspace) {
  return (
    workspace.type === "CLINICA" || (workspace.max_simultaneous_appointments ?? 1) > 1
  );
}

export async function resolveBookingContext(
  admin: SupabaseClient,
  workspaceId: string,
  professionalId: string,
): Promise<BookingContext | null> {
  const workspace = await getWorkspace(admin, workspaceId);

  if (!workspace) {
    return null;
  }

  if (workspace.type === "PERSONAL") {
    if (!workspace.owner_id || professionalId !== workspace.owner_id) {
      return null;
    }

    const professionals = await getPublicProfessionals(admin, workspace);
    const professional = professionals[0];

    if (!professional) {
      return null;
    }

    return {
      clinicId: null,
      clinicProfessionalId: null,
      origin: "independent",
      ownerId: workspace.owner_id,
      professional,
      workspace,
    };
  }

  if (!workspace.source_clinic_id) {
    return null;
  }

  const { data, error } = await admin
    .from("clinic_professionals")
    .select("id, professional_id, professional_email, profiles(full_name)")
    .eq("id", professionalId)
    .eq("clinic_id", workspace.source_clinic_id)
    .eq("status", "active")
    .not("professional_id", "is", null)
    .maybeSingle();

  if (error || !data) {
    return null;
  }

  const professional = data as ClinicProfessionalRow;

  if (!professional.professional_id) {
    return null;
  }

  return {
    clinicId: workspace.source_clinic_id,
    clinicProfessionalId: professional.id,
    origin: "clinic",
    ownerId: professional.professional_id,
    professional: {
      id: professional.id,
      name:
        getProfileName(professional.profiles) ??
        professional.professional_email.split("@")[0] ??
        "Profesional",
    },
    workspace,
  };
}

/**
 * Contextos de reserva de todos los profesionales activos del workspace con
 * una sola consulta (resolveBookingContext vuelve a leer el workspace y el
 * profesional por cada uno). Mismo criterio que resolveBookingContext.
 */
export async function getWorkspaceBookingContexts(
  admin: SupabaseClient,
  workspace: PublicBookingWorkspace,
): Promise<BookingContext[]> {
  if (workspace.type === "PERSONAL") {
    if (!workspace.owner_id) {
      return [];
    }

    const [professional] = await getPublicProfessionals(admin, workspace);

    return professional
      ? [
          {
            clinicId: null,
            clinicProfessionalId: null,
            origin: "independent",
            ownerId: workspace.owner_id,
            professional,
            workspace,
          },
        ]
      : [];
  }

  if (!workspace.source_clinic_id) {
    return [];
  }

  const { data, error } = await admin
    .from("clinic_professionals")
    .select("id, professional_id, professional_email, profiles(full_name)")
    .eq("clinic_id", workspace.source_clinic_id)
    .eq("status", "active")
    .not("professional_id", "is", null)
    .order("professional_email", { ascending: true });

  if (error) {
    throw new Error("No pudimos cargar los profesionales.");
  }

  const clinicId = workspace.source_clinic_id;

  return ((data ?? []) as ClinicProfessionalRow[]).flatMap((professional) =>
    professional.professional_id
      ? [
          {
            clinicId,
            clinicProfessionalId: professional.id,
            origin: "clinic" as const,
            ownerId: professional.professional_id,
            professional: {
              id: professional.id,
              name:
                getProfileName(professional.profiles) ??
                professional.professional_email.split("@")[0] ??
                "Profesional",
            },
            workspace,
          },
        ]
      : [],
  );
}

export async function findAnyAvailableBookingContext(params: {
  admin: SupabaseClient;
  durationMinutes: number;
  scheduledAt: string;
  workspace: PublicBookingWorkspace;
}): Promise<BookingContext | null> {
  const professionals = await getPublicProfessionals(params.admin, params.workspace);

  for (const professional of professionals) {
    const context = await resolveBookingContext(
      params.admin,
      params.workspace.id,
      professional.id,
    );

    if (!context) {
      continue;
    }

    const available = await isSlotAvailable({
      admin: params.admin,
      context,
      durationMinutes: params.durationMinutes,
      scheduledAt: params.scheduledAt,
    });

    if (available) {
      return context;
    }
  }

  return null;
}

async function getAvailabilityRows(admin: SupabaseClient, context: BookingContext) {
  if (context.origin === "independent") {
    const { data, error } = await admin
      .from("independent_availability")
      .select("weekday, starts_at, ends_at, active, valid_from, valid_to")
      .eq("owner_id", context.ownerId)
      .eq("active", true);

    if (error) {
      throw new Error("No pudimos cargar la disponibilidad.");
    }

    return (data ?? []) as AvailabilityRow[];
  }

  const { data, error } = await admin
    .from("clinic_professional_availability")
    .select("weekday, starts_at, ends_at, active, valid_from, valid_to")
    .eq("clinic_professional_id", context.clinicProfessionalId)
    .eq("active", true);

  if (error) {
    throw new Error("No pudimos cargar la disponibilidad.");
  }

  return (data ?? []) as AvailabilityRow[];
}

async function getBookedAppointments(
  admin: SupabaseClient,
  context: BookingContext,
  from: string,
  to: string,
) {
  const fromIso = new Date(`${from}T00:00:00${TIME_ZONE_OFFSET}`).toISOString();
  const toExclusiveIso = new Date(`${to}T00:00:00${TIME_ZONE_OFFSET}`);
  toExclusiveIso.setUTCDate(toExclusiveIso.getUTCDate() + 1);

  const query = admin
    .from("appointments")
    .select("scheduled_at, duration_minutes, allows_simultaneous, workspace_id, modality")
    .eq("owner_id", context.ownerId)
    .in("status", ACTIVE_APPOINTMENT_STATUSES)
    .gte("scheduled_at", fromIso)
    .lt("scheduled_at", toExclusiveIso.toISOString());

  const { data, error } = await query;

  if (error) {
    throw new Error("No pudimos revisar los turnos ocupados.");
  }

  return (data ?? []) as AppointmentSlotRow[];
}

export async function isWorkspaceReadOnlyForBooking(
  admin: SupabaseClient,
  context: BookingContext,
) {
  const accountId = context.workspace.owner_id ?? context.ownerId;

  if (!accountId) {
    return true;
  }

  const { data, error } = await admin.rpc("get_account_access_level", {
    target_account_id: accountId,
  });

  if (error) {
    throw new Error("No pudimos revisar la disponibilidad de reservas.");
  }

  return data === "READ_ONLY";
}

async function getWorkspaceBlockedDates(
  admin: SupabaseClient,
  workspaceId: string,
  from: string,
  to: string,
) {
  const { data, error } = await admin
    .from("workspace_blocked_dates")
    .select("blocked_date")
    .eq("workspace_id", workspaceId)
    .gte("blocked_date", from)
    .lte("blocked_date", to);

  if (error) {
    throw new Error("No pudimos revisar los dias bloqueados.");
  }

  return new Set(
    ((data ?? []) as WorkspaceBlockedDateRow[]).map((row) => row.blocked_date),
  );
}

/**
 * Margen de traslado entre domicilios del espacio. Si la consulta falla (por
 * ejemplo, la columna todavía no existe en el ambiente) no hay margen: los
 * horarios libres siguen como antes.
 */
export async function getHomeVisitTravelMinutes(admin: SupabaseClient, workspaceId: string) {
  const { data, error } = await admin
    .from("workspaces")
    .select("home_visit_travel_minutes")
    .eq("id", workspaceId)
    .maybeSingle();

  if (error) {
    return 0;
  }

  return normalizeTravelMinutes(
    (data as { home_visit_travel_minutes: number | null } | null)?.home_visit_travel_minutes,
  );
}

/**
 * "public": reserva online (no se reserva para hoy ni en feriados).
 * "staff": turnos que da la clínica desde el dashboard: incluye hoy (solo
 * horarios que todavía no pasaron) y feriados (la clínica decide si atiende).
 */
export type FreeSlotsMode = "public" | "staff";

export async function getFreeSlots(params: {
  admin: SupabaseClient;
  /**
   * Si el turno nuevo admite compartir horario con otros simultáneos. Sin
   * valor se usa la regla de la reserva online
   * (getPublicBookingAllowsSimultaneous).
   */
  allowsSimultaneous?: boolean;
  context: BookingContext;
  durationMinutes: number;
  from: string;
  /**
   * Feriados nacionales (YYYY-MM-DD). Conviene cargarlos una vez por pedido
   * con loadArgentinaHolidayDates y pasarlos; sin valor se cargan acá.
   */
  holidays?: Iterable<string>;
  mode?: FreeSlotsMode;
  to: string;
  /**
   * Minutos de traslado que un turno a domicilio ocupa antes y después. Sin
   * valor se lee de workspaces.home_visit_travel_minutes.
   */
  travelMinutes?: number;
}) {
  const [availability, bookedAppointments, blockedDates, holidayDates, travelMinutes] = await Promise.all([
    getAvailabilityRows(params.admin, params.context),
    getBookedAppointments(
      params.admin,
      params.context,
      params.from,
      params.to,
    ),
    getWorkspaceBlockedDates(
      params.admin,
      params.context.workspace.id,
      params.from,
      params.to,
    ),
    params.holidays ?? loadArgentinaHolidayDates(),
    params.travelMinutes ??
      getHomeVisitTravelMinutes(params.admin, params.context.workspace.id),
  ]);
  const travelVisits = travelMinutes
    ? bookedAppointments.map((appointment) => ({
        durationMinutes: appointment.duration_minutes,
        isHomeVisit: appointment.modality === "domicilio",
        scheduledAt: appointment.scheduled_at,
      }))
    : [];
  const holidays = new Set(holidayDates);
  const fromDate = new Date(`${params.from}T00:00:00.000Z`);
  const toDate = new Date(`${params.to}T00:00:00.000Z`);
  const todayDate = formatArgentinaDateValue(new Date());
  const slots: FreeSlot[] = [];
  const seenSlotKeys = new Set<string>();
  const workspaceCapacity = Math.max(
    1,
    params.context.workspace.max_simultaneous_appointments ?? 1,
  );
  const mode = params.mode ?? "public";
  const nowTime = Date.now();
  const newAllowsSimultaneous =
    params.allowsSimultaneous ??
    getPublicBookingAllowsSimultaneous(params.context.workspace);

  for (
    let currentDate = fromDate;
    currentDate.getTime() <= toDate.getTime();
    currentDate = addDays(currentDate, 1)
  ) {
    const date = formatDateValue(currentDate);
    if (
      (mode === "public"
        ? date <= todayDate || holidays.has(date)
        : date < todayDate) ||
      blockedDates.has(date)
    ) {
      continue;
    }

    const weekday = getWeekday(date);
    const dayAvailability = availability.filter((item) => {
      if (item.weekday !== weekday) {
        return false;
      }

      if (item.valid_from && date < item.valid_from) {
        return false;
      }

      if (item.valid_to && date > item.valid_to) {
        return false;
      }

      return true;
    });

    for (const block of dayAvailability) {
      const blockStart = parseTimeToMinutes(block.starts_at);
      const blockEnd = parseTimeToMinutes(block.ends_at);

      for (
        let startMinutes = blockStart;
        startMinutes + params.durationMinutes <= blockEnd;
        startMinutes += params.durationMinutes
      ) {
        const slotKey = `${date}-${startMinutes}`;

        if (seenSlotKeys.has(slotKey)) {
          continue;
        }

        const start = buildLocalIso(date, startMinutes);
        const end = buildLocalIso(date, startMinutes + params.durationMinutes);
        const startTime = new Date(start).getTime();
        const endTime = new Date(end).getTime();

        // En modo staff entra hoy: se ocultan los horarios que ya pasaron.
        if (startTime <= nowTime) {
          continue;
        }
        const overlapping = bookedAppointments.filter((appointment) =>
          overlaps(
            startTime,
            endTime,
            new Date(appointment.scheduled_at).getTime(),
            new Date(appointment.scheduled_at).getTime() +
              appointment.duration_minutes * 60 * 1000,
          ),
        );
        const overlappingCount = overlapping.length;
        // Libre si no hay superposición, o si el turno nuevo es simultáneo,
        // hay cupo > 1, todos los superpuestos son simultáneos y del mismo
        // workspace (otro workspace siempre bloquea, igual que el trigger) y
        // queda lugar en el cupo.
        const isAvailable =
          overlappingCount === 0 ||
          (newAllowsSimultaneous &&
            workspaceCapacity > 1 &&
            overlappingCount < workspaceCapacity &&
            overlapping.every(
              (appointment) =>
                appointment.allows_simultaneous === true &&
                appointment.workspace_id === params.context.workspace.id,
            ));

        // Domicilios: además del turno, ocupan el margen de traslado antes y
        // después (solo para sugerir horarios; la base no lo exige).
        const blockedByTravel =
          travelMinutes > 0 &&
          overlapsHomeVisitTravel({
            appointments: travelVisits,
            slotEnd: endTime,
            slotStart: startTime,
            travelMinutes,
          });

        if (isAvailable && !blockedByTravel) {
          seenSlotKeys.add(slotKey);
          slots.push({
            date,
            end,
            endTime: formatTimeValue(new Date(end)),
            start,
            startTime: formatTimeValue(new Date(start)),
          });
        }
      }
    }
  }

  return slots;
}

export async function isSlotAvailable(params: {
  admin: SupabaseClient;
  context: BookingContext;
  durationMinutes: number;
  scheduledAt: string;
}) {
  const scheduledAt = new Date(params.scheduledAt);

  if (Number.isNaN(scheduledAt.getTime()) || scheduledAt.getTime() <= Date.now()) {
    return false;
  }

  // Día en Argentina: el ISO viene en UTC y un turno de las 21:00 o más
  // tarde cae en el día siguiente si se toma `slice(0, 10)`.
  const date = formatArgentinaDateValue(scheduledAt);
  const slots = await getFreeSlots({
    admin: params.admin,
    context: params.context,
    durationMinutes: params.durationMinutes,
    from: date,
    to: date,
  });

  return slots.some((slot) => slot.start === scheduledAt.toISOString());
}

type PublicProfileRow = {
  bio: string | null;
  home_visits: boolean;
  insurance_notes: string | null;
  license_number: string | null;
  locality_id: string | null;
  public_address: string | null;
  treatments: string[] | null;
};

type LocalityRow = {
  display_name: string;
  name: string;
  province_name: string;
};

/** Localidad del maestro (datos abiertos: se lee con la clave anónima). */
export async function getProfileLocality(
  anon: SupabaseClient,
  localityId: string,
): Promise<ProfileLocality | null> {
  if (!localityId) {
    return null;
  }

  const { data } = await anon
    .from("ar_localities")
    .select("name, display_name, province_name")
    .eq("id", localityId)
    .maybeSingle();
  const row = data as LocalityRow | null;

  return row
    ? { displayName: row.display_name, name: row.name, province: row.province_name }
    : null;
}

/**
 * Perfil público del espacio (cabecera de /reservar/[workspaceId]). El perfil
 * se lee con la clave anónima: la base solo le deja ver las columnas del
 * perfil (ni el consentimiento del buscador ni nada de pacientes). Nombre y
 * obras sociales salen de lo que la reserva online ya muestra.
 */
export async function getPublicProfileView(
  admin: SupabaseClient,
  anon: SupabaseClient,
  workspace: PublicBookingWorkspace,
): Promise<PublicProfileView> {
  const [{ data: profileRow, error: profileError }, professionals, insuranceProviders] =
    await Promise.all([
      anon
        .from("workspace_public_profiles")
        .select(
          "treatments, insurance_notes, home_visits, bio, public_address, locality_id, license_number",
        )
        .eq("workspace_id", workspace.id)
        .maybeSingle(),
      workspace.type === "PERSONAL"
        ? getPublicProfessionals(admin, workspace)
        : Promise.resolve([]),
      getActiveInsuranceProviders(admin, workspace.id),
    ]);

  if (profileError) {
    throw new Error("No pudimos cargar el perfil.");
  }

  const row = profileRow as PublicProfileRow | null;
  const fields = normalizeProfileFields({
    bio: row?.bio,
    homeVisits: row?.home_visits,
    insuranceNotes: row?.insurance_notes,
    licenseNumber: row?.license_number,
    localityId: row?.locality_id,
    publicAddress: row?.public_address,
    treatments: row?.treatments,
  });

  return {
    ...fields,
    insuranceProviders: insuranceProviders.map((provider) => provider.name),
    locality: await getProfileLocality(anon, fields.localityId),
    name:
      workspace.type === "PERSONAL"
        ? professionals[0]?.name || workspace.name
        : workspace.name,
    type: workspace.type,
    workspaceId: workspace.id,
  };
}
