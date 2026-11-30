/**
 * Consentimiento de WhatsApp cargado por el profesional (alta y edición del
 * paciente). Hasta ahora solo la reserva online podía darlo, así que los
 * pacientes cargados a mano nunca recibían confirmación ni recordatorio.
 * Lógica pura: arma las columnas a guardar en patients.
 */
import { formatPhoneToE164 } from "./phone.ts";

export type WhatsAppConsentChoice = "true" | "false";

export type WhatsAppConsentPatch = {
  phone_e164: string | null;
  whatsapp_consent: boolean;
  whatsapp_consent_at: string | null;
};

/** Un número E.164 usable: +, código de país y al menos 10 dígitos. */
export function isUsableE164(value: string) {
  return /^\+\d{10,15}$/.test(value);
}

/**
 * Columnas de consentimiento a guardar, o null si no hay que tocarlas.
 * - choice sin definir (importación, alta rápida desde la agenda): no se toca.
 * - "true": exige un teléfono válido; conserva la fecha original si ya había
 *   consentimiento para el mismo número.
 * - "false": se borra el consentimiento.
 */
export function buildWhatsAppConsentPatch(params: {
  choice: WhatsAppConsentChoice | undefined;
  now: Date;
  phone: string;
  previous?: { consent: boolean; consentAt: string | null; phoneChanged: boolean };
}): WhatsAppConsentPatch | null {
  if (params.choice === undefined) return null;

  if (params.choice === "false") {
    return { phone_e164: null, whatsapp_consent: false, whatsapp_consent_at: null };
  }

  const e164 = formatPhoneToE164(params.phone);

  if (!isUsableE164(e164)) {
    throw new Error(
      "Para enviar recordatorios por WhatsApp cargá el celular del paciente con código de área.",
    );
  }

  const keepDate =
    params.previous?.consent && !params.previous.phoneChanged && params.previous.consentAt;

  return {
    phone_e164: e164,
    whatsapp_consent: true,
    whatsapp_consent_at: keepDate ? params.previous!.consentAt : params.now.toISOString(),
  };
}
