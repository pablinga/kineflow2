import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getActivationSteps, type ActivationFacts } from "@/lib/activation-checklist";
import { renderKineflowEmail } from "@/lib/email-templates";
import {
  buildOnboardingEmail,
  decideOnboardingEmail,
  ONBOARDING_LAST_DAY,
  ONBOARDING_START_AT,
} from "@/lib/onboarding-emails";
import { hasPublicProfileContent } from "@/lib/public-profile";
import { sendResendEmail } from "@/lib/resend";
import { getSiteUrl } from "@/lib/site-url";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import { isDeliverableEmail } from "@/lib/trial-reminders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const REPLY_TO = "contacto@kineflow.ar";
const ONLINE_BOOKING_SOURCES = ["public_link", "public_qr"];

type ProfileRow = {
  account_type: string | null;
  booking_link_shared_at: string | null;
  created_at: string | null;
  email: string | null;
  full_name: string | null;
  id: string;
  trial_ends_at: string | null;
};

type WorkspaceRow = { id: string; source_clinic_id: string | null };

/**
 * Los mismos datos que useActivationChecklist, pero con el service role: el
 * espacio propio de la cuenta (PERSONAL del kinesiólogo, CLINICA del
 * consultorio). Solo conteos.
 */
async function loadActivationFacts(
  admin: SupabaseClient,
  profile: ProfileRow,
): Promise<ActivationFacts | null> {
  const isClinic = profile.account_type === "CONSULTORIO";
  const { data: workspace, error: workspaceError } = await admin
    .from("workspaces")
    .select("id, source_clinic_id")
    .eq("owner_id", profile.id)
    .eq("type", isClinic ? "CLINICA" : "PERSONAL")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle<WorkspaceRow>();

  if (workspaceError || !workspace) return null;

  const availabilityQuery = isClinic
    ? workspace.source_clinic_id
      ? admin
          .from("clinic_professional_availability")
          .select("id, clinic_professionals!inner(clinic_id)")
          .eq("clinic_professionals.clinic_id", workspace.source_clinic_id)
          .eq("active", true)
          .limit(1)
      : null
    : admin
        .from("independent_availability")
        .select("id")
        .eq("owner_id", profile.id)
        .eq("active", true)
        .limit(1);

  const [patients, availability, online, publicProfile] = await Promise.all([
    admin.from("patients").select("id", { count: "exact", head: true }).eq("workspace_id", workspace.id),
    availabilityQuery,
    admin
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspace.id)
      .in("booking_source", ONLINE_BOOKING_SOURCES),
    admin
      .from("workspace_public_profiles")
      .select("bio, treatments")
      .eq("workspace_id", workspace.id)
      .maybeSingle<{ bio: string | null; treatments: string[] | null }>(),
  ]);

  const firstError = patients.error ?? availability?.error ?? online.error ?? publicProfile.error;
  if (firstError) {
    console.error("[onboarding-emails] datos del checklist", firstError.message);
    return null;
  }

  return {
    bookingLinkSharedAt: profile.booking_link_shared_at,
    hasAvailability: (availability?.data?.length ?? 0) > 0,
    hasPublicProfile: hasPublicProfileContent(publicProfile.data),
    onlineBookingCount: online.count ?? 0,
    patientCount: patients.count ?? 0,
  };
}

/**
 * Una vez por día (pg_cron, 10:10 en Argentina): mails de bienvenida a cuentas
 * nuevas, según el paso del checklist que les falte (día 1 pacientes, día 3
 * horarios y link, día 7 perfil público). Cada mail sale una sola vez por
 * cuenta: primero se reserva en onboarding_email_log (clave user_id + kind) y,
 * si el mail no sale, se libera para reintentar mañana.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization");

  if (!cronSecret || authorization !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  }

  const admin = getSupabaseAdminClient();

  if (!admin) {
    return NextResponse.json({ error: "Falta configurar Supabase." }, { status: 500 });
  }

  const now = new Date();
  // Un día de margen sobre la última ventana (los días se cuentan en fecha argentina).
  const windowStart = new Date(now.getTime() - (ONBOARDING_LAST_DAY + 1) * 86400000);
  const from = new Date(
    Math.max(windowStart.getTime(), new Date(ONBOARDING_START_AT).getTime()),
  ).toISOString();

  const { data: profiles, error: profilesError } = await admin
    .from("profiles")
    .select("id, email, full_name, account_type, created_at, trial_ends_at, booking_link_shared_at")
    .in("account_type", ["KINESIOLOGO", "CONSULTORIO"])
    .gte("created_at", from)
    .returns<ProfileRow[]>();

  if (profilesError) {
    console.error("[onboarding-emails] perfiles", profilesError.message);
    return NextResponse.json({ error: "No pudimos leer las cuentas." }, { status: 500 });
  }

  const candidates = (profiles ?? []).filter((profile) => isDeliverableEmail(profile.email));

  if (candidates.length === 0) {
    return NextResponse.json({ checked: 0, sent: 0 });
  }

  const { data: logs } = await admin
    .from("onboarding_email_log")
    .select("user_id, kind")
    .in(
      "user_id",
      candidates.map((profile) => profile.id),
    );

  const sentByUser = new Map<string, string[]>();
  for (const row of (logs ?? []) as { kind: string; user_id: string }[]) {
    sentByUser.set(row.user_id, [...(sentByUser.get(row.user_id) ?? []), row.kind]);
  }

  const baseUrl = getSiteUrl();
  let sent = 0;
  let failed = 0;

  for (const profile of candidates) {
    const facts = await loadActivationFacts(admin, profile);
    if (!facts || !profile.email) continue;

    const kind = decideOnboardingEmail({
      accountType: profile.account_type,
      alreadySent: sentByUser.get(profile.id) ?? [],
      createdAt: profile.created_at,
      now,
      steps: getActivationSteps(facts),
      trialEndsAt: profile.trial_ends_at,
    });

    if (!kind) continue;

    // Reserva: si otra corrida ya lo tomó, el insert choca con la clave y se saltea.
    const { error: claimError } = await admin
      .from("onboarding_email_log")
      .insert({ kind, user_id: profile.id });

    if (claimError) {
      if (claimError.code !== "23505") {
        console.error("[onboarding-emails] reserva", claimError.message);
      }
      continue;
    }

    const email = buildOnboardingEmail(kind, {
      accountType: profile.account_type ?? "KINESIOLOGO",
      baseUrl,
      firstName: (profile.full_name ?? "").trim().split(/\s+/)[0] ?? "",
      hasAvailability: facts.hasAvailability,
    });

    const result = await sendResendEmail({
      html: renderKineflowEmail(email),
      logTag: `onboarding-emails:${kind}`,
      replyTo: REPLY_TO,
      subject: email.subject,
      text: email.text,
      to: profile.email,
    });

    if (result.sent) {
      sent += 1;
    } else {
      failed += 1;
      // Libera la reserva para reintentar en la próxima corrida.
      await admin.from("onboarding_email_log").delete().eq("user_id", profile.id).eq("kind", kind);
    }
  }

  return NextResponse.json({ checked: candidates.length, failed, sent });
}
