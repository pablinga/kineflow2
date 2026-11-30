"use client";

import { isWhatsAppNotificationsEnabled } from "@/lib/whatsapp";
import type { WhatsAppConsentChoice } from "@/lib/whatsapp-consent";

type WhatsAppConsentFieldProps = {
  id: string;
  onChange: (value: WhatsAppConsentChoice) => void;
  value: WhatsAppConsentChoice | undefined;
};

/**
 * Casilla para registrar que el paciente aceptó recibir la confirmación y el
 * recordatorio de sus turnos por WhatsApp. Sin WhatsApp activo no se muestra.
 */
export function WhatsAppConsentField({ id, onChange, value }: WhatsAppConsentFieldProps) {
  if (!isWhatsAppNotificationsEnabled()) {
    return null;
  }

  return (
    <label
      className="flex cursor-pointer items-start gap-3 rounded-lg border border-ocean-100 bg-ocean-50/40 px-4 py-3 sm:col-span-2"
      htmlFor={id}
    >
      <input
        checked={value === "true"}
        className="mt-0.5 h-5 w-5 shrink-0 rounded border-ocean-200 text-ocean-600 focus:ring-ocean-400"
        id={id}
        onChange={(event) => onChange(event.target.checked ? "true" : "false")}
        type="checkbox"
      />
      <span className="text-sm text-slate-700">
        <span className="font-semibold text-ink">
          El paciente aceptó recibir sus turnos por WhatsApp
        </span>
        <span className="mt-0.5 block text-slate-500">
          Le llega la confirmación al dar el turno y un recordatorio 24 h antes. Necesita un
          celular con código de área.
        </span>
      </span>
    </label>
  );
}
