import assert from "node:assert/strict";
import {
  DEFAULT_REDIRECT_PATH,
  getSafeRedirectPath,
} from "../src/lib/safe-redirect.ts";

function test(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

test("acepta rutas internas relativas", () => {
  assert.equal(getSafeRedirectPath("/dashboard"), "/dashboard");
  assert.equal(getSafeRedirectPath("/dashboard/planes"), "/dashboard/planes");
  assert.equal(
    getSafeRedirectPath("/dashboard/turnos?vista=dia#hoy"),
    "/dashboard/turnos?vista=dia#hoy",
  );
  assert.equal(
    getSafeRedirectPath("/dashboard/pacientes/abc%20def"),
    "/dashboard/pacientes/abc%20def",
  );
  assert.equal(getSafeRedirectPath("  /dashboard  "), "/dashboard");
});

test("vacío o no string cae al dashboard", () => {
  assert.equal(DEFAULT_REDIRECT_PATH, "/dashboard");
  for (const value of [null, undefined, "", "   ", 42, {}, ["/x"]]) {
    assert.equal(getSafeRedirectPath(value), "/dashboard");
  }
});

test("rechaza otras webs, esquemas y rutas protocolo-relativas", () => {
  const attacks = [
    "https://evil.com",
    "http://evil.com/dashboard",
    "//evil.com",
    "///evil.com",
    "/\\evil.com",
    "\\\\evil.com",
    "/\\/evil.com",
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "evil.com",
    "dashboard",
    "../dashboard",
    "/\t/evil.com",
    "/\n/evil.com",
    "/\r\n/evil.com",
    "/dashboard\u0000",
    "/dashboard\u007f",
    `/${"a".repeat(3000)}`,
  ];

  for (const value of attacks) {
    assert.equal(getSafeRedirectPath(value), "/dashboard", JSON.stringify(value));
  }
});

test("respeta un fallback propio", () => {
  assert.equal(getSafeRedirectPath("//evil.com", "/login"), "/login");
});
