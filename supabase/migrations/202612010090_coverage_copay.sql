-- Coseguro por obra social / ART (monto fijo que paga el paciente por sesión).
-- Opcional: null = la cobertura no tiene coseguro y todo sigue como antes.
--
-- El turno guarda una copia (`appointments.copay_amount`) al darse, igual que
-- `session_amount` copia el precio del prestador. La copia la hace un trigger
-- para cubrir todos los caminos (Nuevo turno, "Dar turno", series, reserva
-- online) sin depender del cliente. Al cobrar el coseguro, la app guarda en
-- `copay_amount` lo cobrado y deja `session_amount` (valor de la obra social)
-- sin tocar.

alter table public.insurance_providers
  add column if not exists copay_amount numeric(12,2);

alter table public.art_providers
  add column if not exists copay_amount numeric(12,2);

alter table public.appointments
  add column if not exists copay_amount numeric(12,2);

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'insurance_providers_copay_amount_check'
  ) then
    alter table public.insurance_providers
      add constraint insurance_providers_copay_amount_check
      check (copay_amount is null or copay_amount >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'art_providers_copay_amount_check'
  ) then
    alter table public.art_providers
      add constraint art_providers_copay_amount_check
      check (copay_amount is null or copay_amount >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'appointments_copay_amount_check'
  ) then
    alter table public.appointments
      add constraint appointments_copay_amount_check
      check (copay_amount is null or copay_amount >= 0);
  end if;
end;
$$;

-- Copia el coseguro del prestador al turno.
-- INSERT: si el cliente no mandó `copay_amount`, se toma el del prestador.
-- UPDATE: si cambió la cobertura de un turno sin cobrar y el cliente no tocó
-- `copay_amount`, se recalcula (PARTICULAR → null).
-- SECURITY DEFINER solo para leer el coseguro del prestador; se filtra por el
-- mismo espacio del turno, así no se puede leer el de otro espacio.
create or replace function public.snapshot_appointment_copay()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_copay numeric(12,2);
begin
  if tg_op = 'UPDATE' then
    if new.copay_amount is distinct from old.copay_amount
      or coalesce(new.payment_status, 'pending') = 'paid'
      or (
        new.payment_type is not distinct from old.payment_type
        and new.insurance_provider_id is not distinct from old.insurance_provider_id
        and new.art_provider_id is not distinct from old.art_provider_id
      ) then
      return new;
    end if;
  elsif new.copay_amount is not null then
    return new;
  end if;

  v_copay := null;

  if new.payment_type = 'OBRA_SOCIAL' and new.insurance_provider_id is not null then
    select ip.copay_amount into v_copay
    from public.insurance_providers ip
    where ip.id = new.insurance_provider_id
      and ip.workspace_id is not distinct from new.workspace_id;
  elsif new.payment_type = 'ART' and new.art_provider_id is not null then
    select ap.copay_amount into v_copay
    from public.art_providers ap
    where ap.id = new.art_provider_id
      and ap.workspace_id is not distinct from new.workspace_id;
  end if;

  new.copay_amount := v_copay;
  return new;
end;
$$;

revoke all on function public.snapshot_appointment_copay() from public, anon, authenticated;

-- El nombre ordena después de set_appointments_workspace_id (los BEFORE
-- triggers corren por orden alfabético), así workspace_id ya está completo.
create or replace trigger snapshot_appointment_copay_trigger
  before insert or update of payment_type, insurance_provider_id, art_provider_id, copay_amount
  on public.appointments
  for each row execute function public.snapshot_appointment_copay();
