import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  formatLockDeadline,
  isClinicalRecordLocked,
  lockDeadline,
} from "../src/lib/clinical-record-lock.ts";

const created = "2026-11-30T12:00:00.000Z";

test("dentro de las 24 h se puede corregir", () => {
  assert.equal(isClinicalRecordLocked(created, "2026-11-30T12:00:00.000Z"), false);
  assert.equal(isClinicalRecordLocked(created, "2026-12-01T11:59:59.000Z"), false);
});

test("a las 24 h justas queda cerrado", () => {
  assert.equal(isClinicalRecordLocked(created, "2026-12-01T12:00:00.000Z"), true);
  assert.equal(isClinicalRecordLocked(created, "2026-12-05T00:00:00.000Z"), true);
});

test("sin fecha válida se considera cerrado", () => {
  assert.equal(isClinicalRecordLocked(null), true);
  assert.equal(isClinicalRecordLocked(""), true);
  assert.equal(isClinicalRecordLocked("no es fecha"), true);
  assert.equal(lockDeadline(undefined), null);
  assert.equal(formatLockDeadline(null), "");
});

test("lockDeadline suma 24 h y se muestra en hora de Argentina", () => {
  assert.equal(lockDeadline(created)?.toISOString(), "2026-12-01T12:00:00.000Z");
  // 12:00 UTC = 09:00 en Argentina.
  assert.equal(formatLockDeadline(created), "01/12/2026 a las 09:00");
  // 02:30 UTC del 1/12 = 23:30 del 30/11 en Argentina.
  assert.equal(formatLockDeadline("2026-11-30T02:30:00.000Z"), "30/11/2026 a las 23:30");
});

test("la migración bloquea las dos tablas y registra los cambios", () => {
  const sql = readFileSync(
    new URL("../supabase/migrations/202612010080_clinical_record_integrity.sql", import.meta.url),
    "utf8",
  );
  assert.match(sql, /interval '24 hours'/);
  assert.match(sql, /before update or delete on public\.evolutions/);
  assert.match(sql, /before update or delete on public\.patient_evaluations/);
  assert.match(sql, /after update or delete on public\.evolutions/);
  assert.match(sql, /after update or delete on public\.patient_evaluations/);
  assert.match(sql, /create table if not exists public\.clinical_record_changes/);
});
