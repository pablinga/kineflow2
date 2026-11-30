/**
 * Planilla de asistencia de un paciente para la obra social / ART. Lógica
 * pura (sin red): qué sesiones entran y con qué número.
 *
 * - Solo sesiones asistidas ("Asistió") de la cobertura elegida.
 * - Con una orden médica elegida: las sesiones que esa orden cubre (mismo
 *   reparto que `src/lib/medical-orders.ts`) con su número de sesión de la orden.
 * - Sin orden: las sesiones del período (desde / hasta, inclusive) del
 *   prestador elegido, numeradas 1, 2, 3… en orden de fecha.
 */

export type AttendanceSheetCoverage = "OBRA_SOCIAL" | "ART";

export type AttendanceSheetAppointment = {
  /** YYYY-MM-DD en hora de Argentina. */
  date: string;
  id: string;
  paymentType: string;
  providerId: string | null;
  scheduledAt: string;
  signaturePath: string | null;
  status: string;
};

export type AttendanceSheetOrderInfo =
  | { kind: "covered"; orderId: string; sessionNumber: number }
  | { kind: "exceeded"; orderId: string }
  | { kind: "no_order" };

export type AttendanceSheetRow = {
  appointmentId: string;
  date: string;
  scheduledAt: string;
  sessionNumber: number;
  signaturePath: string | null;
};

export type AttendanceSheetFilter =
  | {
      coverage: AttendanceSheetCoverage;
      from: string;
      kind: "period";
      providerId: string;
      to: string;
    }
  | {
      kind: "order";
      orderId: string;
    };

const ATTENDED = new Set(["attended", "completed"]);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function buildAttendanceSheetRows(params: {
  appointments: readonly AttendanceSheetAppointment[];
  filter: AttendanceSheetFilter;
  orderInfo?: (appointmentId: string) => AttendanceSheetOrderInfo | undefined;
}): AttendanceSheetRow[] {
  const attended = params.appointments
    .filter((appointment) => ATTENDED.has(appointment.status))
    .sort((a, b) =>
      a.scheduledAt === b.scheduledAt ? a.id.localeCompare(b.id) : a.scheduledAt.localeCompare(b.scheduledAt),
    );
  const filter = params.filter;

  if (filter.kind === "order") {
    return attended.flatMap((appointment) => {
      const info = params.orderInfo?.(appointment.id);

      if (!info || info.kind !== "covered" || info.orderId !== filter.orderId) {
        return [];
      }

      return [
        {
          appointmentId: appointment.id,
          date: appointment.date,
          scheduledAt: appointment.scheduledAt,
          sessionNumber: info.sessionNumber,
          signaturePath: appointment.signaturePath,
        },
      ];
    });
  }

  return attended
    .filter(
      (appointment) =>
        appointment.paymentType === filter.coverage &&
        appointment.providerId === filter.providerId &&
        (!filter.from || appointment.date >= filter.from) &&
        (!filter.to || appointment.date <= filter.to),
    )
    .map((appointment, index) => ({
      appointmentId: appointment.id,
      date: appointment.date,
      scheduledAt: appointment.scheduledAt,
      sessionNumber: index + 1,
      signaturePath: appointment.signaturePath,
    }));
}

/**
 * Lee los parámetros de la URL de la planilla. Devuelve null si faltan datos
 * (la página muestra el formulario para elegirlos).
 */
export function parseAttendanceSheetParams(params: {
  cobertura?: string | null;
  desde?: string | null;
  hasta?: string | null;
  orden?: string | null;
  prestador?: string | null;
}): AttendanceSheetFilter | null {
  if (params.orden) {
    return { kind: "order", orderId: params.orden };
  }

  const coverage = params.cobertura === "ART" ? "ART" : params.cobertura === "OBRA_SOCIAL" ? "OBRA_SOCIAL" : null;
  const from = params.desde && DATE_PATTERN.test(params.desde) ? params.desde : "";
  const to = params.hasta && DATE_PATTERN.test(params.hasta) ? params.hasta : "";

  if (!coverage || !params.prestador || !from || !to || from > to) {
    return null;
  }

  return { coverage, from, kind: "period", providerId: params.prestador, to };
}

/** Primer y último día del mes de `today` (YYYY-MM-DD). */
export function getMonthRange(today: string) {
  const [year, month] = today.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthText = String(month).padStart(2, "0");

  return { from: `${year}-${monthText}-01`, to: `${year}-${monthText}-${String(lastDay).padStart(2, "0")}` };
}
