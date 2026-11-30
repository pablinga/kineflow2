-- Restos que existen solo en QA (informe docs/schema-drift-2026-12.md).
-- Pensada para QA. En prod no hace nada: ninguno de estos objetos existe
-- allá, todos los drop llevan `if exists` y el check de plan solo se reemplaza
-- si le faltan los valores CONSULTORIO_*.
-- Aplicar después de 202612010070. Nada en src/, scripts/, tests/ ni en otras
-- funciones del repo usa lo que se borra (revisado con grep).

-- M6) Triggers viejos de plan en profiles (los borra 202606050001; hoy cubre
--     guard_profile_self_update). En QA un cambio de plan reescribía
--     limite_pacientes / cantidad_kinesiologos.
drop trigger if exists set_default_plan_values on public.profiles;
drop trigger if exists prevent_profile_billing_self_update on public.profiles;
drop function if exists public.set_default_plan_values();
drop function if exists public.prevent_profile_billing_self_update();

-- B11) Función de depuración olvidada (anon podía ejecutarla).
drop function if exists public.debug_can_create_independent();

-- B8) Policies redundantes de subscriptions (subconjunto de
--     "Users can read own subscriptions"; el service role no pasa por RLS).
drop policy if exists "Service role full access" on public.subscriptions;
drop policy if exists "Users can view own subscription" on public.subscriptions;

-- B1) profiles_plan_check con los planes CONSULTORIO_* (202605270004). Se
--     amplía, no restringe: las filas actuales siguen siendo válidas.
do $$
begin
  if exists (
    select 1
    from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and conname = 'profiles_plan_check'
      and pg_get_constraintdef(oid) not like '%CONSULTORIO_2%'
  ) then
    alter table public.profiles
      drop constraint profiles_plan_check,
      add constraint profiles_plan_check check (
        plan in ('FREE', 'INDEPENDIENTE', 'CLINICA', 'CONSULTORIO_2', 'CONSULTORIO_5', 'CONSULTORIO_10')
      );
  end if;
end $$;
