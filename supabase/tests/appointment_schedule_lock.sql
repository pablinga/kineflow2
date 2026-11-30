-- Prueba de validate_appointment_schedule con el advisory lock (202612010110).
-- Corre en una transacción y hace rollback: no deja datos. Falla con una
-- excepción si algo no coincide.
--   npx supabase db query --linked --project-ref <ref> -f supabase/tests/appointment_schedule_lock.sql
--
-- Concurrencia: no se puede probar en un solo bloque (una sola sesión nunca
-- espera su propio lock). El razonamiento: el trigger toma
-- pg_advisory_xact_lock(hashtext('appointment_schedule:<owner>:<fecha AR>'))
-- antes de contar. Una segunda transacción que inserta para el mismo
-- profesional y día se bloquea en ese lock hasta que la primera hace commit o
-- rollback; recién ahí cuenta, y como en READ COMMITTED cada sentencia de
-- plpgsql toma un snapshot nuevo, ve el turno ya confirmado y aplica el cupo.
-- Para verlo a mano: dos sesiones psql con `begin; insert ...;` al mismo
-- horario; la segunda queda esperando hasta el commit de la primera y después
-- falla con "Ya hay un turno en ese horario".
--
-- Acá se prueba que el comportamiento secuencial no cambió y que el lock se
-- toma (pg_locks de esta sesión).

begin;

do $$
declare
  v_a uuid := gen_random_uuid();
  v_ws uuid;
  v_p uuid;
  v_locks integer;
  v_failed boolean;
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values ('00000000-0000-0000-0000-000000000000', v_a, 'authenticated', 'authenticated', 'lock-test-a@kineflow.test', '', now(), '{"provider":"email"}', '{"full_name":"Lock A","account_type":"KINESIOLOGO"}', now(), now());

  select id into v_ws from public.workspaces where owner_id = v_a and type = 'PERSONAL';
  if v_ws is null then
    raise exception 'FAIL: no se creó el espacio personal';
  end if;
  update public.workspaces set max_simultaneous_appointments = 2 where id = v_ws;

  insert into public.patients (owner_id, workspace_id, full_name, initial_condition, status, email, document_number)
  values (v_a, v_ws, 'Paciente Lock', 'Test', 'active', 'lock-p1@kineflow.test', '30000099')
  returning id into v_p;

  -- 1. Turno simultáneo: entra y deja tomado el advisory lock del día.
  insert into public.appointments (owner_id, workspace_id, patient_id, appointment_origin, scheduled_at, duration_minutes, modality, status, payment_status, payment_type, session_amount, reason, allows_simultaneous)
  values (v_a, v_ws, v_p, 'independent', '2027-03-10T13:00:00Z', 60, 'presencial', 'pending', 'pending', 'PARTICULAR', 0, 'Test', true);

  select count(*) into v_locks
  from pg_locks
  where locktype = 'advisory' and pid = pg_backend_pid() and granted;
  if v_locks < 1 then
    raise exception 'FAIL: el trigger no tomó el advisory lock';
  end if;

  -- 2. Segundo simultáneo superpuesto: entra (cupo 2).
  insert into public.appointments (owner_id, workspace_id, patient_id, appointment_origin, scheduled_at, duration_minutes, modality, status, payment_status, payment_type, session_amount, reason, allows_simultaneous)
  values (v_a, v_ws, v_p, 'independent', '2027-03-10T13:30:00Z', 60, 'presencial', 'pending', 'pending', 'PARTICULAR', 0, 'Test', true);

  -- 3. Tercero simultáneo superpuesto con los dos: cupo alcanzado.
  v_failed := false;
  begin
    insert into public.appointments (owner_id, workspace_id, patient_id, appointment_origin, scheduled_at, duration_minutes, modality, status, payment_status, payment_type, session_amount, reason, allows_simultaneous)
    values (v_a, v_ws, v_p, 'independent', '2027-03-10T13:45:00Z', 30, 'presencial', 'pending', 'pending', 'PARTICULAR', 0, 'Test', true);
  exception when sqlstate 'P0001' then
    v_failed := true;
  end;
  if not v_failed then
    raise exception 'FAIL: el tercer simultáneo superó el cupo';
  end if;

  -- 4. Turno exclusivo superpuesto: rechazado.
  v_failed := false;
  begin
    insert into public.appointments (owner_id, workspace_id, patient_id, appointment_origin, scheduled_at, duration_minutes, modality, status, payment_status, payment_type, session_amount, reason, allows_simultaneous)
    values (v_a, v_ws, v_p, 'independent', '2027-03-10T13:15:00Z', 30, 'presencial', 'pending', 'pending', 'PARTICULAR', 0, 'Test', false);
  exception when sqlstate 'P0001' then
    v_failed := true;
  end;
  if not v_failed then
    raise exception 'FAIL: un exclusivo entró sobre turnos ocupados';
  end if;

  -- 5. Un cancelado no ocupa: cancelar uno libera lugar para otro simultáneo.
  update public.appointments set status = 'cancelled'
  where owner_id = v_a and scheduled_at = '2027-03-10T13:30:00Z';
  insert into public.appointments (owner_id, workspace_id, patient_id, appointment_origin, scheduled_at, duration_minutes, modality, status, payment_status, payment_type, session_amount, reason, allows_simultaneous)
  values (v_a, v_ws, v_p, 'independent', '2027-03-10T13:45:00Z', 30, 'presencial', 'pending', 'pending', 'PARTICULAR', 0, 'Test', true);

  -- 6. awaiting_payment sigue ocupando (solo 'cancelled' se ignora).
  insert into public.appointments (owner_id, workspace_id, patient_id, appointment_origin, scheduled_at, duration_minutes, modality, status, payment_status, payment_type, session_amount, reason, allows_simultaneous, deposit_status, deposit_amount, deposit_expires_at)
  values (v_a, v_ws, v_p, 'independent', '2027-03-11T13:00:00Z', 60, 'presencial', 'awaiting_payment', 'pending', 'PARTICULAR', 0, 'Test', false, 'awaiting', 1000, now() + interval '1 hour');
  v_failed := false;
  begin
    insert into public.appointments (owner_id, workspace_id, patient_id, appointment_origin, scheduled_at, duration_minutes, modality, status, payment_status, payment_type, session_amount, reason, allows_simultaneous)
    values (v_a, v_ws, v_p, 'independent', '2027-03-11T13:00:00Z', 60, 'presencial', 'pending', 'pending', 'PARTICULAR', 0, 'Test', false);
  exception when sqlstate 'P0001' then
    v_failed := true;
  end;
  if not v_failed then
    raise exception 'FAIL: awaiting_payment no ocupó el horario';
  end if;

  -- 7. Otro día sin superposición: entra.
  insert into public.appointments (owner_id, workspace_id, patient_id, appointment_origin, scheduled_at, duration_minutes, modality, status, payment_status, payment_type, session_amount, reason, allows_simultaneous)
  values (v_a, v_ws, v_p, 'independent', '2027-03-12T13:00:00Z', 60, 'presencial', 'pending', 'pending', 'PARTICULAR', 0, 'Test', false);

  raise notice 'OK appointment_schedule_lock (% advisory locks en la sesión)', v_locks;
end;
$$;

rollback;
