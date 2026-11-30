"use client";

import { LocalityPicker } from "@/components/configuracion/LocalityPicker";
import { EMPTY_PATIENT_ADDRESS, type PatientAddressInput } from "@/hooks/usePatients";
import { ADDRESS_LIMITS } from "@/lib/home-visits";

type PatientAddressFieldsProps = {
  onChange: (address: PatientAddressInput) => void;
  value: PatientAddressInput | undefined;
};

const inputClass =
  "mt-2 min-h-11 w-full rounded-lg border border-ocean-100 px-4 text-sm outline-none focus:border-ocean-400";

/** Dirección opcional del paciente (para atenderlo a domicilio). */
export function PatientAddressFields({ onChange, value }: PatientAddressFieldsProps) {
  const address = value ?? EMPTY_PATIENT_ADDRESS;
  const update = (patch: Partial<PatientAddressInput>) => onChange({ ...address, ...patch });

  return (
    <fieldset className="grid min-w-0 grid-cols-1 gap-4 rounded-lg border border-ocean-100 p-4 md:col-span-2 md:grid-cols-2">
      <legend className="px-1 text-sm font-semibold text-slate-700">
        Dirección <span className="font-normal text-slate-500">(opcional, para atender a domicilio)</span>
      </legend>
      <label className="block">
        <span className="text-sm font-semibold text-slate-700">Calle y número</span>
        <input
          autoComplete="off"
          className={inputClass}
          maxLength={ADDRESS_LIMITS.street}
          onChange={(event) => update({ street: event.target.value })}
          placeholder="Ej. Av. San Martín 1234"
          type="text"
          value={address.street}
        />
      </label>
      <label className="block">
        <span className="text-sm font-semibold text-slate-700">Piso / depto</span>
        <input
          autoComplete="off"
          className={inputClass}
          maxLength={ADDRESS_LIMITS.unit}
          onChange={(event) => update({ unit: event.target.value })}
          placeholder="Ej. 3° B"
          type="text"
          value={address.unit}
        />
      </label>
      <div className="block min-w-0">
        <span className="text-sm font-semibold text-slate-700">Localidad</span>
        <LocalityPicker
          clearLabel="Cambiar localidad"
          onChange={(locality) => update({ locality })}
          value={address.locality}
        />
      </div>
      <label className="block">
        <span className="text-sm font-semibold text-slate-700">Cómo entrar</span>
        <input
          autoComplete="off"
          className={inputClass}
          maxLength={ADDRESS_LIMITS.notes}
          onChange={(event) => update({ notes: event.target.value })}
          placeholder="Timbre, portero, perro..."
          type="text"
          value={address.notes}
        />
      </label>
    </fieldset>
  );
}
