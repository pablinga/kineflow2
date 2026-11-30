import { NextRequest, NextResponse } from "next/server";
import { renderKineflowEmail } from "@/lib/email-templates";
import { formatMonto } from "@/lib/format";
import { CONSULTORIO_PRICE, INDEPENDENT_PLAN_PRICE } from "@/lib/plans";
import { sendResendEmail } from "@/lib/resend";
import { getSiteUrl } from "@/lib/site-url";
import { getSupabaseAdminClient } from "@/lib/supabase-server";
import {
  buildTrialReminderEmail,
  decideTrialReminder,
  formatTrialEndDate,
  getTrialDaysLeft,
  isDeliverableEmail,
  type TrialReminderKind,
} from "@/lib/trial-reminders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const REPLY_TO = "contacto@kineflow.ar";

type ProfileRow = {
  account_type: string | null;
  email: string | null;
  full_name: string | null;
  id: string;
  trial_ends_at: string | null;
};

/**
 * Una vez por día (pg_cron, 09:30 en Argentina): avisa por mail que la prueba
 * gratis está por vencer (14 y 3 días antes) o que venció. Cada aviso sale una
 * sola vez por cuenta: primero se reserva en trial_reminder_log (clave
 * user_id + kind) y, si el mail no sale, se libera para reintentar mañana.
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
  const from = new Date(now.getTime() - 5 * 86400000).toISOString();
  const to = new Date(now.getTime() + 16 * 86400000).toISOString();

  const { data: profiles, error: profilesError } = await admin
    .from("profiles")
    .select("id, email, full_name, account_type, trial_ends_at")
    .in("account_type", ["KINESIOLOGO", "CONSULTORIO"])
    .gte("trial_ends_at", from)
    .lte("trial_ends_at", to)
    .returns<ProfileRow[]>();

  if (profilesError) {
    console.error("[trial-reminders] perfiles", profilesError.message);
    return NextResponse.json({ error: "No pudimos leer las cuentas." }, { status: 500 });
  }

  const candidates = (profiles ?? []).filter((profile) => isDeliverableEmail(profile.email));

  if (candidates.length === 0) {
    return NextResponse.json({ checked: 0, sent: 0 });
  }

  const ids = candidates.map((profile) => profile.id);
  const [{ data: activeSubs }, { data: logs }] = await Promise.all([
    admin.from("subscriptions").select("account_id").eq("status", "ACTIVE").in("account_id", ids),
    admin.from("trial_reminder_log").select("user_id, kind").in("user_id", ids),
  ]);

  const paying = new Set((activeSubs ?? []).map((row: { account_id: string }) => row.account_id));
  const sentByUser = new Map<string, string[]>();
  for (const row of (logs ?? []) as { kind: string; user_id: string }[]) {
    sentByUser.set(row.user_id, [...(sentByUser.get(row.user_id) ?? []), row.kind]);
  }

  const plansUrl = `${getSiteUrl()}/dashboard/planes`;
  let sent = 0;
  let failed = 0;

  for (const profile of candidates) {
    const kind = decideTrialReminder({
      accountType: profile.account_type,
      alreadySent: sentByUser.get(profile.id) ?? [],
      hasActiveSubscription: paying.has(profile.id),
      now,
      trialEndsAt: profile.trial_ends_at,
    });

    if (!kind || !profile.trial_ends_at || !profile.email) continue;

    // Reserva: si otra corrida ya lo tomó, el insert choca con la clave y se saltea.
    const { error: claimError } = await admin
      .from("trial_reminder_log")
      .insert({ kind, user_id: profile.id });

    if (claimError) {
      if (claimError.code !== "23505") {
        console.error("[trial-reminders] reserva", claimError.message);
      }
      continue;
    }

    const [{ count: patients }, { count: appointments }] = await Promise.all([
      admin.from("patients").select("id", { count: "exact", head: true }).eq("owner_id", profile.id),
      admin.from("appointments").select("id", { count: "exact", head: true }).eq("owner_id", profile.id),
    ]);

    const email = buildTrialReminderEmail(kind as TrialReminderKind, {
      accountType: profile.account_type ?? "KINESIOLOGO",
      appointments: appointments ?? 0,
      consultorioPrice: `${formatMonto(CONSULTORIO_PRICE)}/mes`,
      daysLeft: getTrialDaysLeft(profile.trial_ends_at, now),
      firstName: (profile.full_name ?? "").trim().split(/\s+/)[0] ?? "",
      independentPrice: `${formatMonto(INDEPENDENT_PLAN_PRICE)}/mes`,
      patients: patients ?? 0,
      plansUrl,
      trialEndDate: formatTrialEndDate(profile.trial_ends_at),
    });

    const result = await sendResendEmail({
      html: renderKineflowEmail(email),
      logTag: `trial-reminders:${kind}`,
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
      await admin.from("trial_reminder_log").delete().eq("user_id", profile.id).eq("kind", kind);
    }
  }

  return NextResponse.json({ checked: candidates.length, failed, sent });
}
