/**
 * Mails de bienvenida para cuentas nuevas (3 como máximo, una sola vez cada
 * uno). Lógica pura: la ruta /api/cron/onboarding-emails consulta la base,
 * arma los mismos pasos del checklist del Inicio (getActivationSteps) y manda;
 * acá se decide qué mail toca y qué dice.
 *
 * Cada mail solo sale si el paso que empuja sigue pendiente: lo que la persona
 * ya hizo no se le vuelve a pedir, y si completó todo no recibe nada.
 * Los días se cuentan en fechas de Argentina (como los avisos de la prueba).
 */

import type { ActivationStep, ActivationStepId } from "./activation-checklist.ts";
import { argentinaDayNumber, getTrialDaysLeft } from "./trial-reminders.ts";

export const ONBOARDING_EMAIL_KINDS = [
  "onboarding_patients",
  "onboarding_booking",
  "onboarding_profile",
] as const;
export type OnboardingEmailKind = (typeof ONBOARDING_EMAIL_KINDS)[number];

/**
 * Solo cuentas creadas desde esta fecha (01/12/2026 00:00 en Argentina): las
 * cuentas que ya existían al salir la secuencia no reciben mails viejos.
 */
export const ONBOARDING_START_AT = "2026-12-01T03:00:00.000Z";

/** Más allá de este día desde el alta ya no se manda nada. */
export const ONBOARDING_LAST_DAY = 10;

/** Recepción no arma el consultorio; usa la cuenta de su clínica. */
const ONBOARDING_ACCOUNT_TYPES = new Set(["KINESIOLOGO", "CONSULTORIO"]);

/**
 * Ventanas en días desde el alta (0 = el día que se registró). Tienen margen
 * para que un día sin cron no haga perder el mail.
 */
const SEQUENCE: {
  kind: OnboardingEmailKind;
  fromDay: number;
  toDay: number;
  steps: ActivationStepId[];
}[] = [
  { fromDay: 1, kind: "onboarding_patients", steps: ["patients"], toDay: 2 },
  { fromDay: 3, kind: "onboarding_booking", steps: ["availability", "booking_link"], toDay: 5 },
  { fromDay: 7, kind: "onboarding_profile", steps: ["public_profile"], toDay: ONBOARDING_LAST_DAY },
];

/** Días de calendario argentino desde el alta (0 = hoy). */
export function getDaysSinceSignup(createdAt: string, now: Date) {
  return argentinaDayNumber(now) - argentinaDayNumber(new Date(createdAt));
}

export type OnboardingEmailInput = {
  accountType: string | null;
  alreadySent: readonly string[];
  createdAt: string | null;
  now: Date;
  /** Pasos del checklist calculados en el servidor. */
  steps: ActivationStep[];
  /** Si la prueba está por vencer, hablan los avisos de la prueba. */
  trialEndsAt: string | null;
  startAt?: string;
};

/** Qué mail corresponde hoy, o null. Como mucho uno por día. */
export function decideOnboardingEmail(input: OnboardingEmailInput): OnboardingEmailKind | null {
  if (!input.accountType || !ONBOARDING_ACCOUNT_TYPES.has(input.accountType)) return null;
  if (!input.createdAt) return null;

  const createdAt = new Date(input.createdAt);
  if (Number.isNaN(createdAt.getTime())) return null;
  if (createdAt.getTime() < new Date(input.startAt ?? ONBOARDING_START_AT).getTime()) return null;

  // Mismo día que un aviso de la prueba (faltan 14 días o menos): no se suma otro mail.
  if (input.trialEndsAt && getTrialDaysLeft(input.trialEndsAt, input.now) <= 14) return null;

  const pending = new Set(input.steps.filter((step) => !step.done).map((step) => step.id));
  if (pending.size === 0) return null;

  const day = getDaysSinceSignup(input.createdAt, input.now);
  const sent = new Set(input.alreadySent);

  for (const item of SEQUENCE) {
    if (day < item.fromDay || day > item.toDay) continue;
    if (sent.has(item.kind)) continue;
    if (!item.steps.some((step) => pending.has(step))) continue;

    return item.kind;
  }

  return null;
}

export type OnboardingEmailContent = {
  accountType: string;
  baseUrl: string;
  firstName: string;
  /** Solo para el mail del link: si ya cargó horarios cambia el texto. */
  hasAvailability: boolean;
};

export type OnboardingEmail = {
  ctaLabel: string;
  ctaUrl: string;
  footnote: string;
  highlights: { icon: string; text: string }[];
  highlightsTitle: string;
  icon: string;
  paragraphs: string[];
  subject: string;
  text: string;
  title: string;
};

const FOOTNOTE =
  "¿Tenés dudas o preferís que te ayudemos? Respondé este mail y te contestamos nosotros, no un robot.";

/** Texto de cada mail. Sin datos de pacientes. */
export function buildOnboardingEmail(
  kind: OnboardingEmailKind,
  input: OnboardingEmailContent,
): OnboardingEmail {
  const greeting = input.firstName ? `Hola, ${input.firstName}.` : "Hola.";
  const isClinic = input.accountType === "CONSULTORIO";
  const base = input.baseUrl.replace(/\/$/, "");

  let subject: string;
  let title: string;
  let icon: string;
  let paragraphs: string[];
  let highlightsTitle: string;
  let highlights: { icon: string; text: string }[];
  let ctaLabel: string;
  let ctaUrl: string;

  if (kind === "onboarding_patients") {
    subject = "Tu primer paso en KineFlow: cargá tus pacientes";
    title = "Empecemos por tus pacientes";
    icon = "👋";
    paragraphs = [
      greeting,
      isClinic
        ? "Ya tenés la cuenta de tu consultorio en KineFlow. El primer paso es cargar a los pacientes."
        : "Ya tenés tu cuenta de KineFlow. El primer paso es cargar a tus pacientes.",
      "Si los tenés en un Excel, **subís la planilla y entran todos de una vez**. Si no, los cargás a mano en un minuto.",
    ];
    highlightsTitle = "Con tus pacientes cargados";
    highlights = [
      { icon: "📅", text: "Les das turno desde la agenda" },
      { icon: "📝", text: "Llevás su evaluación y sus evoluciones" },
      { icon: "💰", text: "Registrás el cobro de cada sesión" },
    ];
    ctaLabel = "Cargar mis pacientes";
    ctaUrl = `${base}/dashboard/pacientes`;
  } else if (kind === "onboarding_booking") {
    highlightsTitle = "Con tu link de reservas";
    highlights = [
      { icon: "⏰", text: "Reservan a cualquier hora, sin escribirte" },
      { icon: "📲", text: "El turno aparece solo en tu agenda" },
    ];

    if (!input.hasAvailability) {
      subject = "Que tus pacientes reserven solos: configurá tus horarios";
      title = "Configurá tus horarios y compartí tu link";
      icon = "📅";
      paragraphs = [
        greeting,
        isClinic
          ? "Cargá los días y horarios de cada profesional de tu equipo. Con eso KineFlow arma los turnos libres de la agenda."
          : "Contanos qué días y en qué horario atendés. Con eso KineFlow arma los turnos libres de tu agenda.",
        isClinic
          ? "Después compartí el link de reservas del consultorio por WhatsApp o en Instagram: los pacientes eligen el horario y el turno queda cargado."
          : "Después compartí tu link de reservas por WhatsApp o en tu Instagram: tus pacientes eligen el horario y el turno queda cargado.",
      ];
      ctaLabel = isClinic ? "Cargar horarios del equipo" : "Configurar mis horarios";
      ctaUrl = `${base}${isClinic ? "/dashboard/equipo" : "/dashboard/disponibilidad"}`;
    } else {
      subject = "Tu link de reservas ya está listo para compartir";
      title = "Compartí tu link de reservas";
      icon = "🔗";
      paragraphs = [
        greeting,
        isClinic
          ? "Ya están cargados los horarios, así que el link de reservas del consultorio está listo."
          : "Ya cargaste tus horarios, así que tu link de reservas está listo.",
        "Compartilo por WhatsApp o ponelo en la bio de Instagram: los pacientes eligen el horario y el turno queda cargado en la agenda.",
      ];
      ctaLabel = "Ver mi link de reservas";
      ctaUrl = `${base}/dashboard/disponibilidad`;
    }
  } else {
    subject = "Completá tu perfil: es lo primero que ven al reservar";
    title = "Completá tu perfil público";
    icon = "🪪";
    paragraphs = [
      greeting,
      isClinic
        ? "Cuando alguien abre el link de reservas del consultorio, arriba ve su perfil. Con dos líneas sobre cómo trabajan y los tratamientos que hacen, sabe a quién le está pidiendo el turno."
        : "Cuando alguien abre tu link de reservas, arriba ve tu perfil. Con dos líneas sobre cómo trabajás y los tratamientos que hacés, sabe a quién le está pidiendo el turno.",
      "Te lleva un par de minutos y lo podés cambiar cuando quieras.",
    ];
    highlightsTitle = "Qué podés sumar";
    highlights = [
      { icon: "✍️", text: "Una presentación corta" },
      { icon: "🩺", text: "Los tratamientos que hacés" },
      { icon: "📍", text: "Tu localidad y si atendés a domicilio" },
    ];
    ctaLabel = "Completar mi perfil";
    ctaUrl = `${base}/dashboard/configuracion#perfil`;
  }

  const text = [
    ...paragraphs.map((paragraph) => paragraph.replace(/\*\*/g, "")),
    "",
    `${ctaLabel}: ${ctaUrl}`,
    "",
    FOOTNOTE,
  ].join("\n");

  return {
    ctaLabel,
    ctaUrl,
    footnote: FOOTNOTE,
    highlights,
    highlightsTitle,
    icon,
    paragraphs,
    subject,
    text,
    title,
  };
}
