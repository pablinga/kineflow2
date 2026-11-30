import assert from "node:assert/strict";
import {
  MAX_WAYPOINTS,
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
