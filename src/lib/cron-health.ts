// Alertas de crons: lógica pura sobre el resumen de get_cron_health_summary()
// (ver supabase/migrations/202612010014_cron_health_alerts.sql).

export type CronFailedRun = {
  count: number;
  jobname: string;
  last_at: string;
  last_message: string | null;
};

export type CronHttpFailure = {
  count: number;
  job_guess: string | null;
  last_at: string;
  last_snippet: string | null;
  /** Ruta de Vercel (x-matched-path), 'vercel' o 'sin identificar'. */
  source: string;
  status_code: number | null;
  timed_out: boolean;
};

export type CronStaleJob = { jobname: string; last_run: string | null };

export type CronHealthSummary = {
  external_failures: number;
  failed_runs: CronFailedRun[];
  generated_at: string;
  http_failures: CronHttpFailure[];
  since: string;
  stale_jobs: CronStaleJob[];
};

export function normalizeCronHealthSummary(raw: unknown): CronHealthSummary {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<CronHealthSummary>;

  return {
    external_failures: Number(value.external_failures ?? 0) || 0,
    failed_runs: Array.isArray(value.failed_runs) ? value.failed_runs : [],
    generated_at: String(value.generated_at ?? ""),
    http_failures: Array.isArray(value.http_failures) ? value.http_failures : [],
    since: String(value.since ?? ""),
    stale_jobs: Array.isArray(value.stale_jobs) ? value.stale_jobs : [],
  };
}

/** Las fallas de llamadas externas (net.http_get manuales) no cuentan. */
export function hasCronHealthIssues(summary: CronHealthSummary) {
  return (
    summary.failed_runs.length > 0 ||
    summary.http_failures.length > 0 ||
    summary.stale_jobs.length > 0
  );
}

/** Fecha de Argentina (UTC-3, sin horario de verano) en formato YYYY-MM-DD. */
export function getArgentinaDateKey(now: Date) {
  return new Date(now.getTime() - 3 * 3600000).toISOString().slice(0, 10);
}

/** Hora de Argentina "dd/mm hh:mm" de un timestamp ISO. */
export function formatArgentinaTime(iso: string | null | undefined) {
  if (!iso) return "nunca";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "?";
  const ar = new Date(date.getTime() - 3 * 3600000).toISOString();
  return `${ar.slice(8, 10)}/${ar.slice(5, 7)} ${ar.slice(11, 16)}`;
}

function describeStatus(failure: CronHttpFailure) {
  if (failure.timed_out) return "timeout";
  if (failure.status_code == null) return "sin respuesta";
  return `HTTP ${failure.status_code}`;
}

/** Pista de la causa más común para cada tipo de error. */
export function hintForHttpFailure(failure: CronHttpFailure) {
  if (failure.timed_out) {
    return "La ruta tardó más que el timeout de net.http_get (5 s por defecto): subir timeout_milliseconds en el job o revisar la ruta.";
  }
  const status = failure.status_code ?? 0;
  if (status === 401) {
    return "CRON_SECRET de Vercel distinto del secreto de vault kineflow_cron_secret (o llamada manual sin el header Authorization).";
  }
  if (status === 403) {
    return "Protección de Vercel: falta o está vencido vercel_automation_bypass_secret (solo aplica a QA/Preview).";
  }
  if (status >= 300 && status < 400) {
    return "Redirección: kineflow_cron_base_url debe ser el dominio final (https://www.kineflow.ar); pg_net no sigue redirecciones.";
  }
  if (status === 404) {
    return "La ruta no existe en el deploy actual (¿cron creado antes de desplegar el código?).";
  }
  if (status >= 500) {
    return "Error de la ruta: revisar logs de Vercel (duran 1 hora en Hobby) o correrla a mano.";
  }
  return "";
}

export function buildCronHealthEmail(summary: CronHealthSummary, envLabel: string) {
  const lines: string[] = [];

  if (summary.http_failures.length > 0) {
    lines.push("Respuestas con error de los crons:");
    for (const failure of summary.http_failures) {
      const guess =
        failure.source === "sin identificar" || failure.source === "vercel"
          ? ` (posible job: ${failure.job_guess || "?"})`
          : "";
      lines.push(
        `- ${failure.source}${guess}: ${describeStatus(failure)} × ${failure.count}, última ${formatArgentinaTime(failure.last_at)}`,
      );
      const hint = hintForHttpFailure(failure);
      if (hint) lines.push(`  ${hint}`);
    }
    lines.push("");
  }

  if (summary.failed_runs.length > 0) {
    lines.push("Corridas fallidas de pg_cron:");
    for (const run of summary.failed_runs) {
      lines.push(
        `- ${run.jobname}: ${run.count} ${run.count === 1 ? "vez" : "veces"}, última ${formatArgentinaTime(run.last_at)}${
          run.last_message ? ` — ${run.last_message}` : ""
        }`,
      );
    }
    lines.push("");
  }

  if (summary.stale_jobs.length > 0) {
    lines.push("Jobs activos sin corridas en más de 25 h:");
    for (const job of summary.stale_jobs) {
      lines.push(`- ${job.jobname}: última corrida ${formatArgentinaTime(job.last_run)}`);
    }
    lines.push("");
  }

  if (summary.external_failures > 0) {
    lines.push(
      `Además hubo ${summary.external_failures} respuesta(s) con error de llamadas externas (net.http_get manuales); no son de los crons.`,
    );
    lines.push("");
  }

  lines.push(
    `Período: desde ${formatArgentinaTime(summary.since)} (hora de Argentina). Detalle: tabla public.cron_http_failures y cron.job_run_details.`,
  );

  const total =
    summary.http_failures.reduce((sum, failure) => sum + (Number(failure.count) || 0), 0) +
    summary.failed_runs.reduce((sum, run) => sum + (Number(run.count) || 0), 0) +
    summary.stale_jobs.length;

  return {
    subject: `[KineFlow ${envLabel}] Crons con fallas en las últimas 24 h (${total})`,
    text: lines.join("\n"),
  };
}
