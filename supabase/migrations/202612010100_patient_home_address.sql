-- Atención a domicilio: dirección opcional del paciente.
--
-- - address_street: calle y número (lo que se manda a Google Maps).
-- - address_unit: piso / depto.
-- - address_locality_id: localidad del maestro ar_localities (mismo selector
--   que el perfil público).
-- - address_notes: nota de acceso (timbre, portero, perro...).
--
-- Todas opcionales; la RLS de patients no cambia (mismas filas, columnas
-- nuevas). Los turnos a domicilio usan la columna existente
-- appointments.modality = 'domicilio' (no hace falta otra columna).

alter table public.patients
  add column if not exists address_street text,
  add column if not exists address_unit text,
  add column if not exists address_locality_id text
    references public.ar_localities(id) on delete set null,
  add column if not exists address_notes text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'patients_address_street_length'
      and conrelid = 'public.patients'::regclass
  ) then
    alter table public.patients
      add constraint patients_address_street_length
      check (address_street is null or char_length(address_street) <= 160);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'patients_address_unit_length'
      and conrelid = 'public.patients'::regclass
  ) then
    alter table public.patients
      add constraint patients_address_unit_length
      check (address_unit is null or char_length(address_unit) <= 40);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'patients_address_notes_length'
      and conrelid = 'public.patients'::regclass
  ) then
    alter table public.patients
      add constraint patients_address_notes_length
      check (address_notes is null or char_length(address_notes) <= 200);
  end if;
end $$;

create index if not exists patients_address_locality_id_idx
  on public.patients (address_locality_id)
  where address_locality_id is not null;
