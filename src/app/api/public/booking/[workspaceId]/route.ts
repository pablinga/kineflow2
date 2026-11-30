import { NextRequest, NextResponse } from "next/server";
import {
  ANY_PROFESSIONAL_ID,
  findAnyAvailableBookingContext,
  getPublicBookingAllowsSimultaneous,
  getWorkspace,
  isWorkspaceReadOnlyForBooking,
  isSlotAvailable,
  normalizeDocumentNumber,
  normalizeDuration,
  PUBLIC_BOOKING_UNAVAILABLE_MESSAGE,
  resolveBookingContext,
} from "@/lib/public-booking";
import {
  convertToBookingWithoutDeposit,
  createDepositCheckout,
  notifyDepositFallback,
  planBookingDeposit,
} from "@/lib/deposit-payments";
import { DEFAULT_SESSION_PRICE } from "@/lib/session-defaults";
import {
  buildBookingAddressNote,
  isSameBookingAddress,
  parseBookingHomeVisit,
  type BookingHomeAddress,
} from "@/lib/home-visits";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { formatPhoneToE164, isWhatsAppNotificationsEnabled } from "@/lib/whatsapp";
import {
  decideAppointmentConfirmation,
  formatAppointmentDateTime,
} from "@/lib/appointment-confirmation-rules";
import {
  THROTTLED_CONFIRMATION_MESSAGE,
  isWhatsAppSendThrottled,
  sendAppointmentConfirmation,
  trackAppointmentNotification,
} from "@/lib/appointment-notifications";

type RouteContext = {
  params: Promise<{ workspaceId: string }>;
};

type BookingRequestBody = {
  /** Solo con modality "domicilio": calle, piso/depto, localidad y cómo entrar. */
  address?: unknown;
  artProviderId?: string;
  company?: string;
  documentNumber?: string;
  durationMinutes?: number;
  email?: string;
  firstName?: string;
  fullName?: string;
  insuranceMemberNumber?: string;
  insuranceProviderId?: string;
  lastName?: string;
  /** "domicilio" pide la dirección; cualquier otro valor = en el consultorio. */
  modality?: string;
  phone?: string;
  professionalId?: string;
  scheduledAt?: string;
  source?: string;
  turnstileToken?: string;
  whatsappConsent?: boolean;
};

type BookingPatient = {
  address_locality_id: string | null;
  address_street: string | null;
  address_unit: string | null;
  id: string;
  phone_e164: string | null;
  whatsapp_consent: boolean | null;
};

const PATIENT_COLUMNS =
  "id, phone_e164, whatsapp_consent, address_street, address_unit, address_locality_id";

/** Si el espacio marcó "Atiendo a domicilio" en su perfil público. */
async function offersHomeVisits(
  admin: NonNullable<ReturnType<typeof getSupabaseAdminClient>>,
  workspaceId: string,
) {
  const { data, error } = await admin
    .from("workspace_public_profiles")
    .select("home_visits")
    .eq("workspace_id", workspaceId)
    .maybeSingle();

  if (error) {
    throw new Error("No pudimos revisar el perfil del espacio.");
  }

  return (data as { home_visits: boolean } | null)?.home_visits === true;
}

/** Localidad del maestro (id válido + texto para la nota), o null. */
async function resolveLocality(
  admin: NonNullable<ReturnType<typeof getSupabaseAdminClient>>,
  localityId: string | null,
) {
  if (!localityId) {
    return null;
  }

  const { data } = await admin
    .from("ar_localities")
    .select("id, label")
    .eq("id", localityId)
    .maybeSingle();

  return (data as { id: string; label: string } | null) ?? null;
}

function addressColumns(address: BookingHomeAddress) {
  return {
    address_locality_id: address.localityId,
    address_notes: address.notes || null,
    address_street: address.street,
    address_unit: address.unit || null,
  };
}

const RATE_LIMIT_WINDOW_MINUTES = 10;
const RATE_LIMIT_MAX_ATTEMPTS = 8;
const PHONE_RATE_LIMIT_WINDOW_MINUTES = 60;
const PHONE_RATE_LIMIT_MAX_ATTEMPTS = 5;

const MAX_LENGTHS = {
  documentNumber: 20,
  email: 254,
  fullName: 120,
  insuranceMemberNumber: 50,
  phone: 20,
} as const;

function getClientIp(request: NextRequest) {
  const xff = request.headers.get("x-forwarded-for");

  if (xff) {
    const parts = xff
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);

    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }

  return request.headers.get("x-real-ip") || "unknown";
}

function normalizeText(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function getFullName(body: BookingRequestBody) {
  return (
    normalizeText(body.fullName) ||
    `${normalizeText(body.firstName)} ${normalizeText(body.lastName)}`.trim()
  );
}

export async function POST(request: NextRequest, context: RouteContext) {
  const { workspaceId } = await context.params;
  const ip = getClientIp(request);
  const admin = getSupabaseAdminClient();

  if (!admin) {
    return NextResponse.json(
      { error: "Supabase admin no está configurado." },
      { status: 500 },
    );
  }

  const { data: isRateLimited, error: rateLimitError } = await admin.rpc(
    "check_booking_rate_limit",
    {
      p_ip: ip,
      p_workspace_id: workspaceId,
      p_window_minutes: RATE_LIMIT_WINDOW_MINUTES,
      p_max_attempts: RATE_LIMIT_MAX_ATTEMPTS,
    },
  );

  if (rateLimitError) {
    console.error("rate limit check failed", rateLimitError);
  } else if (isRateLimited) {
    return NextResponse.json(
      { error: "Demasiados intentos. Probá de nuevo en unos minutos." },
      { status: 429 },
    );
  }

  const body = (await request.json()) as BookingRequestBody;

  if (normalizeText(body.company)) {
    return NextResponse.json({ ok: true });
  }

  if (process.env.TURNSTILE_SECRET_KEY) {
    const turnstileToken = normalizeText(body.turnstileToken);
    const isHuman = await verifyTurnstileToken(turnstileToken, ip);

    if (!isHuman) {
      return NextResponse.json(
        {
          error:
            "No pudimos verificar que sos una persona. Recargá la página e intentá de nuevo.",
        },
        { status: 400 },
      );
    }
  }

  const professionalId = normalizeText(body.professionalId);
  const documentNumber = normalizeDocumentNumber(
    normalizeText(body.documentNumber),
  );
  const fullName = getFullName(body);
  const email = normalizeText(body.email).toLowerCase();
  const phone = normalizeText(body.phone);
  const phoneE164 = formatPhoneToE164(phone);
  const scheduledAt = normalizeText(body.scheduledAt);
  const whatsappConsent =
    isWhatsAppNotificationsEnabled() && body.whatsappConsent === true;

  const { data: isPhoneRateLimited, error: phoneRateLimitError } = await admin.rpc(
    "check_booking_rate_limit",
    {
      p_ip: phoneE164 || phone,
      p_workspace_id: workspaceId,
      p_window_minutes: PHONE_RATE_LIMIT_WINDOW_MINUTES,
      p_max_attempts: PHONE_RATE_LIMIT_MAX_ATTEMPTS,
    },
  );

  if (phoneRateLimitError) {
    console.error("phone rate limit check failed", phoneRateLimitError);
  } else if (isPhoneRateLimited) {
    return NextResponse.json(
      { error: "Demasiados intentos de reserva con este teléfono. Probá de nuevo más tarde." },
      { status: 429 },
    );
  }

  if (
    !professionalId ||
    !documentNumber ||
    !fullName ||
    !phone ||
    !scheduledAt
  ) {
    return NextResponse.json(
      { error: "Completá todos los datos para reservar." },
      { status: 400 },
    );
  }

  if (
    fullName.length > MAX_LENGTHS.fullName ||
    documentNumber.length > MAX_LENGTHS.documentNumber ||
    phone.length > MAX_LENGTHS.phone ||
    email.length > MAX_LENGTHS.email
  ) {
    return NextResponse.json(
      { error: "Uno de los datos ingresados es demasiado largo." },
      { status: 400 },
    );
  }

  try {
    const workspace = await getWorkspace(admin, workspaceId);

    if (!workspace) {
      return NextResponse.json(
        { error: "No encontramos este enlace de reserva." },
        { status: 404 },
      );
    }

    // Turno a domicilio: solo si el perfil público lo ofrece.
    const wantsHomeVisit = body.modality === "domicilio";
    const homeVisit = parseBookingHomeVisit(
      body,
      wantsHomeVisit ? await offersHomeVisits(admin, workspace.id) : false,
    );

    if (!homeVisit.ok) {
      return NextResponse.json({ error: homeVisit.error }, { status: 400 });
    }

    let homeAddress = homeVisit.address;
    let homeLocalityLabel = "";

    if (homeAddress) {
      const locality = await resolveLocality(admin, homeAddress.localityId);
      homeAddress = { ...homeAddress, localityId: locality?.id ?? null };
      homeLocalityLabel = locality?.label ?? "";
    }

    const durationMinutes = normalizeDuration(
      body.durationMinutes,
      workspace.default_session_duration_minutes,
    );

    const bookingContext =
      professionalId === ANY_PROFESSIONAL_ID
        ? await findAnyAvailableBookingContext({
            admin,
            durationMinutes,
            scheduledAt,
            workspace,
          })
        : await resolveBookingContext(admin, workspaceId, professionalId);

    if (!bookingContext) {
      return NextResponse.json(
        {
          error:
            professionalId === ANY_PROFESSIONAL_ID
              ? "No encontramos un profesional disponible en ese horario. Elegí otro horario."
              : "No encontramos el profesional para este enlace.",
        },
        { status: professionalId === ANY_PROFESSIONAL_ID ? 409 : 404 },
      );
    }

    if (await isWorkspaceReadOnlyForBooking(admin, bookingContext)) {
      return NextResponse.json(
        { error: PUBLIC_BOOKING_UNAVAILABLE_MESSAGE },
        { status: 409 },
      );
    }

    const available = await isSlotAvailable({
      admin,
      context: bookingContext,
      durationMinutes,
      scheduledAt,
    });

    if (!available) {
      return NextResponse.json(
        { error: "Ese horario ya no está disponible." },
        { status: 409 },
      );
    }

    const patientQuery = admin
      .from("patients")
      .select(PATIENT_COLUMNS)
      .eq("workspace_id", bookingContext.workspace.id)
      .eq("document_number", documentNumber)
      .limit(1);
    const { data: existingPatient, error: patientError } =
      await patientQuery.maybeSingle();

    if (patientError) {
      throw new Error("No pudimos revisar el DNI del paciente.");
    }

    let patient = (existingPatient as BookingPatient | null) ?? null;
    // Nota del turno si el paciente ya tenía otra dirección (no se pisa).
    let addressNote = "";

    if (!patient) {
      const { data: insertedPatient, error: insertPatientError } = await admin
        .from("patients")
        .insert({
          assigned_professional_id:
            bookingContext.origin === "clinic" ? bookingContext.ownerId : null,
          clinic_id: bookingContext.clinicId,
          document_number: documentNumber,
          email,
          full_name: fullName,
          initial_condition: "Reserva web",
          owner_id:
            bookingContext.origin === "clinic"
              ? bookingContext.workspace.owner_id
              : bookingContext.ownerId,
          phone,
          phone_e164: phoneE164,
          status: "active",
          workspace_id: bookingContext.workspace.id,
          whatsapp_consent: whatsappConsent,
          whatsapp_consent_at: whatsappConsent ? new Date().toISOString() : null,
          ...(homeAddress ? addressColumns(homeAddress) : {}),
        })
        .select(PATIENT_COLUMNS)
        .single();

      if (insertPatientError) {
        if (
          insertPatientError.message?.includes(
            "período de prueba gratuita venció",
          )
        ) {
          return NextResponse.json(
            {
              error:
                "Este profesional no puede recibir nuevas reservas en este momento. Contactalo directamente para coordinar tu turno.",
            },
            { status: 409 },
          );
        }

        throw new Error("No pudimos crear el paciente.");
      }

      patient = insertedPatient as BookingPatient;
    } else if (whatsappConsent) {
      const { data: updatedPatient, error: updatePatientError } = await admin
        .from("patients")
        .update({
          phone_e164: phoneE164,
          whatsapp_consent: true,
          whatsapp_consent_at: new Date().toISOString(),
        })
        .eq("id", patient.id)
        .select(PATIENT_COLUMNS)
        .single();

      if (updatePatientError) {
        throw new Error("No pudimos actualizar el consentimiento de WhatsApp.");
      }

      patient = updatedPatient as BookingPatient;
    }

    if (homeAddress && existingPatient) {
      if (!patient.address_street?.trim()) {
        // Sin dirección cargada: se guarda la de la reserva.
        const { error: addressError } = await admin
          .from("patients")
          .update(addressColumns(homeAddress))
          .eq("id", patient.id);

        if (addressError) {
          throw new Error("No pudimos guardar la dirección del paciente.");
        }
      } else if (
        !isSameBookingAddress(
          {
            localityId: patient.address_locality_id,
            street: patient.address_street,
            unit: patient.address_unit,
          },
          homeAddress,
        )
      ) {
        addressNote = buildBookingAddressNote(homeAddress, homeLocalityLabel);
      }
    }

    const stillAvailable = await isSlotAvailable({
      admin,
      context: bookingContext,
      durationMinutes,
      scheduledAt,
    });

    if (!stillAvailable) {
      return NextResponse.json(
        { error: "Ese horario acaba de ser reservado por otra persona." },
        { status: 409 },
      );
    }

    let insuranceProviderId: string | null = null;
    const rawInsuranceProviderId = normalizeText(body.insuranceProviderId);

    if (rawInsuranceProviderId) {
      const { data: insuranceProvider } = await admin
        .from("insurance_providers")
        .select("id")
        .eq("id", rawInsuranceProviderId)
        .eq("workspace_id", bookingContext.workspace.id)
        .eq("active", true)
        .maybeSingle();

      insuranceProviderId =
        (insuranceProvider as { id: string } | null)?.id ?? null;
    }

    let artProviderId: string | null = null;
    const rawArtProviderId = normalizeText(body.artProviderId);

    if (rawArtProviderId) {
      const { data: artProvider } = await admin
        .from("art_providers")
        .select("id")
        .eq("id", rawArtProviderId)
        .eq("workspace_id", bookingContext.workspace.id)
        .eq("active", true)
        .maybeSingle();

      artProviderId = (artProvider as { id: string } | null)?.id ?? null;
    }

    const insuranceMemberNumber =
      insuranceProviderId || artProviderId
        ? normalizeText(body.insuranceMemberNumber) || null
        : null;

    if (
      insuranceMemberNumber &&
      insuranceMemberNumber.length > MAX_LENGTHS.insuranceMemberNumber
    ) {
      return NextResponse.json(
        { error: "Uno de los datos ingresados es demasiado largo." },
        { status: 400 },
      );
    }
    const paymentType = insuranceProviderId
      ? "OBRA_SOCIAL"
      : artProviderId
        ? "ART"
        : "PARTICULAR";
    const sessionAmount = insuranceProviderId || artProviderId
      ? 0
      : Number(
          bookingContext.workspace.default_session_price ?? DEFAULT_SESSION_PRICE,
        );

    // Seña: el turno queda en awaiting_payment (ocupa el horario) hasta que
    // se pague o venza. Sin Mercado Pago conectado, reserva sin seña.
    const deposit = await planBookingDeposit({
      admin,
      origin: bookingContext.origin,
      ownerId: bookingContext.ownerId,
      paymentType,
      sessionAmount,
      workspaceId: bookingContext.workspace.id,
      workspaceType: bookingContext.workspace.type,
    });

    const { data: appointment, error: appointmentError } = await admin.from("appointments").insert({
      allows_simultaneous: getPublicBookingAllowsSimultaneous(bookingContext.workspace),
      appointment_origin: bookingContext.origin,
      art_provider_id: artProviderId,
      booking_source: body.source === "qr" ? "public_qr" : "public_link",
      clinic_id: bookingContext.clinicId,
      clinic_professional_id: bookingContext.clinicProfessionalId,
      duration_minutes: durationMinutes,
      insurance_member_number: insuranceMemberNumber,
      insurance_provider_id: insuranceProviderId,
      modality: homeAddress ? "domicilio" : "presencial",
      notes: addressNote
        ? `Reserva creada desde enlace público.\n${addressNote}`
        : "Reserva creada desde enlace público.",
      owner_id: bookingContext.ownerId,
      patient_id: patient.id,
      payment_type: paymentType,
      reason: "Sesion",
      scheduled_at: new Date(scheduledAt).toISOString(),
      session_amount: sessionAmount,
      status: deposit ? "awaiting_payment" : "pending",
      workspace_id: bookingContext.workspace.id,
      ...(deposit
        ? {
            deposit_amount: deposit.amount,
            deposit_expires_at: deposit.expiresAt,
            deposit_status: "awaiting",
          }
        : {}),
    }).select("id")
      .single();

    if (appointmentError) {
      return NextResponse.json(
        { error: "Ese horario ya no está disponible." },
        { status: 409 },
      );
    }

    const appointmentId = (appointment as { id: string }).id;
    const appointmentDateTime = formatAppointmentDateTime(scheduledAt);

    if (deposit) {
      const checkout = await createDepositCheckout({
        admin,
        amount: deposit.amount,
        appointmentId,
        expiresAt: deposit.expiresAt,
        patientEmail: email || null,
        patientName: fullName,
        professionalName: bookingContext.professional.name,
        seller: deposit.seller,
        workspaceId: bookingContext.workspace.id,
      });

      if (checkout) {
        // La confirmación por WhatsApp sale cuando se acredita el pago.
        return NextResponse.json({
          appointment: {
            date: appointmentDateTime.date,
            durationMinutes,
            professionalName: bookingContext.professional.name,
            time: appointmentDateTime.time,
          },
          payment: {
            amount: deposit.amount,
            appointmentId,
            checkoutUrl: checkout.checkoutUrl,
            expiresAt: deposit.expiresAt,
          },
        });
      }

      await convertToBookingWithoutDeposit(admin, appointmentId);
      await notifyDepositFallback(admin, bookingContext.workspace.id, bookingContext.ownerId);
    }

    // El límite se consulta con o sin consentimiento, como antes de mover
    // esta lógica a appointment-notifications.
    const isSendThrottled = patient.phone_e164
      ? await isWhatsAppSendThrottled(admin, patient.phone_e164, bookingContext.workspace.id)
      : false;
    const confirmation = decideAppointmentConfirmation({
      alreadyConfirmed: false,
      enabled: isWhatsAppNotificationsEnabled(),
      minLeadMinutes: null,
      now: Date.now(),
      patient,
      scheduledAt,
      throttled: isSendThrottled,
    });

    if (confirmation.send && patient.phone_e164) {
      await sendAppointmentConfirmation({
        admin,
        appointmentId,
        patientId: patient.id,
        patientName: fullName,
        phoneE164: patient.phone_e164,
        professionalName: bookingContext.professional.name,
        scheduledAt,
      });
    } else if (isSendThrottled) {
      await trackAppointmentNotification({
        admin,
        appointmentId,
        errorMessage: THROTTLED_CONFIRMATION_MESSAGE,
        patientId: patient.id,
        status: "failed",
      });
    }

    return NextResponse.json({
      appointment: {
        date: appointmentDateTime.date,
        durationMinutes,
        professionalName: bookingContext.professional.name,
        time: appointmentDateTime.time,
      },
    });
  } catch (error) {
    console.error("public booking error", error);
    return NextResponse.json(
      { error: "No pudimos crear la reserva. Probá de nuevo en unos minutos." },
      { status: 500 },
    );
  }
}
