import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  addDaysToDateValue,
  argentinaDateTimeToIso,
  calendarDateToValue,
  dateValueToCalendarDate,
  formatArgentinaDate,
  formatArgentinaTime,
  getArgentinaCalendarDate,
  getArgentinaDateKey,
  getArgentinaDayRange,
  getArgentinaHour,
  getArgentinaMinutesOfDay,
  getArgentinaMonthRange,
  getArgentinaTodayCalendarDate,
  getArgentinaWeekRange,
  getMonthStartDateValue,
  getNextMonthStartDateValue,
  getWeekStartDateValue,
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

test("clave de día de Argentina de un ISO", () => {
  // 23:30 de Argentina del 30/11 ya es 1/12 en UTC y en Tokio.
  assert.equal(getArgentinaDateKey("2026-12-01T02:30:00.000Z"), "2026-11-30");
  assert.equal(getArgentinaDateKey("2026-12-01T03:00:00.000Z"), "2026-12-01");
  assert.equal(getArgentinaDateKey(new Date("2026-11-30T03:00:00Z")), "2026-11-30");
  assert.equal(getArgentinaDateKey(Date.parse("2026-11-30T02:59:59Z")), "2026-11-29");
  assert.equal(toArgentinaDateValue("2026-12-01T02:30:00.000Z"), "2026-11-30");
});

test("minutos y hora desde la medianoche de Argentina", () => {
  assert.equal(getArgentinaMinutesOfDay("2026-11-30T10:45:00Z"), 7 * 60 + 45);
  assert.equal(getArgentinaMinutesOfDay("2026-12-01T00:15:00Z"), 21 * 60 + 15);
  assert.equal(getArgentinaMinutesOfDay("2026-11-30T03:00:00Z"), 0);
  assert.equal(getArgentinaHour("2026-11-30T10:45:00Z"), 7);
  assert.equal(getArgentinaHour("2026-12-01T02:59:00Z"), 23);
});

test("aritmética de fechas YYYY-MM-DD (semana lunes a domingo, mes)", () => {
  assert.equal(addDaysToDateValue("2026-12-31", 1), "2027-01-01");
  assert.equal(addDaysToDateValue("2026-03-01", -1), "2026-02-28");
  assert.equal(addDaysToDateValue("2028-02-28", 1), "2028-02-29");
  assert.equal(getWeekStartDateValue("2026-11-30"), "2026-11-30"); // lunes
  assert.equal(getWeekStartDateValue("2026-12-06"), "2026-11-30"); // domingo
  assert.equal(getWeekStartDateValue("2026-11-28"), "2026-11-23"); // sábado
  assert.equal(getWeekStartDateValue("2027-01-01"), "2026-12-28");
  assert.equal(getMonthStartDateValue("2026-11-30"), "2026-11-01");
  assert.equal(getNextMonthStartDateValue("2026-12-15"), "2027-01-01");
});

test("desde/hasta de día, semana y mes en hora de Argentina", () => {
  assert.deepEqual(getArgentinaDayRange("2026-11-30"), {
    from: "2026-11-30T03:00:00.000Z",
    to: "2026-12-01T03:00:00.000Z",
  });
  assert.deepEqual(getArgentinaWeekRange("2026-12-03"), {
    from: "2026-11-30T03:00:00.000Z",
    to: "2026-12-07T03:00:00.000Z",
  });
  assert.deepEqual(getArgentinaMonthRange("2026-12-31"), {
    from: "2026-12-01T03:00:00.000Z",
    to: "2027-01-01T03:00:00.000Z",
  });
  // Un turno a las 23:30 del último día del mes entra en ese mes.
  const lateTurn = argentinaDateTimeToIso("2026-11-30", "23:30");
  const november = getArgentinaMonthRange("2026-11-10");
  assert.ok(lateTurn >= november.from && lateTurn < november.to);
});

test("fechas de calendario de la agenda (medianoche local con el día de Argentina)", () => {
  const day = dateValueToCalendarDate("2026-11-30");
  assert.equal(day.getFullYear(), 2026);
  assert.equal(day.getMonth(), 10);
  assert.equal(day.getDate(), 30);
  assert.equal(day.getDay(), 1); // lunes, en cualquier zona
  assert.equal(calendarDateToValue(day), "2026-11-30");
  // 00:30 UTC del 1/12 = 21:30 del 30/11 en Argentina.
  assert.equal(calendarDateToValue(getArgentinaCalendarDate("2026-12-01T00:30:00Z")), "2026-11-30");
  assert.equal(
    calendarDateToValue(getArgentinaTodayCalendarDate(new Date("2026-12-01T02:00:00Z"))),
    "2026-11-30",
  );
  assert.equal(formatArgentinaDate("2026-12-01T02:00:00Z"), "30/11/2026");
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
