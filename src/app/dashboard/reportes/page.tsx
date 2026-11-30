"use client";

import { Suspense, useEffect, useState } from "react";
import * as XLSX from "xlsx";
import { FileBarChart, Loader2 } from "lucide-react";
import { DashboardLoading } from "@/components/layout/DashboardLoading";
import { DashboardSidebar } from "@/components/layout/DashboardSidebar";
import { Button } from "@/components/ui/Button";
import { type PaymentType } from "@/hooks/useAppointments";
import { useArtProviders } from "@/hooks/useArtProviders";
import { useInsuranceProviders } from "@/hooks/useInsuranceProviders";
import { type ReportRow, useSessionsReport } from "@/hooks/useSessionsReport";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useWorkspaceMedicalOrders } from "@/hooks/useMedicalOrders";
import { useRequireAuth } from "@/hooks/useRequireAuth";
import { formatCurrency } from "@/lib/payment-ui";
import {
  buildCoverageSettlement,
  type SettlementSheet,
  toExcelSheetName,
} from "@/lib/coverage-billing";

const paymentTypeOptions: Array<{ label: string; value: "all" | PaymentType }> = [
  { label: "Todos", value: "all" },
  { label: "Particular", value: "PARTICULAR" },
  { label: "Obra social", value: "OBRA_SOCIAL" },
  { label: "ART", value: "ART" },
];

function getDefaultMonth() {
  const parts = new Intl.DateTimeFormat("en-US", {
    month: "2-digit",
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
  }).formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";

  return `${year}-${month}`;
}

type OrderColumns = { orderNumber: string; session: string };

function downloadExcel(
  rows: ReportRow[],
  month: string,
  hideProfessional: boolean,
  getOrderColumns: ((row: ReportRow) => OrderColumns) | null,
) {
  const worksheet = XLSX.utils.json_to_sheet(
    rows.map((row) => {
      const record: Record<string, string | number> = {
        Fecha: row.date,
        Hora: row.time,
        Paciente: row.patient,
      };

      if (!hideProfessional) {
        record.Profesional = row.professional;
      }

      record["Tipo de pago"] = row.paymentType;
      record.Proveedor = row.provider;
      record["N° afiliado"] = row.memberNumber;

      if (getOrderColumns) {
        const order = getOrderColumns(row);
        record["N° orden"] = order.orderNumber;
        record["Sesión"] = order.session;
      }

      record.Monto = row.amount;
      record.Estado = row.status;

      return record;
    }),
  );
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Sesiones");
  XLSX.writeFile(workbook, `kineflow-sesiones-${month}.xlsx`);
}

// Rendición mensual: una hoja por obra social / ART con lo que hay que
// facturarle (regla en src/lib/coverage-billing.ts).
function downloadSettlementExcel(sheets: SettlementSheet[], month: string) {
  const workbook = XLSX.utils.book_new();
  const usedNames = new Set<string>();
  const summary: Array<Array<string | number>> = [
    [`Rendición por obra social / ART · ${month}`],
    [],
    ["Prestador", "Tipo", "Sesiones", "Coseguro total", "Total a facturar"],
    ...sheets.map((sheet) => [
      sheet.providerName,
      sheet.coverageLabel,
      sheet.sessionCount,
      sheet.copayTotal,
      sheet.billableTotal,
    ]),
    [],
    ["A facturar por sesión = valor por sesión − coseguro (nunca menos de 0)."],
  ];
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet(summary),
    toExcelSheetName("Resumen", usedNames),
  );

  for (const sheet of sheets) {
    const data: Array<Array<string | number>> = [
      [`${sheet.providerName} (${sheet.coverageLabel}) · ${month}`],
      [],
      [
        "Paciente",
        "DNI",
        "N° afiliado",
        "N° orden",
        "Fechas de las sesiones",
        "Cantidad",
        "Valor por sesión",
        "Coseguro por sesión",
        "Total coseguro",
        "Total a facturar",
      ],
      ...sheet.rows.map((row) => [
        row.patientName,
        row.patientDocument,
        row.memberNumber,
        row.orderNumber,
        row.dates.join(", "),
        row.sessionCount,
        row.sessionPrice ?? "Varios",
        row.copayPerSession ?? "Varios",
        row.copayTotal,
        row.billableTotal,
      ]),
      [],
      ["Total", "", "", "", "", sheet.sessionCount, "", "", sheet.copayTotal, sheet.billableTotal],
    ];
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet(data),
      toExcelSheetName(sheet.providerName, usedNames),
    );
  }

  XLSX.writeFile(workbook, `kineflow-rendicion-${month}.xlsx`);
}

function SessionsReportPageContent() {
  const { authError, loading, redirecting } = useRequireAuth();
  const { activeWorkspace, loaded: workspaceLoaded } = useActiveWorkspace();
  const [month, setMonth] = useState(getDefaultMonth);
  const [paymentType, setPaymentType] = useState<"all" | PaymentType>("all");
  const [providerId, setProviderId] = useState("");
  const { providers: insuranceProviders } = useInsuranceProviders();
  const { providers: artProviders } = useArtProviders();
  const activeInsuranceProviders = insuranceProviders.filter(
    (provider) => provider.active,
  );
  const activeArtProviders = artProviders.filter((provider) => provider.active);
  const {
    error: reportError,
    initialLoaded: reportInitialLoaded,
    loaded: reportLoaded,
    providers: reportProviders,
    rows,
  } = useSessionsReport({
    month,
    paymentType,
    providerId,
  });
  const hideProfessional = activeWorkspace?.type === "PERSONAL";
  // N° de orden y sesión, solo si el espacio usa órdenes médicas.
  const medicalOrders = useWorkspaceMedicalOrders();
  const getOrderColumns = medicalOrders.hasOrders
    ? (row: ReportRow): OrderColumns => {
        const info = medicalOrders.byAppointment.get(row.appointmentId);

        if (!info || info.kind === "no_order") {
          return { orderNumber: "", session: info ? "Sin orden" : "" };
        }

        const order = medicalOrders.ordersById.get(info.orderId);

        return {
          orderNumber: order?.orderNumber ?? "",
          session:
            info.kind === "covered"
              ? `${info.sessionNumber}/${info.authorizedSessions}`
              : "Fuera de orden",
        };
      }
    : null;
  const totalAmount = rows.reduce((total, row) => total + row.amount, 0);
  const settlementSheets = buildCoverageSettlement({
    appointments: rows.map((row) => ({
      appointmentId: row.appointmentId,
      copayAmount: row.copayAmount,
      date: row.date,
      memberNumber: row.memberNumber,
      patientDocument: row.patientDocument,
      patientId: row.patientId,
      patientName: row.patient,
      paymentType: row.paymentTypeCode,
      providerId: row.providerId,
      scheduledAt: row.scheduledAt,
      sessionAmount: row.amount,
      statusCode: row.statusCode,
    })),
    getOrderInfo: getOrderColumns
      ? (appointmentId) => {
          const info = medicalOrders.byAppointment.get(appointmentId);
          const order =
            info && info.kind !== "no_order"
              ? medicalOrders.ordersById.get(info.orderId)
              : undefined;

          return order ? { orderNumber: order.orderNumber, sessionLabel: "" } : null;
        }
      : undefined,
    providers: reportProviders,
  });

  useEffect(() => {
    setProviderId("");
  }, [paymentType]);

  if (authError) {
    return <DashboardLoading error={authError} />;
  }

  if (redirecting) {
    return (
      <DashboardLoading
        message="No hay una sesión activa. Te estamos llevando al login."
        title="Redirigiendo..."
      />
    );
  }

  if (loading || !workspaceLoaded || !reportInitialLoaded) {
    return <DashboardLoading />;
  }

  return (
    <main className="min-h-screen bg-ocean-50 lg:grid lg:grid-cols-[18rem_minmax(0,1fr)]">
      <DashboardSidebar />
      <section className="px-4 pb-24 pt-6 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-7xl">
          <header className="flex flex-col justify-between gap-4 rounded-lg border border-ocean-100 bg-white p-5 shadow-card md:flex-row md:items-center">
            <div>
              <p className="text-sm font-semibold text-ocean-700">Reportes</p>
              <h1 className="mt-1 text-3xl font-bold text-ink">
                Reporte mensual de sesiones
              </h1>
              <p className="mt-2 text-slate-600">
                Las sesiones del mes con obra social o ART y N° de afiliado,
                para rendir a cada prestador. Exportalas a Excel.
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                disabled={rows.length === 0}
                onClick={() => downloadExcel(rows, month, hideProfessional, getOrderColumns)}
                type="button"
              >
                Descargar Excel
              </Button>
              <Button
                disabled={settlementSheets.length === 0}
                onClick={() => downloadSettlementExcel(settlementSheets, month)}
                title="Excel con una hoja por obra social / ART: sesiones asistidas, coseguro y total a facturar"
                type="button"
                variant="secondary"
              >
                Rendición por obra social
              </Button>
            </div>
          </header>

          {reportError ? (
            <p className="mt-6 rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
              {reportError}
            </p>
          ) : null}

          <section className="mt-6 rounded-lg border border-ocean-100 bg-white p-5 shadow-card">
            <div className="grid gap-4 md:grid-cols-3">
              <label className="block">
                <span className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                  Mes
                  {!reportLoaded ? (
                    <Loader2
                      aria-label="Actualizando"
                      className="h-4 w-4 animate-spin text-ocean-500"
                    />
                  ) : null}
                </span>
                <input
                  className="mt-2 min-h-11 w-full rounded-lg border border-ocean-100 px-4 text-sm outline-none focus:border-ocean-400"
                  onChange={(event) => setMonth(event.target.value)}
                  type="month"
                  value={month}
                />
              </label>
              <label className="block">
                <span className="text-sm font-semibold text-slate-700">
                  Tipo de pago
                </span>
                <select
                  className="mt-2 min-h-11 w-full rounded-lg border border-ocean-100 bg-white px-4 text-sm outline-none focus:border-ocean-400"
                  onChange={(event) =>
                    setPaymentType(event.target.value as "all" | PaymentType)
                  }
                  value={paymentType}
                >
                  {paymentTypeOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              {paymentType === "OBRA_SOCIAL" ? (
                <label className="block">
                  <span className="text-sm font-semibold text-slate-700">
                    Obra social
                  </span>
                  <select
                    className="mt-2 min-h-11 w-full rounded-lg border border-ocean-100 bg-white px-4 text-sm outline-none focus:border-ocean-400"
                    onChange={(event) => setProviderId(event.target.value)}
                    value={providerId}
                  >
                    <option value="">Todas</option>
                    {activeInsuranceProviders.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {paymentType === "ART" ? (
                <label className="block">
                  <span className="text-sm font-semibold text-slate-700">
                    ART
                  </span>
                  <select
                    className="mt-2 min-h-11 w-full rounded-lg border border-ocean-100 bg-white px-4 text-sm outline-none focus:border-ocean-400"
                    onChange={(event) => setProviderId(event.target.value)}
                    value={providerId}
                  >
                    <option value="">Todas</option>
                    {activeArtProviders.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
          </section>

          <section className="mt-6 grid gap-3 md:grid-cols-2">
            <article className="rounded-lg border border-ocean-100 bg-white p-4 shadow-card">
              <p className="text-sm font-semibold text-slate-500">Sesiones</p>
              <p className="mt-2 text-xl font-bold text-ink">{rows.length}</p>
            </article>
            <article className="rounded-lg border border-ocean-100 bg-white p-4 shadow-card">
              <p className="text-sm font-semibold text-slate-500">
                Monto total
              </p>
              <p className="mt-2 text-xl font-bold text-ink">
                {formatCurrency(totalAmount)}
              </p>
            </article>
          </section>

          <section className="mt-6 rounded-lg border border-ocean-100 bg-white shadow-card">
            <div className="flex items-center gap-3 border-b border-ocean-100 p-5">
              <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-ocean-50 text-ocean-700">
                <FileBarChart className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-lg font-bold text-ink">
                  Sesiones del período
                </h2>
                <p className="text-sm text-slate-500">
                  {rows.length} registros encontrados.
                </p>
              </div>
            </div>

            {/* Celular: una tarjeta por sesión en lugar de la tabla ancha. */}
            <ul className="divide-y divide-ocean-100 md:hidden">
              {rows.map((row, index) => (
                <li
                  className="px-5 py-4 text-sm"
                  key={`${row.date}-${row.time}-${row.patient}-${index}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-ink">
                        {row.patient}
                      </p>
                      <p className="text-slate-600">
                        {row.date} · {row.time}
                        {hideProfessional || !row.professional
                          ? ""
                          : ` · ${row.professional}`}
                      </p>
                    </div>
                    <p className="shrink-0 font-bold text-ink">
                      {formatCurrency(row.amount)}
                    </p>
                  </div>
                  <p className="mt-1 text-slate-600">
                    {row.paymentType}
                    {row.provider ? ` · ${row.provider}` : ""}
                    {row.memberNumber ? ` · Afiliado ${row.memberNumber}` : ""}
                    {getOrderColumns && getOrderColumns(row).orderNumber
                      ? ` · Orden ${getOrderColumns(row).orderNumber} (${getOrderColumns(row).session})`
                      : ""}
                    {` · ${row.status}`}
                  </p>
                </li>
              ))}
            </ul>

            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[56rem] text-left text-sm">
                <thead className="bg-ocean-50 text-slate-600">
                  <tr>
                    <th className="px-5 py-3 font-semibold">Fecha</th>
                    <th className="px-5 py-3 font-semibold">Hora</th>
                    <th className="px-5 py-3 font-semibold">Paciente</th>
                    {hideProfessional ? null : (
                      <th className="px-5 py-3 font-semibold">Profesional</th>
                    )}
                    <th className="px-5 py-3 font-semibold">Tipo de pago</th>
                    <th className="px-5 py-3 font-semibold">Proveedor</th>
                    <th className="px-5 py-3 font-semibold">N° afiliado</th>
                    {getOrderColumns ? (
                      <>
                        <th className="px-5 py-3 font-semibold">N° orden</th>
                        <th className="px-5 py-3 font-semibold">Sesión</th>
                      </>
                    ) : null}
                    <th className="px-5 py-3 text-right font-semibold">
                      Monto
                    </th>
                    <th className="px-5 py-3 font-semibold">Estado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ocean-100">
                  {rows.map((row, index) => (
                    <tr key={`${row.date}-${row.time}-${row.patient}-${index}`}>
                      <td className="px-5 py-4 font-semibold text-slate-600">
                        {row.date}
                      </td>
                      <td className="px-5 py-4 text-slate-600">{row.time}</td>
                      <td className="px-5 py-4 text-ink">{row.patient}</td>
                      {hideProfessional ? null : (
                        <td className="px-5 py-4 text-slate-600">
                          {row.professional}
                        </td>
                      )}
                      <td className="px-5 py-4 text-slate-600">
                        {row.paymentType}
                      </td>
                      <td className="px-5 py-4 text-slate-600">
                        {row.provider}
                      </td>
                      <td className="px-5 py-4 text-slate-600">
                        {row.memberNumber}
                      </td>
                      {getOrderColumns ? (
                        <>
                          <td className="px-5 py-4 text-slate-600">
                            {getOrderColumns(row).orderNumber}
                          </td>
                          <td className="whitespace-nowrap px-5 py-4 text-slate-600">
                            {getOrderColumns(row).session}
                          </td>
                        </>
                      ) : null}
                      <td className="px-5 py-4 text-right font-bold text-ink">
                        {formatCurrency(row.amount)}
                      </td>
                      <td className="px-5 py-4 text-slate-600">
                        {row.status}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {rows.length === 0 ? (
              <div className="p-8 text-center">
                <p className="font-semibold text-ink">
                  No hay sesiones para los filtros seleccionados.
                </p>
              </div>
            ) : null}
          </section>
        </div>
      </section>
    </main>
  );
}

export default function SessionsReportPage() {
  return (
    <Suspense fallback={<DashboardLoading />}>
      <SessionsReportPageContent />
    </Suspense>
  );
}
