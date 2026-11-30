import assert from "node:assert/strict";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  isValidPassword,
  validatePassword,
} from "../src/lib/password-policy.ts";

function test(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

test("contraseña: mínimo 8, letra y número, máximo 72", () => {
  assert.equal(PASSWORD_MIN_LENGTH, 8);
  assert.equal(PASSWORD_MAX_LENGTH, 72);
  assert.match(validatePassword("abc123"), /al menos 8 caracteres/);
  assert.match(validatePassword(undefined), /al menos 8 caracteres/);
  assert.match(validatePassword(12345678), /al menos 8 caracteres/);
  assert.match(validatePassword("abcdefgh"), /una letra y un número/);
  assert.match(validatePassword("12345678"), /una letra y un número/);
  assert.match(validatePassword(`a1${"x".repeat(71)}`), /hasta 72/);
  assert.equal(validatePassword("kinesio2026"), "");
  assert.equal(validatePassword("Ñandú1234"), "");
  assert.equal(validatePassword(`a1${"x".repeat(70)}`), "");
  assert.equal(isValidPassword("clave1234"), true);
  assert.equal(isValidPassword("clavelarga"), false);
});
