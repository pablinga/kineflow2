-- Cuentas internas (del equipo de KineFlow, de prueba o para revisores) que no
-- tienen que contar en las métricas de adquisición
-- (supabase/queries/acquisition-funnel.sql).
--
-- No cambia permisos: guard_profile_self_update (202611300001) solo deja
-- editar desde el cliente una lista cerrada de columnas, así que is_internal
-- solo lo cambia el service role / SQL directo. Marcar una cuenta:
--   update public.profiles set is_internal = true where id = '<uuid>';

alter table public.profiles
  add column if not exists is_internal boolean not null default false;

comment on column public.profiles.is_internal is
  'Cuenta interna o de prueba: se excluye de las métricas de adquisición. Solo service role.';
