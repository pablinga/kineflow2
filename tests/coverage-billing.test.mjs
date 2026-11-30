import assert from "node:assert/strict";
import {
  buildCoverageSettlement,
  coverageBillableAmount,
  getPatientChargeAmount,
  isPatientChargeable,
  parseCopayInput,
  toExcelSheetName,
} from "../src/lib/coverage-billing.ts";
import {
  buildAttendanceSheetRows,
  getMonthRange,
  parseAttendanceSheetParams,
} from "../src/lib/attendance-sheet.ts";

function test(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

test("particular: se cobra la sesión, como siempre", () => {
  assert.equal(isPatientChargeable({ paymentType: "PARTICULAR" }), true);
  assert.equal(isPatientChargeable({}), true);
  assert.equal(getPatientChargeAmount({ paymentType: "PARTICULAR", sessionAmount: 20000, copayAmount: 3000 }), 20000);
});

test("obra social sin coseguro: no se le cobra al paciente", () => {
  assert.equal(isPatientChargeable({ paymentType: "OBRA_SOCIAL", copayAmount: null }), false);
  assert.equal(isPatientChargeable({ paymentType: "ART", copayAmount: 0 }), false);
  assert.equal(getPatientChargeAmount({ paymentType: "OBRA_SOCIAL", sessionAmount: 15000, copayAmount: null }), 0);
});

test("obra social con coseguro: se cobra el coseguro", () => {
  assert.equal(isPatientChargeable({ paymentType: "OBRA_SOCIAL", copayAmount: 2500 }), true);
  assert.equal(getPatientChargeAmount({ paymentType: "OBRA_SOCIAL", sessionAmount: 15000, copayAmount: 2500 }), 2500);
});

test("a facturar por sesión = valor − coseguro, nunca negativo", () => {
  assert.equal(coverageBillableAmount(15000, 2500), 12500);
  assert.equal(coverageBillableAmount(15000, null), 15000);
  assert.equal(coverageBillableAmount(1000, 2500), 0);
});

test("campo de coseguro: vacío o 0 = sin coseguro, negativo inválido", () => {
  assert.equal(parseCopayInput(""), null);
  assert.equal(parseCopayInput("0"), null);
  assert.equal(parseCopayInput("2500,5"), 2500.5);
  assert.equal(parseCopayInput("-1"), undefined);
  assert.equal(parseCopayInput("abc"), undefined);
});

function appt(overrides = {}) {
  return {
    appointmentId: "a1",
    copayAmount: null,
    date: "03/11/2026",
    memberNumber: "123",
    patientDocument: "30111222",
    patientId: "p1",
    patientName: "Ana",
    paymentType: "OBRA_SOCIAL",
    providerId: "os1",
    scheduledAt: "2026-11-03T13:00:00Z",
    sessionAmount: 10000,
    statusCode: "attended",
    ...overrides,
  };
}

test("rendición: una hoja por prestador, fila por paciente y orden", () => {
  const sheets = buildCoverageSettlement({
    appointments: [
      appt({ appointmentId: "a1", copayAmount: 2000 }),
      appt({ appointmentId: "a2", date: "05/11/2026", scheduledAt: "2026-11-05T13:00:00Z", copayAmount: 2000 }),
      appt({ appointmentId: "a3", statusCode: "no_show" }),
      appt({ appointmentId: "a4", paymentType: "PARTICULAR" }),
      appt({ appointmentId: "a5", patientId: "p2", patientName: "Beto", paymentType: "ART", providerId: "art1" }),
      appt({ appointmentId: "a6", patientId: "p3", patientName: "Carla" }),
    ],
    getOrderInfo: (id) => (id === "a1" || id === "a2" ? { orderNumber: "ORD-1", sessionLabel: "" } : null),
    providers: {
      art: [{ copayAmount: null, id: "art1", name: "ART Uno", sessionPrice: 18000 }],
      insurance: [{ copayAmount: 1500, id: "os1", name: "OSDE", sessionPrice: 12000 }],
    },
  });

  assert.deepEqual(sheets.map((sheet) => sheet.providerName), ["ART Uno", "OSDE"]);
  const osde = sheets[1];
  assert.equal(osde.sessionCount, 3);
  assert.equal(osde.rows.length, 2);
  const ana = osde.rows.find((row) => row.patientName === "Ana");
  assert.equal(ana.orderNumber, "ORD-1");
  assert.equal(ana.sessionCount, 2);
  assert.deepEqual(ana.dates, ["03/11/2026", "05/11/2026"]);
  // Valor del prestador (12000) − coseguro guardado en el turno (2000).
  assert.equal(ana.sessionPrice, 12000);
  assert.equal(ana.copayPerSession, 2000);
  assert.equal(ana.billableTotal, 20000);
  // Turno sin copia de coseguro → coseguro actual del prestador (1500).
  const carla = osde.rows.find((row) => row.patientName === "Carla");
  assert.equal(carla.billableTotal, 10500);
  assert.equal(osde.billableTotal, 30500);
  assert.equal(sheets[0].billableTotal, 18000);
});

test("rendición: sin precio del prestador usa el monto del turno", () => {
  const [sheet] = buildCoverageSettlement({
    appointments: [appt({ sessionAmount: 9000 })],
    providers: { art: [], insurance: [{ copayAmount: null, id: "os1", name: "IOMA", sessionPrice: null }] },
  });
  assert.equal(sheet.billableTotal, 9000);
});

test("nombres de hoja de Excel válidos y únicos", () => {
  const used = new Set();
  assert.equal(toExcelSheetName("OSDE", used), "OSDE");
  assert.equal(toExcelSheetName("osde", used), "osde (2)");
  assert.equal(toExcelSheetName("Swiss/Medical: [plan]", used), "Swiss Medical plan");
  assert.equal(toExcelSheetName("x".repeat(40), used).length, 31);
});

function sheetAppt(overrides = {}) {
  return {
    date: "2026-11-03",
    id: "a1",
    paymentType: "OBRA_SOCIAL",
    providerId: "os1",
    scheduledAt: "2026-11-03T13:00:00Z",
    signaturePath: null,
    status: "attended",
    ...overrides,
  };
}

test("planilla por período: asistidas del prestador, numeradas por fecha", () => {
  const rows = buildAttendanceSheetRows({
    appointments: [
      sheetAppt({ id: "b", date: "2026-11-10", scheduledAt: "2026-11-10T13:00:00Z", signaturePath: "x.png" }),
      sheetAppt({ id: "a" }),
      sheetAppt({ id: "c", status: "pending", date: "2026-11-12", scheduledAt: "2026-11-12T13:00:00Z" }),
      sheetAppt({ id: "d", providerId: "os2" }),
      sheetAppt({ id: "e", date: "2026-12-01", scheduledAt: "2026-12-01T13:00:00Z" }),
    ],
    filter: { coverage: "OBRA_SOCIAL", from: "2026-11-01", kind: "period", providerId: "os1", to: "2026-11-30" },
  });
  assert.deepEqual(rows.map((row) => [row.appointmentId, row.sessionNumber]), [["a", 1], ["b", 2]]);
  assert.equal(rows[1].signaturePath, "x.png");
});

test("planilla por orden: solo lo que cubre la orden, con su número de sesión", () => {
  const info = {
    a: { kind: "covered", orderId: "o1", sessionNumber: 3 },
    b: { kind: "covered", orderId: "o2", sessionNumber: 1 },
    c: { kind: "exceeded", orderId: "o1" },
  };
  const rows = buildAttendanceSheetRows({
    appointments: [sheetAppt({ id: "a" }), sheetAppt({ id: "b" }), sheetAppt({ id: "c" })],
    filter: { kind: "order", orderId: "o1" },
    orderInfo: (id) => info[id],
  });
  assert.deepEqual(rows.map((row) => [row.appointmentId, row.sessionNumber]), [["a", 3]]);
});

test("parámetros de la planilla", () => {
  assert.deepEqual(parseAttendanceSheetParams({ orden: "o1" }), { kind: "order", orderId: "o1" });
  assert.equal(parseAttendanceSheetParams({ cobertura: "OBRA_SOCIAL", prestador: "x", desde: "2026-11-30", hasta: "2026-11-01" }), null);
  assert.equal(parseAttendanceSheetParams({ cobertura: "OTRA", prestador: "x", desde: "2026-11-01", hasta: "2026-11-30" }), null);
  assert.deepEqual(
    parseAttendanceSheetParams({ cobertura: "ART", prestador: "x", desde: "2026-11-01", hasta: "2026-11-30" }),
    { coverage: "ART", from: "2026-11-01", kind: "period", providerId: "x", to: "2026-11-30" },
  );
  assert.deepEqual(getMonthRange("2026-02-14"), { from: "2026-02-01", to: "2026-02-28" });
});
