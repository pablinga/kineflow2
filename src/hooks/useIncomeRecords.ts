"use client";

import { formatArgentinaTime } from "@/lib/dates";
import { useCallback, useEffect, useState } from "react";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useRequireAuth } from "@/hooks/useRequireAuth";
import {
  paymentMethodLabels,
  paymentStatusLabels,
  type PaymentMethod,
  type PaymentStatus,
  type PaymentType,
} from "@/hooks/useAppointments";
import { getFriendlyErrorMessage, mapSupabaseError } from "@/lib/error-messages";
import { formatDate } from "@/lib/format";
import { appointmentStatusLabels } from "@/lib/appointment-ui";
import {
  type DepositStatus,
  depositIncome,
  getDepositChipLabel,
  remainingSessionAmount,
} from "@/lib/deposits";
import { coverageBillableAmount } from "@/lib/coverage-billing";
import { getSupabaseClient } from "@/lib/supabase";

export type IncomeRecord = {
  amount: number;
  date: string;
  /** Seña de la reserva online ("Seña pagada · $ 5.000"), si hubo. */
  depositLabel: string | null;
  id: string;
  modality: string;
  paidAt: string | null;
  patient: string;
  patientId: string;
  paymentMethod: PaymentMethod | "";
  paymentMethodLabel: string;
  paymentStatus: PaymentStatus;
  paymentStatusLabel: string;
  paymentType: PaymentType;
  scheduledAt: string;
  status: string;
  time: string;
};

export type IncomeSummary = {
  averageAmount: number;
  paidAmount: number;
  paidCount: number;
  pendingAmount: number;
  pendingCount: number;
  /** Sesiones asistidas por obra social / ART: se facturan a la cobertura. */
  toBillAmount: number;
  toBillCount: number;
};

/** "to_bill" = sesiones asistidas por obra social / ART. */
export type IncomePaymentFilter = PaymentStatus | "all" | "to_bill";

export type UseIncomeRecordsOptions = {
  fromDate: string;
  page: number;
  pageSize: number;
  patientSearch: string;
  paymentMethod: PaymentMethod | "all";
  paymentStatus: IncomePaymentFilter;
  toDate: string;
};

type IncomeAppointmentRow = {
  id: string;
  patient_id: string;
  scheduled_at: string;
  modality: "presencial" | "domicilio" | "virtual";
  status:
    | "pending"
    | "attended"
    | "cancelled"
    | "no_show"
    | "rescheduled"
    | "awaiting_payment"
    | "confirmed"
    | "completed";
  session_amount: number | null;
  copay_amount: number | string | null;
  payment_status: PaymentStatus | null;
  payment_method: PaymentMethod | null;
  payment_type: PaymentType | null;
  paid_at: string | null;
  deposit_amount: number | string | null;
  deposit_status: DepositStatus | null;
  patients: { full_name: string } | Array<{ full_name: string }> | null;
};

type AmountRow = {
  copay_amount: number | string | null;
  deposit_amount: number | string | null;
  deposit_status: DepositStatus | null;
  payment_status: PaymentStatus | null;
  payment_type: PaymentType | null;
  session_amount: number | null;
  status: IncomeAppointmentRow["status"];
};

const ATTENDED_STATUSES = ["attended", "completed"];

function isCoverage(paymentType: PaymentType | null) {
  return paymentType === "OBRA_SOCIAL" || paymentType === "ART";
}

function copayOf(row: { copay_amount: number | string | null }) {
  const value = Number(row.copay_amount ?? 0);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** Lo que el paciente pagó (o debe): la sesión, o el coseguro si es cobertura. */
function patientAmountOf(row: {
  copay_amount: number | string | null;
  payment_type: PaymentType | null;
  session_amount: number | null;
}) {
  return isCoverage(row.payment_type) ? copayOf(row) : Number(row.session_amount ?? 0);
}

type FilterableIncomeQuery = {
  eq: (column: string, value: unknown) => FilterableIncomeQuery;
  in: (column: string, values: unknown[]) => FilterableIncomeQuery;
  gte: (column: string, value: string) => FilterableIncomeQuery;
  ilike: (column: string, value: string) => FilterableIncomeQuery;
  lt: (column: string, value: string) => FilterableIncomeQuery;
  or: (filters: string) => FilterableIncomeQuery;
};

const emptySummary: IncomeSummary = {
  averageAmount: 0,
  paidAmount: 0,
  paidCount: 0,
  pendingAmount: 0,
  pendingCount: 0,
  toBillAmount: 0,
  toBillCount: 0,
};

const modalityLabels: Record<IncomeAppointmentRow["modality"], string> = {
  domicilio: "Domicilio",
  presencial: "Presencial",
  virtual: "Virtual",
};

function getPatient(
  patient: { full_name: string } | Array<{ full_name: string }> | null,
) {
  return Array.isArray(patient) ? patient[0] : patient;
}

function mapIncomeRecord(row: IncomeAppointmentRow): IncomeRecord {
  const paymentStatus = row.payment_status ?? "pending";
  const paymentMethod = row.payment_method ?? "";
  const paymentType = row.payment_type ?? "PARTICULAR";
  const coverageLabel = paymentType === "ART" ? "ART" : "Obra social";

  // Obra social / ART con coseguro: la fila muestra el coseguro del paciente.
  const copay = isCoverage(paymentType) ? copayOf(row) : 0;
  const coverageStatusLabel =
    copay > 0 && paymentStatus === "paid"
      ? `Coseguro cobrado · ${coverageLabel}`
      : copay > 0 && paymentStatus === "pending"
        ? `Coseguro pendiente · ${coverageLabel}`
        : ATTENDED_STATUSES.includes(row.status)
          ? `A facturar · ${coverageLabel}`
          : coverageLabel;

  return {
    amount: copay > 0 ? copay : Number(row.session_amount ?? 0),
    date: formatDate(row.scheduled_at),
    depositLabel: row.deposit_status
      ? getDepositChipLabel(row.deposit_status, Number(row.deposit_amount) || null)
      : null,
    id: row.id,
    modality: modalityLabels[row.modality],
    paidAt: row.paid_at,
    patient: getPatient(row.patients)?.full_name ?? "Paciente",
    patientId: row.patient_id,
    paymentMethod,
    paymentMethodLabel: paymentMethod ? paymentMethodLabels[paymentMethod] : "Sin medio",
    paymentStatus,
    paymentStatusLabel: isCoverage(paymentType)
      ? coverageStatusLabel
      : paymentStatusLabels[paymentStatus],
    paymentType,
    scheduledAt: row.scheduled_at,
    status: appointmentStatusLabels[row.status],
    time: formatArgentinaTime(row.scheduled_at),
  };
}

function toStartOfDayIso(dateValue: string) {
  return new Date(`${dateValue}T00:00:00-03:00`).toISOString();
}

function toExclusiveEndOfDayIso(dateValue: string) {
  const date = new Date(`${dateValue}T00:00:00-03:00`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString();
}

function applyFilters<T>(
  query: T,
  params: {
    fromDate: string;
    patientSearch: string;
    paymentMethod: PaymentMethod | "all";
    paymentStatus: IncomePaymentFilter;
    toDate: string;
    userId: string;
    workspaceId: string;
    workspaceType: string;
  },
) {
  let scopedQuery = query as FilterableIncomeQuery;

  scopedQuery = scopedQuery.eq("workspace_id", params.workspaceId);

  if (params.workspaceType === "PERSONAL") {
    scopedQuery = scopedQuery.eq("owner_id", params.userId);
  }

  if (params.fromDate) {
    scopedQuery = scopedQuery.gte("scheduled_at", toStartOfDayIso(params.fromDate));
  }

  if (params.toDate) {
    scopedQuery = scopedQuery.lt("scheduled_at", toExclusiveEndOfDayIso(params.toDate));
  }

  if (params.paymentStatus === "to_bill") {
    scopedQuery = scopedQuery
      .in("payment_type", ["OBRA_SOCIAL", "ART"])
      .in("status", ATTENDED_STATUSES);
  } else if (params.paymentStatus === "pending") {
    // Pendiente de cobro al paciente: turnos particulares y coseguros.
    scopedQuery = scopedQuery
      .eq("payment_status", "pending")
      .or("payment_type.eq.PARTICULAR,copay_amount.gt.0");
  } else if (params.paymentStatus !== "all") {
    scopedQuery = scopedQuery.eq("payment_status", params.paymentStatus);
  }

  if (params.paymentMethod !== "all") {
    scopedQuery = scopedQuery.eq("payment_method", params.paymentMethod);
  }

  const normalizedPatientSearch = params.patientSearch
    .trim()
    .replace(/[,%]/g, " ");

  if (normalizedPatientSearch) {
    scopedQuery = scopedQuery.ilike(
      "patients.full_name",
      `%${normalizedPatientSearch}%`,
    );
  }

  return scopedQuery as T;
}

function getSummary(rows: AmountRow[]): IncomeSummary {
  const paidRows = rows.filter((row) => row.payment_status === "paid");
  const pendingRows = rows.filter(
    (row) =>
      row.payment_status === "pending" &&
      patientAmountOf(row) > 0,
  );
  // A facturar: sesiones asistidas de cobertura. Si el paciente pagó el
  // coseguro (paid) siguen siendo a facturar; sin coseguro, como antes.
  const toBillRows = rows.filter(
    (row) =>
      isCoverage(row.payment_type) &&
      (row.payment_status !== "paid" || copayOf(row) > 0) &&
      ATTENDED_STATUSES.includes(row.status),
  );
  // Señas cobradas por Mercado Pago (incluidas las retenidas al cancelar): se
  // suman a lo cobrado; lo pendiente de la sesión es el saldo.
  const depositRows = rows.filter((row) => depositIncome({
    depositAmount: Number(row.deposit_amount) || null,
    depositStatus: row.deposit_status,
  }) > 0);
  const depositAmount = depositRows.reduce(
    (total, row) =>
      total +
      depositIncome({ depositAmount: Number(row.deposit_amount) || null, depositStatus: row.deposit_status }),
    0,
  );
  const paidAmount =
    paidRows.reduce(
      // Cobertura con coseguro cobrado: suma el coseguro. Sin coseguro, como
      // antes (el monto del turno).
      (total, row) =>
        total +
        (isCoverage(row.payment_type) && copayOf(row) > 0
          ? copayOf(row)
          : Number(row.session_amount ?? 0)),
      0,
    ) + depositAmount;
  const pendingAmount = pendingRows.reduce(
    (total, row) =>
      total +
      remainingSessionAmount({
        depositAmount: Number(row.deposit_amount) || null,
        depositStatus: row.deposit_status,
        sessionAmount: patientAmountOf(row),
      }),
    0,
  );
  const paidCount = new Set([...paidRows, ...depositRows]).size;

  return {
    averageAmount: paidCount > 0 ? paidAmount / paidCount : 0,
    paidAmount,
    paidCount,
    pendingAmount,
    pendingCount: pendingRows.length,
    // Lo que paga la cobertura: valor de la sesión menos el coseguro.
    toBillAmount: toBillRows.reduce(
      (total, row) =>
        total + coverageBillableAmount(Number(row.session_amount ?? 0), copayOf(row)),
      0,
    ),
    toBillCount: toBillRows.length,
  };
}

export function useIncomeRecords(options: UseIncomeRecordsOptions) {
  const { activeWorkspace, error: workspaceError, loaded: workspaceLoaded } =
    useActiveWorkspace();
  const { user } = useRequireAuth();
  const [records, setRecords] = useState<IncomeRecord[]>([]);
  const [summary, setSummary] = useState<IncomeSummary>(emptySummary);
  const [totalCount, setTotalCount] = useState(0);
  const [loaded, setLoaded] = useState(false);
  // Solo la primera carga bloquea la página; las siguientes (búsqueda,
  // filtros) actualizan la lista sin desmontar los inputs.
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [error, setError] = useState("");

  const loadIncome = useCallback(
    async (signal?: AbortSignal) => {
      if (!workspaceLoaded) {
        return;
      }

      setLoaded(false);
      setError("");

      try {
        if (workspaceError) {
          setError(workspaceError);
          setRecords([]);
          setSummary(emptySummary);
          setTotalCount(0);
          return;
        }

        if (!activeWorkspace?.id || !user?.id) {
          setError("No encontramos un espacio de trabajo activo.");
          setRecords([]);
          setSummary(emptySummary);
          setTotalCount(0);
          return;
        }

        const supabase = getSupabaseClient();
        const filterParams = {
          fromDate: options.fromDate,
          patientSearch: options.patientSearch,
          paymentMethod: options.paymentMethod,
          paymentStatus: options.paymentStatus,
          toDate: options.toDate,
          userId: user.id,
          workspaceId: activeWorkspace.id,
          workspaceType: activeWorkspace.type,
        };
        const from = (Math.max(options.page, 1) - 1) * options.pageSize;
        const to = from + options.pageSize - 1;
        let recordsQuery = applyFilters(
          supabase
            .from("appointments")
            .select(
              "id, patient_id, scheduled_at, modality, status, session_amount, copay_amount, payment_status, payment_method, payment_type, paid_at, deposit_amount, deposit_status, patients!inner(full_name)",
              { count: "exact" },
            )
            .order("scheduled_at", { ascending: false })
            .range(from, to),
          filterParams,
        );
        let summaryQuery = applyFilters(
          supabase
            .from("appointments")
            .select(
              "session_amount, copay_amount, payment_status, payment_type, status, deposit_amount, deposit_status, patients!inner(full_name)",
            ),
          filterParams,
        );

        if (signal) {
          recordsQuery = recordsQuery.abortSignal(signal);
          summaryQuery = summaryQuery.abortSignal(signal);
        }

        const [recordsResult, summaryResult] = await Promise.all([
          recordsQuery,
          summaryQuery,
        ]);

        if (signal?.aborted) {
          return;
        }

        if (recordsResult.error || summaryResult.error) {
          throw new Error(
            mapSupabaseError(recordsResult.error ?? summaryResult.error),
          );
        }

        setRecords(
          ((recordsResult.data ?? []) as unknown as IncomeAppointmentRow[]).map(
            mapIncomeRecord,
          ),
        );
        setSummary(getSummary((summaryResult.data ?? []) as AmountRow[]));
        setTotalCount(recordsResult.count ?? 0);
      } catch (loadError) {
        if (signal?.aborted) {
          return;
        }

        setError(
          getFriendlyErrorMessage(loadError, "No pudimos cargar ingresos."),
        );
        setRecords([]);
        setSummary(emptySummary);
        setTotalCount(0);
      } finally {
        if (!signal?.aborted) {
          setLoaded(true);
          setInitialLoaded(true);
        }
      }
    },
    [
      activeWorkspace?.id,
      activeWorkspace?.type,
      options.fromDate,
      options.page,
      options.pageSize,
      options.patientSearch,
      options.paymentMethod,
      options.paymentStatus,
      options.toDate,
      user?.id,
      workspaceError,
      workspaceLoaded,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();

    void loadIncome(controller.signal);

    return () => {
      controller.abort();
    };
  }, [loadIncome]);

  return {
    error,
    initialLoaded,
    loaded,
    records,
    refreshIncome: loadIncome,
    summary,
    totalCount,
  };
}
