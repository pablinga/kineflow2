import { NextRequest, NextResponse } from "next/server";
import {
  buildCronHealthEmail,
  getArgentinaDateKey,
  hasCronHealthIssues,
  normalizeCronHealthSummary,
} from "@/lib/cron-health";
import { escapeHtml } from "@/lib/email-templates";
import { sendResendEmail } from "@/lib/resend";
import { getSupabaseAdminClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Una vez por día (pg_cron, 08:20 en Argentina): resume las fallas de los crons
 * de las últimas 24 h (get_cron_health_summary) y, si hay, manda un mail a
 * CONTENT_ADMIN_EMAIL (o contacto@kineflow.ar). Como máximo un mail por día:
 * se reserva la fecha en cron_health_alert_log y, si el mail no sale, se libera.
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

  const { data, error } = await admin.rpc("get_cron_health_summary", { p_hours: 24 });

  if (error) {
    console.error("[cron-health] resumen", error.message);
    return NextResponse.json({ error: "No pudimos leer el estado de los crons." }, { status: 500 });
  }

  const summary = normalizeCronHealthSummary(data);
  const counts = {
    externalFailures: summary.external_failures,
    failedRuns: summary.failed_runs.length,
    httpFailures: summary.http_failures.length,
    staleJobs: summary.stale_jobs.length,
  };

  if (!hasCronHealthIssues(summary)) {
    return NextResponse.json({ ok: true, ...counts });
  }

  const alertDate = getArgentinaDateKey(new Date());
  const { error: claimError } = await admin
    .from("cron_health_alert_log")
    .insert({ alert_date: alertDate, summary });

  if (claimError) {
    if (claimError.code === "23505") {
      return NextResponse.json({ alerted: false, alreadySentToday: true, ok: false, ...counts });
    }
    console.error("[cron-health] reserva", claimError.message);
    return NextResponse.json({ error: "No pudimos registrar el aviso." }, { status: 500 });
  }

  const envLabel = process.env.VERCEL_ENV === "production" ? "prod" : "QA";
  const email = buildCronHealthEmail(summary, envLabel);
  const to = process.env.CONTENT_ADMIN_EMAIL?.trim() || "contacto@kineflow.ar";

  const result = await sendResendEmail({
    html: `<pre style="font-family:Menlo,Consolas,monospace;font-size:13px;white-space:pre-wrap;">${escapeHtml(email.text)}</pre>`,
    logTag: "cron-health",
    subject: email.subject,
    text: email.text,
    to,
  });

  if (!result.sent) {
    // Libera la fecha para que una corrida manual pueda reintentar hoy.
    await admin.from("cron_health_alert_log").delete().eq("alert_date", alertDate);
  }

  return NextResponse.json({ alerted: result.sent, ok: false, ...counts });
}
