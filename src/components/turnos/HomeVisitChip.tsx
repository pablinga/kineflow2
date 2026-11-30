import { House } from "lucide-react";

/** Chip "A domicilio" para la tarjeta del turno. */
export function HomeVisitChip() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-xs font-semibold text-violet-800 ring-1 ring-violet-200">
      <House aria-hidden className="h-3 w-3" />
      A domicilio
    </span>
  );
}
