-- Endurecimiento de seguridad (informe del comité, 2026-11-30).
-- Idempotente y tolerante al drift entre QA y prod (funciones que existen en
-- un solo ambiente se saltean). No borra policies: el cierre de la búsqueda
-- amplia de perfiles va en 202611300002, después de desplegar el código que
-- usa find_kinesiologist_by_email.
--
-- Las guardas comparan la fila nueva con la vieja solo cuando el UPDATE viene
-- directo del cliente (current_user authenticated/anon). Las funciones
-- SECURITY DEFINER (sync de clínicas, aceptación de invitaciones, triggers de
-- alta) corren como su dueño y el service role de las rutas /api tampoco es
-- authenticated: ninguno de esos caminos queda afectado.

-- 1) workspace_members: quien no es admin del espacio solo puede responder su
--    invitación (status, responded_at, user_id = él mismo). Antes podía cambiar
--    workspace_id y role y quedar como ADMIN de cualquier espacio (SEC-1).
create or replace function public.guard_workspace_member_self_update()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  answer_columns constant text[] := array['status', 'responded_at', 'user_id', 'updated_at'];
begin
  if current_user in ('authenticated', 'anon')
     and not public.is_workspace_admin(old.workspace_id) then
    if (to_jsonb(new) - answer_columns) is distinct from (to_jsonb(old) - answer_columns) then
      raise exception 'Solo podés aceptar o rechazar tu invitación.'
        using errcode = '42501';
    end if;

    if new.user_id is distinct from old.user_id and new.user_id is distinct from auth.uid() then
      raise exception 'La invitación solo la puede responder la persona invitada.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

create or replace trigger guard_workspace_member_self_update
before update on public.workspace_members
for each row execute function public.guard_workspace_member_self_update();

-- 2) clinic_professionals: mismo criterio. Quien no es dueño ni admin de la
--    clínica solo puede responder (status, responded_at, professional_id = él
--    mismo); no puede cambiar clinic_id, rol ni permisos (SEC-1b).
create or replace function public.guard_clinic_professional_self_update()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  answer_columns constant text[] := array['status', 'responded_at', 'professional_id', 'updated_at'];
begin
  if current_user in ('authenticated', 'anon')
     and not public.is_clinic_owner(old.clinic_id)
     and not public.is_workspace_admin(public.get_clinic_workspace_id(old.clinic_id)) then
    if (to_jsonb(new) - answer_columns) is distinct from (to_jsonb(old) - answer_columns) then
      raise exception 'Solo podés aceptar o rechazar tu invitación.'
        using errcode = '42501';
    end if;

    if new.professional_id is distinct from old.professional_id
       and new.professional_id is distinct from auth.uid() then
      raise exception 'La invitación solo la puede responder la persona invitada.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

create or replace trigger guard_clinic_professional_self_update
before update on public.clinic_professionals
for each row execute function public.guard_clinic_professional_self_update();

-- 3) profiles: el usuario solo edita sus datos de contacto y las marcas del
--    checklist. Plan, prueba, tipo de cuenta, email y datos de suscripción
--    solo los cambian el servidor (service role) o funciones internas (SEC-2).
--    Lista de columnas editables (no de bloqueadas) para que una columna nueva
--    quede protegida por defecto.
create or replace function public.guard_profile_self_update()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  editable_columns constant text[] := array[
    'full_name',
    'license_number',
    'phone',
    'specialty',
    'organization_name',
    'organization_address',
    'responsible_name',
    'booking_link_shared_at',
    'activation_checklist_dismissed_at',
    'updated_at'
  ];
begin
  if current_user in ('authenticated', 'anon')
     and (to_jsonb(new) - editable_columns) is distinct from (to_jsonb(old) - editable_columns) then
    raise exception 'No podés modificar el plan, la prueba ni el tipo de cuenta desde la app.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

create or replace trigger guard_profile_self_update
before update on public.profiles
for each row execute function public.guard_profile_self_update();

-- 4) answer_clinic_professional_invitation: la llama el registro (todavía sin
--    sesión si hay que confirmar el email) y la pantalla de invitación (con
--    sesión). Antes aceptaba cualquier target_professional_id (SEC-1c). Ahora:
--    con sesión, solo para uno mismo; sin sesión, solo para una cuenta recién
--    creada (última hora) cuyo email es el de la invitación.
create or replace function public.answer_clinic_professional_invitation(
  invitation_id uuid,
  target_status text,
  target_professional_id uuid,
  target_email text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_email text := lower(trim(target_email));
begin
  if target_status not in ('active', 'inactive') then
    raise exception 'Estado de invitacion invalido.';
  end if;

  if auth.uid() is not null and auth.uid() <> target_professional_id then
    raise exception 'La invitación solo la puede responder la persona invitada.'
      using errcode = '42501';
  end if;

  if not exists (
    select 1
    from public.profiles
    where profiles.id = target_professional_id
      and lower(profiles.email) = normalized_email
      and profiles.account_type = 'KINESIOLOGO'
  ) then
    raise exception 'No encontramos una invitacion pendiente para este email.';
  end if;

  if auth.uid() is null and not exists (
    select 1
    from auth.users
    where users.id = target_professional_id
      and users.created_at > now() - interval '1 hour'
  ) then
    raise exception 'Iniciá sesión para responder la invitación.'
      using errcode = '42501';
  end if;

  update public.clinic_professionals
  set
    professional_id = target_professional_id,
    professional_email = normalized_email,
    responded_at = now(),
    status = target_status
  where clinic_professionals.id = invitation_id
    and clinic_professionals.status = 'pending'
    and clinic_professionals.professional_email = normalized_email;

  if not found then
    raise exception 'No encontramos una invitacion pendiente para este email.';
  end if;
end;
$$;

revoke all on function public.answer_clinic_professional_invitation(uuid, text, uuid, text) from public;
grant execute on function public.answer_clinic_professional_invitation(uuid, text, uuid, text)
  to anon, authenticated, service_role;

-- 5) Búsqueda acotada de kinesiólogos para invitarlos al equipo: email exacto
--    y solo id, nombre, email y matrícula. Reemplaza a la policy "Clinics can
--    search kinesiologists", que deja a cualquier CONSULTORIO leer todas las
--    columnas de todos los kinesiólogos (SEC-3; se borra en 202611300002).
create or replace function public.can_invite_clinic_professionals()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_account_type() = 'CONSULTORIO'
    or exists (
      select 1
      from public.workspace_members
      join public.workspaces on workspaces.id = workspace_members.workspace_id
      where workspace_members.user_id = auth.uid()
        and workspace_members.role = 'ADMIN'
        and workspace_members.status = 'accepted'
        and workspaces.type = 'CLINICA'
    );
$$;

create or replace function public.find_kinesiologist_by_email(p_email text)
returns table (id uuid, full_name text, email text, license_number text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.can_invite_clinic_professionals() then
    raise exception 'Solo una clínica puede buscar profesionales.'
      using errcode = '42501';
  end if;

  return query
  select profiles.id, profiles.full_name, profiles.email, profiles.license_number
  from public.profiles
  where profiles.account_type = 'KINESIOLOGO'
    and profiles.email = lower(trim(p_email))
  limit 1;
end;
$$;

-- La policy de clinic_professionals valida que el profesional vinculado sea un
-- kinesiólogo con ese email. Esa subconsulta corre con la RLS de quien
-- invita, así que dependía de la policy amplia de profiles; con esta función
-- deja de depender.
create or replace function public.is_kinesiologist_with_email(target_profile_id uuid, target_email text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where profiles.id = target_profile_id
      and profiles.account_type = 'KINESIOLOGO'
      and profiles.email = target_email
  );
$$;

revoke all on function public.can_invite_clinic_professionals() from public, anon;
revoke all on function public.find_kinesiologist_by_email(text) from public, anon;
revoke all on function public.is_kinesiologist_with_email(uuid, text) from public, anon;
grant execute on function public.can_invite_clinic_professionals() to authenticated, service_role;
grant execute on function public.find_kinesiologist_by_email(text) to authenticated, service_role;
grant execute on function public.is_kinesiologist_with_email(uuid, text) to authenticated, service_role;

-- Misma regla que prod (QA tenía una versión más vieja sin el admin del
-- workspace de la clínica): se alinean los dos ambientes.
alter policy "Clinic owners can manage professional links"
on public.clinic_professionals
using (
  public.is_clinic_owner(clinic_id)
  or public.is_workspace_admin(public.get_clinic_workspace_id(clinic_id))
)
with check (
  (
    public.is_clinic_owner(clinic_id)
    or public.is_workspace_admin(public.get_clinic_workspace_id(clinic_id))
  )
  and professional_email = lower(trim(professional_email))
  and (
    professional_id is null
    or public.is_kinesiologist_with_email(professional_id, professional_email)
  )
);

-- 6) Funciones internas que no deben poder llamarse sin sesión (SEC-4/SEC-5).
--    Los límites de reserva y de WhatsApp solo los usa el servidor.
--    Algunas no existen en QA (drift conocido): se saltean.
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
