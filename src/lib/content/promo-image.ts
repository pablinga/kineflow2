// Piezas "promo" para redes, servidas en una URL pública (/social/<id>.jpg)
// para que Metricool (o cualquier programador) las tome sin subir archivos.
// La definición vive en public.social_images (solo service role); acá está
// la parte pura: validar los campos y armar el calendario de la serie.
// Sin dependencias de Next ni de Node: se prueba con node --test.

export const PROMO_VISUALS = [
  "perfil",
  "reservas",
  "serie",
  "evolucion",
  "tarjeta",
  "captura",
  "foto",
  "pasos",
  "ninguno",
] as const;
export type PromoVisual = (typeof PROMO_VISUALS)[number];
/** Fondo de la pieza: claro (el de siempre), azul de la marca u oscuro. */
export const PROMO_THEMES = ["claro", "azul", "oscuro"] as const;
export type PromoTheme = (typeof PROMO_THEMES)[number];
/** arriba: texto arriba y maqueta abajo. costado: texto a la izquierda y celular a la derecha. */
export const PROMO_LAYOUTS = ["arriba", "costado"] as const;
export type PromoLayout = (typeof PROMO_LAYOUTS)[number];

/** Captura de la app (src/assets/social/capturas) dentro de un celular. */
export type PromoCaptura = {
  file: string;
  /** Etiqueta redonda encima del celular (ej. "Quedan 2"); vacía = sin etiqueta. */
  sticker: string;
  /** Celular levemente inclinado. */
  tilt: boolean;
};

/**
 * Foto real a pantalla completa (src/assets/social/fotos): titular arriba sobre
 * un degradado oscuro y la marca abajo. Solo nombres "NN-slug.jpg" de esa
 * carpeta: nunca rutas.
 */
export type PromoFoto = {
  file: string;
};

/**
 * Pasos numerados grandes (ej. slides de un carrusel) sobre el fondo del
 * tema, con una captura opcional en un celular debajo. Los pasos hacen de
 * titular: el título no se dibuja (si falta, se toma el primer paso).
 */
export type PromoPasos = {
  /** Captura de src/assets/social/capturas; vacío = sin celular. */
  captura: string;
  items: Array<{ detail: string; number: string; text: string }>;
  /** Texto destacado debajo de los pasos; vacío = sin nota. */
  note: string;
};

export type PromoPerfil = {
  chips: string[];
  name: string;
  place: string;
  selected: number;
  slots: string[];
};

export type PromoReservas = {
  confirmText: string;
  confirmTitle: string;
  day: string;
  selected: number;
  slots: string[];
};

export type PromoEvolucion = {
  note: string;
  patient: string;
  session: string;
  time: string;
};

/** Maqueta genérica: una tarjeta con filas, barra de avance opcional y un aviso. */
export type PromoTarjeta = {
  /** Texto destacado abajo (ej. "Quedan 3 sesiones · pedí la renovación"). */
  note: string;
  /** Barra de avance (ej. sesiones usadas de una orden); null = sin barra. */
  progress: { current: number; label: string; total: number } | null;
  rows: Array<{ label: string; value: string }>;
  title: string;
};

export type PromoSerie = {
  count: number;
  holidays: number[];
  label: string;
  month: number;
  monthName: string;
  /** 0 = lunes ... 6 = domingo */
  weekdays: number[];
  year: number;
};

export type PromoFields = {
  captura?: PromoCaptura;
  cta: string;
  eyebrow: string;
  evolucion?: PromoEvolucion;
  foto?: PromoFoto;
  highlight: string;
  pasos?: PromoPasos;
  perfil?: PromoPerfil;
  reservas?: PromoReservas;
  serie?: PromoSerie;
  subtitle: string;
  tarjeta?: PromoTarjeta;
  layout: PromoLayout;
  theme: PromoTheme;
  title: string;
  visual: PromoVisual;
};

export type CalendarCell =
  | { kind: "blank" }
  | { day: number; kind: "day" | "holiday" | "session" };

const CAPTURA_FILE_RE = /^[a-z0-9-]+\.jpg$/;
const FOTO_FILE_RE = /^[0-9]{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.jpg$/;

/** Nombre de archivo válido para la carpeta de fotos ("02-quien-no-volvio.jpg"). */
export function isPromoPhotoFile(file: string): boolean {
  return FOTO_FILE_RE.test(file);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** "<uuid>.jpg" → uuid en minúsculas; cualquier otra cosa → null. */
export function parseSocialImageFile(file: string): string | null {
  const match = /^([0-9a-f-]{36})\.jpg$/i.exec(file);

  if (!match || !UUID_RE.test(match[1])) return null;
  return match[1].toLowerCase();
}

function text(value: unknown, max: number, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function list(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => text(item, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

function int(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Normaliza los campos guardados en la base. Recorta textos largos en vez de
 * fallar (la imagen se genera igual) y devuelve null solo si falta el título.
 */
export function normalizePromoFields(raw: unknown): PromoFields | null {
  const source = record(raw);
  const steps = record(source.pasos).items;
  const firstStep = source.visual === "pasos" && Array.isArray(steps) ? record(steps[0]) : {};
  const title = text(source.title, 60) || text(firstStep.text, 40);

  if (!title) return null;

  const visual = PROMO_VISUALS.includes(source.visual as PromoVisual) ? (source.visual as PromoVisual) : "ninguno";
  const fields: PromoFields = {
    cta: text(source.cta, 40, "Gratis 3 meses"),
    eyebrow: text(source.eyebrow, 40),
    highlight: text(source.highlight, 40),
    layout: PROMO_LAYOUTS.includes(source.layout as PromoLayout) ? (source.layout as PromoLayout) : "arriba",
    subtitle: text(source.subtitle, 160),
    theme: PROMO_THEMES.includes(source.theme as PromoTheme) ? (source.theme as PromoTheme) : "claro",
    title,
    visual,
  };

  if (visual === "perfil") {
    const perfil = record(source.perfil);
    const slots = list(perfil.slots, 3, 12);
    fields.perfil = {
      chips: list(perfil.chips, 4, 20),
      name: text(perfil.name, 30, "Lic. Nombre Apellido"),
      place: text(perfil.place, 40),
      selected: int(perfil.selected, -1, Math.max(slots.length - 1, -1), -1),
      slots,
    };
  } else if (visual === "reservas") {
    const reservas = record(source.reservas);
    const slots = list(reservas.slots, 6, 8);
    fields.reservas = {
      confirmText: text(reservas.confirmText, 60),
      confirmTitle: text(reservas.confirmTitle, 30, "Turno confirmado"),
      day: text(reservas.day, 30),
      selected: int(reservas.selected, -1, Math.max(slots.length - 1, -1), -1),
      slots,
    };
  } else if (visual === "evolucion") {
    const evolucion = record(source.evolucion);
    fields.evolucion = {
      note: text(evolucion.note, 140),
      patient: text(evolucion.patient, 30, "Paciente"),
      session: text(evolucion.session, 30),
      time: text(evolucion.time, 8),
    };
  } else if (visual === "captura") {
    const captura = record(source.captura);
    const file = text(captura.file, 60);
    // Solo un nombre de archivo de la carpeta de capturas (sin rutas).
    if (CAPTURA_FILE_RE.test(file)) {
      fields.captura = { file, sticker: text(captura.sticker, 14), tilt: captura.tilt === true };
    } else {
      fields.visual = "ninguno";
    }
  } else if (visual === "foto") {
    const file = text(record(source.foto).file, 60);
    if (isPromoPhotoFile(file)) {
      fields.foto = { file };
    } else {
      fields.visual = "ninguno";
    }
  } else if (visual === "pasos") {
    const pasos = record(source.pasos);
    const items = (Array.isArray(pasos.items) ? pasos.items : [])
      .map((item) => ({
        detail: text(record(item).detail, 90),
        number: text(record(item).number, 3),
        text: text(record(item).text, 40),
      }))
      .filter((item) => item.text)
      .slice(0, 3);
    const captura = text(pasos.captura, 60);
    if (items.length) {
      fields.pasos = { captura: CAPTURA_FILE_RE.test(captura) ? captura : "", items, note: text(pasos.note, 120) };
    } else {
      fields.visual = "ninguno";
    }
  } else if (visual === "tarjeta") {
    const tarjeta = record(source.tarjeta);
    const progress = record(tarjeta.progress);
    const total = int(progress.total, 0, 99, 0);
    fields.tarjeta = {
      note: text(tarjeta.note, 50),
      progress:
        total > 0
          ? { current: int(progress.current, 0, total, 0), label: text(progress.label, 30), total }
          : null,
      rows: (Array.isArray(tarjeta.rows) ? tarjeta.rows : [])
        .map((row) => ({ label: text(record(row).label, 30), value: text(record(row).value, 20) }))
        .filter((row) => row.label)
        .slice(0, 4),
      title: text(tarjeta.title, 34, "KineFlow"),
    };
  } else if (visual === "serie") {
    const serie = record(source.serie);
    const weekdays = Array.isArray(serie.weekdays)
      ? [...new Set(serie.weekdays.map((d) => int(d, 0, 6, -1)).filter((d) => d >= 0))].sort()
      : [];
    fields.serie = {
      count: int(serie.count, 2, 30, 10),
      holidays: Array.isArray(serie.holidays) ? serie.holidays.map((d) => int(d, 1, 31, 0)).filter(Boolean) : [],
      label: text(serie.label, 30),
      month: int(serie.month, 1, 12, 1),
      monthName: text(serie.monthName, 20),
      weekdays: weekdays.length ? weekdays : [0],
      year: int(serie.year, 2020, 2100, 2026),
    };
  }

  return fields;
}

export type TitleWord = { highlight: boolean; lineBreak?: boolean; text: string };

/**
 * Parte el titular en palabras y marca las del resaltado. Si el resaltado
 * aparece dentro del titular (sin distinguir mayúsculas), se pintan esas
 * palabras; si no, se agrega al final como palabras resaltadas. Si el
 * resaltado arranca una frase nueva (después de . , ! ?), va en otro
 * renglón: "Recepción da turnos." / "Sin ver la plata." (lineBreak en su
 * primera palabra).
 */
export function splitHighlightedTitle(title: string, highlight: string): TitleWord[] {
  const words = markHighlight(title, highlight);
  const start = words.findIndex((word) => word.highlight);

  if (start > 0 && /[.,!?]$/.test(words[start - 1].text)) {
    words[start] = { ...words[start], lineBreak: true };
  }
  return words;
}

function markHighlight(title: string, highlight: string): TitleWord[] {
  const words = (value: string) => value.split(" ").filter(Boolean);
  const titleWords = words(title);
  const highlightWords = words(highlight);

  if (!highlightWords.length) return titleWords.map((word) => ({ highlight: false, text: word }));

  const lower = (list: string[]) => list.map((word) => word.toLocaleLowerCase("es"));
  const haystack = lower(titleWords);
  const needle = lower(highlightWords);

  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    if (needle.every((word, index) => haystack[start + index] === word)) {
      return titleWords.map((word, index) => ({
        highlight: index >= start && index < start + needle.length,
        text: word,
      }));
    }
  }

  return [
    ...titleWords.map((word) => ({ highlight: false, text: word })),
    ...highlightWords.map((word) => ({ highlight: true, text: word })),
  ];
}

/**
 * Grilla del mes (semanas de lunes a domingo) con las sesiones de la serie:
 * marca los días elegidos en orden, saltea feriados (marca los salteados) y corta al llegar a la
 * cantidad (si el mes no alcanza, quedan las que entran).
 */
export function buildSeriesCalendar(serie: PromoSerie): CalendarCell[] {
  const first = new Date(Date.UTC(serie.year, serie.month - 1, 1));
  const daysInMonth = new Date(Date.UTC(serie.year, serie.month, 0)).getUTCDate();
  const offset = (first.getUTCDay() + 6) % 7; // lunes = 0
  const holidays = new Set(serie.holidays);
  const weekdays = new Set(serie.weekdays);
  const cells: CalendarCell[] = Array.from({ length: offset }, () => ({ kind: "blank" }));
  let sessions = 0;

  for (let day = 1; day <= daysInMonth; day += 1) {
    const weekday = (offset + day - 1) % 7;

    const inSeries = weekdays.has(weekday) && sessions < serie.count;

    if (inSeries && holidays.has(day)) {
      // Solo se marca el feriado que la serie tuvo que saltear.
      cells.push({ day, kind: "holiday" });
    } else if (inSeries) {
      sessions += 1;
      cells.push({ day, kind: "session" });
    } else {
      cells.push({ day, kind: "day" });
    }
  }

  while (cells.length % 7 !== 0) cells.push({ kind: "blank" });
  return cells;
}
