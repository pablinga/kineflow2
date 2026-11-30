-- Historia clínica inalterable (ley 26.529; KN-1 / SEC-10 del comité).
-- Decisión del usuario: regla de 24 h.
--
-- * Una evolución (`evolutions`) o una evaluación kinésica
--   (`patient_evaluations`) se puede editar o borrar solo dentro de las 24 h
--   desde `created_at`. Después queda fija para el cliente
--   (current_user authenticated/anon, mismo patrón que las guardas de
--   202611300001). Service role y funciones internas no quedan afectadas.
-- * Excepción: en una evaluación cerrada se pueden AGREGAR archivos de
--   estudios ("Adjuntar archivos" de la ficha): solo cambia `study_files` y el
--   nuevo array contiene todos los anteriores. Quitar archivos no.
-- * Todo cambio (también dentro de las 24 h y también de service role) queda
--   en `clinical_record_changes` con quién, cuándo, operación y valores
--   anteriores / nuevos. Ese registro no se edita ni se borra desde el cliente.
-- * Borrar un paciente borra en cascada su historia clínica. Las acciones de
--   las FK corren como dueño de la tabla (no como `authenticated`), así que la
--   guarda de las filas no las frena: por eso el borrado de un paciente con
--   historia clínica de más de 24 h se rechaza aparte (la app nunca borra
--   pacientes: los da de baja con status = 'inactive').
-- * Archivos de estudios en Storage: pasadas las 24 h no se borran los que la
--   evaluación tiene en `study_files` (los huérfanos de una subida fallida sí).
--
-- Idempotente; sin drop (el conector de Supabase cancela sentencias destructivas).

begin;

-- 1) Registro de cambios -----------------------------------------------------

create table if not exists public.clinical_record_changes (
  id uuid primary key default gen_random_uuid(),
  table_name text not null check (table_name in ('evolutions', 'patient_evaluations')),
  record_id uuid not null,
  -- Sin FK a propósito: el registro sobrevive al borrado del paciente o espacio.
  patient_id uuid,
  workspace_id uuid,
  operation text not null check (operation in ('UPDATE', 'DELETE')),
  -- auth.uid() de quien hizo el cambio; null si fue service role o una tarea interna.
  changed_by uuid,
  changed_at timestamptz not null default now(),
  old_data jsonb not null,
  new_data jsonb
);

create index if not exists clinical_record_changes_record_idx
  on public.clinical_record_changes (table_name, record_id, changed_at desc);
create index if not exists clinical_record_changes_patient_idx
  on public.clinical_record_changes (patient_id, changed_at desc);

alter table public.clinical_record_changes enable row level security;

-- Lee quien puede leer la historia clínica del paciente (misma función que las
-- policies de lectura de evolutions / patient_evaluations) o el autor del registro.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'clinical_record_changes'
      and policyname = 'Clinical record changes read access'
  ) then
    create policy "Clinical record changes read access"
      on public.clinical_record_changes
      for select
      to authenticated
      using (
        (old_data ->> 'owner_id') = auth.uid()::text
        or public.can_access_workspace_patient(patient_id)
      );
  end if;
end $$;

-- Sin policies de insert/update/delete: solo lo escribe el trigger (security
-- definer, dueño de la tabla) y solo service role puede corregirlo.
revoke all on public.clinical_record_changes from anon, authenticated;
grant select on public.clinical_record_changes to authenticated;
grant all on public.clinical_record_changes to service_role;

-- 2) Guarda de 24 h ------------------------------------------------------------

create or replace function public.guard_clinical_record_change()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  old_row jsonb;
  new_row jsonb;
  record_label text;
begin
  -- Solo pedidos directos del cliente. Service role, funciones SECURITY
  -- DEFINER y acciones de FK (corren como dueño de la tabla) pasan.
  if current_user not in ('authenticated', 'anon')
     or old.created_at >= now() - interval '24 hours' then
    if tg_op = 'DELETE' then
      return old;
    end if;

    return new;
  end if;

  if tg_op = 'UPDATE' then
    -- Columnas que el sistema completa solo: updated_at siempre; workspace_id
    -- solo si estaba vacío (set_record_workspace_id); appointment_id /
    -- treatment_id solo al pasar a null (on delete set null del turno o
    -- tratamiento, por si alguna vez no corre como dueño).
    old_row := to_jsonb(old) - 'updated_at';
    new_row := to_jsonb(new) - 'updated_at';

    if old.workspace_id is null then
      old_row := old_row - 'workspace_id';
      new_row := new_row - 'workspace_id';
    end if;

    if tg_table_name = 'evolutions' then
      if new.appointment_id is null then
        old_row := old_row - 'appointment_id';
        new_row := new_row - 'appointment_id';
      end if;

      if new.treatment_id is null then
        old_row := old_row - 'treatment_id';
        new_row := new_row - 'treatment_id';
      end if;
    end if;

    if old_row = new_row then
      return new;
    end if;

    -- "Adjuntar archivos" en una evaluación cerrada: solo se agregan.
    if tg_table_name = 'patient_evaluations'
       and (old_row - 'study_files') = (new_row - 'study_files')
       and coalesce(new_row -> 'study_files', '[]'::jsonb) @> coalesce(old_row -> 'study_files', '[]'::jsonb) then
      return new;
    end if;
  end if;

  record_label := case
    when tg_table_name = 'evolutions' then 'La evolución'
    else 'La evaluación'
  end;

  raise exception '% tiene más de 24 h y ya no se puede modificar. Podés registrar una nueva con la aclaración.', record_label
    using errcode = '42501', hint = 'clinical_record_locked';
end;
$$;

create or replace trigger guard_clinical_record_change
before update or delete on public.evolutions
for each row execute function public.guard_clinical_record_change();

create or replace trigger guard_clinical_record_change
before update or delete on public.patient_evaluations
for each row execute function public.guard_clinical_record_change();

-- 3) Registro automático de cada cambio ----------------------------------------

create or replace function public.log_clinical_record_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_row jsonb := to_jsonb(old);
  new_row jsonb;
begin
  if tg_op = 'UPDATE' then
    new_row := to_jsonb(new);

    -- Un UPDATE que no cambia nada salvo updated_at no se registra.
    if (old_row - 'updated_at') = (new_row - 'updated_at') then
      return null;
    end if;
  end if;

  insert into public.clinical_record_changes (
    table_name,
    record_id,
    patient_id,
    workspace_id,
    operation,
    changed_by,
    old_data,
    new_data
  )
  values (
    tg_table_name,
    old.id,
    old.patient_id,
    coalesce((new_row ->> 'workspace_id')::uuid, old.workspace_id),
    tg_op,
    auth.uid(),
    old_row,
    new_row
  );

  return null;
end;
$$;

revoke all on function public.log_clinical_record_change() from public, anon, authenticated;

create or replace trigger log_clinical_record_change
after update or delete on public.evolutions
for each row execute function public.log_clinical_record_change();

create or replace trigger log_clinical_record_change
after update or delete on public.patient_evaluations
for each row execute function public.log_clinical_record_change();

-- 4) Borrado de pacientes con historia clínica cerrada -------------------------

create or replace function public.patient_has_locked_clinical_records(target_patient_id uuid)
returns boolean
stable
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.evolutions
    where patient_id = target_patient_id
      and created_at < now() - interval '24 hours'
  ) or exists (
    select 1 from public.patient_evaluations
    where patient_id = target_patient_id
      and created_at < now() - interval '24 hours'
  );
$$;

revoke all on function public.patient_has_locked_clinical_records(uuid) from public, anon;
grant execute on function public.patient_has_locked_clinical_records(uuid) to authenticated;

create or replace function public.guard_patient_clinical_record_delete()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon')
     and public.patient_has_locked_clinical_records(old.id) then
    raise exception 'Este paciente tiene historia clínica de más de 24 h y no se puede borrar. Dalo de baja (inactivo) en su lugar.'
      using errcode = '42501', hint = 'clinical_record_locked';
  end if;

  return old;
end;
$$;

create or replace trigger guard_patient_clinical_record_delete
before delete on public.patients
for each row execute function public.guard_patient_clinical_record_delete();

-- 5) Archivos de estudios en Storage ---------------------------------------------

-- true si el archivo se puede borrar: la evaluación tiene menos de 24 h o el
-- archivo no figura en su study_files (huérfano de una subida fallida).
create or replace function public.can_delete_evaluation_storage_object(target_storage_path text)
returns boolean
stable
language plpgsql
security definer
set search_path = public
as $function$
declare
  path_parts text[];
  uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  path_parts := string_to_array(target_storage_path, '/');

  if array_length(path_parts, 1) <> 3
    or path_parts[1] !~* uuid_pattern
    or path_parts[2] !~* uuid_pattern then
    return false;
  end if;

  return exists (
    select 1
    from public.patient_evaluations e
    where e.id = path_parts[2]::uuid
      and e.workspace_id = path_parts[1]::uuid
      and (
        e.created_at >= now() - interval '24 hours'
        or not exists (
          select 1
          from jsonb_array_elements(e.study_files) as file
          where file ->> 'path' = target_storage_path
        )
      )
  );
end;
$function$;

revoke all on function public.can_delete_evaluation_storage_object(text) from public, anon;
grant execute on function public.can_delete_evaluation_storage_object(text) to authenticated;

alter policy "Evaluation study files delete access"
  on storage.objects
  using (
    bucket_id = 'estudios-complementarios'
    and public.can_access_evaluation_storage_object(name, true)
    and public.can_delete_evaluation_storage_object(name)
  );

commit;
