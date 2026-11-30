-- Turnos de clínica: el plan que se revisa es el de la clínica, no el del
-- profesional (AF-2 del informe del comité). En un turno de clínica owner_id es
-- el profesional asignado; si su prueba personal vencía, la clínica no podía
-- darle turnos ni marcar la asistencia de esos turnos aunque estuviera al día.
--
-- Turnos particulares: sin cambios (plan del dueño del turno).
-- workspace_id puede llegar vacío en el INSERT (lo completa después
-- set_appointments_workspace_id), por eso se resuelve también por clinic_id.

create or replace function public.enforce_appointment_patient_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  clinic_workspace_id uuid;
  plan_owner_id uuid;
begin
  if new.appointment_origin = 'clinic' then
    clinic_workspace_id := coalesce(
      new.workspace_id,
      case when new.clinic_id is not null then public.get_clinic_workspace_id(new.clinic_id) end
    );

    select workspaces.owner_id
      into plan_owner_id
    from public.workspaces
    where workspaces.id = clinic_workspace_id
      and workspaces.type = 'CLINICA';
  end if;

  perform public.raise_if_account_read_only(coalesce(plan_owner_id, new.owner_id));
  return new;
end;
$$;
