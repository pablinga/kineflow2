import assert from "node:assert/strict";
import {
  argentinaDayNumber,
  buildTrialReminderEmail,
  decideTrialReminder,
  getTrialDaysLeft,
  isDeliverableEmail,
} from "../src/lib/trial-reminders.ts";

function test(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

// 30/11/2026 12:30 en Argentina (15:30 UTC), la hora del cron.
const now = new Date("2026-11-30T12:30:00.000Z");
const base = {
  accountType: "KINESIOLOGO",
  alreadySent: [],
  hasActiveSubscription: false,
  now,
};
const endsIn = (days, hourUtc = "18:00:00") => {
  const day = new Date(now.getTime() + days * 86400000).toISOString().slice(0, 10);
  return `${day}T${hourUtc}.000Z`;
};

test("los días se cuentan en fecha argentina", () => {
  // 01/12 02:00 UTC todavía es 30/11 en Argentina.
  assert.equal(argentinaDayNumber(new Date("2026-12-01T02:00:00Z")), argentinaDayNumber(now));
  assert.equal(getTrialDaysLeft("2026-12-01T02:00:00Z", now), 0);
  assert.equal(getTrialDaysLeft("2026-12-01T04:00:00Z", now), 1);
});

test("ventana de 14 días: entre 14 y 4 días antes", () => {
  assert.equal(decideTrialReminder({ ...base, trialEndsAt: endsIn(15) }), null);
  assert.equal(decideTrialReminder({ ...base, trialEndsAt: endsIn(14) }), "trial_14d");
  assert.equal(decideTrialReminder({ ...base, trialEndsAt: endsIn(4) }), "trial_14d");
});

test("ventana de 3 días y vencimiento", () => {
  assert.equal(decideTrialReminder({ ...base, trialEndsAt: endsIn(3) }), "trial_3d");
  assert.equal(decideTrialReminder({ ...base, trialEndsAt: endsIn(1) }), "trial_3d");
  assert.equal(decideTrialReminder({ ...base, trialEndsAt: endsIn(0) }), "trial_ended");
  assert.equal(decideTrialReminder({ ...base, trialEndsAt: endsIn(-3) }), "trial_ended");
  assert.equal(decideTrialReminder({ ...base, trialEndsAt: endsIn(-4) }), null);
});

test("cada aviso sale una sola vez", () => {
  assert.equal(
    decideTrialReminder({ ...base, alreadySent: ["trial_14d"], trialEndsAt: endsIn(10) }),
    null,
  );
  assert.equal(
    decideTrialReminder({ ...base, alreadySent: ["trial_14d"], trialEndsAt: endsIn(2) }),
    "trial_3d",
  );
});

test("no se avisa a recepción, a quien pagó ni sin fecha de prueba", () => {
  assert.equal(decideTrialReminder({ ...base, accountType: "RECEPCION", trialEndsAt: endsIn(3) }), null);
  assert.equal(decideTrialReminder({ ...base, hasActiveSubscription: true, trialEndsAt: endsIn(3) }), null);
  assert.equal(decideTrialReminder({ ...base, trialEndsAt: null }), null);
  assert.equal(decideTrialReminder({ ...base, trialEndsAt: "no-es-fecha" }), null);
  assert.equal(decideTrialReminder({ ...base, accountType: "CONSULTORIO", trialEndsAt: endsIn(3) }), "trial_3d");
});

const emailInput = {
  accountType: "KINESIOLOGO",
  appointments: 12,
  consultorioPrice: "$40.000/mes",
  daysLeft: 3,
  firstName: "Ana",
  independentPrice: "$20.000/mes",
  patients: 1,
  plansUrl: "https://www.kineflow.ar/dashboard/planes",
  trialEndDate: "miércoles 23 de diciembre",
};

test("el mail usa el plan y el precio del tipo de cuenta", () => {
  const kine = buildTrialReminderEmail("trial_3d", emailInput);
  assert.match(kine.text, /Particular \(\$20\.000\/mes\)/);
  assert.match(kine.text, /1 paciente y 12 turnos/);
  assert.equal(kine.subject, "Tu prueba de KineFlow termina en 3 días");

  const clinic = buildTrialReminderEmail("trial_14d", { ...emailInput, accountType: "CONSULTORIO", daysLeft: 14 });
  assert.match(clinic.text, /Consultorio \(\$40\.000\/mes\)/);
  assert.equal(clinic.subject, "Te quedan 14 días de prueba en KineFlow");
});

test("textos de mañana, vencido y sin uso", () => {
  assert.equal(buildTrialReminderEmail("trial_3d", { ...emailInput, daysLeft: 1 }).subject, "Tu prueba de KineFlow termina mañana");
  const ended = buildTrialReminderEmail("trial_ended", { ...emailInput, appointments: 0, patients: 0 });
  assert.equal(ended.ctaLabel, "Reactivar mi cuenta");
  assert.match(ended.text, /No se borró nada/);
  assert.match(ended.text, /importarlos desde un Excel/);
  assert.doesNotMatch(ended.text, /\*\*/);
});

test("no se manda a dominios de prueba", () => {
  assert.equal(isDeliverableEmail("ana@gmail.com"), true);
  assert.equal(isDeliverableEmail("a@clinica.com.ar"), true);
  assert.equal(isDeliverableEmail("qa@example.com"), false);
  assert.equal(isDeliverableEmail("qa-activation-a@kineflow.test"), false);
  assert.equal(isDeliverableEmail("x@algo.invalid"), false);
  assert.equal(isDeliverableEmail(""), false);
  assert.equal(isDeliverableEmail(null), false);
  assert.equal(isDeliverableEmail("sin-arroba"), false);
});

test("sin nombre saluda igual", () => {
  assert.match(buildTrialReminderEmail("trial_14d", { ...emailInput, firstName: "" }).text, /^Hola\./);
});
