import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  argentinaDateTimeToIso,
  formatArgentinaTime,
  getArgentinaDateTimeParts,
  toArgentinaDateValue,
  tryArgentinaDateTimeToIso,
} from "../src/lib/dates.ts";

const zone = process.env.TZ || "(zona del sistema)";

function test(name, fn) {
  fn();
  console.log(`ok - [${zone}] ${name}`);
}

test("fecha y hora de Argentina a ISO en UTC (UTC-3)", () => {
  assert.equal(argentinaDateTimeToIso("2026-11-30", "10:00"), "2026-11-30T13:00:00.000Z");
  assert.equal(argentinaDateTimeToIso("2026-11-30", "09:30:00"), "2026-11-30T12:30:00.000Z");
  // 21:00 en adelante ya es el día siguiente en UTC.
  assert.equal(argentinaDateTimeToIso("2026-11-30", "21:00"), "2026-12-01T00:00:00.000Z");
  assert.equal(argentinaDateTimeToIso("2026-12-31", "23:59"), "2027-01-01T02:59:00.000Z");
  assert.equal(argentinaDateTimeToIso("2026-01-01", "00:00"), "2026-01-01T03:00:00.000Z");
  // Invierno: Argentina no tiene horario de verano.
  assert.equal(argentinaDateTimeToIso("2026-07-15", "08:00"), "2026-07-15T11:00:00.000Z");
});

test("rechaza fechas u horas inválidas", () => {
  for (const [date, time] of [
    ["2026-02-31", "10:00"],
    ["2026-13-01", "10:00"],
    ["2026-11-30", "24:00"],
    ["2026-11-30", "10:60"],
    ["30/11/2026", "10:00"],
    ["2026-11-30", ""],
    ["", "10:00"],
    ["2026-11-30", "9:00"],
  ]) {
    assert.throws(() => argentinaDateTimeToIso(date, time), /inválida/);
    assert.equal(tryArgentinaDateTimeToIso(date, time), null);
  }
  assert.equal(tryArgentinaDateTimeToIso("2026-11-30", "10:00"), "2026-11-30T13:00:00.000Z");
});

test("ISO a fecha, hora, día de semana y minutos en Argentina", () => {
  assert.deepEqual(getArgentinaDateTimeParts("2026-12-01T00:30:00.000Z"), {
    date: "2026-11-30",
    minutesOfDay: 21 * 60 + 30,
    time: "21:30",
    weekday: 1, // lunes
  });
  assert.deepEqual(getArgentinaDateTimeParts(new Date("2026-11-29T03:00:00Z")), {
    date: "2026-11-29",
    minutesOfDay: 0,
    time: "00:00",
    weekday: 0, // domingo
  });
  assert.equal(formatArgentinaTime("2026-11-30T13:05:00Z"), "10:05");
  assert.equal(toArgentinaDateValue(new Date("2026-12-01T02:59:00Z")), "2026-11-30");
  assert.throws(() => getArgentinaDateTimeParts("no es fecha"), /inválida/);
});

test("ida y vuelta sin corrimiento todo el año", () => {
  for (let day = 0; day < 366; day += 7) {
    const base = new Date(Date.UTC(2026, 0, 1 + day));
    const date = base.toISOString().slice(0, 10);

    for (const time of ["00:00", "07:45", "12:00", "20:59", "21:00", "23:30"]) {
      const parts = getArgentinaDateTimeParts(argentinaDateTimeToIso(date, time));
      assert.equal(parts.date, date);
      assert.equal(parts.time, time);
    }
  }
});

// Las mismas pruebas con el proceso en otras zonas: el resultado no puede
// depender de la zona del navegador ni del servidor (Vercel en sfo1).
if (!process.env.KF_TZ_CHILD) {
  const file = fileURLToPath(import.meta.url);

  for (const tz of ["America/Los_Angeles", "UTC", "Asia/Tokyo", "America/Argentina/Buenos_Aires"]) {
    const result = spawnSync(
      process.execPath,
      ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", file],
      { encoding: "utf8", env: { ...process.env, KF_TZ_CHILD: "1", TZ: tz } },
    );

    assert.equal(result.status, 0, `falló con TZ=${tz}:\n${result.stdout}\n${result.stderr}`);
    process.stdout.write(result.stdout);
  }
}
