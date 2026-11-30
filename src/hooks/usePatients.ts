"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { buildQueryCacheKey, readQueryCache, writeQueryCache } from "@/lib/query-cache";
import { getSupabaseClient } from "@/lib/supabase";
import { formatDate, formatDateTime } from "@/lib/format";
import { getFriendlyErrorMessage, mapSupabaseError } from "@/lib/error-messages";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useRequireAuth } from "@/hooks/useRequireAuth";
import { isStaffMembership } from "@/lib/workspace-permissions";
import { normalizeDocumentNumber } from "@/lib/document-number";
import { hasPhoneNumberChanged } from "@/lib/phone";
import { buildWhatsAppConsentPatch, type WhatsAppConsentChoice } from "@/lib/whatsapp-consent";
import { normalizePatientAddress, type PatientAddress } from "@/lib/home-visits";
import type { SelectedLocality } from "@/hooks/useWorkspacePublicProfile";

export type PatientStatus = "Activo" | "Inactivo";

/** Dirección para atender a domicilio (todo opcional; calle vacía = sin dirección). */
export type PatientAddressInput = Omit<PatientAddress, "locality"> & {
  locality: SelectedLocality | null;
};

export const EMPTY_PATIENT_ADDRESS: PatientAddressInput = {
  locality: null,
  notes: "",
  street: "",
  unit: "",
};

type LocalityEmbed = {
  display_name: string;
  label: string;
  name: string;
  province_name: string;
};

/** Columnas de dirección + localidad embebida (para selects de patients). */
export const PATIENT_ADDRESS_COLUMNS =
  "address_street, address_unit, address_notes, address_locality_id, ar_localities(name, display_name, province_name, label)";

export type PatientAddressRow = {
  address_street: string | null;
  address_unit: string | null;
  address_notes: string | null;
  address_locality_id: string | null;
  ar_localities: LocalityEmbed | LocalityEmbed[] | null;
};

export function patientAddressFromRow(row: Partial<PatientAddressRow>): PatientAddressInput {
  const embed = Array.isArray(row.ar_localities) ? row.ar_localities[0] : row.ar_localities;

  return {
    locality:
      row.address_locality_id && embed
        ? {
            displayName: embed.display_name,
            id: row.address_locality_id,
            label: embed.label,
            name: embed.name,
            province: embed.province_name,
          }
        : null,
    notes: row.address_notes ?? "",
    street: row.address_street ?? "",
    unit: row.address_unit ?? "",
  };
}

function patientAddressToDb(address: PatientAddressInput) {
  const normalized = normalizePatientAddress(address);

  return {
    address_locality_id: normalized.locality ? address.locality?.id ?? null : null,
    address_notes: normalized.notes || null,
    address_street: normalized.street || null,
    address_unit: normalized.unit || null,
  };
}

export type PatientSex = "female" | "male";

export const PATIENT_SEX_OPTIONS: Array<{ label: string; value: PatientSex }> = [
  { label: "Femenino", value: "female" },
  { label: "Masculino", value: "male" },
];

export function getPatientSexLabel(sex: string | null | undefined) {
  return PATIENT_SEX_OPTIONS.find((option) => option.value === sex)?.label ?? "";
}

function normalizePatientSex(value: string | null | undefined): PatientSex | "" {
  return value === "female" || value === "male" ? value : "";
}

export type Patient = {
  id: string;
  assignedProfessionalId: string | null;
  clinicId: string | null;
  name: string;
  document: string;
  phone: string;
  email: string;
  condition: string;
  /** YYYY-MM-DD o "" (la edad se calcula con `getPatientAge`). */
  birthDate: string;
  occupation: string;
  sex: PatientSex | "";
  address: PatientAddressInput;
  insuranceMemberNumber: string;
  insuranceProviderId: string | null;
  insuranceProviderName: string;
  status: PatientStatus;
  /** Aceptó recibir WhatsApp (en la reserva online o cargado por el profesional). */
  whatsappConsent: boolean;
  /** Aceptó los recordatorios por WhatsApp y tiene número válido. */
  whatsappRemindersActive: boolean;
  progress: string;
  lastSession: string;
  nextAppointment: string;
  lastPaymentStatus: string;
};

export type NewPatientInput = {
  assignedProfessionalId?: string;
  name: string;
  document: string;
  phone: string;
  email: string;
  condition: string;
  /** YYYY-MM-DD; sin definir = no se toca al editar. */
  birthDate?: string;
  occupation?: string;
  /** "female" | "male" | ""; sin definir = no se toca al editar. */
  sex?: string;
  /** Sin definir = no se toca al editar (importación, alta rápida). */
  address?: PatientAddressInput;
  insuranceMemberNumber?: string;
  insuranceProviderId?: string;
  status?: PatientStatus;
  /** "true" | "false"; sin definir = no se toca (importación, alta rápida). */
  whatsappConsent?: WhatsAppConsentChoice;
};

/** Resultado por fila de importPatients (mismo orden que la entrada). */
export type PatientImportResult =
  | { ok: true }
  | { error: string; ok: false };

type PatientRow = Partial<PatientAddressRow> & {
  id: string;
  assigned_professional_id: string | null;
  full_name: string;
  document_number: string;
  phone: string | null;
  email: string | null;
  initial_condition: string;
  birth_date: string | null;
  occupation: string | null;
  sex: string | null;
  insurance_member_number: string | null;
  insurance_provider_id: string | null;
  insurance_providers: { name: string } | Array<{ name: string }> | null;
  status: "active" | "inactive";
  clinic_id: string | null;
  phone_e164: string | null;
  whatsapp_consent: boolean | null;
};

type ClinicIdRow = {
  id: string;
};

type PatientsCacheEntry = {
  activePatientCount: number;
  patients: Patient[];
  totalCount: number;
};

export type UsePatientsOptions = {
  page?: number;
  pageSize?: number;
  search?: string;
  /**
   * Última sesión, próximo turno y último cobro de cada paciente (dos
   * consultas más). Solo la lista de Pacientes los muestra; los selectores y
   * los conteos pasan false.
   */
  withStats?: boolean;
};

type ClinicProfessionalAccessRow = {
  can_view_assigned_patients: boolean;
};

type PatientAppointmentRow = {
  patient_id: string;
  scheduled_at: string;
  payment_status: "pending" | "paid" | "waived" | "not_applicable" | null;
  status:
    | "pending"
    | "attended"
    | "cancelled"
    | "no_show"
    | "rescheduled"
    | "awaiting_payment"
    | "confirmed"
    | "completed";
};

type PatientEvolutionRow = {
  patient_id: string;
  session_date: string;
};

function mapPatient(
  row: PatientRow,
  appointments: PatientAppointmentRow[],
  evolutions: PatientEvolutionRow[],
): Patient {
  const now = Date.now();
  const patientAppointments = appointments
    .filter((appointment) => appointment.patient_id === row.id)
    .sort(
      (left, right) =>
        new Date(left.scheduled_at).getTime() -
        new Date(right.scheduled_at).getTime(),
    );
  const lastAttendedAppointment = [...patientAppointments]
    .reverse()
    .find(
      (appointment) =>
        ["attended", "completed"].includes(appointment.status) &&
        new Date(appointment.scheduled_at).getTime() <= now,
    );
  const nextAppointment = patientAppointments.find(
    (appointment) =>
      ["pending", "confirmed", "rescheduled"].includes(appointment.status) &&
      new Date(appointment.scheduled_at).getTime() >= now,
  );
  const lastAppointment = [...patientAppointments]
    .reverse()
    .find((appointment) => new Date(appointment.scheduled_at).getTime() <= now);
  const lastEvolution = evolutions
    .filter((evolution) => evolution.patient_id === row.id)
    .sort(
      (left, right) =>
        new Date(right.session_date).getTime() -
        new Date(left.session_date).getTime(),
    )[0];
  const lastSession = lastAttendedAppointment
    ? formatDateTime(lastAttendedAppointment.scheduled_at)
    : lastEvolution
      ? formatDate(lastEvolution.session_date)
      : "Sin sesiónes";

  return {
    assignedProfessionalId: row.assigned_professional_id,
    id: row.id,
    clinicId: row.clinic_id,
    name: row.full_name,
    document: row.document_number,
    phone: row.phone ?? "",
    email: row.email ?? "",
    condition: row.initial_condition,
    birthDate: row.birth_date ?? "",
    occupation: row.occupation ?? "",
    sex: normalizePatientSex(row.sex),
    address: patientAddressFromRow(row),
    insuranceMemberNumber: row.insurance_member_number ?? "",
    insuranceProviderId: row.insurance_provider_id,
    insuranceProviderName:
      (Array.isArray(row.insurance_providers)
        ? row.insurance_providers[0]?.name
        : row.insurance_providers?.name) ?? "",
    status: row.status === "active" ? "Activo" : "Inactivo",
    whatsappConsent: Boolean(row.whatsapp_consent),
    whatsappRemindersActive: Boolean(row.whatsapp_consent && row.phone_e164),
    progress: lastEvolution
      ? formatDate(lastEvolution.session_date)
      : "Sin evolución registrada",
    lastSession,
    nextAppointment: nextAppointment
      ? formatDateTime(nextAppointment.scheduled_at)
      : "Sin turno",
    lastPaymentStatus: lastAppointment?.payment_status
      ? patientPaymentStatusLabels[lastAppointment.payment_status]
      : "Sin turno",
  };
}

function normalizePatientInput(input: NewPatientInput) {
  return {
    assignedProfessionalId: input.assignedProfessionalId?.trim() ?? "",
    birthDate: input.birthDate === undefined ? undefined : input.birthDate.trim(),
    condition: input.condition.trim(),
    document: normalizeDocumentNumber(input.document),
    occupation: input.occupation === undefined ? undefined : input.occupation.trim().slice(0, 120),
    sex: input.sex === undefined ? undefined : normalizePatientSex(input.sex),
    address: input.address,
    email: input.email.trim(),
    insuranceMemberNumber: input.insuranceMemberNumber?.trim() ?? "",
    insuranceProviderId: input.insuranceProviderId?.trim() ?? "",
    name: input.name.trim(),
    phone: input.phone.trim(),
    status: input.status ?? "Activo",
    whatsappConsent: input.whatsappConsent,
  };
}

function assertPatientInput(input: ReturnType<typeof normalizePatientInput>) {
  if (!input.document) {
    throw new Error("Ingresá un DNI válido (solo números)");
  }

  if (!input.phone && !input.email) {
    throw new Error("Ingresá al menos un medio de contacto (teléfono o email)");
  }
}

function mapPatientStatusToDb(status: PatientStatus) {
  return status === "Inactivo" ? "inactive" : "active";
}

const patientPaymentStatusLabels: Record<
  NonNullable<PatientAppointmentRow["payment_status"]>,
  string
> = {
  not_applicable: "No corresponde",
  paid: "Cobrado",
  pending: "Pendiente",
  waived: "Bonificado",
};

export function usePatients(options: UsePatientsOptions = {}) {
  const { accountType, user } = useRequireAuth();
  const {
    activeWorkspace,
    error: activeWorkspaceError,
    loaded: activeWorkspaceLoaded,
  } = useActiveWorkspace();
  const page = Math.max(options.page ?? 1, 1);
  const pageSize = options.pageSize ?? null;
  const search = options.search?.trim() ?? "";
  const withStats = options.withStats ?? true;
  // Últimos pacientes de esta misma consulta (ver src/lib/query-cache.ts): al
  // volver a la pantalla se muestran al instante y se actualizan por detrás.
  const cacheKey =
    user && activeWorkspaceLoaded && activeWorkspace?.id
      ? buildQueryCacheKey("patients", [
          user.id,
          activeWorkspace.id,
          activeWorkspace.type,
          activeWorkspace.role,
          activeWorkspace.sourceClinicId ?? null,
          page,
          pageSize,
          search,
          withStats,
        ])
      : null;
  const [initialCache] = useState(() => readQueryCache<PatientsCacheEntry>(cacheKey));
  const [patients, setPatients] = useState<Patient[]>(initialCache?.patients ?? []);
  const [activePatientCount, setActivePatientCount] = useState(
    initialCache?.activePatientCount ?? 0,
  );
  const [totalCount, setTotalCount] = useState(initialCache?.totalCount ?? 0);
  const [loaded, setLoaded] = useState(Boolean(initialCache));
  // Solo la primera carga bloquea la página; las siguientes (búsqueda,
  // filtros) actualizan la lista sin desmontar los inputs.
  const [initialLoaded, setInitialLoaded] = useState(Boolean(initialCache));
  const [error, setError] = useState("");

  // Otra página o búsqueda que ya se había cargado: mostrarla mientras se actualiza.
  useEffect(() => {
    const cached = readQueryCache<PatientsCacheEntry>(cacheKey);

    if (cached) {
      setPatients(cached.patients);
      setActivePatientCount(cached.activePatientCount);
      setTotalCount(cached.totalCount);
      setInitialLoaded(true);
    }
  }, [cacheKey]);


  const loadPatients = useCallback(async (signal?: AbortSignal) => {
    if (!activeWorkspaceLoaded) {
      return;
    }

    function applyPatients(entry: PatientsCacheEntry) {
      setPatients(entry.patients);
      setActivePatientCount(entry.activePatientCount);
      setTotalCount(entry.totalCount);
      writeQueryCache(cacheKey, entry);
    }

    setLoaded(false);
    setError("");

    try {
      const supabase = getSupabaseClient();

      if (!user) {
        throw new Error("No pudimos identificar al usuario.");
      }

      if (activeWorkspaceError) {
        setError(activeWorkspaceError);
        setPatients([]);
        return;
      }

      if (!activeWorkspace?.id) {
        setError("No encontramos un espacio de trabajo activo.");
        setPatients([]);
        return;
      }

      let patientQuery = supabase
        .from("patients")
        .select(
          `id, assigned_professional_id, clinic_id, full_name, document_number, phone, email, initial_condition, birth_date, occupation, sex, ${PATIENT_ADDRESS_COLUMNS}, insurance_provider_id, insurance_member_number, insurance_providers(name), status, phone_e164, whatsapp_consent`,
          { count: "exact" },
        )
        .order("status", { ascending: true })
        .order("full_name", { ascending: true });
      let activeCountQuery = supabase
        .from("patients")
        .select("id", { count: "exact", head: true })
        .eq("status", "active");

      patientQuery = patientQuery.eq("workspace_id", activeWorkspace.id);
      activeCountQuery = activeCountQuery.eq("workspace_id", activeWorkspace.id);

      if (activeWorkspace.type === "PERSONAL") {
        patientQuery = patientQuery
          .eq("owner_id", user.id)
          .is("clinic_id", null);
        activeCountQuery = activeCountQuery
          .eq("owner_id", user.id)
          .is("clinic_id", null);
      } else if (isStaffMembership(activeWorkspace.role, activeWorkspace.type)) {
        // Admin o recepción: todos los pacientes de la clínica.
        patientQuery = patientQuery.eq(
          "clinic_id",
          activeWorkspace.sourceClinicId ?? "",
        );
        activeCountQuery = activeCountQuery.eq(
          "clinic_id",
          activeWorkspace.sourceClinicId ?? "",
        );
      } else {
        if (!activeWorkspace.sourceClinicId) {
          setPatients([]);
          setActivePatientCount(0);
          setTotalCount(0);
          return;
        }

        const baseClinicProfessionalQuery = supabase
          .from("clinic_professionals")
          .select("can_view_assigned_patients")
          .eq("clinic_id", activeWorkspace.sourceClinicId)
          .eq("professional_id", user.id)
          .eq("status", "active");
        const clinicProfessionalQuery = signal
          ? baseClinicProfessionalQuery.abortSignal(signal)
          : baseClinicProfessionalQuery;
        const { data: clinicProfessional, error: clinicProfessionalError } =
          await clinicProfessionalQuery.maybeSingle();

        if (signal?.aborted) {
          return;
        }

        if (clinicProfessionalError) {
          setError(mapSupabaseError(clinicProfessionalError));
          setPatients([]);
          return;
        }

        if (
          !(
            clinicProfessional as ClinicProfessionalAccessRow | null
          )?.can_view_assigned_patients
        ) {
          setPatients([]);
          setActivePatientCount(0);
          setTotalCount(0);
          return;
        }

        patientQuery = patientQuery
          .eq("clinic_id", activeWorkspace.sourceClinicId)
          .eq("assigned_professional_id", user.id);
        activeCountQuery = activeCountQuery
          .eq("clinic_id", activeWorkspace.sourceClinicId)
          .eq("assigned_professional_id", user.id);
      }

      const normalizedSearch = search.toLowerCase().replace(/[,%]/g, " ").trim();

      if (normalizedSearch) {
        // El DNI se guarda solo con dígitos: "32.456" también encuentra 32456789.
        const documentSearch = normalizeDocumentNumber(normalizedSearch) || normalizedSearch;
        const searchFilters = [
          `full_name.ilike.%${normalizedSearch}%`,
          `document_number.ilike.%${documentSearch}%`,
          `initial_condition.ilike.%${normalizedSearch}%`,
          `email.ilike.%${normalizedSearch}%`,
          `phone.ilike.%${normalizedSearch}%`,
        ];

        if ("activo".includes(normalizedSearch)) {
          searchFilters.push("status.eq.active");
        }

        if ("inactivo".includes(normalizedSearch)) {
          searchFilters.push("status.eq.inactive");
        }

        patientQuery = patientQuery.or(searchFilters.join(","));
      }

      if (pageSize) {
        const from = (page - 1) * pageSize;
        patientQuery = patientQuery.range(from, from + pageSize - 1);
      }

      const abortablePatientQuery = signal
        ? patientQuery.abortSignal(signal)
        : patientQuery;
      const abortableActiveCountQuery = signal
        ? activeCountQuery.abortSignal(signal)
        : activeCountQuery;
      const [
        { data, error: queryError, count },
        { count: activeCount, error: activeCountError },
      ] = await Promise.all([abortablePatientQuery, abortableActiveCountQuery]);


      if (signal?.aborted) {
        return;
      }

      if (queryError || activeCountError) {
        setError(mapSupabaseError(queryError ?? activeCountError));
        return;
      }

      const patientRows = (data ?? []) as PatientRow[];
      const patientIds = patientRows.map((patient) => patient.id);

      if (patientIds.length === 0 || !withStats) {
        applyPatients({
          activePatientCount: activeCount ?? 0,
          patients: patientRows.map((patient) => mapPatient(patient, [], [])),
          totalCount: count ?? patientRows.length,
        });
        return;
      }

      let appointmentsQuery = supabase
        .from("appointments")
        .select("patient_id, scheduled_at, status, payment_status")
        .in("patient_id", patientIds);
      let evolutionsQuery = supabase
        .from("evolutions")
        .select("patient_id, session_date")
        .in("patient_id", patientIds);

      appointmentsQuery = appointmentsQuery.eq("workspace_id", activeWorkspace.id);
      evolutionsQuery = evolutionsQuery.eq("workspace_id", activeWorkspace.id);

      const abortableAppointmentsQuery = signal
        ? appointmentsQuery.abortSignal(signal)
        : appointmentsQuery;
      const abortableEvolutionsQuery = signal
        ? evolutionsQuery.abortSignal(signal)
        : evolutionsQuery;
      const [
        { data: appointmentsData, error: appointmentsError },
        { data: evolutionsData, error: evolutionsError },
      ] = await Promise.all([
        abortableAppointmentsQuery,
        abortableEvolutionsQuery,
      ]);

      if (signal?.aborted) {
        return;
      }

      if (appointmentsError || evolutionsError) {
        setError(
          (appointmentsError
            ? mapSupabaseError(appointmentsError)
            : evolutionsError
              ? mapSupabaseError(evolutionsError)
              : null) ??
            "No pudimos cargar el resumen de pacientes.",
        );
        return;
      }

      applyPatients({
        activePatientCount: activeCount ?? 0,
        patients: patientRows.map((patient) =>
          mapPatient(
            patient,
            (appointmentsData ?? []) as PatientAppointmentRow[],
            (evolutionsData ?? []) as PatientEvolutionRow[],
          ),
        ),
        totalCount: count ?? patientRows.length,
      });
    } catch (loadError) {
      if (signal?.aborted) {
        return;
      }

      setError(
        getFriendlyErrorMessage(loadError, "No pudimos cargar pacientes."),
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
    activeWorkspace?.sourceClinicId,
    activeWorkspace?.type,
    activeWorkspaceError,
    activeWorkspaceLoaded,
    cacheKey,
    page,
    pageSize,
    search,
    user,
    withStats,
  ]);

  useEffect(() => {
    const controller = new AbortController();

    void loadPatients(controller.signal);

    return () => {
      controller.abort();
    };
  }, [loadPatients]);

  const activePatients = useMemo(
    () =>
      patients.filter(
        (patient) =>
          patient.status === "Activo" &&
          (activeWorkspace?.type === "CLINICA"
            ? Boolean(patient.clinicId)
            : !patient.clinicId),
      ),
    [activeWorkspace?.type, patients],
  );

  async function findDuplicatePatient(params: {
    document: string;
    excludePatientId?: string;
    workspaceId: string;
  }) {
    const supabase = getSupabaseClient();
    let query = supabase
      .from("patients")
      .select("id, full_name")
      .eq("workspace_id", params.workspaceId)
      .eq("document_number", params.document)
      .limit(1);

    if (params.excludePatientId) {
      query = query.neq("id", params.excludePatientId);
    }

    const { data, error } = await query.maybeSingle();

    if (error) {
      throw new Error(mapSupabaseError(error));
    }

    return data as { full_name: string; id: string } | null;
  }

  async function resolvePatientClinicId(userId: string) {
    const clinicId: string | null = activeWorkspace?.sourceClinicId ?? null;

    if (clinicId || accountType !== "CONSULTORIO") {
      return clinicId;
    }

    const supabase = getSupabaseClient();
    const { data: clinicData, error: clinicError } = await supabase
      .from("clinics")
      .select("id")
      .eq("owner_id", userId)
      .limit(1)
      .maybeSingle();

    if (clinicError) {
      throw new Error(mapSupabaseError(clinicError));
    }

    const ownClinicId = (clinicData as ClinicIdRow | null)?.id ?? null;

    if (!ownClinicId) {
      throw new Error("La cuenta consultorio no tiene un consultorio asociado.");
    }

    return ownClinicId;
  }

  function buildPatientInsertRow(params: {
    clinicId: string | null;
    input: ReturnType<typeof normalizePatientInput>;
    userId: string;
    workspaceId: string;
  }) {
    const { input } = params;

    return {
      assigned_professional_id:
        activeWorkspace?.type === "CLINICA"
          ? input.assignedProfessionalId || null
          : null,
      owner_id: params.userId,
      workspace_id: params.workspaceId,
      clinic_id: params.clinicId,
      full_name: input.name,
      document_number: input.document,
      phone: input.phone || null,
      email: input.email || null,
      initial_condition: input.condition,
      birth_date: input.birthDate || null,
      occupation: input.occupation || null,
      sex: input.sex || null,
      ...(input.address ? patientAddressToDb(input.address) : {}),
      insurance_member_number: input.insuranceMemberNumber || null,
      insurance_provider_id: input.insuranceProviderId || null,
      status: mapPatientStatusToDb(input.status),
      ...(buildWhatsAppConsentPatch({
        choice: input.whatsappConsent,
        now: new Date(),
        phone: input.phone,
      }) ?? {}),
    };
  }

  async function addPatient(input: NewPatientInput) {
    setError("");
    const normalizedInput = normalizePatientInput(input);
    assertPatientInput(normalizedInput);

    const supabase = getSupabaseClient();
    const { data: sessionData, error: sessionError } =
      await supabase.auth.getUser();

    if (sessionError || !sessionData.user) {
      throw new Error("No pudimos identificar al usuario.");
    }

    if (!activeWorkspace?.id) {
      throw new Error("No encontramos un espacio de trabajo activo.");
    }

    const clinicId = await resolvePatientClinicId(sessionData.user.id);

    const duplicatePatient = await findDuplicatePatient({
      document: normalizedInput.document,
      workspaceId: activeWorkspace.id,
    });

    if (duplicatePatient) {
      throw new Error(
        `Ya tenés un paciente registrado con ese DNI: ${duplicatePatient.full_name}`,
      );
    }

    const { data: insertedPatient, error: insertError } = await supabase
      .from("patients")
      .insert(
        buildPatientInsertRow({
          clinicId,
          input: normalizedInput,
          userId: sessionData.user.id,
          workspaceId: activeWorkspace.id,
        }),
      )
      .select("id")
      .single();

    if (insertError) {
      throw new Error(mapSupabaseError(insertError));
    }

    await loadPatients();
    return (insertedPatient as { id: string }).id;
  }

  /** DNIs de todos los pacientes del espacio activo (paginado, sin el tope de 1000). */
  async function listWorkspaceDocumentNumbers() {
    if (!activeWorkspace?.id) {
      throw new Error("No encontramos un espacio de trabajo activo.");
    }

    const supabase = getSupabaseClient();
    const pageSize = 1000;
    const documents: Array<{ document: string; name: string }> = [];

    for (let from = 0; ; from += pageSize) {
      const { data, error: queryError } = await supabase
        .from("patients")
        .select("document_number, full_name")
        .eq("workspace_id", activeWorkspace.id)
        .order("id", { ascending: true })
        .range(from, from + pageSize - 1);

      if (queryError) {
        throw new Error(mapSupabaseError(queryError));
      }

      const rows = (data ?? []) as Array<{ document_number: string; full_name: string }>;
      documents.push(
        ...rows.map((row) => ({ document: row.document_number, name: row.full_name })),
      );

      if (rows.length < pageSize) {
        return documents;
      }
    }
  }

  /**
   * Alta masiva: mismas validaciones que addPatient, pero resuelve usuario y
   * clínica una sola vez y guarda de a un paciente para que un rechazo de la
   * base (DNI duplicado, límite del plan) afecte solo a esa fila. Los
   * duplicados contra la base los filtra antes quien llama.
   */
  async function importPatients(
    inputs: NewPatientInput[],
    onProgress?: (done: number) => void,
  ): Promise<PatientImportResult[]> {
    setError("");
    const supabase = getSupabaseClient();
    const { data: sessionData, error: sessionError } =
      await supabase.auth.getSession();
    const userId = sessionData.session?.user.id;

    if (sessionError || !userId) {
      throw new Error("No pudimos identificar al usuario.");
    }

    if (!activeWorkspace?.id) {
      throw new Error("No encontramos un espacio de trabajo activo.");
    }

    const clinicId = await resolvePatientClinicId(userId);
    const results: PatientImportResult[] = [];

    for (const input of inputs) {
      try {
        const normalizedInput = normalizePatientInput(input);
        assertPatientInput(normalizedInput);

        const { error: insertError } = await supabase
          .from("patients")
          .insert(
            buildPatientInsertRow({
              clinicId,
              input: normalizedInput,
              userId,
              workspaceId: activeWorkspace.id,
            }),
          );

        if (insertError) {
          throw new Error(mapSupabaseError(insertError));
        }

        results.push({ ok: true });
      } catch (importError) {
        results.push({
          error: getFriendlyErrorMessage(importError, "No pudimos guardar el paciente."),
          ok: false,
        });
      }

      onProgress?.(results.length);
    }

    // No recarga la lista acá: mientras carga, la página muestra la pantalla de
    // carga y desmontaría el resumen. Quien llama usa refreshPatients al cerrar.
    return results;
  }

  async function updatePatient(id: string, input: NewPatientInput) {
    setError("");
    const normalizedInput = normalizePatientInput(input);
    assertPatientInput(normalizedInput);

    const supabase = getSupabaseClient();
    const { data: sessionData, error: sessionError } =
      await supabase.auth.getUser();

    if (sessionError || !sessionData.user) {
      throw new Error("No pudimos identificar al usuario.");
    }

    const duplicatePatient = await findDuplicatePatient({
      document: normalizedInput.document,
      excludePatientId: id,
      workspaceId: activeWorkspace?.id ?? "",
    });

    if (duplicatePatient) {
      throw new Error(
        `Ya tenés un paciente registrado con ese DNI: ${duplicatePatient.full_name}`,
      );
    }

    const { data: previousPatient, error: previousPatientError } = await supabase
      .from("patients")
      .select("phone, whatsapp_consent, whatsapp_consent_at")
      .eq("workspace_id", activeWorkspace?.id ?? "")
      .eq("id", id)
      .maybeSingle();

    if (previousPatientError) {
      throw new Error(mapSupabaseError(previousPatientError));
    }

    // Si cambia el número (no solo el formato), el consentimiento de WhatsApp
    // era para el número anterior: se borra y el paciente lo vuelve a dar al
    // reservar por el link.
    const previous = previousPatient as {
      phone: string | null;
      whatsapp_consent: boolean | null;
      whatsapp_consent_at: string | null;
    } | null;
    const phoneChanged = hasPhoneNumberChanged(previous?.phone, normalizedInput.phone);
    // Si el profesional marcó o desmarcó el consentimiento, manda eso; si no,
    // un cambio de número borra el consentimiento anterior.
    const consentPatch = buildWhatsAppConsentPatch({
      choice: normalizedInput.whatsappConsent,
      now: new Date(),
      phone: normalizedInput.phone,
      previous: {
        consent: Boolean(previous?.whatsapp_consent),
        consentAt: previous?.whatsapp_consent_at ?? null,
        phoneChanged,
      },
    });

    const { error: updateError } = await supabase
      .from("patients")
      .update({
        ...(consentPatch ??
          (phoneChanged
            ? { phone_e164: null, whatsapp_consent: false, whatsapp_consent_at: null }
            : {})),
        assigned_professional_id:
          activeWorkspace?.type === "CLINICA"
            ? normalizedInput.assignedProfessionalId || null
            : null,
        document_number: normalizedInput.document,
        email: normalizedInput.email || null,
        full_name: normalizedInput.name,
        initial_condition: normalizedInput.condition,
        ...(normalizedInput.birthDate === undefined
          ? {}
          : { birth_date: normalizedInput.birthDate || null }),
        ...(normalizedInput.occupation === undefined
          ? {}
          : { occupation: normalizedInput.occupation || null }),
        ...(normalizedInput.sex === undefined ? {} : { sex: normalizedInput.sex || null }),
        ...(normalizedInput.address === undefined
          ? {}
          : patientAddressToDb(normalizedInput.address)),
        insurance_member_number: normalizedInput.insuranceMemberNumber || null,
        insurance_provider_id: normalizedInput.insuranceProviderId || null,
        phone: normalizedInput.phone || null,
        status: mapPatientStatusToDb(normalizedInput.status),
      })
      .eq("workspace_id", activeWorkspace?.id ?? "")
      .eq("id", id);

    if (updateError) {
      throw new Error(mapSupabaseError(updateError));
    }

    await loadPatients();
  }

  async function disablePatient(id: string) {
    setError("");

    const supabase = getSupabaseClient();
    const { data: sessionData, error: sessionError } =
      await supabase.auth.getUser();

    if (sessionError || !sessionData.user) {
      throw new Error("No pudimos identificar al usuario.");
    }

    const { error: updateError } = await supabase
      .from("patients")
      .update({
        status: "inactive",
        disabled_at: new Date().toISOString(),
      })
      .eq("workspace_id", activeWorkspace?.id ?? "")
      .eq("id", id);

    if (updateError) {
      throw new Error(mapSupabaseError(updateError));
    }

    await loadPatients();
  }

  async function reactivatePatient(id: string) {
    setError("");

    const supabase = getSupabaseClient();
    const { data: sessionData, error: sessionError } =
      await supabase.auth.getUser();

    if (sessionError || !sessionData.user) {
      throw new Error("No pudimos identificar al usuario.");
    }

    const { error: updateError } = await supabase
      .from("patients")
      .update({
        disabled_at: null,
        status: "active",
      })
      .eq("workspace_id", activeWorkspace?.id ?? "")
      .eq("id", id);

    if (updateError) {
      throw new Error(mapSupabaseError(updateError));
    }

    await loadPatients();
  }

  return {
    activePatients,
    activePatientCount,
    addPatient,
    disablePatient,
    error,
    importPatients,
    listWorkspaceDocumentNumbers,
    initialLoaded,
    loaded,
    page,
    pageSize,
    patients,
    reactivatePatient,
    refreshPatients: loadPatients,
    totalCount,
    updatePatient,
  };
}
