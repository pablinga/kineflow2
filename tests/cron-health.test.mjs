import assert from "node:assert/strict";
import {
  buildCronHealthEmail,
  formatArgentinaTime,
  getArgentinaDateKey,
  hasCronHealthIssues,
  hintForHttpFailure,
  normalizeCronHealthSummary,
} from "../src/lib/cron-health.ts";

function test(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

const empty = normalizeCronHealthSummary({
  external_failures: 7,
  failed_runs: [],
  generated_at: "2026-11-30T11:20:00Z",
  http_failures: [],
  since: "2026-11-29T11:20:00Z",
  stale_jobs: [],
});

test("resumen vacío o inválido no alerta", () => {
  assert.equal(hasCronHealthIssues(empty), false);
  assert.equal(hasCronHealthIssues(normalizeCronHealthSummary(null)), false);
  assert.equal(hasCronHealthIssues(normalizeCronHealthSummary({ failed_runs: "x" })), false);
});

test("solo fallas externas no alertan", () => {
  assert.equal(empty.external_failures, 7);
  assert.equal(hasCronHealthIssues(empty), false);
});

const withIssues = normalizeCronHealthSummary({
  ...empty,
  failed_runs: [
    { count: 2, jobname: "kineflow-push-daily-agenda", last_at: "2026-11-30T10:00:00Z", last_message: "ERROR: x" },
  ],
  http_failures: [
    {
      count: 3,
      job_guess: null,
      last_at: "2026-11-30T01:43:34Z",
      last_snippet: '{"error":"No autorizado."}',
      source: "/api/cron/trial-reminders",
      status_code: 401,
      timed_out: false,
    },
    {
      count: 1,
      job_guess: "kineflow-whatsapp-reminders",
      last_at: "2026-11-30T05:00:05Z",
      last_snippet: null,
      source: "sin identificar",
      status_code: null,
      timed_out: true,
    },
  ],
  stale_jobs: [{ jobname: "kineflow-content-digest", last_run: "2026-11-28T11:45:00Z" }],
});

test("cualquier falla propia alerta", () => {
  assert.equal(hasCronHealthIssues(withIssues), true);
  assert.equal(hasCronHealthIssues({ ...empty, stale_jobs: [{ jobname: "a", last_run: null }] }), true);
});

test("mail con rutas, estados, pistas y total", () => {
  const email = buildCronHealthEmail(withIssues, "prod");
  assert.equal(email.subject, "[KineFlow prod] Crons con fallas en las últimas 24 h (7)");
  assert.match(email.text, /\/api\/cron\/trial-reminders: HTTP 401 × 3, última 29\/11 22:43/);
  assert.match(email.text, /CRON_SECRET/);
  assert.match(email.text, /sin identificar \(posible job: kineflow-whatsapp-reminders\): timeout × 1/);
  assert.match(email.text, /kineflow-push-daily-agenda: 2 veces, última 30\/11 07:00 — ERROR: x/);
  assert.match(email.text, /kineflow-content-digest: última corrida 28\/11 08:45/);
  assert.match(email.text, /7 respuesta\(s\) con error de llamadas externas/);
});

test("pistas por código", () => {
  const base = { count: 1, job_guess: null, last_at: "", last_snippet: null, source: "/api/cron/x", timed_out: false };
  assert.match(hintForHttpFailure({ ...base, status_code: 403 }), /bypass/);
  assert.match(hintForHttpFailure({ ...base, status_code: 308 }), /www/);
  assert.match(hintForHttpFailure({ ...base, status_code: 404 }), /no existe/);
  assert.match(hintForHttpFailure({ ...base, status_code: 500 }), /logs/);
  assert.match(hintForHttpFailure({ ...base, status_code: null, timed_out: true }), /timeout/);
});

test("fecha y hora de Argentina", () => {
  assert.equal(getArgentinaDateKey(new Date("2026-12-01T02:59:00Z")), "2026-11-30");
  assert.equal(getArgentinaDateKey(new Date("2026-12-01T03:00:00Z")), "2026-12-01");
  assert.equal(formatArgentinaTime(null), "nunca");
  assert.equal(formatArgentinaTime("basura"), "?");
});
