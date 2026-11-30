import assert from "node:assert/strict";
import { buildWhatsAppConsentPatch, isUsableE164 } from "../src/lib/whatsapp-consent.ts";

function test(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

const now = new Date("2026-11-30T15:00:00.000Z");

test("sin elección no se tocan las columnas", () => {
  assert.equal(buildWhatsAppConsentPatch({ choice: undefined, now, phone: "11 5555 1234" }), null);
});

test("con consentimiento normaliza el celular y guarda la fecha", () => {
  const patch = buildWhatsAppConsentPatch({ choice: "true", now, phone: "011 15 5555-1234" });
  assert.equal(patch.whatsapp_consent, true);
  assert.equal(patch.whatsapp_consent_at, now.toISOString());
  assert.ok(isUsableE164(patch.phone_e164));
  assert.match(patch.phone_e164, /^\+54/);
});

test("sin teléfono válido no deja activar", () => {
  assert.throws(() => buildWhatsAppConsentPatch({ choice: "true", now, phone: "" }), /celular/);
  assert.throws(() => buildWhatsAppConsentPatch({ choice: "true", now, phone: "123" }), /celular/);
});

test("conserva la fecha original si ya había consentimiento para el mismo número", () => {
  const previous = { consent: true, consentAt: "2026-10-01T10:00:00.000Z", phoneChanged: false };
  assert.equal(
    buildWhatsAppConsentPatch({ choice: "true", now, phone: "11 5555 1234", previous }).whatsapp_consent_at,
    "2026-10-01T10:00:00.000Z",
  );
  assert.equal(
    buildWhatsAppConsentPatch({ choice: "true", now, phone: "11 5555 1234", previous: { ...previous, phoneChanged: true } })
      .whatsapp_consent_at,
    now.toISOString(),
  );
});

test("quitar el consentimiento lo borra", () => {
  assert.deepEqual(buildWhatsAppConsentPatch({ choice: "false", now, phone: "11 5555 1234" }), {
    phone_e164: null,
    whatsapp_consent: false,
    whatsapp_consent_at: null,
  });
});

test("formato E.164 usable", () => {
  assert.equal(isUsableE164("+5491155551234"), true);
  assert.equal(isUsableE164("+54123"), false);
  assert.equal(isUsableE164("5491155551234"), false);
});
