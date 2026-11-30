/**
 * Coseguro y rendición a obras sociales / ART. Lógica pura (sin red).
 *
 * Coseguro: monto fijo opcional por sesión que paga el paciente cuando se
 * atiende por una obra social o ART. Sin coseguro cargado todo sigue igual:
 * los turnos de cobertura no se le cobran al paciente.
 *
 * Regla de la rendición (a validar con la clínica):
 *   a facturar por sesión = máx(0, valor por sesión − coseguro de la sesión)
 *   total a facturar = suma de cada sesión asistida
 * Es decir, la obra social paga el valor de la sesión menos lo que ya pagó el
 * paciente. Valor por sesión = precio actual del prestador (Configuración);
 * si no tiene, el monto guardado en el turno. Coseguro de la sesión = la copia
 * guardada en el turno; si el turno no tiene (turnos anteriores al coseguro),
 * el coseguro actual del prestador.
 */

export type CoveragePaymentType = "PARTICULAR" | "OBRA_SOCIAL" | "ART";

export function isCoveragePayment(paymentType: string | null | undefined) {
  return paymentType === "OBRA_SOCIAL" || paymentType === "ART";
}

function positiveOrNull(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** El paciente paga algo en este turno: particular o cobertura con coseguro. */
export function isPatientChargeable(appointment: {
  copayAmount?: number | null;
  paymentType?: string | null;
}) {
  const paymentType = appointment.paymentType ?? "PARTICULAR";

  if (paymentType === "PARTICULAR") {
    return true;
  }

  return isCoveragePayment(paymentType) && positiveOrNull(appointment.copayAmount) !== null;
}

/** Lo que paga (o pagó) el paciente: la sesión si es particular, el coseguro si es cobertura. */
export function getPatientChargeAmount(appointment: {
  copayAmount?: number | null;
  paymentType?: string | null;
  sessionAmount: number;
}) {
  const paymentType = appointment.paymentType ?? "PARTICULAR";

  if (paymentType === "PARTICULAR") {
    return appointment.sessionAmount;
  }

  return positiveOrNull(appointment.copayAmount) ?? 0;
}

/** Lo que la obra social paga por una sesión. */
export function coverageBillableAmount(sessionPrice: number, copayAmount: number | null) {
  return Math.max(0, (Number(sessionPrice) || 0) - (positiveOrNull(copayAmount) ?? 0));
}

/**
 * Valor del campo "Coseguro por sesión" de Configuración.
 * "" → null (sin coseguro); undefined = valor inválido.
 */
export function parseCopayInput(value: string): number | null | undefined {
  const trimmed = value.trim().replace(",", ".");

  if (!trimmed) {
    return null;
  }

  const amount = Number(trimmed);

  if (!Number.isFinite(amount) || amount < 0) {
    return undefined;
  }

  return amount === 0 ? null : Math.round(amount * 100) / 100;
}

// ---------------------------------------------------------------------------
// Rendición mensual por obra social / ART (Excel de Reportes)

export type SettlementAppointment = {
  appointmentId: string;
  /** Copia del coseguro guardada en el turno (null si no tiene). */
  copayAmount: number | null;
  /** DD/MM/AAAA, ya formateada. */
  date: string;
  memberNumber: string;
  patientDocument: string;
  patientId: string;
  patientName: string;
  paymentType: string;
  providerId: string | null;
  /** Para ordenar. */
  scheduledAt: string;
  sessionAmount: number;
  /** Código crudo del estado del turno. */
  statusCode: string;
};

export type SettlementProvider = {
  copayAmount: number | null;
  id: string;
  name: string;
  sessionPrice: number | null;
};

export type SettlementOrderInfo = { orderNumber: string; sessionLabel: string };

export type SettlementRow = {
  billableTotal: number;
  copayPerSession: number | null;
  copayTotal: number;
  dates: string[];
  memberNumber: string;
  orderNumber: string;
  patientDocument: string;
  patientName: string;
  sessionCount: number;
  /** Valor por sesión; null si las sesiones tienen valores distintos. */
  sessionPrice: number | null;
  sessionsValueTotal: number;
};

export type SettlementSheet = {
  billableTotal: number;
  copayTotal: number;
  coverageLabel: string;
  providerId: string;
  providerName: string;
  rows: SettlementRow[];
  sessionCount: number;
};

const ATTENDED = new Set(["attended", "completed"]);

function sameOrNull(values: number[]) {
  if (values.length === 0) {
    return null;
  }

  return values.every((value) => value === values[0]) ? values[0] : null;
}

/**
 * Arma una hoja por prestador con una fila por paciente y N° de orden.
 * Solo cuenta sesiones asistidas de obra social / ART con prestador.
 */
export function buildCoverageSettlement(params: {
  appointments: readonly SettlementAppointment[];
  getOrderInfo?: (appointmentId: string) => SettlementOrderInfo | null;
  providers: { art: readonly SettlementProvider[]; insurance: readonly SettlementProvider[] };
}): SettlementSheet[] {
  const providerMaps = {
    ART: new Map(params.providers.art.map((provider) => [provider.id, provider])),
    OBRA_SOCIAL: new Map(params.providers.insurance.map((provider) => [provider.id, provider])),
  };
  const sheets = new Map<string, SettlementSheet & { groups: Map<string, SettlementRow & { values: number[]; copays: number[] }> }>();
  const sorted = [...params.appointments].sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));

  for (const appointment of sorted) {
    if (!ATTENDED.has(appointment.statusCode) || !isCoveragePayment(appointment.paymentType) || !appointment.providerId) {
      continue;
    }

    const coverage = appointment.paymentType as "OBRA_SOCIAL" | "ART";
    const provider = providerMaps[coverage].get(appointment.providerId);
    const sheetKey = `${coverage}:${appointment.providerId}`;
    let sheet = sheets.get(sheetKey);

    if (!sheet) {
      sheet = {
        billableTotal: 0,
        copayTotal: 0,
        coverageLabel: coverage === "ART" ? "ART" : "Obra social",
        groups: new Map(),
        providerId: appointment.providerId,
        providerName: provider?.name ?? (coverage === "ART" ? "ART sin nombre" : "Obra social sin nombre"),
        rows: [],
        sessionCount: 0,
      };
      sheets.set(sheetKey, sheet);
    }

    const value = positiveOrNull(provider?.sessionPrice) ?? (Number(appointment.sessionAmount) || 0);
    const copay = positiveOrNull(appointment.copayAmount) ?? positiveOrNull(provider?.copayAmount) ?? 0;
    const order = params.getOrderInfo?.(appointment.appointmentId) ?? null;
    const orderNumber = order?.orderNumber ?? "";
    const groupKey = `${appointment.patientId}:${orderNumber}`;
    let group = sheet.groups.get(groupKey);

    if (!group) {
      group = {
        billableTotal: 0,
        copayPerSession: null,
        copayTotal: 0,
        copays: [],
        dates: [],
        memberNumber: appointment.memberNumber,
        orderNumber,
        patientDocument: appointment.patientDocument,
        patientName: appointment.patientName,
        sessionCount: 0,
        sessionPrice: null,
        sessionsValueTotal: 0,
        values: [],
      };
      sheet.groups.set(groupKey, group);
    }

    const billable = coverageBillableAmount(value, copay);
    group.dates.push(appointment.date);
    group.sessionCount += 1;
    group.values.push(value);
    group.copays.push(copay);
    group.sessionsValueTotal += value;
    group.copayTotal += copay;
    group.billableTotal += billable;
    group.memberNumber ||= appointment.memberNumber;
    sheet.sessionCount += 1;
    sheet.copayTotal += copay;
    sheet.billableTotal += billable;
  }

  return [...sheets.values()]
    .map(({ groups, ...sheet }) => ({
      ...sheet,
      rows: [...groups.values()]
        .map(({ values, copays, ...row }) => ({
          ...row,
          copayPerSession: sameOrNull(copays),
          sessionPrice: sameOrNull(values),
        }))
        .sort((a, b) => a.patientName.localeCompare(b.patientName, "es") || a.orderNumber.localeCompare(b.orderNumber)),
    }))
    .sort((a, b) => a.providerName.localeCompare(b.providerName, "es") || a.coverageLabel.localeCompare(b.coverageLabel));
}

/**
 * Nombre de hoja válido para Excel: sin []:*?/\, hasta 31 caracteres y sin
 * repetir (se agrega " (2)", " (3)"…). Agrega el nombre a `used`.
 */
export function toExcelSheetName(name: string, used: Set<string>) {
  const base = (name.replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim() || "Hoja").slice(0, 31);
  let candidate = base;
  let counter = 2;

  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${counter})`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    counter += 1;
  }

  used.add(candidate.toLowerCase());
  return candidate;
}
