/**
 * Atención a domicilio: dirección del paciente y links de Google Maps para el
 * recorrido del día. Lógica pura (sin red ni claves): solo arma URLs públicas
 * de https://www.google.com/maps/dir/?api=1 que abren la app de mapas.
 */

export const ADDRESS_LIMITS = {
  notes: 200,
  street: 160,
  unit: 40,
} as const;

/** Google Maps acepta hasta 9 paradas intermedias en un link. */
export const MAX_WAYPOINTS = 9;

export const MISSING_ADDRESS_LABEL = "Sin dirección cargada";

export type AddressLocality = {
  /** Nombre completo ("Ciudad Autónoma de Buenos Aires"). */
  name: string;
  province: string;
};

export type PatientAddress = {
  street: string;
  unit: string;
  notes: string;
  locality: AddressLocality | null;
};

export type HomeVisitInput = {
  id: string;
  /** ISO o "YYYY-MM-DDTHH:mm": se usa para ordenar. */
  scheduledAt: string;
  time: string;
  patient: string;
  address: PatientAddress | null;
};

export type HomeVisitStop = HomeVisitInput & {
  /** Texto para mostrar ("Av. Siempre Viva 742, 3° B · Rosario"). */
  addressLabel: string;
  /** Lo que se manda a Maps (sin piso/depto, con localidad y país). */
  destination: string;
  directionsUrl: string;
};

export type HomeVisitRoute = {
  stops: HomeVisitStop[];
  /** Turnos a domicilio sin dirección: quedan afuera del recorrido. */
  missing: HomeVisitInput[];
  /** Uno por tramo de hasta 10 paradas; cada tramo sigue desde el anterior. */
  routeUrls: string[];
};

function clean(value: string | null | undefined, max: number) {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Recorta y limpia lo que se guarda en la base. Calle vacía = sin dirección. */
export function normalizePatientAddress(address: PatientAddress): PatientAddress {
  return {
    locality: address.locality,
    notes: clean(address.notes, ADDRESS_LIMITS.notes),
    street: clean(address.street, ADDRESS_LIMITS.street),
    unit: clean(address.unit, ADDRESS_LIMITS.unit),
  };
}

export function hasPatientAddress(address: PatientAddress | null | undefined) {
  return Boolean(address && clean(address.street, ADDRESS_LIMITS.street));
}

function localityText(locality: AddressLocality | null) {
  if (!locality) {
    return "";
  }

  return locality.province && locality.province !== locality.name
    ? `${locality.name}, ${locality.province}`
    : locality.name;
}

/** "Calle 123, 3° B · Rosario" (vacío si no hay calle). */
export function formatPatientAddress(address: PatientAddress | null | undefined) {
  if (!address || !hasPatientAddress(address)) {
    return "";
  }

  const street = [clean(address.street, ADDRESS_LIMITS.street), clean(address.unit, ADDRESS_LIMITS.unit)]
    .filter(Boolean)
    .join(", ");
  const locality = address.locality?.name ?? "";

  return locality ? `${street} · ${locality}` : street;
}

/** Destino para Maps: sin piso/depto (lo confunde), con localidad y país. */
export function getMapsDestination(address: PatientAddress | null | undefined) {
  if (!address || !hasPatientAddress(address)) {
    return "";
  }

  return [clean(address.street, ADDRESS_LIMITS.street), localityText(address.locality), "Argentina"]
    .filter(Boolean)
    .join(", ");
}

const MAPS_DIR = "https://www.google.com/maps/dir/?api=1";

export function buildDirectionsUrl(destination: string) {
  return `${MAPS_DIR}&destination=${encodeURIComponent(destination)}`;
}

/**
 * Link con varias paradas en orden: la última es el destino y las anteriores
 * van como waypoints (separados por "|"). Sin origen, Maps sale de donde está
 * el teléfono.
 */
export function buildRouteUrl(destinations: string[], origin?: string) {
  if (destinations.length === 0) {
    return "";
  }

  const last = destinations[destinations.length - 1];
  const waypoints = destinations.slice(0, -1);
  let url = MAPS_DIR;

  if (origin) {
    url += `&origin=${encodeURIComponent(origin)}`;
  }

  url += `&destination=${encodeURIComponent(last)}`;

  if (waypoints.length > 0) {
    url += `&waypoints=${encodeURIComponent(waypoints.join("|"))}`;
  }

  return url;
}

/**
 * Parte el recorrido en tramos de hasta 9 waypoints + destino. Cada tramo
 * siguiente arranca en la última parada del anterior.
 */
export function buildRouteUrls(destinations: string[]) {
  const perLink = MAX_WAYPOINTS + 1;
  const urls: string[] = [];

  for (let start = 0; start < destinations.length; start += perLink) {
    const chunk = destinations.slice(start, start + perLink);
    const origin = start > 0 ? destinations[start - 1] : undefined;
    urls.push(buildRouteUrl(chunk, origin));
  }

  return urls;
}

/** Turnos a domicilio del día en orden horario, con sus links. */
export function buildHomeVisitRoute(visits: HomeVisitInput[]): HomeVisitRoute {
  const sorted = [...visits].sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  const stops: HomeVisitStop[] = [];
  const missing: HomeVisitInput[] = [];

  for (const visit of sorted) {
    const destination = getMapsDestination(visit.address);

    if (!destination) {
      missing.push(visit);
      continue;
    }

    stops.push({
      ...visit,
      addressLabel: formatPatientAddress(visit.address),
      destination,
      directionsUrl: buildDirectionsUrl(destination),
    });
  }

  return {
    missing,
    routeUrls: buildRouteUrls(stops.map((stop) => stop.destination)),
    stops,
  };
}

/* ------------------------------------------------------------------------ */
/* Margen de traslado entre domicilios (workspaces.home_visit_travel_minutes) */
/* ------------------------------------------------------------------------ */

export const MAX_TRAVEL_MINUTES = 180;

const MINUTE_MS = 60 * 1000;

/** null, vacío, negativo o no numérico = 0 (sin margen); tope 180. */
export function normalizeTravelMinutes(value: unknown) {
  const numeric = typeof value === "string" && value.trim() !== "" ? Number(value) : value;

  if (typeof numeric !== "number" || !Number.isFinite(numeric) || numeric <= 0) {
    return 0;
  }

  return Math.min(MAX_TRAVEL_MINUTES, Math.round(numeric));
}

export type TimedVisit = {
  durationMinutes: number;
  isHomeVisit: boolean;
  /** ISO. */
  scheduledAt: string;
};

function visitRange(visit: TimedVisit) {
  const start = new Date(visit.scheduledAt).getTime();
  return { end: start + visit.durationMinutes * MINUTE_MS, start };
}

/**
 * Horarios libres: un turno a domicilio ocupa además `travelMinutes` antes y
 * después. Devuelve true si el horario [slotStart, slotEnd) cae en ese margen
 * de algún domicilio (la superposición con el turno en sí la revisa quien
 * llama). Es solo para sugerir horarios: la base no lo exige.
 */
export function overlapsHomeVisitTravel(params: {
  appointments: TimedVisit[];
  slotEnd: number;
  slotStart: number;
  travelMinutes: number;
}) {
  const travel = normalizeTravelMinutes(params.travelMinutes) * MINUTE_MS;

  if (travel === 0) {
    return false;
  }

  return params.appointments.some((appointment) => {
    if (!appointment.isHomeVisit) {
      return false;
    }

    const { end, start } = visitRange(appointment);

    if (Number.isNaN(start)) {
      return false;
    }

    return params.slotStart < end + travel && params.slotEnd > start - travel;
  });
}

export type TravelGap<T> = {
  from: T;
  /** Minutos libres entre el fin de `from` y el inicio de `to` (0 si se pisan). */
  gapMinutes: number;
  to: T;
};

/**
 * Domicilios consecutivos (en orden horario) con menos tiempo libre entre uno
 * y otro que el margen configurado.
 */
export function findTightTravelGaps<T extends TimedVisit>(
  visits: T[],
  travelMinutes: number,
): TravelGap<T>[] {
  const travel = normalizeTravelMinutes(travelMinutes);

  if (travel === 0) {
    return [];
  }

  const sorted = visits
    .filter((visit) => visit.isHomeVisit && !Number.isNaN(new Date(visit.scheduledAt).getTime()))
    .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());
  const gaps: TravelGap<T>[] = [];

  for (let index = 1; index < sorted.length; index += 1) {
    const from = sorted[index - 1];
    const to = sorted[index];
    const gapMinutes = Math.max(
      0,
      Math.round((visitRange(to).start - visitRange(from).end) / MINUTE_MS),
    );

    if (gapMinutes < travel) {
      gaps.push({ from, gapMinutes, to });
    }
  }

  return gaps;
}

/**
 * Turno nuevo a domicilio: el otro domicilio más cercano (antes o después)
 * con menos margen que el configurado, o null. Aviso no bloqueante.
 */
export function findTightNeighborVisit<T extends TimedVisit>(params: {
  durationMinutes: number;
  others: T[];
  scheduledAt: string;
  travelMinutes: number;
}): { gapMinutes: number; visit: T } | null {
  const travel = normalizeTravelMinutes(params.travelMinutes);
  const { end, start } = visitRange({
    durationMinutes: params.durationMinutes,
    isHomeVisit: true,
    scheduledAt: params.scheduledAt,
  });

  if (travel === 0 || Number.isNaN(start)) {
    return null;
  }

  let closest: { gapMinutes: number; visit: T } | null = null;

  for (const visit of params.others) {
    if (!visit.isHomeVisit) {
      continue;
    }

    const range = visitRange(visit);

    if (Number.isNaN(range.start)) {
      continue;
    }

    const rawGap = range.start >= end ? range.start - end : start - range.end;
    const gapMinutes = Math.max(0, Math.round(rawGap / MINUTE_MS));

    if (gapMinutes < travel && (!closest || gapMinutes < closest.gapMinutes)) {
      closest = { gapMinutes, visit };
    }
  }

  return closest;
}

export function formatTravelGapWarning(gapMinutes: number, travelMinutes: number) {
  return `Quedan ${gapMinutes} min para llegar al siguiente (configuraste ${travelMinutes}).`;
}

export function formatNewVisitTravelWarning(gapMinutes: number, travelMinutes: number) {
  return `Este turno queda a ${gapMinutes} min de otro turno a domicilio (configuraste ${travelMinutes} min de traslado). Podés darlo igual.`;
}

/* ------------------------------------------------------------------------ */
/* Dirección pedida en la reserva online                                    */
/* ------------------------------------------------------------------------ */

export type BookingModality = "consultorio" | "domicilio";

export type BookingHomeAddress = {
  localityId: string | null;
  notes: string;
  street: string;
  unit: string;
};

export type BookingHomeVisitResult =
  | { address: BookingHomeAddress | null; modality: BookingModality; ok: true }
  | { error: string; ok: false };

const HTML_PATTERN = /[<>]/;
const LOCALITY_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

function bookingText(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/**
 * Valida la modalidad y la dirección que manda el formulario público. Sin
 * `modality: "domicilio"` es un turno en el consultorio (como siempre).
 */
export function parseBookingHomeVisit(
  body: { address?: unknown; modality?: unknown },
  offersHomeVisits: boolean,
): BookingHomeVisitResult {
  if (body.modality !== "domicilio") {
    return { address: null, modality: "consultorio", ok: true };
  }

  if (!offersHomeVisits) {
    return { error: "Este profesional no atiende a domicilio.", ok: false };
  }

  const raw = (body.address && typeof body.address === "object" ? body.address : {}) as Record<
    string,
    unknown
  >;
  const street = bookingText(raw.street);
  const unit = bookingText(raw.unit);
  const notes = bookingText(raw.notes);
  const localityId = bookingText(raw.localityId);

  if (!street) {
    return { error: "Completá la calle y el número de la dirección.", ok: false };
  }

  if (
    street.length > ADDRESS_LIMITS.street ||
    unit.length > ADDRESS_LIMITS.unit ||
    notes.length > ADDRESS_LIMITS.notes
  ) {
    return { error: "Uno de los datos de la dirección es demasiado largo.", ok: false };
  }

  if ([street, unit, notes].some((value) => HTML_PATTERN.test(value))) {
    return { error: "La dirección no puede tener los signos < o >.", ok: false };
  }

  if (localityId && !LOCALITY_ID_PATTERN.test(localityId)) {
    return { error: "Elegí la localidad de la lista.", ok: false };
  }

  return {
    address: { localityId: localityId || null, notes, street, unit },
    modality: "domicilio",
    ok: true,
  };
}

function comparable(value: string | null | undefined) {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Misma calle, piso/depto y localidad (sin importar mayúsculas ni tildes). */
export function isSameBookingAddress(
  existing: { localityId: string | null; street: string | null; unit: string | null },
  address: BookingHomeAddress,
) {
  return (
    comparable(existing.street) === comparable(address.street) &&
    comparable(existing.unit) === comparable(address.unit) &&
    (existing.localityId ?? "") === (address.localityId ?? "")
  );
}

/** Nota del turno cuando el paciente ya tenía otra dirección cargada. */
export function buildBookingAddressNote(address: BookingHomeAddress, localityLabel: string) {
  const parts = [
    [address.street, address.unit].filter(Boolean).join(", "),
    localityLabel,
  ].filter(Boolean);
  const notes = address.notes ? ` (${address.notes})` : "";

  return `Dirección indicada en la reserva: ${parts.join(" · ")}${notes}`;
}
