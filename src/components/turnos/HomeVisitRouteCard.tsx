"use client";

import { useEffect, useMemo, useState } from "react";
import { Clock, MapPin, Navigation, Route } from "lucide-react";
import type { Appointment } from "@/hooks/useAppointments";
import {
  PATIENT_ADDRESS_COLUMNS,
  patientAddressFromRow,
  type PatientAddressRow,
} from "@/hooks/usePatients";
import { useHomeVisitTravelMinutes } from "@/hooks/useHomeVisitTravelMinutes";
import {
  MISSING_ADDRESS_LABEL,
  buildHomeVisitRoute,
  findTightTravelGaps,
  formatTravelGapWarning,
  type PatientAddress,
} from "@/lib/home-visits";
import { getSupabaseClient } from "@/lib/supabase";

type HomeVisitRouteCardProps = {
  appointments: Appointment[];
  isToday: boolean;
  /** Espacio cuyo margen de traslado se usa para avisar (sin valor, no avisa). */
  workspaceId?: string | null;
};

type AddressById = Record<string, PatientAddress>;

/** Direcciones de los pacientes de los turnos a domicilio (la RLS decide qué se ve). */
function usePatientAddresses(patientIds: string[]) {
  const key = [...new Set(patientIds)].sort().join(",");
  const [addresses, setAddresses] = useState<AddressById>({});

  useEffect(() => {
    if (!key) {
      return;
    }

    let cancelled = false;

    void getSupabaseClient()
      .from("patients")
      .select(`id, ${PATIENT_ADDRESS_COLUMNS}`)
      .in("id", key.split(","))
      .then(({ data, error }) => {
        if (cancelled || error) {
          return;
        }

        const next: AddressById = {};

        for (const row of (data ?? []) as Array<PatientAddressRow & { id: string }>) {
          next[row.id] = patientAddressFromRow(row);
        }

        setAddresses(next);
      });

    return () => {
      cancelled = true;
    };
  }, [key]);

  return addresses;
}

/**
 * "Recorrido de hoy" en la vista Día: turnos a domicilio en orden horario con
 * "Cómo llegar" por turno y el recorrido completo en Google Maps.
 */
export function HomeVisitRouteCard({
  appointments,
  isToday,
  workspaceId,
}: HomeVisitRouteCardProps) {
  const visits = useMemo(
    () =>
      appointments.filter(
        (appointment) => appointment.isHomeVisit && appointment.rawStatus !== "cancelled",
      ),
    [appointments],
  );
  const addresses = usePatientAddresses(visits.map((visit) => visit.patientId));
  const travelMinutes = useHomeVisitTravelMinutes(workspaceId);
  // Aviso entre domicilios seguidos con menos tiempo libre que el margen,
  // indexado por el turno de salida.
  const tightGapByVisitId = useMemo(() => {
    const result = new Map<string, number>();

    // Por profesional: en la vista de una clínica conviven varios.
    for (const ownerId of new Set(visits.map((visit) => visit.ownerId))) {
      const ownVisits = visits.filter((visit) => visit.ownerId === ownerId);

      for (const gap of findTightTravelGaps(ownVisits, travelMinutes)) {
        result.set(gap.from.id, gap.gapMinutes);
      }
    }

    return result;
  }, [travelMinutes, visits]);
  const route = useMemo(
    () =>
      buildHomeVisitRoute(
        visits.map((visit) => ({
          address: addresses[visit.patientId] ?? null,
          id: visit.id,
          patient: visit.patient,
          scheduledAt: visit.scheduledAt,
          time: visit.time,
        })),
      ),
    [addresses, visits],
  );

  if (visits.length === 0) {
    return null;
  }

  const rows = [
    ...route.stops.map((stop) => ({ ...stop, missing: false })),
    ...route.missing.map((visit) => ({
      ...visit,
      addressLabel: MISSING_ADDRESS_LABEL,
      directionsUrl: "",
      missing: true,
    })),
  ].sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));

  return (
    <section className="my-4 rounded-lg border border-violet-200 bg-white p-4 shadow-card sm:mt-6 lg:mb-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="inline-flex items-center gap-2 text-base font-bold text-ink">
          <Route aria-hidden className="h-5 w-5 text-violet-700" />
          {isToday ? "Recorrido de hoy" : "Recorrido del día"}
        </h2>
        <div className="flex flex-wrap gap-2">
          {route.routeUrls.map((url, index) => (
            <a
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-violet-700 px-4 text-sm font-semibold text-white transition hover:bg-violet-800"
              href={url}
              key={url}
              rel="noopener noreferrer"
              target="_blank"
            >
              <Navigation aria-hidden className="h-4 w-4" />
              {route.routeUrls.length > 1
                ? `Ver recorrido (parte ${index + 1})`
                : "Ver recorrido completo"}
            </a>
          ))}
        </div>
      </div>
      <ol className="mt-3 divide-y divide-slate-100">
        {rows.map((row) => {
          const notes = row.missing ? "" : row.address?.notes ?? "";
          const tightGap = tightGapByVisitId.get(row.id);

          return (
            <li className="flex flex-wrap items-start gap-3 py-3" key={row.id}>
              <span className="w-12 shrink-0 text-sm font-semibold text-ink">{row.time}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-ink">{row.patient}</p>
                <p
                  className={`mt-0.5 flex items-start gap-1 text-sm ${
                    row.missing ? "font-semibold text-amber-700" : "text-slate-600"
                  }`}
                >
                  <MapPin aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="min-w-0 break-words">{row.addressLabel}</span>
                </p>
                {notes ? (
                  <p className="mt-0.5 break-words text-xs text-slate-500">{notes}</p>
                ) : null}
              </div>
              {row.directionsUrl ? (
                <a
                  className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-violet-200 px-3 text-sm font-semibold text-violet-800 transition hover:bg-violet-50"
                  href={row.directionsUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  Cómo llegar
                </a>
              ) : null}
              {tightGap !== undefined ? (
                <p className="flex w-full items-start gap-1 rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800">
                  <Clock aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {formatTravelGapWarning(tightGap, travelMinutes)}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
