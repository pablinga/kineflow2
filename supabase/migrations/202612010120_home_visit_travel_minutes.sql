-- Atención a domicilio: margen de traslado entre visitas.
--
-- workspaces.home_visit_travel_minutes: minutos que un turno a domicilio
-- (appointments.modality = 'domicilio') ocupa además antes y después al
-- sugerir horarios libres (agenda, series, reserva online). null o 0 = sin
-- margen. Es solo para sugerir: validate_appointment_schedule no cambia y un
-- turno dado a mano pegado a otro sigue permitido.
--
-- Lo edita el admin/dueño desde Configuración con la policy existente
-- "Admins can update workspaces" (is_workspace_admin(id)); no hay guarda por
-- columnas en workspaces.

alter table public.workspaces
  add column if not exists home_visit_travel_minutes integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'workspaces_home_visit_travel_minutes_range'
      and conrelid = 'public.workspaces'::regclass
  ) then
    alter table public.workspaces
      add constraint workspaces_home_visit_travel_minutes_range
      check (
        home_visit_travel_minutes is null
        or home_visit_travel_minutes between 0 and 180
      );
  end if;
end $$;

comment on column public.workspaces.home_visit_travel_minutes is
  'Minutos de traslado que un turno a domicilio ocupa antes y después al sugerir horarios libres. null/0 = sin margen.';
