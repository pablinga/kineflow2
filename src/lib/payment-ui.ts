import type { Appointment } from "@/hooks/useAppointments";
import { isPatientChargeable } from "@/lib/coverage-billing";
import { formatCurrency } from "@/lib/format";

export const paymentStatusStyles: Record<string, string> = {
  Pendiente: "bg-amber-50 text-amber-800 ring-1 ring-amber-200",
  Cobrado: "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200",
  Bonificado: "bg-sky-50 text-sky-800 ring-1 ring-sky-200",
  "No corresponde": "bg-slate-100 text-slate-700 ring-1 ring-slate-200",
};

export { formatCurrency };

export function getPaymentDate(appointment: Appointment) {
  return appointment.paidAt
    ? new Date(`${appointment.paidAt}T00:00:00`)
    : new Date(appointment.scheduledAt);
}

// El paciente paga los turnos particulares y, si la obra social o ART tiene
// coseguro, el coseguro. Sin coseguro, los de cobertura no piden cobro ni
// ofrecen "Registrar cobro".
export function isPatientPaidAppointment(appointment: {
  copayAmount?: number | null;
  paymentType?: Appointment["paymentType"] | null;
}) {
  return isPatientChargeable(appointment);
}

export function getCoverageLabel(appointment: {
  paymentType?: Appointment["paymentType"] | null;
}) {
  return appointment.paymentType === "ART" ? "ART" : "Obra social";
}

export function isAttendedPendingPayment(appointment: Appointment) {
  return (
    appointment.status === "Asistió" &&
    appointment.paymentStatus === "pending" &&
    appointment.patientAmount > 0 &&
    isPatientPaidAppointment(appointment)
  );
}
