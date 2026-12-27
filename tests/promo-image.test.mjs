import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildSeriesCalendar,
  isPromoPhotoFile,
  normalizePromoFields,
  parseSocialImageFile,
  splitHighlightedTitle,
} from "../src/lib/content/promo-image.ts";

test("parseSocialImageFile acepta solo <uuid>.jpg", () => {
  assert.equal(
    parseSocialImageFile("4F0A1C2D-D5BE-4C1E-8001-AE3B57403E12.jpg"),
    "4f0a1c2d-d5be-4c1e-8001-ae3b57403e12",
  );
  assert.equal(parseSocialImageFile("4f0a1c2d-d5be-4c1e-8001-ae3b57403e12"), null);
  assert.equal(parseSocialImageFile("4f0a1c2d-d5be-4c1e-8001-ae3b57403e12.png"), null);
  assert.equal(parseSocialImageFile("../etc/passwd.jpg"), null);
  assert.equal(parseSocialImageFile("not-a-uuid-at-all-not-a-uuid-at-all.jpg"), null);
});

test("normalizePromoFields exige título, recorta y completa valores por defecto", () => {
  assert.equal(normalizePromoFields({}), null);
  assert.equal(normalizePromoFields(null), null);
  assert.equal(normalizePromoFields({ title: "   " }), null);

  const fields = normalizePromoFields({ title: "x".repeat(100), visual: "otro" });
  assert.equal(fields.title.length, 60);
  assert.equal(fields.visual, "ninguno");
  assert.equal(fields.cta, "Gratis 3 meses");
});

test("perfil: máximo 3 horarios y 4 chips; selección fuera de rango se descarta", () => {
  const fields = normalizePromoFields({
    perfil: { chips: ["a", "b", "c", "d", "e"], name: "Lic. Carla Méndez", selected: 7, slots: ["1", "2", "3", "4"] },
    title: "Tu página",
    visual: "perfil",
  });
  assert.equal(fields.perfil.slots.length, 3);
  assert.equal(fields.perfil.chips.length, 4);
  assert.equal(fields.perfil.selected, 2);
});

test("serie de 10 los lun/mié/vie de nov 2026 saltea el feriado del 23 y termina el 25", () => {
  const fields = normalizePromoFields({
    serie: { count: 10, holidays: [23], month: 11, monthName: "Noviembre", weekdays: [0, 2, 4], year: 2026 },
    title: "10 sesiones,",
    visual: "serie",
  });
  const cells = buildSeriesCalendar(fields.serie);
  const sessions = cells.filter((c) => c.kind === "session").map((c) => c.day);
  const holidays = cells.filter((c) => c.kind === "holiday").map((c) => c.day);

  // 1/11/2026 es domingo: 6 celdas vacías antes.
  assert.deepEqual(cells.slice(0, 6).map((c) => c.kind), Array(6).fill("blank"));
  assert.equal(cells[6].day, 1);
  assert.deepEqual(sessions, [2, 4, 6, 9, 11, 13, 16, 18, 20, 25]);
  assert.deepEqual(holidays, [23]);
  assert.equal(cells.length % 7, 0);
});

test("evolucion: recorta la nota y completa el paciente", () => {
  const fields = normalizePromoFields({
    evolucion: { note: "n".repeat(300), session: "Sesión 4 de 10", time: "16:00" },
    title: "Asistió,",
    visual: "evolucion",
  });
  assert.equal(fields.visual, "evolucion");
  assert.equal(fields.evolucion.note.length, 140);
  assert.equal(fields.evolucion.patient, "Paciente");
  assert.equal(fields.evolucion.time, "16:00");
});

test("un feriado que no cae en un día de la serie no se marca", () => {
  const cells = buildSeriesCalendar({
    count: 4,
    holidays: [24],
    label: "",
    month: 11,
    monthName: "Noviembre",
    weekdays: [0],
    year: 2026,
  });
  assert.equal(cells.filter((c) => c.kind === "holiday").length, 0);
  assert.deepEqual(cells.filter((c) => c.kind === "session").map((c) => c.day), [2, 9, 16, 23]);
});

test("tarjeta: máximo 4 filas, barra solo con total y avance acotado", () => {
  const fields = normalizePromoFields({
    tarjeta: {
      note: "Quedan 3 sesiones",
      progress: { current: 15, label: "Sesiones usadas", total: 10 },
      rows: [
        { label: "Paciente", value: "Juan P." },
        { label: "", value: "sin etiqueta" },
        { label: "A", value: "1" },
        { label: "B", value: "2" },
        { label: "C", value: "3" },
        { label: "D", value: "4" },
      ],
      title: "Orden OSDE",
    },
    title: "Órdenes",
    visual: "tarjeta",
  });
  assert.equal(fields.visual, "tarjeta");
  assert.deepEqual(fields.tarjeta.rows.map((row) => row.label), ["Paciente", "A", "B", "C"]);
  assert.deepEqual(fields.tarjeta.progress, { current: 10, label: "Sesiones usadas", total: 10 });

  const sinBarra = normalizePromoFields({ tarjeta: { rows: [] }, title: "x", visual: "tarjeta" });
  assert.equal(sinBarra.tarjeta.progress, null);
  assert.equal(sinBarra.tarjeta.title, "KineFlow");
});

test("tema y diseño: valores conocidos o los de siempre", () => {
  const fields = normalizePromoFields({ layout: "costado", theme: "oscuro", title: "x" });
  assert.equal(fields.theme, "oscuro");
  assert.equal(fields.layout, "costado");
  const defaults = normalizePromoFields({ layout: "diagonal", theme: "rosa", title: "x" });
  assert.equal(defaults.theme, "claro");
  assert.equal(defaults.layout, "arriba");
});

test("captura: solo un nombre de archivo .jpg de la carpeta, sin rutas", () => {
  const fields = normalizePromoFields({ captura: { file: "agenda-dia.jpg", sticker: "88% asistencia", tilt: true }, title: "x", visual: "captura" });
  assert.deepEqual(fields.captura, { file: "agenda-dia.jpg", sticker: "88% asistencia", tilt: true });
  for (const file of ["../secreto.jpg", "capturas/agenda.jpg", "agenda.png", ""]) {
    const unsafe = normalizePromoFields({ captura: { file }, title: "x", visual: "captura" });
    assert.equal(unsafe.visual, "ninguno");
    assert.equal(unsafe.captura, undefined);
  }
});

test("foto: solo nombres NN-slug.jpg de la carpeta de fotos, nunca rutas", () => {
  assert.equal(isPromoPhotoFile("02-quien-no-volvio.jpg"), true);
  assert.equal(isPromoPhotoFile("06-precio.jpg"), true);
  for (const bad of ["../02-x.jpg", "fotos/02-x.jpg", "02-x.png", "x.jpg", "02-X.jpg", "02--x.jpg", "02-x.jpg/..", "/etc/passwd"]) {
    assert.equal(isPromoPhotoFile(bad), false, bad);
  }

  const ok = normalizePromoFields({ foto: { file: "03-qr-consultorio.jpg" }, title: "Un QR", visual: "foto" });
  assert.equal(ok.visual, "foto");
  assert.deepEqual(ok.foto, { file: "03-qr-consultorio.jpg" });

  const bad = normalizePromoFields({ foto: { file: "../../.env" }, title: "Un QR", visual: "foto" });
  assert.equal(bad.visual, "ninguno");
  assert.equal(bad.foto, undefined);

  // cta vacío = franja solo con la marca.
  assert.equal(normalizePromoFields({ cta: "", foto: { file: "06-precio.jpg" }, title: "x", visual: "foto" }).cta, "");
});

test("splitHighlightedTitle marca las palabras del resaltado y corta renglón al empezar una frase", () => {
  assert.deepEqual(splitHighlightedTitle("¿Quién no volvió?", "no volvió?"), [
    { highlight: false, text: "¿Quién" },
    { highlight: true, text: "no" },
    { highlight: true, text: "volvió?" },
  ]);

  const recepcion = splitHighlightedTitle("Recepción da turnos. Sin ver la plata.", "sin ver la plata.");
  assert.deepEqual(
    recepcion.filter((w) => w.highlight).map((w) => w.text),
    ["Sin", "ver", "la", "plata."],
  );
  assert.equal(recepcion[3].lineBreak, true);
  assert.equal(recepcion.filter((w) => w.lineBreak).length, 1);

  // En medio de la frase no corta.
  assert.equal(splitHighlightedTitle("Un QR en tu consultorio.", "QR").some((w) => w.lineBreak), false);

  // Resaltado que no está en el título: se agrega al final.
  assert.deepEqual(
    splitHighlightedTitle("Tu agenda", "sin papel").map((w) => [w.text, w.highlight]),
    [["Tu", false], ["agenda", false], ["sin", true], ["papel", true]],
  );
  assert.equal(splitHighlightedTitle("Sin resaltado", "").every((w) => !w.highlight), true);
});

test("pasos: hasta 3, captura validada y el primer paso sirve de título", () => {
  const fields = normalizePromoFields({
    pasos: {
      captura: "importar-columnas.jpg",
      items: [{ number: "1", text: "Subí tu Excel o CSV" }, { text: "" }, { text: "b" }, { text: "c" }, { text: "d" }],
      note: "Hasta 2.000 pacientes",
    },
    visual: "pasos",
  });
  assert.equal(fields.title, "Subí tu Excel o CSV");
  assert.equal(fields.pasos.items.length, 3);
  assert.equal(fields.pasos.captura, "importar-columnas.jpg");
  assert.equal(fields.pasos.note, "Hasta 2.000 pacientes");

  const unsafe = normalizePromoFields({ pasos: { captura: "../x.jpg", items: [{ text: "a" }] }, visual: "pasos" });
  assert.equal(unsafe.pasos.captura, "");

  assert.equal(normalizePromoFields({ pasos: { items: [] }, visual: "pasos" }), null);
  assert.equal(normalizePromoFields({ pasos: { items: [] }, title: "x", visual: "pasos" }).visual, "ninguno");
});
