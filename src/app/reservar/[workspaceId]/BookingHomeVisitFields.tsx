"use client";

import { LocalityPicker } from "@/components/configuracion/LocalityPicker";
import type { SelectedLocality } from "@/hooks/useWorkspacePublicProfile";
import { ADDRESS_LIMITS, type BookingModality } from "@/lib/home-visits";

export type BookingHomeVisitState = {
  locality: SelectedLocality | null;
  modality: BookingModality;
  notes: string;
  street: string;
  unit: string;
};

export const EMPTY_BOOKING_HOME_VISIT: BookingHomeVisitState = {
  locality: null,
  modality: "consultorio",
  notes: "",
  street: "",
  unit: "",
};

const inputClass =
  "mt-2 min-h-11 w-full rounded-lg border border-ocean-100 bg-white px-4 text-sm outline-none focus:border-ocean-400";
const radioClass = "h-4 w-4 border-ocean-200 text-ocean-600 focus:ring-ocean-400";

/**
 * Reserva online de un espacio que atiende a domicilio (perfil público):
 * consultorio o domicilio y, si es a domicilio, la dirección.
 */
export function BookingHomeVisitFields({
  onChange,
  value,
}: {
  onChange: (value: BookingHomeVisitState) => void;
  value: BookingHomeVisitState;
}) {
  const update = (patch: Partial<BookingHomeVisitState>) => onChange({ ...value, ...patch });

  return (
    <fieldset className="min-w-0 rounded-lg border border-ocean-100 bg-white p-3">
      <legend className="px-1 text-sm font-semibold text-slate-700">
        ¿Dónde querés que te atiendan?
      </legend>
      <div className="mt-1 flex flex-wrap gap-4">
        <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-slate-700">
          <input
            checked={value.modality === "consultorio"}
            className={radioClass}
            name="bookingModality"
            onChange={() => update({ modality: "consultorio" })}
            type="radio"
          />
          En el consultorio
        </label>
        <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-slate-700">
          <input
            checked={value.modality === "domicilio"}
            className={radioClass}
            name="bookingModality"
            onChange={() => update({ modality: "domicilio" })}
            type="radio"
          />
          A domicilio
        </label>
      </div>

      {value.modality === "domicilio" ? (
        <div className="mt-2 grid min-w-0 grid-cols-1 gap-3">
          <label className="block">
            <span className="text-sm font-semibold text-slate-700">Calle y número</span>
            <input
              autoComplete="street-address"
              className={inputClass}
              maxLength={ADDRESS_LIMITS.street}
              onChange={(event) => update({ street: event.target.value })}
              placeholder="Ej. Av. San Martín 1234"
              required
              type="text"
              value={value.street}
            />
          </label>
          <label className="block">
            <span className="text-sm font-semibold text-slate-700">
              Piso / depto <span className="font-normal text-slate-500">(opcional)</span>
            </span>
            <input
              autoComplete="off"
              className={inputClass}
              maxLength={ADDRESS_LIMITS.unit}
              onChange={(event) => update({ unit: event.target.value })}
              placeholder="Ej. 3° B"
              type="text"
              value={value.unit}
            />
          </label>
          <div className="block min-w-0">
            <span className="text-sm font-semibold text-slate-700">Localidad</span>
            <LocalityPicker
              clearLabel="Cambiar localidad"
              onChange={(locality) => update({ locality })}
              value={value.locality}
            />
          </div>
          <label className="block">
            <span className="text-sm font-semibold text-slate-700">
              Cómo entrar <span className="font-normal text-slate-500">(opcional)</span>
            </span>
            <input
              autoComplete="off"
              className={inputClass}
              maxLength={ADDRESS_LIMITS.notes}
              onChange={(event) => update({ notes: event.target.value })}
              placeholder="Timbre, portero, perro..."
              type="text"
              value={value.notes}
            />
          </label>
        </div>
      ) : null}
    </fieldset>
  );
}
