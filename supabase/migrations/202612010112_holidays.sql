-- AR-9: feriados nacionales en una tabla.
--
-- Antes estaban en el código (ARGENTINA_HOLIDAYS en src/lib/public-booking.ts).
-- Ahora la app los lee de public.holidays con caché de un día
-- (src/lib/holidays-server.ts) y, si la tabla no responde, usa la lista de
-- src/lib/holidays.ts (FALLBACK_ARGENTINA_HOLIDAYS, misma carga que esta
-- migración). Los días bloqueados por espacio (workspace_blocked_dates) no
-- cambian.
--
-- Carga: feriados nacionales 2026 (con los puentes de la Resolución 164/2025)
-- y 2027 calculables. 2027: revisar traslados y puentes cuando salga el
-- decreto; para agregar o corregir, un insert ... on conflict (date) do update.

create table if not exists public.holidays (
  date date primary key,
  name text not null,
  kind text not null default 'otro',
  created_at timestamptz not null default now(),
  constraint holidays_kind_check
    check (kind in ('inamovible', 'trasladable', 'puente', 'otro'))
);

alter table public.holidays enable row level security;

grant select on public.holidays to anon, authenticated;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'holidays' and policyname = 'Anyone can read holidays'
  ) then
    create policy "Anyone can read holidays"
      on public.holidays for select
      to anon, authenticated
      using (true);
  end if;
end;
$$;

insert into public.holidays (date, name, kind) values
  ('2026-01-01', 'Año Nuevo', 'inamovible'),
  ('2026-02-16', 'Carnaval', 'inamovible'),
  ('2026-02-17', 'Carnaval', 'inamovible'),
  ('2026-03-23', 'Día no laborable con fines turísticos', 'puente'),
  ('2026-03-24', 'Día Nacional de la Memoria por la Verdad y la Justicia', 'inamovible'),
  ('2026-04-02', 'Día del Veterano y de los Caídos en la Guerra de Malvinas', 'inamovible'),
  ('2026-04-03', 'Viernes Santo', 'inamovible'),
  ('2026-05-01', 'Día del Trabajador', 'inamovible'),
  ('2026-05-25', 'Día de la Revolución de Mayo', 'inamovible'),
  ('2026-06-15', 'Paso a la Inmortalidad del Gral. Martín Miguel de Güemes', 'trasladable'),
  ('2026-06-20', 'Paso a la Inmortalidad del Gral. Manuel Belgrano', 'inamovible'),
  ('2026-07-09', 'Día de la Independencia', 'inamovible'),
  ('2026-07-10', 'Día no laborable con fines turísticos', 'puente'),
  ('2026-08-17', 'Paso a la Inmortalidad del Gral. José de San Martín', 'trasladable'),
  ('2026-10-12', 'Día del Respeto a la Diversidad Cultural', 'trasladable'),
  ('2026-11-23', 'Día de la Soberanía Nacional', 'trasladable'),
  ('2026-12-07', 'Día no laborable con fines turísticos', 'puente'),
  ('2026-12-08', 'Inmaculada Concepción de María', 'inamovible'),
  ('2026-12-25', 'Navidad', 'inamovible'),
  ('2027-01-01', 'Año Nuevo', 'inamovible'),
  ('2027-02-08', 'Carnaval', 'inamovible'),
  ('2027-02-09', 'Carnaval', 'inamovible'),
  ('2027-03-24', 'Día Nacional de la Memoria por la Verdad y la Justicia', 'inamovible'),
  ('2027-03-26', 'Viernes Santo', 'inamovible'),
  ('2027-04-02', 'Día del Veterano y de los Caídos en la Guerra de Malvinas', 'inamovible'),
  ('2027-05-01', 'Día del Trabajador', 'inamovible'),
  ('2027-05-25', 'Día de la Revolución de Mayo', 'inamovible'),
  ('2027-06-20', 'Paso a la Inmortalidad del Gral. Manuel Belgrano', 'inamovible'),
  ('2027-06-21', 'Paso a la Inmortalidad del Gral. Martín Miguel de Güemes', 'trasladable'),
  ('2027-07-09', 'Día de la Independencia', 'inamovible'),
  ('2027-08-16', 'Paso a la Inmortalidad del Gral. José de San Martín', 'trasladable'),
  ('2027-10-11', 'Día del Respeto a la Diversidad Cultural', 'trasladable'),
  ('2027-11-20', 'Día de la Soberanía Nacional', 'trasladable'),
  ('2027-12-08', 'Inmaculada Concepción de María', 'inamovible'),
  ('2027-12-25', 'Navidad', 'inamovible')
on conflict (date) do update
  set name = excluded.name,
      kind = excluded.kind;
