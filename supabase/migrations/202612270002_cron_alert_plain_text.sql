-- Alerta de crons en castellano (2026-12-27): el mail de cron_health_alert_db()
-- mostraba el resumen en JSON. Ahora cron_health_alert_text(summary) arma un
-- texto legible (qué falló, desde cuándo, cuántas veces y qué hacer) y la
-- función de envío lo usa. Se puede previsualizar sin mandar nada:
--   select public.cron_health_alert_text(public.get_cron_health_summary(24));

create or replace function public.cron_health_alert_text(p_summary jsonb)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  item jsonb;
  lines text := '';
  code integer;
  first_402 timestamptz;
  fmt constant text := 'DD/MM HH24:MI';
  tz constant text := 'America/Argentina/Buenos_Aires';
begin
  -- Respuestas con error de nuestros crons.
  for item in select * from jsonb_array_elements(coalesce(p_summary -> 'http_failures', '[]'::jsonb)) loop
    code := nullif(item ->> 'status_code', '')::integer;

    if code = 402 then
      select min(created) into first_402
      from public.cron_http_failures
      where status_code = 402 and is_ours and created > now() - interval '45 days';

      lines := lines
        || '• Vercel está bloqueado (error 402 "Payment required"): la web no responde'
        || coalesce(' desde el ' || to_char(first_402 at time zone tz, fmt) || ' (hora de Argentina)', '')
        || '. En las últimas 24 h falló ' || (item ->> 'count') || ' veces.' || chr(10)
        || '  Qué hacer: entrá a vercel.com → Usage para ver qué límite se pasó y cuándo se renueva.' || chr(10) || chr(10);
    elsif coalesce((item ->> 'timed_out')::boolean, false) or code is null then
      lines := lines
        || '• Un cron no respondió a tiempo (' || (item ->> 'count') || ' veces, última a las '
        || to_char((item ->> 'last_at')::timestamptz at time zone tz, fmt) || ').'
        || coalesce(' Posible: ' || (item ->> 'job_guess') || '.', '') || chr(10)
        || '  Qué hacer: revisar si la web está caída o muy lenta.' || chr(10) || chr(10);
    else
      lines := lines
        || '• La ruta ' || coalesce(item ->> 'source', '¿?') || ' respondió error ' || code
        || ' (' || (item ->> 'count') || ' veces, última a las '
        || to_char((item ->> 'last_at')::timestamptz at time zone tz, fmt) || ').' || chr(10)
        || '  Qué significa: ' || case
             when code = 401 then 'el secreto del cron no coincide con el de Vercel (CRON_SECRET).'
             when code = 403 then 'la protección de Vercel bloqueó el pedido (secreto de bypass).'
             when code = 404 then 'la ruta no existe en el deploy actual.'
             when code between 300 and 399 then 'redirección: la URL base del cron no tiene www.'
             when code >= 500 then 'error del servidor: mirar los registros de Vercel enseguida (duran 1 h).'
             else 'respuesta inesperada.'
           end || chr(10) || chr(10);
    end if;
  end loop;

  -- Corridas fallidas de pg_cron.
  for item in select * from jsonb_array_elements(coalesce(p_summary -> 'failed_runs', '[]'::jsonb)) loop
    lines := lines
      || '• El job ' || (item ->> 'jobname') || ' falló en la base ' || (item ->> 'count') || ' veces'
      || coalesce(': ' || left(item ->> 'last_message', 150), '') || '.' || chr(10) || chr(10);
  end loop;

  -- Jobs activos que no corrieron.
  for item in select * from jsonb_array_elements(coalesce(p_summary -> 'stale_jobs', '[]'::jsonb)) loop
    lines := lines
      || '• El job ' || (item ->> 'jobname') || ' no corre desde el '
      || to_char((item ->> 'last_run')::timestamptz at time zone tz, fmt) || '.' || chr(10) || chr(10);
  end loop;

  if lines = '' then
    return null;
  end if;

  return 'Hola. La revisión diaria de KineFlow encontró problemas en las últimas 24 horas:' || chr(10) || chr(10)
    || lines
    || 'Este aviso sale como máximo una vez por día y deja de llegar cuando se arregla.' || chr(10)
    || '— KineFlow (revisión automática)';
end;
$$;

revoke all on function public.cron_health_alert_text(jsonb) from public, anon, authenticated;
grant execute on function public.cron_health_alert_text(jsonb) to service_role;

create or replace function public.cron_health_alert_db()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  api_key text;
  alert_to text;
  today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  summary jsonb;
  body_text text;
  subject text;
begin
  summary := public.get_cron_health_summary(24);
  body_text := public.cron_health_alert_text(summary);

  if body_text is null then
    return 'ok';
  end if;

  select decrypted_secret into api_key from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
  if api_key is null then
    return 'sin resend_api_key';
  end if;

  select coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'cron_alert_email' limit 1), 'contacto@kineflow.ar')
    into alert_to;

  insert into public.cron_health_alert_log (alert_date, summary)
  values (today, summary)
  on conflict (alert_date) do nothing;
  if not found then
    return 'ya avisado hoy';
  end if;

  subject := case
    when exists (select 1 from jsonb_array_elements(coalesce(summary -> 'http_failures', '[]'::jsonb)) e
                 where e ->> 'status_code' = '402')
      then 'KineFlow: Vercel está bloqueado y la web no responde'
    else 'KineFlow: hay crons con fallas'
  end;

  perform net.http_post(
    url => 'https://api.resend.com/emails',
    headers => jsonb_build_object('Authorization', 'Bearer ' || api_key, 'Content-Type', 'application/json'),
    body => jsonb_build_object(
      'from', 'KineFlow <notificaciones@mail.kineflow.ar>',
      'to', jsonb_build_array(alert_to),
      'subject', subject,
      'text', body_text
    ),
    timeout_milliseconds => 15000
  );

  return 'avisado';
end;
$$;

revoke all on function public.cron_health_alert_db() from public, anon, authenticated;
grant execute on function public.cron_health_alert_db() to service_role;
