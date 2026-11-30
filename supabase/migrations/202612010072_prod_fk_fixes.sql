-- PENDIENTE DE OK DEL USUARIO PARA PROD. No aplicar en prod sin su
-- confirmación explícita (informe docs/schema-drift-2026-12.md, B4, B5, B6).
--
-- Idempotente. En QA no hace nada: las FKs ya están como en el repo y los
-- índices idx_* no existen. Aplicar en prod después de 202612010070/0071.

-- B4) subscriptions.workspace_id → on delete set null (como 202606300001 /
--     202607220001). En prod no tiene acción y borrar un workspace con
--     suscripción falla.
do $$
declare
  fk_name text;
begin
  select c.conname
    into fk_name
  from pg_constraint c
  join pg_attribute a
    on a.attrelid = c.conrelid
    and a.attnum = c.conkey[1]
  where c.conrelid = 'public.subscriptions'::regclass
    and c.contype = 'f'
    and c.confrelid = 'public.workspaces'::regclass
    and array_length(c.conkey, 1) = 1
    and a.attname = 'workspace_id'
  limit 1;

  if fk_name is null then
    alter table public.subscriptions
      add constraint subscriptions_workspace_id_fkey
      foreign key (workspace_id) references public.workspaces(id) on delete set null;
  elsif (select confdeltype from pg_constraint
         where conrelid = 'public.subscriptions'::regclass and conname = fk_name) <> 'n' then
    execute format(
      'alter table public.subscriptions drop constraint %I, '
      || 'add constraint %I foreign key (workspace_id) references public.workspaces(id) on delete set null',
      fk_name, fk_name
    );
  end if;
end $$;

-- B5) patients.assigned_professional_id → auth.users on delete set null
--     (202607020001). Si hay ids que ya no existen en auth.users, aborta y no
--     cambia nada: decidir con el usuario qué hacer con esas filas.
do $$
declare
  orphan_count integer;
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.patients'::regclass
      and conname = 'patients_assigned_professional_id_fkey'
  ) then
    select count(*)
      into orphan_count
    from public.patients
    where patients.assigned_professional_id is not null
      and not exists (
        select 1 from auth.users where auth.users.id = patients.assigned_professional_id
      );

    if orphan_count > 0 then
      raise exception 'patients.assigned_professional_id tiene % ids que no existen en auth.users; no se crea la FK.', orphan_count;
    end if;

    alter table public.patients
      add constraint patients_assigned_professional_id_fkey
      foreign key (assigned_professional_id) references auth.users(id) on delete set null;
  end if;
end $$;

-- B6) Índices duplicados de prod. Solo se borra cada uno si existe el índice
--     equivalente que está en los dos ambientes.
do $$
declare
  pair text[];
begin
  foreach pair slice 1 in array array[
    ['public.idx_appointments_workspace_id', 'public.appointments_workspace_id_idx'],
    ['public.idx_evolutions_workspace_id', 'public.evolutions_workspace_id_idx'],
    ['public.idx_patients_workspace_id', 'public.patients_workspace_id_idx'],
    ['public.idx_subscriptions_workspace_id', 'public.subscriptions_workspace_id_idx'],
    ['public.idx_treatments_workspace_id', 'public.treatments_workspace_id_idx'],
    ['public.idx_patients_assigned_professional_id', 'public.patients_assigned_professional_id_idx']
  ] loop
    if to_regclass(pair[1]) is not null and to_regclass(pair[2]) is not null then
      execute format('drop index if exists %s', pair[1]);
    end if;
  end loop;
end $$;
