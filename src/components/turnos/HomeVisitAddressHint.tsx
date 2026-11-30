import { MapPin } from "lucide-react";
import { formatPatientAddress, hasPatientAddress, type PatientAddress } from "@/lib/home-visits";

/** Debajo de "A domicilio": la dirección del paciente o un aviso si no tiene. */
export function HomeVisitAddressHint({ address }: { address: PatientAddress | null }) {
  if (!address || !hasPatientAddress(address)) {
    return (
      <span className="mt-1.5 block text-xs font-medium text-amber-700">
        Este paciente no tiene dirección cargada. Podés agregarla desde su ficha (Editar).
      </span>
    );
  }

  return (
    <span className="mt-1.5 flex items-start gap-1 text-xs text-slate-600">
      <MapPin aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-700" />
      <span className="min-w-0 break-words">
        {formatPatientAddress(address)}
        {address.notes ? ` · ${address.notes}` : ""}
      </span>
    </span>
  );
}
