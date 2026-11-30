import assert from "node:assert/strict";
import {
  ATTENDANCE_CLOCK_SKEW_MS,
  decideStatusChange,
  parseStatusChangeRequest,
} from "../src/lib/appointment-status-rules.ts";

function test(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

const ID = "3f1c2a9e-5b7d-4c8e-9f10-112233445566";
const NOW = Date.parse("2026-11-30T15:00:00Z");
const PAST = "2026-11-30T13:00:00Z";
const FUTURE = "2026-12-01T13:00:00Z";

function request(status, extra = {}) {
  const parsed = parseStatusChangeRequest({ appointmentId: ID, status, ...extra });
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return parsed.request;
}

function context(overrides = {}) {
  return {
    actor: { membershipRole: "ADMIN", userId: "owner", ...(overrides.actor ?? {}) },
    appointment:
      overrides.appointment === null
        ? null
        : {
            appointmentOrigin: "independent",
            ownerId: "owner",
            scheduledAt: PAST,
            status: "pending",
            workspaceId: "ws",
            ...(overrides.appointment ?? {}),
          },
    now: NOW,
    workspaceType: overrides.workspaceType ?? "PERSONAL",
  };
}

test("body: acepta los estados permitidos y normaliza cancelledBy", () => {
  for (const status of ["pending", "attended", "cancelled", "no_show", "rescheduled"]) {
    assert.equal(request(status).status, status);
  }
  assert.equal(request("cancelled").cancelledBy, "professional");
  assert.equal(request("cancelled", { cancelledBy: "patient" }).cancelledBy, "patient");
  assert.equal(request("attended", { appointmentId: ID.toUpperCase() }).appointmentId, ID);
});

test("body: rechaza con 400 lo que no corresponde", () => {
  const cases = [
    [null, /formato/],
    ["texto", /formato/],
    [[], /formato/],
    [{ status: "attended" }, /Faltan datos/],
    [{ appointmentId: ID }, /Faltan datos/],
    [{ appointmentId: "123", status: "attended" }, /identificador/],
    [{ appointmentId: `${ID}' or 1=1`, status: "attended" }, /identificador/],
    [{ appointmentId: 42, status: "attended" }, /identificador/],
    [{ appointmentId: ID, status: "awaiting_payment" }, /seña/],
    [{ appointmentId: ID, status: "confirmed" }, /no es válido/],
    [{ appointmentId: ID, status: "completed" }, /no es válido/],
    [{ appointmentId: ID, status: "ATTENDED" }, /no es válido/],
    [{ appointmentId: ID, status: "cancelled", cancelledBy: "admin" }, /quién cancela/],
  ];

  for (const [body, message] of cases) {
    const parsed = parseStatusChangeRequest(body);
    assert.equal(parsed.ok, false, JSON.stringify(body));
    assert.equal(parsed.httpStatus, 400);
    assert.match(parsed.error, message);
  }
});

test("turno inexistente → 404", () => {
  const decision = decideStatusChange(request("attended"), context({ appointment: null }));
  assert.deepEqual(decision.ok, false);
  assert.equal(decision.httpStatus, 404);
});

test("dueño del turno particular puede cambiar cualquier estado permitido", () => {
  for (const status of ["pending", "attended", "cancelled", "no_show", "rescheduled"]) {
    assert.deepEqual(
      decideStatusChange(request(status), context({ actor: { membershipRole: null } })),
      { ok: true },
    );
  }
});

test("usuario de otro espacio → 404; del mismo espacio sin permiso → 403", () => {
  const stranger = decideStatusChange(
    request("attended"),
    context({ actor: { membershipRole: null, userId: "otro" } }),
  );
  assert.equal(stranger.httpStatus, 404);

  const teamMember = decideStatusChange(
    request("attended"),
    context({
      actor: { membershipRole: "KINESIOLOGO", userId: "otro" },
      appointment: { appointmentOrigin: "clinic" },
      workspaceType: "CLINICA",
    }),
  );
  assert.equal(teamMember.httpStatus, 403);
});

test("staff: ADMIN siempre; RECEPCION solo en clínicas", () => {
  assert.deepEqual(
    decideStatusChange(
      request("cancelled"),
      context({ actor: { membershipRole: "RECEPCION", userId: "rec" }, workspaceType: "CLINICA" }),
    ),
    { ok: true },
  );
  assert.equal(
    decideStatusChange(
      request("cancelled"),
      context({ actor: { membershipRole: "RECEPCION", userId: "rec" }, workspaceType: "PERSONAL" }),
    ).httpStatus,
    403,
  );
  assert.deepEqual(
    decideStatusChange(request("pending"), context({ actor: { membershipRole: "ADMIN", userId: "adm" } })),
    { ok: true },
  );
});

test("turno de clínica: el profesional solo marca asistencia, y solo si sigue en el equipo", () => {
  const clinic = {
    actor: { membershipRole: "KINESIOLOGO", userId: "owner" },
    appointment: { appointmentOrigin: "clinic" },
    workspaceType: "CLINICA",
  };

  assert.deepEqual(decideStatusChange(request("attended"), context(clinic)), { ok: true });
  assert.deepEqual(decideStatusChange(request("no_show"), context(clinic)), { ok: true });

  for (const status of ["pending", "cancelled", "rescheduled"]) {
    const decision = decideStatusChange(request(status), context(clinic));
    assert.equal(decision.httpStatus, 403);
    assert.match(decision.error, /gestiona la clínica/);
  }

  const removed = decideStatusChange(
    request("attended"),
    context({ ...clinic, actor: { membershipRole: null, userId: "owner" } }),
  );
  assert.equal(removed.httpStatus, 403);
  assert.match(removed.error, /equipo/);

  // El staff de la clínica sí puede cancelar.
  assert.deepEqual(
    decideStatusChange(
      request("cancelled"),
      context({ ...clinic, actor: { membershipRole: "ADMIN", userId: "adm" } }),
    ),
    { ok: true },
  );
});

test("esperando seña: solo se cancela (409 lo demás)", () => {
  const awaiting = context({ appointment: { status: "awaiting_payment" } });
  assert.deepEqual(decideStatusChange(request("cancelled"), awaiting), { ok: true });
  for (const status of ["attended", "pending", "no_show", "rescheduled"]) {
    assert.equal(decideStatusChange(request(status), awaiting).httpStatus, 409);
  }
});

test("turno futuro: no se marca asistencia ni ausencia (400); sí se cancela o reprograma", () => {
  const future = context({ appointment: { scheduledAt: FUTURE } });
  for (const status of ["attended", "no_show"]) {
    const decision = decideStatusChange(request(status), future);
    assert.equal(decision.httpStatus, 400);
    assert.match(decision.error, /futuro/);
  }
  for (const status of ["cancelled", "pending", "rescheduled"]) {
    assert.deepEqual(decideStatusChange(request(status), future), { ok: true });
  }

  // Margen por diferencia de reloj con el celular.
  const almostNow = new Date(NOW + ATTENDANCE_CLOCK_SKEW_MS - 1000).toISOString();
  assert.deepEqual(
    decideStatusChange(request("attended"), context({ appointment: { scheduledAt: almostNow } })),
    { ok: true },
  );
  const later = new Date(NOW + ATTENDANCE_CLOCK_SKEW_MS + 1000).toISOString();
  assert.equal(
    decideStatusChange(request("attended"), context({ appointment: { scheduledAt: later } })).httpStatus,
    400,
  );
});
