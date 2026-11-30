/**
 * Avisos por mail del vencimiento de la prueba gratis (3 por cuenta, una sola
 * vez cada uno). Lógica pura: la ruta /api/cron/trial-reminders consulta la
 * base y manda; acá se decide qué aviso toca y qué dice.
 *
 * Los días se cuentan en fechas de Argentina (UTC-3 fijo, sin horario de
 * verano), así "te quedan 3 días" no cambia según la hora en que corra el cron.
 */

export const TRIAL_REMINDER_KINDS = ["trial_14d", "trial_3d", "trial_ended"] as const;
export type TrialReminderKind = (typeof TRIAL_REMINDER_KINDS)[number];

/** Cuentas con prueba propia. Recepción usa la de su clínica. */
const TRIAL_ACCOUNT_TYPES = new Set(["KINESIOLOGO", "CONSULTORIO"]);

const ARGENTINA_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Número de día (desde 1970) de la fecha en Argentina. */
export function argentinaDayNumber(date: Date) {
  return Math.floor((date.getTime() - ARGENTINA_OFFSET_MS) / DAY_MS);
}

/** Días de calendario argentino que faltan hasta el vencimiento (0 = vence hoy). */
export function getTrialDaysLeft(trialEndsAt: string, now: Date) {
  return argentinaDayNumber(new Date(trialEndsAt)) - argentinaDayNumber(now);
}

export type TrialReminderInput = {
  accountType: string | null;
  alreadySent: readonly string[];
  hasActiveSubscription: boolean;
  now: Date;
  trialEndsAt: string | null;
};

/**
 * Qué aviso corresponde hoy, o null. Las ventanas tienen margen para que un
 * día sin cron no haga perder el aviso:
 * - trial_14d: faltan entre 14 y 4 días.
 * - trial_3d: faltan entre 3 y 1 día.
 * - trial_ended: venció hoy o hace hasta 3 días (no se escribe a pruebas
 *   vencidas hace más tiempo).
 */
export function decideTrialReminder(input: TrialReminderInput): TrialReminderKind | null {
  if (!input.accountType || !TRIAL_ACCOUNT_TYPES.has(input.accountType)) return null;
  if (input.hasActiveSubscription || !input.trialEndsAt) return null;

  const endsAt = new Date(input.trialEndsAt);
  if (Number.isNaN(endsAt.getTime())) return null;

  const daysLeft = getTrialDaysLeft(input.trialEndsAt, input.now);
  const sent = new Set(input.alreadySent);
  let kind: TrialReminderKind | null = null;

  if (daysLeft >= 4 && daysLeft <= 14) kind = "trial_14d";
  else if (daysLeft >= 1 && daysLeft <= 3) kind = "trial_3d";
  else if (daysLeft >= -3 && daysLeft <= 0) kind = "trial_ended";

  return kind && !sent.has(kind) ? kind : null;
}

/**
 * Emails a los que nunca se manda: dominios reservados para pruebas (RFC 2606
 * y 6761). Mandarles rebota y daña la reputación del dominio de envío.
 */
export function isDeliverableEmail(email: string | null | undefined) {
  const domain = email?.trim().toLowerCase().split("@")[1];

  if (!domain || !domain.includes(".")) return false;
  if (domain === "example.com" || domain === "example.org" || domain === "example.net") return false;

  return !/\.(test|invalid|example|localhost)$/.test(domain);
}

/** "martes 23 de diciembre" en hora argentina. */
export function formatTrialEndDate(trialEndsAt: string) {
  return new Intl.DateTimeFormat("es-AR", {
    day: "numeric",
    month: "long",
    timeZone: "America/Argentina/Buenos_Aires",
    weekday: "long",
  }).format(new Date(trialEndsAt));
}

export type TrialReminderEmailInput = {
  accountType: string;
  appointments: number;
  consultorioPrice: string;
  daysLeft: number;
  firstName: string;
  independentPrice: string;
  patients: number;
  plansUrl: string;
  trialEndDate: string;
};

export type TrialReminderEmail = {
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

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

/** Texto de cada aviso. Los textos no llevan datos de pacientes, solo conteos. */
export function buildTrialReminderEmail(
  kind: TrialReminderKind,
  input: TrialReminderEmailInput,
): TrialReminderEmail {
  const greeting = input.firstName ? `Hola, ${input.firstName}.` : "Hola.";
  const isClinic = input.accountType === "CONSULTORIO";
  const price = isClinic ? input.consultorioPrice : input.independentPrice;
  const planName = isClinic ? "Consultorio" : "Particular";
  const usage =
    input.patients > 0 || input.appointments > 0
      ? `Hasta ahora cargaste ${plural(input.patients, "paciente", "pacientes")} y ${plural(input.appointments, "turno", "turnos")}.`
      : "Todavía no cargaste pacientes: si querés, te ayudamos a importarlos desde un Excel.";

  const highlights = [
    { icon: "📅", text: "Agenda con reservas online" },
    { icon: "💬", text: "Recordatorios por WhatsApp 24 h antes" },
    { icon: "📝", text: "Evoluciones, órdenes y reportes de obras sociales" },
  ];

  let subject: string;
  let title: string;
  let icon: string;
  let paragraphs: string[];

  if (kind === "trial_14d") {
    subject = `Te quedan ${input.daysLeft} días de prueba en KineFlow`;
    title = `Te quedan ${input.daysLeft} días de prueba`;
    icon = "⏳";
    paragraphs = [
      greeting,
      `Tu prueba gratis de KineFlow termina el **${input.trialEndDate}**. ${usage}`,
      `Para seguir usándolo sin cortes, elegí el plan ${planName} (**${price}**). Tus datos quedan como están.`,
    ];
  } else if (kind === "trial_3d") {
    subject =
      input.daysLeft === 1
        ? "Tu prueba de KineFlow termina mañana"
        : `Tu prueba de KineFlow termina en ${input.daysLeft} días`;
    title = input.daysLeft === 1 ? "Tu prueba termina mañana" : `Tu prueba termina en ${input.daysLeft} días`;
    icon = "⏰";
    paragraphs = [
      greeting,
      `El **${input.trialEndDate}** termina tu prueba gratis. ${usage}`,
      `Después de esa fecha vas a poder ver todo, pero no cargar turnos ni pacientes nuevos. Con el plan ${planName} (**${price}**) seguís sin cortes.`,
    ];
  } else {
    subject = "Terminó tu prueba de KineFlow: tus datos siguen ahí";
    title = "Terminó tu prueba gratis";
    icon = "🔒";
    paragraphs = [
      greeting,
      `Tu prueba gratis terminó el **${input.trialEndDate}**. ${usage}`,
      "No se borró nada: podés entrar y ver tus pacientes, turnos y evoluciones. Para volver a cargar, elegí un plan.",
      `Plan ${planName}: **${price}**.`,
    ];
  }

  const footnote =
    "¿Necesitás más tiempo o tenés dudas? Respondé este mail y te contestamos nosotros, no un robot.";
  const ctaLabel = kind === "trial_ended" ? "Reactivar mi cuenta" : "Elegir mi plan";
  const text = [
    ...paragraphs.map((paragraph) => paragraph.replace(/\*\*/g, "")),
    "",
    `${ctaLabel}: ${input.plansUrl}`,
    "",
    footnote,
  ].join("\n");

  return {
    ctaLabel,
    ctaUrl: input.plansUrl,
    footnote,
    highlights,
    highlightsTitle:
      kind === "trial_ended" ? "Lo que recuperás con tu plan" : "Lo que seguís teniendo con tu plan",
    icon,
    paragraphs,
    subject,
    text,
    title,
  };
}
