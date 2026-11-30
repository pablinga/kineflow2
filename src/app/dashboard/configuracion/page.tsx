"use client";

import { type FormEvent, useEffect, useMemo, useState } from "react";
import {
  CalendarOff,
  Contact,
  HardHat,
  Plus,
  Save,
  ShieldCheck,
  Timer,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { DashboardLoading } from "@/components/layout/DashboardLoading";
import { DashboardSidebar } from "@/components/layout/DashboardSidebar";
import { FieldLabel } from "@/components/ui/FieldLabel";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { PushNotificationsCard } from "@/components/dashboard/PushNotificationsCard";
import { AttentionTypesSection } from "@/components/configuracion/AttentionTypesSection";
import { PublicProfileSection } from "@/components/configuracion/PublicProfileSection";
import { DepositSettingsSection } from "@/components/configuracion/DepositSettingsSection";
import { DeleteAccountCard } from "@/components/configuracion/DeleteAccountCard";
import { getFriendlyErrorMessage } from "@/lib/error-messages";
import { formatCurrency } from "@/lib/format";
import { useAccessLevel } from "@/hooks/useAccessLevel";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useRequireAuth } from "@/hooks/useRequireAuth";
import {
  WORKSPACE_COLOR_OPTIONS,
  type WorkspaceSettings,
  useWorkspaceSettings,
} from "@/hooks/useWorkspaceSettings";
import { useInsuranceProviders } from "@/hooks/useInsuranceProviders";
import { useArtProviders } from "@/hooks/useArtProviders";
import { parseCopayInput } from "@/lib/coverage-billing";
import { useWorkspaceBlockedDates } from "@/hooks/useWorkspaceBlockedDates";
import { MAX_TRAVEL_MINUTES } from "@/lib/home-visits";

type FormState = {
  address: string;
  color: string;
  defaultSessionDurationMinutes: string;
  defaultSessionPrice: string;
  email: string;
  homeVisitTravelMinutes: string;
  maxSimultaneousAppointments: string;
  name: string;
  phone: string;
};

const emptyForm: FormState = {
  address: "",
  color: WORKSPACE_COLOR_OPTIONS[0],
  defaultSessionDurationMinutes: "",
  defaultSessionPrice: "",
  email: "",
  homeVisitTravelMinutes: "",
  maxSimultaneousAppointments: "1",
  name: "",
  phone: "",
};

function toFormState(settings: WorkspaceSettings | null): FormState {
  if (!settings) {
    return emptyForm;
  }

  return {
    address: settings.address,
    color: settings.color,
    defaultSessionDurationMinutes:
      settings.defaultSessionDurationMinutes?.toString() ?? "",
    defaultSessionPrice: settings.defaultSessionPrice?.toString() ?? "",
    email: settings.email,
    homeVisitTravelMinutes: settings.homeVisitTravelMinutes?.toString() ?? "",
    maxSimultaneousAppointments: settings.maxSimultaneousAppointments.toString(),
    name: settings.name,
    phone: settings.phone,
  };
}

// Precio por sesión de un prestador: vacío = sin precio (null); si no es un
// número >= 0 devuelve undefined para mostrar el error.
function parseProviderPrice(value: string): number | null | undefined {
  const normalizedValue = value.trim().replace(",", ".");

  if (!normalizedValue) {
    return null;
  }

  const price = Number(normalizedValue);

  return Number.isFinite(price) && price >= 0 ? price : undefined;
}

const invalidProviderPriceMessage =
  "Ingresá un precio por sesión válido (0 o más), o dejalo vacío.";

function toNullableNumber(value: string) {
  const normalizedValue = value.trim().replace(",", ".");

  if (!normalizedValue) {
    return null;
  }

  const parsed = Number(normalizedValue);

  return Number.isFinite(parsed) ? parsed : null;
}

function formatDate(dateValue: string) {
  return new Date(`${dateValue}T12:00:00`).toLocaleDateString("es-AR", {
    day: "2-digit",
    month: "long",
    weekday: "long",
    year: "numeric",
  });
}

// Configuración agrupada por tema: antes era una sola página larga que
// mezclaba datos del espacio, catálogos, agenda y el dispositivo.
const CONFIG_SECTIONS = [
  { id: "general", label: "General" },
  { id: "atencion", label: "Atención y coberturas" },
  { id: "agenda", label: "Agenda" },
  { id: "notificaciones", label: "Notificaciones" },
  { id: "perfil", label: "Perfil público" },
  { id: "senas", label: "Señas" },
] as const;

type ConfigSection = (typeof CONFIG_SECTIONS)[number]["id"];

export default function WorkspaceSettingsPage() {
  const { authError, loading, redirecting } = useRequireAuth();
  const { activeWorkspace, loaded: workspaceLoaded } = useActiveWorkspace();
  const { isReadOnly, loaded: accessLoaded } = useAccessLevel();
  const {
    error: settingsError,
    loaded: settingsLoaded,
    settings,
    updateSettings,
  } = useWorkspaceSettings();
  const {
    addProvider,
    deleteProvider,
    error: providersError,
    loaded: providersLoaded,
    providers,
    updateProvider,
  } = useInsuranceProviders();
  const {
    addProvider: addArtProvider,
    deleteProvider: deleteArtProvider,
    error: artProvidersError,
    loaded: artProvidersLoaded,
    providers: artProviders,
    updateProvider: updateArtProvider,
  } = useArtProviders();
  const {
    addBlockedDate,
    blockedDates,
    deleteBlockedDate,
    error: blockedDatesError,
    loaded: blockedDatesLoaded,
  } = useWorkspaceBlockedDates();
  const [form, setForm] = useState<FormState>(emptyForm);
  const [section, setSection] = useState<ConfigSection>("general");

  // Permite entrar directo a una pestaña: /dashboard/configuracion#agenda.
  useEffect(() => {
    const hash = window.location.hash.replace("#", "");

    if (CONFIG_SECTIONS.some((item) => item.id === hash)) {
      setSection(hash as ConfigSection);
    }
  }, []);

  function selectSection(next: ConfigSection) {
    setSection(next);
    window.history.replaceState(null, "", `#${next}`);
  }
  const [blockedDateForm, setBlockedDateForm] = useState({
    blockedDate: "",
    reason: "",
  });
  const [providerName, setProviderName] = useState("");
  const [providerPrice, setProviderPrice] = useState("");
  const [artProviderName, setArtProviderName] = useState("");
  const [artProviderPrice, setArtProviderPrice] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const [savingBlockedDate, setSavingBlockedDate] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  const [savingArtProvider, setSavingArtProvider] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const loaded =
    accessLoaded &&
    workspaceLoaded &&
    settingsLoaded &&
    providersLoaded &&
    artProvidersLoaded &&
    blockedDatesLoaded;
  const canManage = activeWorkspace?.role === "ADMIN";
  const canEdit = canManage && !isReadOnly;
  const combinedError = useMemo(
    () =>
      [settingsError, providersError, artProvidersError, blockedDatesError, error]
        .filter(Boolean)
        .join(" "),
    [artProvidersError, blockedDatesError, error, providersError, settingsError],
  );

  useEffect(() => {
    setForm(toFormState(settings));
  }, [settings]);

  async function handleSaveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!canEdit) {
      return;
    }

    setSavingSettings(true);
    setError("");
    setMessage("");

    try {
      if (!form.name.trim()) {
        throw new Error("Ingresá un nombre para el espacio.");
      }

      const duration = toNullableNumber(form.defaultSessionDurationMinutes);
      const price = toNullableNumber(form.defaultSessionPrice);

      if (
        duration !== null &&
        (!Number.isInteger(duration) || duration <= 0)
      ) {
        throw new Error("La duración debe ser un número entero mayor a 0.");
      }

      if (price !== null && price < 0) {
        throw new Error("El precio sugerido no puede ser negativo.");
      }

      const maxSimultaneousAppointments = Number(
        form.maxSimultaneousAppointments,
      );

      if (
        !Number.isInteger(maxSimultaneousAppointments) ||
        maxSimultaneousAppointments < 1
      ) {
        throw new Error(
          "Los turnos simultáneos deben ser un número entero mayor o igual a 1.",
        );
      }

      const travelMinutes = toNullableNumber(form.homeVisitTravelMinutes);

      if (
        travelMinutes !== null &&
        (!Number.isInteger(travelMinutes) ||
          travelMinutes < 0 ||
          travelMinutes > MAX_TRAVEL_MINUTES)
      ) {
        throw new Error(
          `El tiempo de traslado debe ser un número entero entre 0 y ${MAX_TRAVEL_MINUTES}.`,
        );
      }

      await updateSettings({
        address: form.address,
        color: form.color,
        defaultSessionDurationMinutes: duration,
        defaultSessionPrice: price,
        email: form.email,
        homeVisitTravelMinutes: travelMinutes,
        maxSimultaneousAppointments,
        name: form.name,
        phone: form.phone,
      });
      setMessage("Configuración actualizada.");
    } catch (saveError) {
      setError(
        getFriendlyErrorMessage(
          saveError,
          "No pudimos guardar la configuración.",
        ),
      );
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleAddBlockedDate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!canEdit || !blockedDateForm.blockedDate) {
      return;
    }

    setSavingBlockedDate(true);
    setError("");
    setMessage("");

    try {
      await addBlockedDate(blockedDateForm.blockedDate, blockedDateForm.reason);
      setBlockedDateForm({ blockedDate: "", reason: "" });
      setMessage("Día bloqueado agregado.");
    } catch (saveError) {
      setError(
        getFriendlyErrorMessage(saveError, "No pudimos bloquear ese día."),
      );
    } finally {
      setSavingBlockedDate(false);
    }
  }

  async function handleAddProvider(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!canEdit || !providerName.trim()) {
      return;
    }

    const sessionPrice = parseProviderPrice(providerPrice);

    if (sessionPrice === undefined) {
      setError(invalidProviderPriceMessage);
      return;
    }

    setSavingProvider(true);
    setError("");
    setMessage("");

    try {
      await addProvider(providerName, sessionPrice);
      setProviderName("");
      setProviderPrice("");
      setMessage("Obra social agregada.");
    } catch (saveError) {
      setError(
        getFriendlyErrorMessage(saveError, "No pudimos agregar la obra social."),
      );
    } finally {
      setSavingProvider(false);
    }
  }

  async function handleAddArtProvider(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!canEdit || !artProviderName.trim()) {
      return;
    }

    const sessionPrice = parseProviderPrice(artProviderPrice);

    if (sessionPrice === undefined) {
      setError(invalidProviderPriceMessage);
      return;
    }

    setSavingArtProvider(true);
    setError("");
    setMessage("");

    try {
      await addArtProvider(artProviderName, sessionPrice);
      setArtProviderName("");
      setArtProviderPrice("");
      setMessage("ART agregada.");
    } catch (saveError) {
      setError(getFriendlyErrorMessage(saveError, "No pudimos agregar la ART."));
    } finally {
      setSavingArtProvider(false);
    }
  }

  // Precio por sesión editable en la fila; guarda al salir del campo (o con
  // Enter), igual que el checkbox "Activa" guarda al cambiar.
  function renderProviderPriceInput(
    provider: { id: string; name: string; sessionPrice: number | null },
    save: (sessionPrice: number | null) => Promise<void>,
  ) {
    return (
      <label className="flex flex-col gap-1 text-xs font-semibold text-slate-500">
        Precio
        <input
          aria-label={`Precio por sesión de ${provider.name}`}
          className="min-h-10 w-28 rounded-lg border border-ocean-100 px-2 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
          defaultValue={provider.sessionPrice ?? ""}
          disabled={!canEdit}
          // Se re-monta cuando cambia el precio guardado, para mostrar el valor nuevo.
          key={`${provider.id}-${provider.sessionPrice ?? "none"}`}
          min={0}
          onBlur={async (event) => {
            const sessionPrice = parseProviderPrice(event.target.value);

            if (sessionPrice === undefined) {
              setError(invalidProviderPriceMessage);
              return;
            }

            if (sessionPrice === provider.sessionPrice) {
              return;
            }

            setError("");
            setMessage("");

            try {
              await save(sessionPrice);
            } catch (saveError) {
              setError(
                getFriendlyErrorMessage(saveError, "No pudimos guardar el precio."),
              );
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          placeholder="Sin precio"
          step="0.01"
          title="Precio por sesión"
          type="number"
        />
      </label>
    );
  }

  // Coseguro por sesión (opcional): lo que paga el paciente en cada sesión con
  // esta cobertura. Se propone al cobrar el turno. Guarda al salir del campo.
  function renderProviderCopayInput(
    provider: { id: string; name: string; copayAmount: number | null },
    save: (copayAmount: number | null) => Promise<void>,
  ) {
    return (
      <label className="flex flex-col gap-1 text-xs font-semibold text-slate-500">
        Coseguro
        <input
          aria-label={`Coseguro por sesión de ${provider.name} (opcional)`}
          className="min-h-10 w-28 rounded-lg border border-ocean-100 px-2 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
          defaultValue={provider.copayAmount ?? ""}
          disabled={!canEdit}
          key={`${provider.id}-copay-${provider.copayAmount ?? "none"}`}
          min={0}
          onBlur={async (event) => {
            const copayAmount = parseCopayInput(event.target.value);

            if (copayAmount === undefined) {
              setError("El coseguro tiene que ser un número mayor o igual a 0.");
              return;
            }

            if (copayAmount === provider.copayAmount) {
              return;
            }

            setError("");
            setMessage("");

            try {
              await save(copayAmount);
            } catch (saveError) {
              setError(
                getFriendlyErrorMessage(saveError, "No pudimos guardar el coseguro."),
              );
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          placeholder="Sin coseguro"
          step="0.01"
          title="Coseguro por sesión (opcional)"
          type="number"
        />
      </label>
    );
  }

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

  if (loading || !loaded) {
    return <DashboardLoading />;
  }

  return (
    <main className="min-h-screen bg-ocean-50 lg:grid lg:grid-cols-[18rem_minmax(0,1fr)]">
      <DashboardSidebar />
      <PageContainer maxWidth="6xl">
        <PageHeader
          description="Ajustá los datos que ven tus pacientes y las reglas que afectan la práctica diaria."
          eyebrow="Configuración"
          title="Tu espacio de trabajo"
        />

        <nav
          aria-label="Secciones de configuración"
          className="mt-4 flex flex-wrap gap-1 rounded-lg border border-ocean-100 bg-white p-1 shadow-sm"
        >
          {CONFIG_SECTIONS.filter(
            // Señas: por ahora solo el espacio particular del kinesiólogo.
            (item) => item.id !== "senas" || activeWorkspace?.type === "PERSONAL",
          ).map((item) => (
            <button
              aria-current={section === item.id ? "page" : undefined}
              className={`inline-flex min-h-10 shrink-0 items-center rounded-md px-4 text-sm font-semibold transition ${
                section === item.id
                  ? "bg-ocean-600 text-white"
                  : "text-slate-700 hover:bg-ocean-50"
              }`}
              key={item.id}
              onClick={() => selectSection(item.id)}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </nav>

        {/* Arriba, para que se vean al guardar desde cualquier pestaña. */}
        {combinedError ? (
          <Alert className="mt-4" tone="error">
            {combinedError}
          </Alert>
        ) : null}
        {message ? (
          <Alert className="mt-4" tone="success">
            {message}
          </Alert>
        ) : null}

        {!canManage ? (
          <Alert className="mt-4" tone="warning" title="Solo lectura">
            Podés ver esta configuración, pero solo un administrador del espacio
            puede modificarla.
          </Alert>
        ) : null}

        {isReadOnly ? (
          <Alert className="mt-4" tone="warning" title="Solo lectura">
            Tu período de prueba gratuita venció. Activá un plan para modificar
            la configuración, los días bloqueados y las obras sociales.
          </Alert>
        ) : null}

        <form
          // Con la clase grid, el atributo hidden no alcanza para ocultarlo.
          className={`mt-4 gap-4 lg:grid-cols-2 ${
            section === "general" ? "grid" : "hidden"
          }`}
          onSubmit={handleSaveSettings}
        >
          <section className="rounded-lg border border-ocean-100 bg-white p-5 shadow-card sm:p-6">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-ocean-50 text-ocean-700">
                <Contact className="h-5 w-5" />
              </span>
              <h2 className="text-xl font-bold text-ink">Datos de contacto</h2>
            </div>
            <div className="mt-5 grid gap-4">
              <label className="block">
                <FieldLabel required>Nombre</FieldLabel>
                <input
                  className="mt-1 min-h-11 w-full rounded-lg border border-ocean-100 px-3 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
                  disabled={!canEdit}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, name: event.target.value }))
                  }
                  required
                  value={form.name}
                />
              </label>
              <label className="block">
                <FieldLabel>Dirección</FieldLabel>
                <input
                  className="mt-1 min-h-11 w-full rounded-lg border border-ocean-100 px-3 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
                  disabled={!canEdit}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      address: event.target.value,
                    }))
                  }
                  value={form.address}
                />
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <FieldLabel>Teléfono</FieldLabel>
                  <input
                    className="mt-1 min-h-11 w-full rounded-lg border border-ocean-100 px-3 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
                    disabled={!canEdit}
                    onChange={(event) =>
                      setForm((current) => ({
                        ...current,
                        phone: event.target.value,
                      }))
                    }
                    value={form.phone}
                  />
                </label>
                <label className="block">
                  <FieldLabel>Email</FieldLabel>
                  <input
                    className="mt-1 min-h-11 w-full rounded-lg border border-ocean-100 px-3 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
                    disabled={!canEdit}
                    onChange={(event) =>
                      setForm((current) => ({
                        ...current,
                        email: event.target.value,
                      }))
                    }
                    type="email"
                    value={form.email}
                  />
                </label>
              </div>
            </div>
          </section>

          <section className="rounded-lg border border-ocean-100 bg-white p-5 shadow-card sm:p-6">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-ocean-50 text-ocean-700">
                <Timer className="h-5 w-5" />
              </span>
              <h2 className="text-xl font-bold text-ink">
                Configuración de sesiones
              </h2>
            </div>
            <div className="mt-5 grid gap-4">
              <label className="block">
                <FieldLabel>Precio sugerido</FieldLabel>
                <input
                  className="mt-1 min-h-11 w-full rounded-lg border border-ocean-100 px-3 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
                  disabled={!canEdit}
                  min="0"
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      defaultSessionPrice: event.target.value,
                    }))
                  }
                  step="0.01"
                  type="number"
                  value={form.defaultSessionPrice}
                />
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <FieldLabel>Duración predeterminada (minutos)</FieldLabel>
                  <input
                    className="mt-1 min-h-11 w-full rounded-lg border border-ocean-100 px-3 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
                    disabled={!canEdit}
                    min="1"
                    onChange={(event) =>
                      setForm((current) => ({
                        ...current,
                        defaultSessionDurationMinutes: event.target.value,
                      }))
                    }
                    step="1"
                    type="number"
                    value={form.defaultSessionDurationMinutes}
                  />
                </label>
              </div>
              <label className="block">
                <span className="text-sm font-semibold text-slate-700">
                  {activeWorkspace?.type === "CLINICA"
                    ? "Turnos simultáneos por profesional"
                    : "Turnos simultáneos"}
                </span>
                <input
                  className="mt-2 min-h-11 w-full max-w-xs rounded-lg border border-ocean-100 px-4 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
                  disabled={!canEdit}
                  min={1}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      maxSimultaneousAppointments: event.target.value,
                    }))
                  }
                  type="number"
                  value={form.maxSimultaneousAppointments}
                />
                <p className="mt-1 text-xs text-slate-500">
                  {activeWorkspace?.type === "CLINICA"
                    ? "Cuántos pacientes puede atender un mismo profesional en el mismo horario (ej: sala de rehabilitación). Dejalo en 1 si cada profesional atiende de a un paciente por vez."
                    : "Cuántos pacientes podés atender en el mismo horario (ej: gimnasio terapéutico). Dejalo en 1 si atendés de a un paciente por vez."}
                </p>
              </label>
              <label className="block">
                <span className="text-sm font-semibold text-slate-700">
                  Tiempo de traslado entre domicilios (minutos)
                </span>
                <input
                  className="mt-2 min-h-11 w-full max-w-xs rounded-lg border border-ocean-100 px-4 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
                  disabled={!canEdit}
                  max={MAX_TRAVEL_MINUTES}
                  min={0}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      homeVisitTravelMinutes: event.target.value,
                    }))
                  }
                  placeholder="0"
                  step={1}
                  type="number"
                  value={form.homeVisitTravelMinutes}
                />
                <p className="mt-1 text-xs text-slate-500">
                  Solo si atendés a domicilio. Al sugerir horarios libres (también
                  en la reserva online) se deja este tiempo libre antes y después
                  de cada turno a domicilio. Dejalo vacío o en 0 si no lo necesitás.
                </p>
              </label>
            </div>
          </section>

          {canEdit ? (
            <div className="flex flex-col items-end gap-1 lg:col-span-2">
              <Button disabled={savingSettings} type="submit">
                <Save className="h-4 w-4" />
                {savingSettings ? "Guardando..." : "Guardar configuración"}
              </Button>
              <p className="text-xs text-slate-500">
                Guarda los datos de contacto y sesiones
                {activeWorkspace?.type === "CLINICA" ? " y color" : ""}. Los
                días bloqueados y las obras sociales se guardan al
                agregarlos.
              </p>
            </div>
          ) : null}
        </form>

        {/* Baja de la cuenta (Google Play exige poder pedirla desde la app). */}
        <div className="mt-4 lg:max-w-[calc(50%-0.5rem)]" hidden={section !== "general"}>
          <DeleteAccountCard />
        </div>

        <section
          className={`mt-4 grid-cols-1 gap-4 lg:grid-cols-2 ${
            section === "atencion" ? "grid" : "hidden"
          }`}
        >
          {/* Catálogo propio de cada workspace: clínica o particular. */}
          {activeWorkspace ? (
            <AttentionTypesSection
              canEdit={canEdit}
              capacity={settings?.maxSimultaneousAppointments ?? 1}
              workspaceType={activeWorkspace.type}
            />
          ) : null}

          <div className="rounded-lg border border-ocean-100 bg-white p-5 shadow-card sm:p-6">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-ocean-50 text-ocean-700">
                <ShieldCheck className="h-5 w-5" />
              </span>
              <h2 className="text-xl font-bold text-ink">Obras sociales</h2>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              En cada una podés cargar el precio por sesión y el coseguro por
              sesión (opcional): lo que paga el paciente. Si tiene coseguro, al
              cobrar el turno se propone ese monto.
            </p>

            <form className="mt-5 flex gap-2 sm:gap-3" onSubmit={handleAddProvider}>
              <input
                className="min-h-11 min-w-0 flex-1 rounded-lg border border-ocean-100 px-3 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
                disabled={!canEdit}
                onChange={(event) => setProviderName(event.target.value)}
                placeholder="Nombre de la obra social"
                required
                value={providerName}
              />
              <input
                aria-label="Precio por sesión"
                className="min-h-11 w-24 shrink-0 rounded-lg border border-ocean-100 px-3 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50 sm:w-36"
                disabled={!canEdit}
                min={0}
                onChange={(event) => setProviderPrice(event.target.value)}
                placeholder="Precio"
                step="0.01"
                type="number"
                value={providerPrice}
              />
              <Button
                aria-label="Agregar obra social"
                className="w-11 shrink-0 !px-0"
                disabled={!canEdit || savingProvider}
                title="Agregar obra social"
                type="submit"
              >
                <Plus className="h-5 w-5" />
              </Button>
            </form>

            <div className="mt-5 space-y-3">
              {providers.length === 0 ? (
                <div className="rounded-lg border border-dashed border-ocean-200 bg-ocean-50 p-4 text-sm font-semibold text-ocean-800">
                  No hay obras sociales cargadas.
                </div>
              ) : null}
              {providers.map((provider) => (
                <div
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ocean-100 p-3"
                  key={provider.id}
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-ink">
                      {provider.name}
                    </p>
                    <p className="mt-1 text-xs font-semibold text-slate-500">
                      {provider.active ? "Activa" : "Inactiva"} ·{" "}
                      {provider.sessionPrice === null
                        ? "Sin precio"
                        : formatCurrency(provider.sessionPrice)}
                      {provider.copayAmount
                        ? ` · Coseguro ${formatCurrency(provider.copayAmount)}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    {renderProviderPriceInput(provider, async (sessionPrice) => {
                      await updateProvider(provider.id, { sessionPrice });
                      setMessage("Obra social actualizada.");
                    })}
                    {renderProviderCopayInput(provider, async (copayAmount) => {
                      await updateProvider(provider.id, { copayAmount });
                      setMessage("Obra social actualizada.");
                    })}
                    <label className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700">
                      <input
                        checked={provider.active}
                        className="h-4 w-4 accent-ocean-600"
                        disabled={!canEdit}
                        onChange={async (event) => {
                          try {
                            await updateProvider(provider.id, {
                              active: event.target.checked,
                            });
                            setMessage("Obra social actualizada.");
                          } catch (updateError) {
                            setError(
                              getFriendlyErrorMessage(
                                updateError,
                                "No pudimos actualizar la obra social.",
                              ),
                            );
                          }
                        }}
                        type="checkbox"
                      />
                      Activa
                    </label>
                    <button
                      aria-label="Eliminar obra social"
                      className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-rose-100 text-rose-700 transition hover:bg-rose-50 disabled:opacity-50"
                      disabled={!canEdit}
                      onClick={async () => {
                        if (!window.confirm(`¿Eliminar la obra social "${provider.name}"?`)) {
                          return;
                        }

                        try {
                          await deleteProvider(provider.id);
                          setMessage("Obra social eliminada.");
                        } catch (deleteError) {
                          setError(
                            getFriendlyErrorMessage(
                              deleteError,
                              "No pudimos eliminar la obra social.",
                            ),
                          );
                        }
                      }}
                      type="button"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-ocean-100 bg-white p-5 shadow-card sm:p-6">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-ocean-50 text-ocean-700">
                <HardHat className="h-5 w-5" />
              </span>
              <h2 className="text-xl font-bold text-ink">ART</h2>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Precio por sesión y coseguro por sesión (opcional), igual que en
              las obras sociales.
            </p>

            <form className="mt-5 flex gap-2 sm:gap-3" onSubmit={handleAddArtProvider}>
              <input
                className="min-h-11 min-w-0 flex-1 rounded-lg border border-ocean-100 px-3 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
                disabled={!canEdit}
                onChange={(event) => setArtProviderName(event.target.value)}
                placeholder="Nombre de la ART"
                required
                value={artProviderName}
              />
              <input
                aria-label="Precio por sesión"
                className="min-h-11 w-24 shrink-0 rounded-lg border border-ocean-100 px-3 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50 sm:w-36"
                disabled={!canEdit}
                min={0}
                onChange={(event) => setArtProviderPrice(event.target.value)}
                placeholder="Precio"
                step="0.01"
                type="number"
                value={artProviderPrice}
              />
              <Button
                aria-label="Agregar ART"
                className="w-11 shrink-0 !px-0"
                disabled={!canEdit || savingArtProvider}
                title="Agregar ART"
                type="submit"
              >
                <Plus className="h-5 w-5" />
              </Button>
            </form>

            <div className="mt-5 space-y-3">
              {artProviders.length === 0 ? (
                <div className="rounded-lg border border-dashed border-ocean-200 bg-ocean-50 p-4 text-sm font-semibold text-ocean-800">
                  No hay ART cargadas.
                </div>
              ) : null}
              {artProviders.map((provider) => (
                <div
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ocean-100 p-3"
                  key={provider.id}
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-ink">
                      {provider.name}
                    </p>
                    <p className="mt-1 text-xs font-semibold text-slate-500">
                      {provider.active ? "Activa" : "Inactiva"} ·{" "}
                      {provider.sessionPrice === null
                        ? "Sin precio"
                        : formatCurrency(provider.sessionPrice)}
                      {provider.copayAmount
                        ? ` · Coseguro ${formatCurrency(provider.copayAmount)}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    {renderProviderPriceInput(provider, async (sessionPrice) => {
                      await updateArtProvider(provider.id, { sessionPrice });
                      setMessage("ART actualizada.");
                    })}
                    {renderProviderCopayInput(provider, async (copayAmount) => {
                      await updateArtProvider(provider.id, { copayAmount });
                      setMessage("ART actualizada.");
                    })}
                    <label className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700">
                      <input
                        checked={provider.active}
                        className="h-4 w-4 accent-ocean-600"
                        disabled={!canEdit}
                        onChange={async (event) => {
                          try {
                            await updateArtProvider(provider.id, {
                              active: event.target.checked,
                            });
                            setMessage("ART actualizada.");
                          } catch (updateError) {
                            setError(
                              getFriendlyErrorMessage(
                                updateError,
                                "No pudimos actualizar la ART.",
                              ),
                            );
                          }
                        }}
                        type="checkbox"
                      />
                      Activa
                    </label>
                    <button
                      aria-label="Eliminar ART"
                      className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-rose-100 text-rose-700 transition hover:bg-rose-50 disabled:opacity-50"
                      disabled={!canEdit}
                      onClick={async () => {
                        if (!window.confirm(`¿Eliminar la ART "${provider.name}"?`)) {
                          return;
                        }

                        try {
                          await deleteArtProvider(provider.id);
                          setMessage("ART eliminada.");
                        } catch (deleteError) {
                          setError(
                            getFriendlyErrorMessage(
                              deleteError,
                              "No pudimos eliminar la ART.",
                            ),
                          );
                        }
                      }}
                      type="button"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

        </section>

        <section className="mt-4" hidden={section !== "agenda"}>
          <div className="rounded-lg border border-ocean-100 bg-white p-5 shadow-card sm:p-6">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-ocean-50 text-ocean-700">
                <CalendarOff className="h-5 w-5" />
              </span>
              <h2 className="text-xl font-bold text-ink">Días bloqueados</h2>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Los días bloqueados no se ofrecen en la reserva online. Los días y
              horarios de atención se configuran en{" "}
              <Link
                className="font-semibold text-ocean-700 underline-offset-4 hover:underline"
                href="/dashboard/disponibilidad"
                prefetch={false}
              >
                Reservas online
              </Link>
              .
            </p>

            <form className="mt-5 flex gap-2 sm:gap-3" onSubmit={handleAddBlockedDate}>
              <input
                className="min-h-11 w-36 shrink-0 rounded-lg border border-ocean-100 px-3 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50 sm:w-40"
                disabled={!canEdit}
                onChange={(event) =>
                  setBlockedDateForm((current) => ({
                    ...current,
                    blockedDate: event.target.value,
                  }))
                }
                required
                type="date"
                value={blockedDateForm.blockedDate}
              />
              <input
                className="min-h-11 min-w-0 flex-1 rounded-lg border border-ocean-100 px-3 text-sm outline-none focus:border-ocean-400 disabled:bg-slate-50"
                disabled={!canEdit}
                onChange={(event) =>
                  setBlockedDateForm((current) => ({
                    ...current,
                    reason: event.target.value,
                  }))
                }
                placeholder="Motivo opcional"
                value={blockedDateForm.reason}
              />
              <Button
                aria-label="Agregar día bloqueado"
                className="w-11 shrink-0 !px-0"
                disabled={!canEdit || savingBlockedDate}
                title="Agregar día bloqueado"
                type="submit"
              >
                <Plus className="h-5 w-5" />
              </Button>
            </form>

            <div className="mt-5 space-y-3">
              {blockedDates.length === 0 ? (
                <div className="rounded-lg border border-dashed border-ocean-200 bg-ocean-50 p-4 text-sm font-semibold text-ocean-800">
                  No hay días bloqueados.
                </div>
              ) : null}
              {blockedDates.map((item) => (
                <div
                  className="flex items-center justify-between gap-3 rounded-lg border border-ocean-100 p-3"
                  key={item.id}
                >
                  <div>
                    <p className="text-sm font-bold capitalize text-ink">
                      {formatDate(item.blockedDate)}
                    </p>
                    {item.reason ? (
                      <p className="mt-1 text-sm text-slate-600">{item.reason}</p>
                    ) : null}
                  </div>
                  <button
                    aria-label="Eliminar día bloqueado"
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-rose-100 text-rose-700 transition hover:bg-rose-50 disabled:opacity-50"
                    disabled={!canEdit}
                    onClick={async () => {
                      if (!window.confirm(`¿Desbloquear el ${formatDate(item.blockedDate)}?`)) {
                        return;
                      }

                      try {
                        await deleteBlockedDate(item.id);
                        setMessage("Día bloqueado eliminado.");
                      } catch (deleteError) {
                        setError(
                          getFriendlyErrorMessage(
                            deleteError,
                            "No pudimos eliminar el día bloqueado.",
                          ),
                        );
                      }
                    }}
                    type="button"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>

        <div hidden={section !== "notificaciones"}>
          <PushNotificationsCard />
        </div>

        {section === "perfil" ? (
          <div className="mt-4">
            <PublicProfileSection canEdit={canEdit} />
          </div>
        ) : null}

        {section === "senas" ? (
          <div className="mt-4">
            <DepositSettingsSection canEdit={canEdit} />
          </div>
        ) : null}
      </PageContainer>
    </main>
  );
}
