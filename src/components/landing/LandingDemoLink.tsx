"use client";

import { track } from "@vercel/analytics";
import { PlayCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { LinkButton } from "@/components/ui/Button";
import { buildLandingDemoHref, DEMO_PATH } from "@/lib/attribution";
import { getStoredAttribution } from "@/lib/attribution-client";

type Placement = "hero" | "final";

/**
 * CTA secundario "Ver la demo" de la landing. Lleva los UTM de la visita (los
 * de la URL o, si no hay, los guardados) para que la demo cuente para la misma
 * campaña, y mide el clic en Vercel Analytics (landing_demo_click).
 */
export function LandingDemoLink({ className, placement }: { className?: string; placement: Placement }) {
  const [href, setHref] = useState(DEMO_PATH);

  useEffect(() => {
    setHref(buildLandingDemoHref(window.location.search, getStoredAttribution()));
  }, []);

  return (
    <LinkButton
      className={className}
      href={href}
      onClick={() => {
        try {
          track("landing_demo_click", { placement });
        } catch {
          // La medición nunca debe interferir con la navegación.
        }
      }}
      prefetch={false}
      variant="secondary"
    >
      <PlayCircle className="h-4 w-4" />
      Ver la demo
    </LinkButton>
  );
}
