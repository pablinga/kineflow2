import assert from "node:assert/strict";
import test from "node:test";
import { interpretReminderClaim } from "../src/lib/appointment-reminders.ts";

test("sin error el claim es de esta corrida", () => {
  assert.equal(interpretReminderClaim(null), "claimed");
  assert.equal(interpretReminderClaim(undefined), "claimed");
});

test("violación de unicidad: otra corrida ya lo reclamó", () => {
  assert.equal(interpretReminderClaim({ code: "23505" }), "taken");
});

test("cualquier otro error: no se envía", () => {
  assert.equal(interpretReminderClaim({ code: "42501" }), "error");
  assert.equal(interpretReminderClaim({}), "error");
});
