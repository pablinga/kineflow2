import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  FALLBACK_ARGENTINA_HOLIDAYS,
  getFallbackHolidayDates,
  getHolidaysInRange,
  parseHolidayRows,
  toHolidayDateSet,
} from "../src/lib/holidays.ts";

test("rango: incluye los extremos, ordena y no repite", () => {
  assert.deepEqual(
    getHolidaysInRange(["2026-12-25", "2026-12-07", "2026-12-08", "2026-12-08"], "2026-12-01", "2026-12-25"),
    ["2026-12-07", "2026-12-08", "2026-12-25"],
  );
  assert.deepEqual(getHolidaysInRange(getFallbackHolidayDates(), "2026-01-02", "2026-02-15"), []);
});

test("filas de la tabla: fechas válidas o null para usar el respaldo", () => {
  assert.deepEqual(
    parseHolidayRows([{ date: "2027-01-01" }, { date: "2026-12-25" }, { date: "mal" }, null]),
    ["2026-12-25", "2027-01-01"],
  );
  assert.equal(parseHolidayRows([]), null);
  assert.equal(parseHolidayRows(null), null);
  assert.equal(parseHolidayRows([{ date: 20260101 }]), null);
});

test("respaldo: fechas únicas, tipos válidos y 2026/2027 cargados", () => {
  const dates = getFallbackHolidayDates();
  assert.equal(toHolidayDateSet(FALLBACK_ARGENTINA_HOLIDAYS).size, dates.length);
  for (const holiday of FALLBACK_ARGENTINA_HOLIDAYS) {
    assert.match(holiday.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(["inamovible", "trasladable", "puente", "otro"].includes(holiday.kind));
    assert.ok(holiday.name.length > 0);
  }
  assert.ok(dates.includes("2026-12-07"));
  assert.ok(dates.includes("2027-12-25"));
});

test("la migración carga exactamente la lista de respaldo", () => {
  const sql = readFileSync(
    new URL("../supabase/migrations/202612010112_holidays.sql", import.meta.url),
    "utf8",
  );
  const seeded = Array.from(
    sql.matchAll(/\('(\d{4}-\d{2}-\d{2})', '((?:[^']|'')+)', '(\w+)'\)/g),
    ([, date, name, kind]) => ({ date, kind, name: name.replaceAll("''", "'") }),
  );
  assert.deepEqual(
    seeded.sort((a, b) => a.date.localeCompare(b.date)),
    [...FALLBACK_ARGENTINA_HOLIDAYS].sort((a, b) => a.date.localeCompare(b.date)),
  );
});
