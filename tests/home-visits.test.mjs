import assert from "node:assert/strict";
import {
  MAX_TRAVEL_MINUTES,
  MAX_WAYPOINTS,
  buildBookingAddressNote,
  findTightNeighborVisit,
  findTightTravelGaps,
  formatTravelGapWarning,
  isSameBookingAddress,
  normalizeTravelMinutes,
  overlapsHomeVisitTravel,
  parseBookingHomeVisit,
  buildDirectionsUrl,
  buildHomeVisitRoute,
  buildRouteUrls,
  formatPatientAddress,
  getMapsDestination,
  hasPatientAddress,
  normalizePatientAddress,
} from "../src/lib/home-visits.ts";

function test(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

const rosario = { name: "Rosario", province: "Santa Fe" };
const caba = { name: "Ciudad Autónoma de Buenos Aires", province: "Ciudad Autónoma de Buenos Aires" };

function address(street, extra = {}) {
  return { locality: rosario, notes: "", street, unit: "", ...extra };
}

function params(url) {
  return new URL(url).searchParams;
}

test("normaliza espacios y recorta largos", () => {
  const result = normalizePatientAddress({
    locality: null,
    notes: "  timbre   2  ".padEnd(300, "x"),
    street: "  Av.  Pellegrini   1200 ",
    unit: " 3°  B ",
  });
  assert.equal(result.street, "Av. Pellegrini 1200");
  assert.equal(result.unit, "3° B");
  assert.equal(result.notes.length, 200);
});

test("sin calle no hay dirección", () => {
  assert.equal(hasPatientAddress(null), false);
  assert.equal(hasPatientAddress(address("   ")), false);
  assert.equal(getMapsDestination(address("")), "");
  assert.equal(formatPatientAddress(address("")), "");
});

test("texto visible incluye piso/depto y localidad", () => {
  assert.equal(
    formatPatientAddress(address("Córdoba 1500", { unit: "3° B" })),
    "Córdoba 1500, 3° B · Rosario",
  );
});

test("destino de Maps sin piso/depto, con provincia y país", () => {
  assert.equal(
    getMapsDestination(address("Córdoba 1500", { unit: "3° B" })),
    "Córdoba 1500, Rosario, Santa Fe, Argentina",
  );
  assert.equal(
    getMapsDestination(address("Corrientes 1234", { locality: caba })),
    "Corrientes 1234, Ciudad Autónoma de Buenos Aires, Argentina",
  );
  assert.equal(getMapsDestination(address("Mitre 10", { locality: null })), "Mitre 10, Argentina");
});

test("Cómo llegar codifica la dirección", () => {
  const url = buildDirectionsUrl("Av. San Martín 1200 & 3°, Rosario");
  assert.ok(url.startsWith("https://www.google.com/maps/dir/?api=1&destination="));
  assert.ok(!url.includes(" "));
  assert.ok(url.includes("%26"));
  assert.equal(params(url).get("destination"), "Av. San Martín 1200 & 3°, Rosario");
});

test("recorrido: orden horario, waypoints con | y sin dirección afuera", () => {
  const route = buildHomeVisitRoute([
    { address: address("C 3"), id: "c", patient: "C", scheduledAt: "2026-12-01T12:00:00Z", time: "09:00" },
    { address: address("A 1"), id: "a", patient: "A", scheduledAt: "2026-12-01T10:00:00Z", time: "07:00" },
    { address: null, id: "x", patient: "X", scheduledAt: "2026-12-01T11:00:00Z", time: "08:00" },
    { address: address("B 2"), id: "b", patient: "B", scheduledAt: "2026-12-01T11:30:00Z", time: "08:30" },
  ]);

  assert.deepEqual(route.stops.map((stop) => stop.id), ["a", "b", "c"]);
  assert.deepEqual(route.missing.map((visit) => visit.id), ["x"]);
  assert.equal(route.routeUrls.length, 1);
  const query = params(route.routeUrls[0]);
  assert.equal(query.get("destination"), "C 3, Rosario, Santa Fe, Argentina");
  assert.equal(
    query.get("waypoints"),
    "A 1, Rosario, Santa Fe, Argentina|B 2, Rosario, Santa Fe, Argentina",
  );
  assert.equal(query.get("origin"), null);
  assert.ok(route.routeUrls[0].includes("%7C"));
  assert.equal(params(route.stops[0].directionsUrl).get("destination"), "A 1, Rosario, Santa Fe, Argentina");
});

test("una sola parada: link sin waypoints", () => {
  const [url] = buildRouteUrls(["Uno"]);
  assert.equal(params(url).get("waypoints"), null);
  assert.equal(params(url).get("destination"), "Uno");
});

test("sin paradas no hay links", () => {
  assert.deepEqual(buildRouteUrls([]), []);
  assert.deepEqual(buildHomeVisitRoute([]).routeUrls, []);
});

test("más de 10 paradas: se parte en tramos que siguen desde la anterior", () => {
  const destinations = Array.from({ length: 23 }, (_, index) => `Parada ${index + 1}`);
  const urls = buildRouteUrls(destinations);
  assert.equal(urls.length, 3);

  const first = params(urls[0]);
  assert.equal(first.get("origin"), null);
  assert.equal(first.get("waypoints").split("|").length, MAX_WAYPOINTS);
  assert.equal(first.get("destination"), "Parada 10");

  const second = params(urls[1]);
  assert.equal(second.get("origin"), "Parada 10");
  assert.equal(second.get("waypoints").split("|")[0], "Parada 11");
  assert.equal(second.get("destination"), "Parada 20");

  const third = params(urls[2]);
  assert.equal(third.get("origin"), "Parada 20");
  assert.equal(third.get("waypoints"), "Parada 21|Parada 22");
  assert.equal(third.get("destination"), "Parada 23");
});

test("exactamente 10 paradas entran en un link", () => {
  const urls = buildRouteUrls(Array.from({ length: 10 }, (_, index) => `P${index}`));
  assert.equal(urls.length, 1);
  assert.equal(params(urls[0]).get("waypoints").split("|").length, 9);
});

// --- Margen de traslado ---------------------------------------------------

const at = (hhmm) => `2026-12-02T${hhmm}:00-03:00`;
const visit = (hhmm, extra = {}) => ({
  durationMinutes: 45,
  isHomeVisit: true,
  scheduledAt: at(hhmm),
  ...extra,
});
const ms = (hhmm) => new Date(at(hhmm)).getTime();

test("normaliza el margen de traslado", () => {
  assert.equal(normalizeTravelMinutes(null), 0);
  assert.equal(normalizeTravelMinutes(undefined), 0);
  assert.equal(normalizeTravelMinutes(""), 0);
  assert.equal(normalizeTravelMinutes(-5), 0);
  assert.equal(normalizeTravelMinutes("20"), 20);
  assert.equal(normalizeTravelMinutes(500), MAX_TRAVEL_MINUTES);
  assert.equal(normalizeTravelMinutes("abc"), 0);
});

test("un domicilio ocupa el margen antes y después", () => {
  const appointments = [visit("10:00")]; // 10:00 a 10:45
  const check = (start, end, travelMinutes = 30) =>
    overlapsHomeVisitTravel({ appointments, slotEnd: ms(end), slotStart: ms(start), travelMinutes });

  assert.equal(check("09:00", "09:30"), false); // termina justo 30 min antes
  assert.equal(check("09:00", "09:45"), true); // termina 15 min antes
  assert.equal(check("10:45", "11:30"), true); // empieza pegado
  assert.equal(check("11:15", "12:00"), false); // empieza 30 min después
  assert.equal(check("10:45", "11:30", 0), false); // sin margen
});

test("un turno en el consultorio no suma margen", () => {
  const appointments = [visit("10:00", { isHomeVisit: false })];
  assert.equal(
    overlapsHomeVisitTravel({ appointments, slotEnd: ms("11:30"), slotStart: ms("10:45"), travelMinutes: 30 }),
    false,
  );
});

test("marca domicilios consecutivos con poco margen", () => {
  const visits = [
    visit("12:00", { id: "c" }),
    visit("10:00", { id: "a" }), // termina 10:45
    visit("11:00", { id: "b" }), // 15 min después de a; termina 11:45 → 15 min hasta c
    visit("11:30", { id: "x", isHomeVisit: false }),
  ];
  const gaps = findTightTravelGaps(visits, 20);
  assert.deepEqual(
    gaps.map((gap) => [gap.from.id, gap.to.id, gap.gapMinutes]),
    [["a", "b", 15], ["b", "c", 15]],
  );
  assert.deepEqual(findTightTravelGaps(visits, 15), []);
  assert.deepEqual(findTightTravelGaps(visits, 0), []);
  assert.equal(formatTravelGapWarning(15, 20), "Quedan 15 min para llegar al siguiente (configuraste 20).");
});

test("aviso al dar un domicilio pegado a otro", () => {
  const others = [visit("10:00", { id: "a" }), visit("13:00", { id: "b" })];
  const tight = findTightNeighborVisit({
    durationMinutes: 45,
    others,
    scheduledAt: at("11:00"),
    travelMinutes: 30,
  });
  assert.equal(tight.visit.id, "a");
  assert.equal(tight.gapMinutes, 15);
  assert.equal(
    findTightNeighborVisit({ durationMinutes: 45, others, scheduledAt: at("11:30"), travelMinutes: 30 }),
    null,
  );
  const before = findTightNeighborVisit({ durationMinutes: 60, others, scheduledAt: at("11:50"), travelMinutes: 30 });
  assert.equal(before.visit.id, "b");
  assert.equal(before.gapMinutes, 10);
});

// --- Dirección en la reserva online --------------------------------------

test("reserva en el consultorio no pide dirección", () => {
  assert.deepEqual(parseBookingHomeVisit({}, false), { address: null, modality: "consultorio", ok: true });
  assert.equal(parseBookingHomeVisit({ modality: "consultorio" }, true).modality, "consultorio");
});

test("domicilio sin oferta se rechaza", () => {
  const result = parseBookingHomeVisit({ address: { street: "Mitre 100" }, modality: "domicilio" }, false);
  assert.equal(result.ok, false);
  assert.equal(result.error, "Este profesional no atiende a domicilio.");
});

test("domicilio valida y limpia la dirección", () => {
  const result = parseBookingHomeVisit(
    {
      address: { localityId: "06441030000", notes: "  timbre   2 ", street: "  Mitre   100 ", unit: " 3° B " },
      modality: "domicilio",
    },
    true,
  );
  assert.deepEqual(result, {
    address: { localityId: "06441030000", notes: "timbre 2", street: "Mitre 100", unit: "3° B" },
    modality: "domicilio",
    ok: true,
  });
  assert.equal(parseBookingHomeVisit({ address: { street: "  " }, modality: "domicilio" }, true).ok, false);
  assert.equal(parseBookingHomeVisit({ modality: "domicilio" }, true).ok, false);
  assert.equal(
    parseBookingHomeVisit({ address: { street: "x".repeat(161) }, modality: "domicilio" }, true).ok,
    false,
  );
  assert.equal(
    parseBookingHomeVisit({ address: { notes: "y".repeat(201), street: "Mitre 1" }, modality: "domicilio" }, true).ok,
    false,
  );
  assert.equal(
    parseBookingHomeVisit({ address: { street: "<b>Mitre</b> 1" }, modality: "domicilio" }, true).ok,
    false,
  );
  assert.equal(
    parseBookingHomeVisit({ address: { localityId: "1; drop", street: "Mitre 1" }, modality: "domicilio" }, true).ok,
    false,
  );
});

test("compara direcciones y arma la nota del turno", () => {
  const address = { localityId: "1", notes: "", street: "Mitre 100", unit: "3 B" };
  assert.equal(isSameBookingAddress({ localityId: "1", street: "mitre  100", unit: "3 b" }, address), true);
  assert.equal(isSameBookingAddress({ localityId: "2", street: "Mitre 100", unit: "3 B" }, address), false);
  assert.equal(
    buildBookingAddressNote({ ...address, notes: "portero" }, "Rosario, Santa Fe"),
    "Dirección indicada en la reserva: Mitre 100, 3 B · Rosario, Santa Fe (portero)",
  );
});
