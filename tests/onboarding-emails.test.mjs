import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getActivationSteps } from "../src/lib/activation-checklist.ts";
import {
  ONBOARDING_EMAIL_KINDS,
  ONBOARDING_START_AT,
  buildOnboardingEmail,
  decideOnboardingEmail,
  getDaysSinceSignup,
} from "../src/lib/onboarding-emails.ts";

function test(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

// Alta el 02/12/2026 a las 19:00 en Argentina (22:00 UTC).
const createdAt = "2026-12-02T22:00:00.000Z";
// El cron corre a las 10:10 en Argentina (13:10 UTC).
const onDay = (day) => new Date(Date.parse("2026-12-02T13:10:00.000Z") + day * 86400000);

const nothingDone = {
  bookingLinkSharedAt: null,
  hasAvailability: false,
  hasPublicProfile: false,
  onlineBookingCount: 0,
  patientCount: 0,
};
const allDone = {
  bookingLinkSharedAt: "2026-12-03T12:00:00Z",
  hasAvailability: true,
  hasPublicProfile: true,
  onlineBookingCount: 0,
  patientCount: 4,
};

const base = {
  accountType: "KINESIOLOGO",
  alreadySent: [],
  createdAt,
  steps: getActivationSteps(nothingDone),
  trialEndsAt: "2027-03-02T22:00:00.000Z",
};

test("los días desde el alta se cuentan en fecha argentina", () => {
  assert.equal(getDaysSinceSignup(createdAt, onDay(0)), 0);
  assert.equal(getDaysSinceSignup(createdAt, onDay(1)), 1);
  // 03/12 02:00 UTC todavía es 02/12 en Argentina.
  assert.equal(getDaysSinceSignup(createdAt, new Date("2026-12-03T02:00:00Z")), 0);
});

test("secuencia sin hacer nada: día 1 pacientes, día 3 link, día 7 perfil", () => {
  assert.equal(decideOnboardingEmail({ ...base, now: onDay(0) }), null);
  assert.equal(decideOnboardingEmail({ ...base, now: onDay(1) }), "onboarding_patients");
  assert.equal(
    decideOnboardingEmail({ ...base, alreadySent: ["onboarding_patients"], now: onDay(2) }),
    null,
  );
  assert.equal(
    decideOnboardingEmail({ ...base, alreadySent: ["onboarding_patients"], now: onDay(3) }),
    "onboarding_booking",
  );
  assert.equal(
    decideOnboardingEmail({
      ...base,
      alreadySent: ["onboarding_patients", "onboarding_booking"],
      now: onDay(7),
    }),
    "onboarding_profile",
  );
  assert.equal(
    decideOnboardingEmail({ ...base, alreadySent: [...ONBOARDING_EMAIL_KINDS], now: onDay(8) }),
    null,
  );
});

test("las ventanas tienen margen y después se cierran", () => {
  assert.equal(decideOnboardingEmail({ ...base, now: onDay(2) }), "onboarding_patients");
  assert.equal(decideOnboardingEmail({ ...base, now: onDay(5) }), "onboarding_booking");
  assert.equal(decideOnboardingEmail({ ...base, now: onDay(6) }), null);
  assert.equal(decideOnboardingEmail({ ...base, now: onDay(10) }), "onboarding_profile");
  assert.equal(decideOnboardingEmail({ ...base, now: onDay(11) }), null);
});

test("lo que ya hizo no se le pide", () => {
  const withPatients = getActivationSteps({ ...nothingDone, patientCount: 2 });
  assert.equal(decideOnboardingEmail({ ...base, now: onDay(1), steps: withPatients }), null);

  const linkShared = getActivationSteps({
    ...nothingDone,
    bookingLinkSharedAt: "2026-12-03T12:00:00Z",
    hasAvailability: true,
  });
  assert.equal(decideOnboardingEmail({ ...base, now: onDay(3), steps: linkShared }), null);

  // Con horarios pero sin compartir: igual sale el mail del link.
  const onlyAvailability = getActivationSteps({ ...nothingDone, hasAvailability: true });
  assert.equal(
    decideOnboardingEmail({ ...base, now: onDay(3), steps: onlyAvailability }),
    "onboarding_booking",
  );

  const withProfile = getActivationSteps({ ...nothingDone, hasPublicProfile: true });
  assert.equal(decideOnboardingEmail({ ...base, now: onDay(7), steps: withProfile }), null);
});

test("si completó todo no se manda nada", () => {
  const steps = getActivationSteps(allDone);
  for (const day of [1, 3, 7]) {
    assert.equal(decideOnboardingEmail({ ...base, now: onDay(day), steps }), null);
  }
});

test("solo kinesiólogos y consultorios; nunca recepción", () => {
  assert.equal(
    decideOnboardingEmail({ ...base, accountType: "CONSULTORIO", now: onDay(1) }),
    "onboarding_patients",
  );
  assert.equal(decideOnboardingEmail({ ...base, accountType: "RECEPCION", now: onDay(1) }), null);
  assert.equal(decideOnboardingEmail({ ...base, accountType: null, now: onDay(1) }), null);
});

test("cuentas creadas antes de la salida de la secuencia no reciben nada", () => {
  const before = new Date(Date.parse(ONBOARDING_START_AT) - 60000).toISOString();
  assert.equal(
    decideOnboardingEmail({ ...base, createdAt: before, now: new Date(Date.parse(before) + 86400000) }),
    null,
  );
  assert.equal(decideOnboardingEmail({ ...base, createdAt: null, now: onDay(1) }), null);
});

test("no se cruza con los avisos de vencimiento de la prueba", () => {
  // Prueba que vence en 10 días: ya hablan los avisos de la prueba.
  const trialEndsAt = new Date(onDay(1).getTime() + 10 * 86400000).toISOString();
  assert.equal(decideOnboardingEmail({ ...base, now: onDay(1), trialEndsAt }), null);
});

test("textos: CTA a la pantalla de cada paso y sin negritas en el texto plano", () => {
  const input = { accountType: "KINESIOLOGO", baseUrl: "https://www.kineflow.ar/", firstName: "Ana", hasAvailability: false };
  const patients = buildOnboardingEmail("onboarding_patients", input);
  assert.equal(patients.ctaUrl, "https://www.kineflow.ar/dashboard/pacientes");
  assert.match(patients.paragraphs[0], /Hola, Ana\./);
  assert.doesNotMatch(patients.text, /\*\*/);

  const booking = buildOnboardingEmail("onboarding_booking", input);
  assert.equal(booking.ctaUrl, "https://www.kineflow.ar/dashboard/disponibilidad");
  assert.match(booking.subject, /horarios/);

  const linkOnly = buildOnboardingEmail("onboarding_booking", { ...input, hasAvailability: true });
  assert.match(linkOnly.subject, /link/);

  const clinic = buildOnboardingEmail("onboarding_booking", { ...input, accountType: "CONSULTORIO" });
  assert.equal(clinic.ctaUrl, "https://www.kineflow.ar/dashboard/equipo");

  const profile = buildOnboardingEmail("onboarding_profile", { ...input, firstName: "" });
  assert.equal(profile.ctaUrl, "https://www.kineflow.ar/dashboard/configuracion#perfil");
  assert.equal(profile.paragraphs[0], "Hola.");
});

test("el check de la migración coincide con los tipos de mail", () => {
  const sql = readFileSync(
    new URL("../supabase/migrations/202612010055_onboarding_emails.sql", import.meta.url),
    "utf8",
  );
  for (const kind of ONBOARDING_EMAIL_KINDS) {
    assert.match(sql, new RegExp(`'${kind}'`));
  }
  assert.match(sql, /'10 13 \* \* \*'/);
  assert.match(sql, /\/api\/cron\/onboarding-emails/);
});
