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
