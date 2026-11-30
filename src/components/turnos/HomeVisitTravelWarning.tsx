"use client";

import { useMemo } from "react";
import { Clock } from "lucide-react";
import type { Appointment } from "@/hooks/useAppointments";
import { useHomeVisitTravelMinutes } from "@/hooks/useHomeVisitTravelMinutes";
import { findTightNeighborVisit, formatNewVisitTravelWarning } from "@/lib/home-visits";

type HomeVisitTravelWarningProps = {
  appointments: Appointment[];
  durationMinutes: number;
  /** Profesional que atiende el turno nuevo (los domicilios se cuentan por profesional). */
  ownerId: string | null | undefined;
  /** ISO del turno nuevo, o null si todavía no hay fecha y hora válidas. */
  scheduledAt: string | null;
  workspaceId: string | null | undefined;
};

/**
 * Aviso no bloqueante al dar un turno a domicilio: queda pegado a otro
 * domicilio del mismo profesional con menos margen que el configurado.
 */
export function HomeVisitTravelWarning({
  appointments,
  durationMinutes,
  ownerId,
  scheduledAt,
  workspaceId,
}: HomeVisitTravelWarningProps) {
  const travelMinutes = useHomeVisitTravelMinutes(workspaceId);
  const tight = useMemo(() => {
    if (!scheduledAt || !ownerId || travelMinutes === 0) {
      return null;
    }

    return findTightNeighborVisit({
      durationMinutes,
      others: appointments.filter(
        (appointment) =>
          appointment.ownerId === ownerId && appointment.rawStatus !== "cancelled",
      ),
      scheduledAt,
      travelMinutes,
    });
  }, [appointments, durationMinutes, ownerId, scheduledAt, travelMinutes]);

  if (!tight) {
    return null;
  }

  return (
    <span className="mt-1.5 flex items-start gap-1 text-xs font-medium text-amber-700">
      <Clock aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      {formatNewVisitTravelWarning(tight.gapMinutes, travelMinutes)}
    </span>
  );
}
