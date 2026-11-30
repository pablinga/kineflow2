"use client";

import { useEffect, useState } from "react";
import { normalizeTravelMinutes } from "@/lib/home-visits";
import { getSupabaseClient } from "@/lib/supabase";

const cache = new Map<string, number>();

/**
 * Margen de traslado entre domicilios del espacio
 * (workspaces.home_visit_travel_minutes). 0 = sin margen, también si la
 * consulta falla: es solo para avisos.
 */
export function useHomeVisitTravelMinutes(workspaceId: string | null | undefined) {
  const [minutes, setMinutes] = useState(() =>
    workspaceId ? cache.get(workspaceId) ?? 0 : 0,
  );

  useEffect(() => {
    if (!workspaceId) {
      setMinutes(0);
      return;
    }

    let cancelled = false;
    setMinutes(cache.get(workspaceId) ?? 0);

    void getSupabaseClient()
      .from("workspaces")
      .select("home_visit_travel_minutes")
      .eq("id", workspaceId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled || error) {
          return;
        }

        const value = normalizeTravelMinutes(
          (data as { home_visit_travel_minutes: number | null } | null)
            ?.home_visit_travel_minutes,
        );
        cache.set(workspaceId, value);
        setMinutes(value);
      });

    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  return minutes;
}
