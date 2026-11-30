-- Alinea QA con producción (informe docs/schema-drift-2026-12.md, decisión del
-- usuario: se toman las reglas de prod, A1 incluida).
--
-- Idempotente y segura de correr también en prod: cada función se recrea con
-- la definición del último archivo del repo que la define, que según el
-- informe es la que está en prod; las policies se crean solo si faltan o se
-- alteran a la definición de prod; los revoke usan to_regprocedure. En prod
-- no cambia nada. NO borra nada: los restos de QA van en 202612010071 y los
-- cambios de FK / índices de prod en 202612010072.
--
-- Antes de aplicar en QA, correr la consulta de firmas del reporte: si una
-- función de QA tiene otros nombres de parámetros o otro tipo de retorno,
-- `create or replace` falla y todo el archivo se deshace (no deja nada a medias).

-- ---------------------------------------------------------------------------
-- A1) Archivos de tratamiento: regla de prod (202608040001; la función
--     can_access_treatment_file_treatment vigente es la de 202609250001, ya
--     igual en los dos ambientes, no se toca).
-- ---------------------------------------------------------------------------

create or replace function public.can_admin_treatment_file_treatment(target_tratamiento_id uuid)
returns boolean
stable
language sql
security definer
set search_path = public
as $function$
  select exists (
    select 1
    from public.treatments
    join public.workspace_members
      on workspace_members.workspace_id = treatments.workspace_id
      and workspace_members.user_id = auth.uid()
      and workspace_members.role = 'ADMIN'
      and workspace_members.status = 'accepted'
    where treatments.id = target_tratamiento_id
  );
$function$;

create or replace function public.can_insert_treatment_file(
  target_tratamiento_id uuid,
  target_paciente_id uuid,
  target_clinica_id uuid,
  target_subido_por uuid
)
returns boolean
stable
language sql
security definer
set search_path = public
as $function$
  select target_subido_por = auth.uid()
    and exists (
      select 1
      from public.treatments
      join public.patients on patients.id = treatments.patient_id
      where treatments.id = target_tratamiento_id
        and treatments.patient_id = target_paciente_id
        and patients.id = target_paciente_id
        and patients.clinic_id is not distinct from target_clinica_id
        and public.can_access_treatment_file_treatment(treatments.id)
    );
$function$;

create or replace function public.can_update_treatment_file(
  target_tratamiento_id uuid,
  target_subido_por uuid
)
returns boolean
stable
language sql
security definer
set search_path = public
as $function$
  select target_subido_por = auth.uid()
    or exists (
      select 1
      from public.treatments
      where treatments.id = target_tratamiento_id
        and public.can_admin_treatment_file_treatment(treatments.id)
    );
$function$;

create or replace function public.can_delete_treatment_file(
  target_tratamiento_id uuid,
  target_subido_por uuid
)
returns boolean
stable
language sql
security definer
set search_path = public
as $function$
  select target_subido_por = auth.uid()
    or exists (
      select 1
      from public.treatments
      join public.workspaces on workspaces.id = treatments.workspace_id
      where treatments.id = target_tratamiento_id
        and workspaces.type = 'CLINICA'
        and public.can_admin_treatment_file_treatment(treatments.id)
    );
$function$;

create or replace function public.can_insert_treatment_storage_object(target_storage_path text)
returns boolean
stable
language plpgsql
security definer
set search_path = public
as $function$
declare
  path_parts text[];
  target_clinica_id uuid;
  target_paciente_id uuid;
  target_tratamiento_id uuid;
  target_profesional_id uuid;
begin
  path_parts := string_to_array(target_storage_path, '/');

  if array_length(path_parts, 1) <> 7 then
    return false;
  end if;

  if path_parts[1] = 'clinicas'
    and path_parts[3] = 'pacientes'
    and path_parts[5] = 'tratamientos'
    and path_parts[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and path_parts[4] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and path_parts[6] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    target_clinica_id := path_parts[2]::uuid;
    target_paciente_id := path_parts[4]::uuid;
    target_tratamiento_id := path_parts[6]::uuid;

    return exists (
      select 1
      from public.treatments
      join public.patients on patients.id = treatments.patient_id
      join public.workspaces on workspaces.id = treatments.workspace_id
      where treatments.id = target_tratamiento_id
        and treatments.patient_id = target_paciente_id
        and patients.id = target_paciente_id
        and patients.clinic_id = target_clinica_id
        and workspaces.type = 'CLINICA'
        and workspaces.source_clinic_id = target_clinica_id
        and public.can_access_treatment_file_treatment(treatments.id)
    );
  end if;

  if path_parts[1] = 'profesionales'
    and path_parts[3] = 'pacientes'
    and path_parts[5] = 'tratamientos'
    and path_parts[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and path_parts[4] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and path_parts[6] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    target_profesional_id := path_parts[2]::uuid;
    target_paciente_id := path_parts[4]::uuid;
    target_tratamiento_id := path_parts[6]::uuid;

    return target_profesional_id = auth.uid()
      and exists (
        select 1
        from public.treatments
        join public.patients on patients.id = treatments.patient_id
        join public.workspaces on workspaces.id = treatments.workspace_id
        where treatments.id = target_tratamiento_id
          and treatments.patient_id = target_paciente_id
          and patients.id = target_paciente_id
          and patients.clinic_id is null
          and patients.owner_id = auth.uid()
          and treatments.owner_id = auth.uid()
          and workspaces.type = 'PERSONAL'
          and workspaces.owner_id = auth.uid()
          and public.can_access_treatment_file_treatment(treatments.id)
      );
  end if;

  return false;
end;
$function$;

create or replace function public.can_select_treatment_storage_object(target_storage_path text)
returns boolean
stable
language sql
security definer
set search_path = public
as $function$
  select exists (
    select 1
    from public.tratamiento_archivos
    where tratamiento_archivos.storage_path = target_storage_path
      and public.can_access_treatment_file_treatment(tratamiento_archivos.tratamiento_id)
  );
$function$;

do $$
begin
  if exists (select 1 from pg_policies where schemaname = 'public'
             and tablename = 'tratamiento_archivos' and policyname = 'Treatment files read access') then
    alter policy "Treatment files read access" on public.tratamiento_archivos
      to authenticated
      using (public.can_access_treatment_file_treatment(tratamiento_id));
  else
    create policy "Treatment files read access"
      on public.tratamiento_archivos for select
      to authenticated
      using (public.can_access_treatment_file_treatment(tratamiento_id));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- M1) Pacientes: solo lectura, sin límite por workspace (202608190003).
-- ---------------------------------------------------------------------------

create or replace function public.enforce_patient_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  perform public.raise_if_account_read_only(new.owner_id);
  return new;
end;
$function$;

create or replace trigger enforce_patient_plan_limit
before insert or update on public.patients
for each row execute function public.enforce_patient_plan_limit();

-- ---------------------------------------------------------------------------
-- M2) Mensaje de límite: solo pacientes particulares, `>=` (202607020001).
-- ---------------------------------------------------------------------------

create or replace function public.get_workspace_patient_limit_block_message(target_workspace_id uuid)
returns text
stable
language plpgsql
security definer
set search_path = public
as $function$
declare
  patient_limit integer;
  active_patients integer;
begin
  patient_limit := public.get_workspace_patient_limit(target_workspace_id);

  if patient_limit is null or patient_limit < 0 then
    return null;
  end if;

  select count(*)
    into active_patients
  from public.patients
  where patients.workspace_id = target_workspace_id
    and patients.clinic_id is null
    and patients.status = 'active';

  if active_patients >= patient_limit then
    return format(
      'Tu plan Free permite hasta %s pacientes activos. Tenes %s pacientes activos.',
      patient_limit,
      active_patients
    );
  end if;

  return null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- M3) Workspace personal (solo las funciones de 202607220001, sin backfill).
-- ---------------------------------------------------------------------------

create or replace function public.ensure_kinesiologist_personal_workspace(target_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  target_profile public.profiles%rowtype;
  target_workspace_id uuid;
  target_email text;
begin
  if target_user_id is null then
    raise exception 'Falta el usuario para recuperar el workspace personal.';
  end if;

  if auth.uid() is not null and auth.uid() <> target_user_id then
    raise exception 'No tenes permisos para recuperar este workspace.';
  end if;

  perform pg_advisory_xact_lock(hashtext(target_user_id::text)::bigint);

  select *
    into target_profile
  from public.profiles
  where profiles.id = target_user_id;

  if not found then
    raise exception 'No encontramos el perfil del usuario.';
  end if;

  if coalesce(target_profile.account_type, 'KINESIOLOGO') <> 'KINESIOLOGO' then
    return null;
  end if;

  target_email := lower(coalesce(target_profile.email, (
    select auth_users.email
    from auth.users auth_users
    where auth_users.id = target_user_id
  )));

  insert into public.workspaces (
    type,
    owner_id,
    name,
    email,
    phone,
    responsible_name,
    color
  )
  values (
    'PERSONAL',
    target_user_id,
    coalesce(nullif(target_profile.full_name, ''), 'Mi espacio'),
    target_email,
    target_profile.phone,
    target_profile.full_name,
    '#0b97dc'
  )
  on conflict do nothing;

  select workspaces.id
    into target_workspace_id
  from public.workspaces
  where workspaces.type = 'PERSONAL'
    and workspaces.owner_id = target_user_id
  order by workspaces.created_at
  limit 1;

  if target_workspace_id is null then
    raise exception 'No pudimos crear el workspace personal.';
  end if;

  if target_email is not null then
    insert into public.workspace_members (
      workspace_id,
      user_id,
      email,
      role,
      status,
      invited_by,
      responded_at,
      color
    )
    values (
      target_workspace_id,
      target_user_id,
      target_email,
      'ADMIN',
      'accepted',
      target_user_id,
      now(),
      '#0b97dc'
    )
    on conflict do nothing;
  end if;

  update public.patients
  set workspace_id = target_workspace_id
  where patients.workspace_id is null
    and patients.owner_id = target_user_id
    and patients.clinic_id is null;

  update public.appointments
  set workspace_id = patients.workspace_id
  from public.patients
  where appointments.workspace_id is null
    and appointments.patient_id = patients.id
    and appointments.owner_id = target_user_id
    and appointments.clinic_id is null
    and patients.workspace_id is not null;

  update public.appointments
  set workspace_id = target_workspace_id
  where appointments.workspace_id is null
    and appointments.owner_id = target_user_id
    and appointments.clinic_id is null;

  update public.evolutions
  set workspace_id = appointments.workspace_id
  from public.appointments
  where evolutions.workspace_id is null
    and evolutions.appointment_id = appointments.id
    and evolutions.owner_id = target_user_id
    and appointments.workspace_id is not null;

  update public.evolutions
  set workspace_id = patients.workspace_id
  from public.patients
  where evolutions.workspace_id is null
    and evolutions.patient_id = patients.id
    and evolutions.owner_id = target_user_id
    and patients.workspace_id is not null;

  update public.evolutions
  set workspace_id = target_workspace_id
  where evolutions.workspace_id is null
    and evolutions.owner_id = target_user_id;

  update public.treatments
  set workspace_id = patients.workspace_id
  from public.patients
  where treatments.workspace_id is null
    and treatments.patient_id = patients.id
    and treatments.owner_id = target_user_id
    and patients.workspace_id is not null;

  update public.treatments
  set workspace_id = target_workspace_id
  where treatments.workspace_id is null
    and treatments.owner_id = target_user_id;

  update public.subscriptions
  set workspace_id = target_workspace_id
  where subscriptions.workspace_id is null
    and subscriptions.account_id = target_user_id
    and subscriptions.account_type = 'KINESIOLOGO';

  return target_workspace_id;
end;
$function$;

create or replace function public.ensure_profile_personal_workspace()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  perform public.ensure_kinesiologist_personal_workspace(new.id);
  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- M4) Invitación por link (202607020002).
-- ---------------------------------------------------------------------------

create or replace function public.get_clinic_professional_invitation(invitation_id uuid)
returns table (
  id uuid,
  clinic_id uuid,
  clinic_name text,
  professional_email text,
  status text
)
stable
language sql
security definer
set search_path = public
as $function$
  select
    clinic_professionals.id,
    clinic_professionals.clinic_id,
    clinics.name as clinic_name,
    clinic_professionals.professional_email,
    clinic_professionals.status
  from public.clinic_professionals
  join public.clinics on clinics.id = clinic_professionals.clinic_id
  where clinic_professionals.id = invitation_id
  limit 1;
$function$;

grant execute on function public.get_clinic_professional_invitation(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- M5) Lectura de invitaciones por email (202606300003).
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_policies where schemaname = 'public'
             and tablename = 'clinic_professionals' and policyname = 'Professionals can read their invitations') then
    alter policy "Professionals can read their invitations" on public.clinic_professionals
      to authenticated
      using (
        (
          professional_id = auth.uid()
          and public.current_account_type() = 'KINESIOLOGO'
        )
        or (
          professional_id is null
          and professional_email = public.current_user_email()
        )
      );
  else
    create policy "Professionals can read their invitations"
      on public.clinic_professionals for select
      to authenticated
      using (
        (
          professional_id = auth.uid()
          and public.current_account_type() = 'KINESIOLOGO'
        )
        or (
          professional_id is null
          and professional_email = public.current_user_email()
        )
      );
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- M7) Policies de SELECT que solo existen en prod (creadas a mano, sin
--     migración). Se versionan acá con la definición de prod; en prod ya
--     existen y el bloque no hace nada.
--
-- TODO(prod-def): workspaces."select_own_or_member_workspaces"
-- TODO(prod-def): workspace_members."select_own_memberships"
-- El informe solo trae un resumen de la regla. Traer la definición exacta de
-- prod (roles, permissive, qual) con la consulta del reporte y reemplazar los
-- borradores de abajo antes de descomentarlos. Borrador según el informe:
--
-- do $$
-- begin
--   if not exists (select 1 from pg_policies where schemaname = 'public'
--                  and tablename = 'workspaces' and policyname = 'select_own_or_member_workspaces') then
--     create policy "select_own_or_member_workspaces"
--       on public.workspaces for select
--       to authenticated                      -- TODO(prod-def): roles reales
--       using (
--         owner_id = auth.uid()
--         or id in (
--           select workspace_members.workspace_id
--           from public.workspace_members
--           where workspace_members.user_id = auth.uid()
--             and workspace_members.status = 'accepted'
--         )
--       );
--   end if;
--
--   if not exists (select 1 from pg_policies where schemaname = 'public'
--                  and tablename = 'workspace_members' and policyname = 'select_own_memberships') then
--     create policy "select_own_memberships"
--       on public.workspace_members for select
--       to authenticated                      -- TODO(prod-def): roles reales
--       using (user_id = auth.uid());
--   end if;
-- end $$;
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- B7) treatments.updated_at (202606050004).
-- ---------------------------------------------------------------------------

create or replace trigger set_treatments_updated_at
before update on public.treatments
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- B9) can_access_patient con la rama de workspace (202606300001).
-- ---------------------------------------------------------------------------

create or replace function public.can_access_patient(target_patient_id uuid)
returns boolean
stable
language sql
security definer
set search_path = public
as $function$
  select exists (
    select 1
    from public.patients
    where patients.id = target_patient_id
      and patients.owner_id = auth.uid()
  )
  or public.can_access_workspace_patient(target_patient_id)
  or exists (
    select 1
    from public.appointments
    join public.clinic_professionals
      on clinic_professionals.id = appointments.clinic_professional_id
    where appointments.patient_id = target_patient_id
      and clinic_professionals.professional_id = auth.uid()
      and clinic_professionals.status = 'accepted'
  );
$function$;

-- ---------------------------------------------------------------------------
-- B10) Orden de sugerencias de localidades (202610210002).
-- ---------------------------------------------------------------------------

create or replace function public.search_ar_localities(query text, max_results integer default 8)
returns table (id text, label text, display_name text, province_name text)
language sql
stable
set search_path = public
as $$
  with q as (select public.normalize_search_text(query) as value)
  select l.id, l.label, l.display_name, l.province_name
  from public.ar_localities l, q
  where length(q.value) >= 3
    and (l.search_text like q.value || '%' or l.search_text like '% ' || q.value || '%')
  -- Primero la coincidencia exacta o de alias ("caba"), después las que
  -- empiezan con el texto y, a igualdad, las de aglomerados urbanos (Rosario,
  -- Córdoba, ...: el dataset no trae población).
  order by (public.normalize_search_text(l.name) = q.value
            or (position(' ' in q.value) = 0
                and (l.search_text like '% ' || q.value || ' %' or l.search_text like '% ' || q.value))) desc,
           (l.search_text like q.value || '%') desc,
           (l.category = 'Componente de localidad compuesta') desc,
           length(l.name), l.name, l.province_name
  limit least(greatest(coalesce(max_results, 8), 1), 20);
$$;

grant execute on function public.search_ar_localities(text, integer) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- B12) get_account_patient_limit (202606050003).
-- ---------------------------------------------------------------------------

create or replace function public.get_account_patient_limit(target_account_id uuid)
returns integer
stable
language plpgsql
security definer
set search_path = public
as $function$
declare
  patient_limit integer;
begin
  select plans.max_patients
    into patient_limit
  from public.subscriptions
  join public.plans on plans.id = subscriptions.plan_id
  where subscriptions.account_id = target_account_id
    and subscriptions.status = 'ACTIVE'
  order by subscriptions.created_at desc
  limit 1;

  if patient_limit is not null then
    return patient_limit;
  end if;

  select plans.max_patients
    into patient_limit
  from public.plans
  where plans.code = 'FREE'
  limit 1;

  return coalesce(patient_limit, 5);
end;
$function$;

-- ---------------------------------------------------------------------------
-- Revokes de 202611300001 (sección 6), que en QA se saltearon porque
-- ensure_kinesiologist_personal_workspace y get_account_patient_limit no
-- existían. En prod ya están aplicados: no cambia nada.
-- ---------------------------------------------------------------------------

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.check_booking_rate_limit(text, uuid, integer, integer)',
    'public.check_whatsapp_send_throttle(text, uuid, integer, integer)',
    'public.ensure_kinesiologist_personal_workspace(uuid)'
  ] loop
    if to_regprocedure(fn) is not null then
      execute format('revoke all on function %s from public, anon, authenticated', fn);
      execute format('grant execute on function %s to service_role', fn);
    end if;
  end loop;

  foreach fn in array array[
    'public.get_account_access_level(uuid)',
    'public.get_account_patient_limit(uuid)',
    'public.get_personal_workspace_id(uuid)'
  ] loop
    if to_regprocedure(fn) is not null then
      execute format('revoke all on function %s from public, anon', fn);
      execute format('grant execute on function %s to authenticated, service_role', fn);
    end if;
  end loop;
end;
$$;
