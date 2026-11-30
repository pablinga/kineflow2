-- Prueba de 202612010080_clinical_record_integrity.sql (regla de 24 h de la
-- historia clínica). Un solo bloque `do` que termina en
-- `raise exception 'RESULT %'`: el error devuelve el resultado y deshace todo
-- (no deja datos). Sirve con el conector de Supabase (MCP) o con:
--   npx supabase db query --linked --project-ref <ref> -f supabase/tests/clinical_record_integrity.sql
--
-- Cada línea del resultado dice OK o FALLA. Usa un kinesiólogo existente que
-- no esté en solo lectura (A) y otro kinesiólogo ajeno a su espacio (B).

do $$
declare
  v_a uuid;
  v_b uuid;
  v_ws uuid;
  v_p uuid;
  v_ev uuid;
  v_eval uuid;
  v_file1 jsonb;
  v_file2 jsonb;
  v_n integer;
  v_rows integer;
  v_text text;
  v_ok boolean;
  r text := '';
  failures integer := 0;
begin
  -- Usuarios de prueba ---------------------------------------------------------
  select p.id, w.id
    into v_a, v_ws
  from public.profiles p
  join public.workspaces w on w.owner_id = p.id and w.type = 'PERSONAL'
  where p.account_type = 'KINESIOLOGO'
    and public.get_account_access_level(p.id) <> 'READ_ONLY'
  order by p.created_at
  limit 1;

  select p.id
    into v_b
  from public.profiles p
  where p.account_type = 'KINESIOLOGO'
    and p.id <> v_a
    and not exists (
      select 1 from public.workspace_members m
      where m.workspace_id = v_ws and m.user_id = p.id
    )
  order by p.created_at
  limit 1;

  if v_a is null or v_b is null then
    raise exception 'RESULT no encontré usuarios de prueba (A=%, B=%)', v_a, v_b;
  end if;

  r := format('A=%s ws=%s B=%s', v_a, v_ws, v_b);

  -- A crea paciente, evolución y evaluación (como authenticated) -------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  insert into public.patients (owner_id, workspace_id, full_name, initial_condition, status, document_number, phone)
  values (v_a, v_ws, 'Paciente Prueba Integridad', 'Test', 'active', (39000000 + floor(random() * 999999))::bigint::text, '1155550000')
  returning id into v_p;

  insert into public.evolutions (owner_id, workspace_id, patient_id, clinical_notes)
  values (v_a, v_ws, v_p, 'Nota original')
  returning id into v_ev;

  insert into public.patient_evaluations (owner_id, workspace_id, patient_id, pain_level, pain_location, kinesic_diagnosis)
  values (v_a, v_ws, v_p, 5, 'Lumbar', 'Diagnóstico original')
  returning id into v_eval;

  v_file1 := jsonb_build_object('name', 'uno.pdf', 'path', format('%s/%s/%s.pdf', v_ws, v_eval, gen_random_uuid()));
  v_file2 := jsonb_build_object('name', 'dos.pdf', 'path', format('%s/%s/%s.pdf', v_ws, v_eval, gen_random_uuid()));

  -- Dentro de las 24 h: se edita y queda registrado ---------------------------------
  update public.evolutions set clinical_notes = 'Nota corregida' where id = v_ev;
  update public.patient_evaluations set study_files = jsonb_build_array(v_file1) where id = v_eval;
  -- Un UPDATE sin cambios (solo updated_at) no se registra.
  update public.evolutions set clinical_notes = clinical_notes where id = v_ev;

  select count(*) into v_n from public.clinical_record_changes
  where record_id in (v_ev, v_eval) and changed_by = v_a;
  v_ok := v_n = 2;
  failures := failures + (not v_ok)::int;
  r := r || format(E'\n%s editar dentro de 24 h registra 2 cambios (hay %s)', case when v_ok then 'OK' else 'FALLA' end, v_n);

  select old_data ->> 'clinical_notes' || ' -> ' || (new_data ->> 'clinical_notes') into v_text
  from public.clinical_record_changes
  where record_id = v_ev and operation = 'UPDATE' and changed_by = v_a
  order by changed_at desc
  limit 1;
  v_ok := v_text = 'Nota original -> Nota corregida';
  failures := failures + (not v_ok)::int;
  r := r || format(E'\n%s el registro guarda valores anteriores y nuevos (%s)', case when v_ok then 'OK' else 'FALLA' end, v_text);

  -- Pasar el tiempo: created_at a hace 25 h (como postgres, sin usuario) -----------
  reset role;
  perform set_config('request.jwt.claims', '{}', true);
  update public.evolutions set created_at = now() - interval '25 hours' where id = v_ev;
  update public.patient_evaluations set created_at = now() - interval '25 hours' where id = v_eval;

  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  -- Pasadas 24 h: editar / borrar se rechaza -----------------------------------
  begin
    update public.evolutions set clinical_notes = 'Cambio tardío' where id = v_ev;
    failures := failures + 1;
    r := r || E'\nFALLA editar evolución de 25 h no se rechazó';
  exception when others then
    r := r || format(E'\nOK editar evolución de 25 h rechazado: %s', sqlerrm);
  end;

  begin
    delete from public.evolutions where id = v_ev;
    get diagnostics v_rows = row_count;
    failures := failures + 1;
    r := r || format(E'\nFALLA borrar evolución de 25 h no se rechazó (filas %s)', v_rows);
  exception when others then
    r := r || format(E'\nOK borrar evolución de 25 h rechazado: %s', sqlerrm);
  end;

  begin
    update public.patient_evaluations set kinesic_diagnosis = 'Cambio tardío' where id = v_eval;
    failures := failures + 1;
    r := r || E'\nFALLA editar evaluación de 25 h no se rechazó';
  exception when others then
    r := r || format(E'\nOK editar evaluación de 25 h rechazado: %s', sqlerrm);
  end;

  begin
    update public.patient_evaluations set study_files = '[]'::jsonb where id = v_eval;
    failures := failures + 1;
    r := r || E'\nFALLA quitar archivo de evaluación de 25 h no se rechazó';
  exception when others then
    r := r || format(E'\nOK quitar archivo de evaluación de 25 h rechazado: %s', sqlerrm);
  end;

  begin
    delete from public.patient_evaluations where id = v_eval;
    get diagnostics v_rows = row_count;
    failures := failures + 1;
    r := r || format(E'\nFALLA borrar evaluación de 25 h no se rechazó (filas %s)', v_rows);
  exception when others then
    r := r || format(E'\nOK borrar evaluación de 25 h rechazado: %s', sqlerrm);
  end;

  begin
    update public.patient_evaluations set study_files = jsonb_build_array(v_file1, v_file2) where id = v_eval;
    get diagnostics v_rows = row_count;
    v_ok := v_rows = 1;
    failures := failures + (not v_ok)::int;
    r := r || format(E'\n%s agregar archivo a evaluación de 25 h (filas %s)', case when v_ok then 'OK' else 'FALLA' end, v_rows);
  exception when others then
    failures := failures + 1;
    r := r || format(E'\nFALLA agregar archivo a evaluación de 25 h rechazado: %s', sqlerrm);
  end;

  begin
    delete from public.patients where id = v_p;
    get diagnostics v_rows = row_count;
    -- 0 filas = la RLS no deja borrar pacientes (tampoco borra la historia).
    v_ok := v_rows = 0;
    failures := failures + (not v_ok)::int;
    r := r || format(E'\n%s borrar paciente con historia de 25 h: no se rechazó, filas %s', case when v_ok then 'OK' else 'FALLA' end, v_rows);
  exception when others then
    r := r || format(E'\nOK borrar paciente con historia de 25 h rechazado: %s', sqlerrm);
  end;

  -- Storage: el archivo vigente no se borra; un huérfano sí.
  v_ok := not public.can_delete_evaluation_storage_object(v_file1 ->> 'path')
    and public.can_delete_evaluation_storage_object(format('%s/%s/%s.pdf', v_ws, v_eval, gen_random_uuid()));
  failures := failures + (not v_ok)::int;
  r := r || format(E'\n%s storage: archivo de evaluación cerrada no se borra, huérfano sí', case when v_ok then 'OK' else 'FALLA' end);

  -- Registro de cambios: A lo lee y no puede escribirlo ---------------------------
  select count(*) into v_n from public.clinical_record_changes where record_id in (v_ev, v_eval);
  -- 2 de A dentro de 24 h + 2 de postgres (created_at) + 1 de A (agregar archivo).
  v_ok := v_n = 5;
  failures := failures + (not v_ok)::int;
  r := r || format(E'\n%s el dueño lee el registro (%s filas, se esperaban 5)', case when v_ok then 'OK' else 'FALLA' end, v_n);

  begin
    insert into public.clinical_record_changes (table_name, record_id, operation, old_data)
    values ('evolutions', v_ev, 'UPDATE', '{}'::jsonb);
    failures := failures + 1;
    r := r || E'\nFALLA el cliente pudo insertar en el registro';
  exception when others then
    r := r || format(E'\nOK el cliente no inserta en el registro: %s', sqlerrm);
  end;

  begin
    delete from public.clinical_record_changes where record_id in (v_ev, v_eval);
    get diagnostics v_rows = row_count;
    failures := failures + 1;
    r := r || format(E'\nFALLA el cliente pudo borrar del registro (filas %s)', v_rows);
  exception when others then
    r := r || format(E'\nOK el cliente no borra el registro: %s', sqlerrm);
  end;

  -- Otro usuario no lee el registro ---------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.clinical_record_changes where record_id in (v_ev, v_eval);
  v_ok := v_n = 0;
  failures := failures + (not v_ok)::int;
  r := r || format(E'\n%s otro usuario no lee el registro (%s filas)', case when v_ok then 'OK' else 'FALLA' end, v_n);

  -- Service role / postgres no queda afectado por la regla ----------------------------
  reset role;
  perform set_config('request.jwt.claims', '{}', true);
  update public.evolutions set clinical_notes = 'Corrección interna' where id = v_ev;
  get diagnostics v_rows = row_count;
  v_ok := v_rows = 1;
  failures := failures + (not v_ok)::int;
  r := r || format(E'\n%s postgres edita una evolución de 25 h (filas %s)', case when v_ok then 'OK' else 'FALLA' end, v_rows);

  raise exception 'RESULT % fallas%', failures, E'\n' || r;
end;
$$;
