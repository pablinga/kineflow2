"use client";

import { Suspense, type FormEvent, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Printer } from "lucide-react";
import { DashboardLoading } from "@/components/layout/DashboardLoading";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useArtProviders } from "@/hooks/useArtProviders";
import { useInsuranceProviders } from "@/hooks/useInsuranceProviders";
import {
  type MedicalOrder,
  type MedicalOrderRow,
  mapOrder,
  ORDER_COLUMNS,
  toOrderAppointment,
} from "@/hooks/useMedicalOrders";
import { useRequireAuth } from "@/hooks/useRequireAuth";
import { appointmentSignatureBucketName } from "@/lib/appointment-signatures";
import {
  type AttendanceSheetCoverage,
  type AttendanceSheetRow,
  buildAttendanceSheetRows,
  getMonthRange,
  parseAttendanceSheetParams,
} from "@/lib/attendance-sheet";
import { formatArgentinaTime, toArgentinaDateValue } from "@/lib/dates";
import { getFriendlyErrorMessage, mapSupabaseError } from "@/lib/error-messages";
import { formatDate } from "@/lib/format";
import { allocateMedicalOrders } from "@/lib/medical-orders";
import { getSupabaseClient } from "@/lib/supabase";

type PatientRow = {
  document_number: string | null;
  full_name: string;
  insurance_member_number: string | null;
  insurance_provider_id: string | null;
};

type SheetAppointmentRow = {
  art_provider_id: string | null;
  clinic_professionals:
    | { profiles: { full_name: string } | Array<{ full_name: string }> | null }
    | Array<{ profiles: { full_name: string } | Array<{ full_name: string }> | null }>
    | null;
  id: string;
  insurance_member_number: string | null;
  insurance_provider_id: string | null;
  patient_id: string;
  payment_type: string;
  scheduled_at: string;
  signature_path: string | null;
  status: string;
};

type SheetData = {
  appointments: SheetAppointmentRow[];
  licenseNumber: string;
  orders: MedicalOrder[];
  patient: PatientRow;
  professionalName: string;
};

function first<T>(value: T | T[] | null | undefined) {
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

function getProfessionalName(row: SheetAppointmentRow) {
  return first(first(row.clinic_professionals)?.profiles)?.full_name ?? "";
}

async function loadSheetData(params: {
  ownerId: string | null;
  patientId: string;
  workspaceId: string;
  workspaceType: string;
}): Promise<SheetData> {
  const supabase = getSupabaseClient();
  const [patientResult, ordersResult, appointmentsResult, publicProfileResult, ownerResult] =
    await Promise.all([
      supabase
        .from("patients")
        .select("full_name, document_number, insurance_provider_id, insurance_member_number")
        .eq("id", params.patientId)
        .maybeSingle(),
      supabase
        .from("medical_orders")
        .select(ORDER_COLUMNS)
        .eq("workspace_id", params.workspaceId)
        .eq("patient_id", params.patientId),
      supabase
        .from("appointments")
        .select(
          "id, patient_id, scheduled_at, status, payment_type, insurance_provider_id, art_provider_id, insurance_member_number, signature_path, clinic_professionals(profiles(full_name))",
        )
        .eq("workspace_id", params.workspaceId)
        .eq("patient_id", params.patientId)
        .in("payment_type", ["OBRA_SOCIAL", "ART"])
        .neq("status", "cancelled")
        .order("scheduled_at", { ascending: true }),
      supabase
        .from("workspace_public_profiles")
        .select("license_number")
        .eq("workspace_id", params.workspaceId)
        .maybeSingle(),
      params.workspaceType === "PERSONAL" && params.ownerId
        ? supabase
            .from("profiles")
            .select("full_name, license_number")
            .eq("id", params.ownerId)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);

  const firstError = patientResult.error ?? ordersResult.error ?? appointmentsResult.error;

  if (firstError) {
    throw new Error(mapSupabaseError(firstError));
  }

  if (!patientResult.data) {
    throw new Error("No encontramos al paciente.");
  }

  // El perfil público y el perfil del profesional son opcionales: si no se
  // pueden leer, la planilla sale sin matrícula.
  const owner = (ownerResult.data ?? null) as { full_name: string | null; license_number: string | null } | null;
  const publicProfile = (publicProfileResult.data ?? null) as { license_number: string | null } | null;

  return {
    appointments: (appointmentsResult.data ?? []) as unknown as SheetAppointmentRow[],
    licenseNumber: owner?.license_number || publicProfile?.license_number || "",
    orders: ((ordersResult.data ?? []) as MedicalOrderRow[]).map(mapOrder),
    patient: patientResult.data as PatientRow,
    professionalName: owner?.full_name ?? "",
  };
}

async function loadSignatureUrls(paths: string[]) {
  if (paths.length === 0) {
    return new Map<string, string>();
  }

  const { data } = await getSupabaseClient()
    .storage.from(appointmentSignatureBucketName)
    .createSignedUrls(paths, 600);

  // Si una firma no se puede abrir, la celda queda vacía para firmar a mano.
  return new Map(
    (data ?? [])
      .filter((item) => item.path && item.signedUrl && !item.error)
      .map((item) => [item.path as string, item.signedUrl as string] as const),
  );
}

function PlanillaContent() {
  const params = useParams<{ id: string }>();
  const patientId = params.id;
  const searchParams = useSearchParams();
  const router = useRouter();
  const { authError, loading, redirecting } = useRequireAuth();
  const { activeWorkspace, loaded: workspaceLoaded } = useActiveWorkspace();
  const { providers: insuranceProviders } = useInsuranceProviders();
  const { providers: artProviders } = useArtProviders();
  const [data, setData] = useState<SheetData | null>(null);
  const [error, setError] = useState("");
  const [signatureUrls, setSignatureUrls] = useState<Map<string, string>>(new Map());
  const filter = parseAttendanceSheetParams({
    cobertura: searchParams.get("cobertura"),
    desde: searchParams.get("desde"),
    hasta: searchParams.get("hasta"),
    orden: searchParams.get("orden"),
    prestador: searchParams.get("prestador"),
  });
  const today = toArgentinaDateValue();
  const monthRange = getMonthRange(today);
  const [form, setForm] = useState({
    coverage: "OBRA_SOCIAL" as AttendanceSheetCoverage,
    from: monthRange.from,
    orderId: "",
    providerId: "",
    to: monthRange.to,
  });

  useEffect(() => {
    if (!workspaceLoaded || !activeWorkspace?.id || !patientId) {
      return;
    }

    let cancelled = false;

    loadSheetData({
      ownerId: activeWorkspace.ownerId,
      patientId,
      workspaceId: activeWorkspace.id,
      workspaceType: activeWorkspace.type,
    })
      .then((result) => {
        if (cancelled) return;
        setData(result);
        setForm((current) =>
          current.providerId || !result.patient.insurance_provider_id
            ? current
            : { ...current, providerId: result.patient.insurance_provider_id },
        );
      })
      .catch((loadError) => {
        if (!cancelled) {
          setError(getFriendlyErrorMessage(loadError, "No pudimos cargar la planilla."));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeWorkspace?.id, activeWorkspace?.ownerId, activeWorkspace?.type, patientId, workspaceLoaded]);

  const byAppointment = useMemo(() => {
    if (!data) {
      return new Map();
    }

    return allocateMedicalOrders(
      data.orders,
      data.appointments.map((row) => toOrderAppointment(row)),
      today,
    ).byAppointment;
  }, [data, today]);

  const selectedOrder =
    filter?.kind === "order" ? data?.orders.find((order) => order.id === filter.orderId) ?? null : null;

  const rows: AttendanceSheetRow[] = useMemo(() => {
    if (!data || !filter) {
      return [];
    }

    return buildAttendanceSheetRows({
      appointments: data.appointments.map((row) => ({
        date: toArgentinaDateValue(new Date(row.scheduled_at)),
        id: row.id,
        paymentType: row.payment_type,
        providerId: row.payment_type === "ART" ? row.art_provider_id : row.insurance_provider_id,
        scheduledAt: row.scheduled_at,
        signaturePath: row.signature_path,
        status: row.status,
      })),
      filter,
      orderInfo: (id) => byAppointment.get(id),
    });
    // filter se arma en cada render a partir de la URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [byAppointment, data, searchParams]);

  const signaturePathsKey = rows
    .map((row) => row.signaturePath)
    .filter(Boolean)
    .join("|");

  useEffect(() => {
    let cancelled = false;
    const paths = signaturePathsKey ? signaturePathsKey.split("|") : [];

    loadSignatureUrls(paths)
      .then((urls) => {
        if (!cancelled) setSignatureUrls(urls);
      })
      .catch(() => {
        if (!cancelled) setSignatureUrls(new Map());
      });

    return () => {
      cancelled = true;
    };
  }, [signaturePathsKey]);

  if (authError) {
    return <DashboardLoading error={authError} />;
  }

  if (redirecting) {
    return <DashboardLoading message="No hay una sesión activa. Te estamos llevando al login." title="Redirigiendo..." />;
  }

  if (loading || !workspaceLoaded || (!data && !error)) {
    return <DashboardLoading />;
  }

  const backHref = `/dashboard/pacientes/${patientId}`;

  if (error || !data) {
    return (
      <main className="min-h-screen bg-ocean-50 px-4 py-8">
        <div className="mx-auto max-w-3xl rounded-lg border border-red-100 bg-red-50 p-4 text-sm font-semibold text-red-700">
          {error || "No pudimos cargar la planilla."}{" "}
          <Link className="underline" href={backHref}>
            Volver a la ficha
          </Link>
        </div>
      </main>
    );
  }

  const providerOptions = (form.coverage === "ART" ? artProviders : insuranceProviders).filter(
    (provider) => provider.active || provider.id === form.providerId,
  );

  function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = new URLSearchParams();

    if (form.orderId) {
      query.set("orden", form.orderId);
    } else {
      query.set("cobertura", form.coverage);
      query.set("prestador", form.providerId);
      query.set("desde", form.from);
      query.set("hasta", form.to);
    }

    router.push(`/dashboard/pacientes/${patientId}/planilla?${query.toString()}`);
  }

  if (!filter) {
    return (
      <main className="min-h-screen bg-ocean-50 px-4 py-6 sm:px-6">
        <div className="mx-auto max-w-xl">
          <Link className="inline-flex items-center gap-2 text-sm font-semibold text-ocean-700" href={backHref}>
            <ArrowLeft className="h-4 w-4" />
            Volver a la ficha
          </Link>
          <form
            className="mt-4 space-y-4 rounded-lg border border-ocean-100 bg-white p-5 shadow-card"
            onSubmit={submitForm}
          >
            <div>
              <h1 className="text-xl font-bold text-ink">Planilla para la obra social</h1>
              <p className="mt-1 text-sm text-slate-600">
                {data.patient.full_name}: sesiones asistidas con columna de firma, lista para imprimir
                o guardar en PDF.
              </p>
            </div>

            {data.orders.length > 0 ? (
              <label className="block">
                <span className="text-sm font-semibold text-slate-700">Orden médica (opcional)</span>
                <select
                  className="mt-2 min-h-11 w-full rounded-lg border border-ocean-100 bg-white px-4 text-sm outline-none focus:border-ocean-400"
                  onChange={(event) => setForm((current) => ({ ...current, orderId: event.target.value }))}
                  value={form.orderId}
                >
                  <option value="">Sin orden: elegir cobertura y período</option>
                  {data.orders.map((order) => (
                    <option key={order.id} value={order.id}>
                      {order.providerName || "Sin prestador"} · N° {order.orderNumber} ·{" "}
                      {formatDate(order.issuedOn)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            {form.orderId ? null : (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block">
                    <span className="text-sm font-semibold text-slate-700">Cobertura</span>
                    <select
                      className="mt-2 min-h-11 w-full rounded-lg border border-ocean-100 bg-white px-4 text-sm outline-none focus:border-ocean-400"
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          coverage: event.target.value as AttendanceSheetCoverage,
                          providerId: "",
                        }))
                      }
                      value={form.coverage}
                    >
                      <option value="OBRA_SOCIAL">Obra social</option>
                      <option value="ART">ART</option>
                    </select>
                  </label>
                  <label className="block">
                    <span className="text-sm font-semibold text-slate-700">
                      {form.coverage === "ART" ? "ART" : "Obra social"}
                    </span>
                    <select
                      className="mt-2 min-h-11 w-full rounded-lg border border-ocean-100 bg-white px-4 text-sm outline-none focus:border-ocean-400"
                      onChange={(event) => setForm((current) => ({ ...current, providerId: event.target.value }))}
                      required
                      value={form.providerId}
                    >
                      <option value="">Elegir</option>
                      {providerOptions.map((provider) => (
                        <option key={provider.id} value={provider.id}>
                          {provider.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block">
                    <span className="text-sm font-semibold text-slate-700">Desde</span>
                    <input
                      className="mt-2 min-h-11 w-full rounded-lg border border-ocean-100 px-4 text-sm outline-none focus:border-ocean-400"
                      onChange={(event) => setForm((current) => ({ ...current, from: event.target.value }))}
                      required
                      type="date"
                      value={form.from}
                    />
                  </label>
                  <label className="block">
                    <span className="text-sm font-semibold text-slate-700">Hasta</span>
                    <input
                      className="mt-2 min-h-11 w-full rounded-lg border border-ocean-100 px-4 text-sm outline-none focus:border-ocean-400"
                      min={form.from}
                      onChange={(event) => setForm((current) => ({ ...current, to: event.target.value }))}
                      required
                      type="date"
                      value={form.to}
                    />
                  </label>
                </div>
              </>
            )}

            <button
              className="inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-ocean-600 px-5 text-sm font-semibold text-white transition hover:bg-ocean-700"
              type="submit"
            >
              Ver planilla
            </button>
          </form>
        </div>
      </main>
    );
  }

  const coverage: AttendanceSheetCoverage =
    filter.kind === "order" ? selectedOrder?.coverageType ?? "OBRA_SOCIAL" : filter.coverage;
  const providerId = filter.kind === "order" ? selectedOrder?.providerId ?? null : filter.providerId;
  const providerName =
    filter.kind === "order"
      ? selectedOrder?.providerName ?? ""
      : (coverage === "ART" ? artProviders : insuranceProviders).find((item) => item.id === providerId)?.name ?? "";
  const appointmentsById = new Map(data.appointments.map((row) => [row.id, row]));
  // N° de afiliado: el del último turno de la planilla; si no, el de la ficha.
  const memberNumber =
    [...rows].reverse().map((row) => appointmentsById.get(row.appointmentId)?.insurance_member_number).find(Boolean) ??
    (data.patient.insurance_provider_id === providerId ? data.patient.insurance_member_number : "") ??
    "";
  const isClinic = activeWorkspace?.type === "CLINICA";
  const professionalLabel = isClinic
    ? activeWorkspace?.name ?? ""
    : data.professionalName || activeWorkspace?.name || "";
  const periodLabel =
    filter.kind === "period"
      ? `${formatDate(filter.from)} al ${formatDate(filter.to)}`
      : rows.length > 0
        ? `${formatDate(rows[0].scheduledAt)} al ${formatDate(rows[rows.length - 1].scheduledAt)}`
        : "";

  return (
    <main className="min-h-screen bg-ocean-50 px-4 py-6 print:bg-white print:p-0 sm:px-6">
      <style>{`
        @page { size: A4; margin: 12mm; }
        @media print {
          body * { visibility: hidden; }
          #planilla-obra-social, #planilla-obra-social * { visibility: visible; }
          #planilla-obra-social { position: absolute; left: 0; top: 0; width: 100%; }
          #planilla-obra-social tr { break-inside: avoid; }
        }
      `}</style>
      <div className="mx-auto max-w-4xl">
        <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
          <Link className="inline-flex items-center gap-2 text-sm font-semibold text-ocean-700" href={backHref}>
            <ArrowLeft className="h-4 w-4" />
            Volver a la ficha
          </Link>
          <div className="flex flex-wrap gap-2">
            <Link
              className="inline-flex min-h-11 items-center rounded-lg border border-ocean-200 bg-white px-4 text-sm font-semibold text-ocean-800 hover:bg-ocean-50"
              href={`/dashboard/pacientes/${patientId}/planilla`}
            >
              Cambiar datos
            </Link>
            <button
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-ocean-600 px-4 text-sm font-semibold text-white hover:bg-ocean-700"
              onClick={() => window.print()}
              type="button"
            >
              <Printer className="h-4 w-4" />
              Imprimir / Guardar PDF
            </button>
          </div>
        </div>

        <article
          className="mt-4 rounded-lg border border-ocean-100 bg-white p-6 text-sm text-ink shadow-card print:mt-0 print:rounded-none print:border-0 print:p-0 print:shadow-none"
          id="planilla-obra-social"
        >
          <header className="border-b border-slate-300 pb-3">
            <h1 className="text-lg font-bold">Planilla de asistencia</h1>
            <p className="text-slate-600">
              {coverage === "ART" ? "ART" : "Obra social"}: <strong className="text-ink">{providerName || "-"}</strong>
              {periodLabel ? ` · Período: ${periodLabel}` : ""}
            </p>
          </header>

          <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2 print:grid-cols-2">
            <div>
              <dt className="inline font-semibold">{isClinic ? "Centro: " : "Profesional: "}</dt>
              <dd className="inline">{professionalLabel || "-"}</dd>
            </div>
            {data.licenseNumber ? (
              <div>
                <dt className="inline font-semibold">Matrícula: </dt>
                <dd className="inline">{data.licenseNumber}</dd>
              </div>
            ) : null}
            <div>
              <dt className="inline font-semibold">Paciente: </dt>
              <dd className="inline">{data.patient.full_name}</dd>
            </div>
            <div>
              <dt className="inline font-semibold">DNI: </dt>
              <dd className="inline">{data.patient.document_number || "-"}</dd>
            </div>
            <div>
              <dt className="inline font-semibold">N° de afiliado: </dt>
              <dd className="inline">{memberNumber || "-"}</dd>
            </div>
            {selectedOrder ? (
              <>
                <div>
                  <dt className="inline font-semibold">
                    {selectedOrder.coverageType === "ART" ? "N° de siniestro: " : "N° de orden / autorización: "}
                  </dt>
                  <dd className="inline">{selectedOrder.orderNumber}</dd>
                </div>
                <div>
                  <dt className="inline font-semibold">Sesiones autorizadas: </dt>
                  <dd className="inline">{selectedOrder.authorizedSessions}</dd>
                </div>
                {selectedOrder.prescriberName ? (
                  <div>
                    <dt className="inline font-semibold">Médico: </dt>
                    <dd className="inline">
                      {selectedOrder.prescriberName}
                      {selectedOrder.prescriberLicense ? ` (MP ${selectedOrder.prescriberLicense})` : ""}
                    </dd>
                  </div>
                ) : null}
                {selectedOrder.diagnosis ? (
                  <div className="sm:col-span-2 print:col-span-2">
                    <dt className="inline font-semibold">Diagnóstico: </dt>
                    <dd className="inline">{selectedOrder.diagnosis}</dd>
                  </div>
                ) : null}
              </>
            ) : null}
          </dl>

          {filter.kind === "order" && !selectedOrder ? (
            <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 font-semibold text-amber-800 print:hidden">
              No encontramos esa orden. Elegí otra con &quot;Cambiar datos&quot;.
            </p>
          ) : null}

          <table className="mt-4 w-full border-collapse text-left">
            <thead>
              <tr className="border-b-2 border-slate-400">
                <th className="py-2 pr-2 font-semibold">N° sesión</th>
                <th className="py-2 pr-2 font-semibold">Fecha</th>
                <th className="py-2 pr-2 font-semibold">Hora</th>
                {isClinic ? <th className="py-2 pr-2 font-semibold">Profesional</th> : null}
                <th className="w-48 py-2 font-semibold">Firma del paciente</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td className="py-4 text-slate-500" colSpan={isClinic ? 5 : 4}>
                    No hay sesiones asistidas para estos datos.
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const appointment = appointmentsById.get(row.appointmentId);
                  const signatureUrl = row.signaturePath ? signatureUrls.get(row.signaturePath) : undefined;

                  return (
                    <tr className="h-14 border-b border-slate-300" key={row.appointmentId}>
                      <td className="py-1 pr-2">{row.sessionNumber}</td>
                      <td className="py-1 pr-2">{formatDate(row.scheduledAt)}</td>
                      <td className="py-1 pr-2">{formatArgentinaTime(row.scheduledAt)}</td>
                      {isClinic ? (
                        <td className="py-1 pr-2">{appointment ? getProfessionalName(appointment) : ""}</td>
                      ) : null}
                      <td className="py-1">
                        {signatureUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img alt="Firma del paciente" className="h-12 max-w-[12rem] object-contain" src={signatureUrl} />
                        ) : null}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>

          <p className="mt-4">Total de sesiones: {rows.length}</p>

          <div className="mt-12 grid grid-cols-2 gap-10">
            <div className="border-t border-slate-400 pt-1 text-center text-xs">Firma y sello del profesional</div>
            <div className="border-t border-slate-400 pt-1 text-center text-xs">Firma del paciente</div>
          </div>
        </article>
      </div>
    </main>
  );
}

export default function PatientCoverageSheetPage() {
  return (
    <Suspense fallback={<DashboardLoading />}>
      <PlanillaContent />
    </Suspense>
  );
}
