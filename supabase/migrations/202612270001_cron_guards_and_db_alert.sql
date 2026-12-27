-- Crons que solo llaman a Vercel cuando hay algo para hacer, y alerta de
-- crons enviada desde la base (2026-12-27).
--
-- Contexto: el 2026-12-19 la cuenta Hobby de Vercel quedó bloqueada por
-- superar las 4 h/mes de "Fluid Active CPU". Cada llamada de pg_cron despierta
-- una función (arranque en frío incluido) aunque no haya nada que procesar, y
-- eran ~830 llamadas/día entre QA y prod. Además, la alerta de crons corría en
-- Vercel, así que con Vercel caído no avisó.
--
-- 1) kineflow_cron_call(path, timeout): la llamada HTTP con los secretos de
--    vault, en un solo lugar (solo la usan los crons; sin permisos para
--    anon/authenticated).
-- 2) Cada job llama a Vercel solo si se cumple una condición barata en SQL
--    (`select ... where exists (...)`). Si no hay trabajo, no hay llamada.
--    Se cambia solo el comando (cron.alter_job): frecuencia y estado activo
--    quedan como estaban.
-- 3) cron_health_alert_db(): resume las fallas de las últimas 24 h
--    (cron_http_failures, corridas fallidas, jobs trabados) y, si hay, manda el
--    mail directo a la API de Resend con pg_net usando el secreto de vault
--    'resend_api_key'. Sin ese secreto no hace nada. Máximo un mail por día
--    (cron_health_alert_log). Reemplaza la llamada a /api/cron/health-check.
--
-- Idempotente; sin drop.

create or replace function public.kineflow_cron_call(p_path text, p_timeout_ms integer default 5000)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  base_url text;
begin
  select decrypted_secret into base_url
  from vault.decrypted_secrets where name = 'kineflow_cron_base_url' limit 1;

  if base_url is null or p_path !~ '^/api/cron/[a-z0-9-]+$' then
    return null;
  end if;

  return net.http_get(
    url => base_url || p_path,
    headers => jsonb_build_object(
      'x-vercel-protection-bypass',
      coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'vercel_automation_bypass_secret' limit 1), ''),
      'Authorization',
      'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'kineflow_cron_secret' limit 1)
    ),
    timeout_milliseconds => greatest(1000, least(coalesce(p_timeout_ms, 5000), 120000))
  );
end;
$$;

revoke all on function public.kineflow_cron_call(text, integer) from public, anon, authenticated;
grant execute on function public.kineflow_cron_call(text, integer) to service_role;

-- Alerta desde la base --------------------------------------------------------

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
  http_fail integer;
  failed_runs integer;
  stale integer;
  body_text text;
begin
  summary := public.get_cron_health_summary(24);
  http_fail := jsonb_array_length(coalesce(summary -> 'http_failures', '[]'::jsonb));
  failed_runs := jsonb_array_length(coalesce(summary -> 'failed_runs', '[]'::jsonb));
  stale := jsonb_array_length(coalesce(summary -> 'stale_jobs', '[]'::jsonb));

  if http_fail = 0 and failed_runs = 0 and stale = 0 then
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

  body_text :=
    'Hay crons de KineFlow con fallas en las últimas 24 h.' || chr(10) || chr(10) ||
    'Respuestas con error: ' || http_fail || ' grupos' || chr(10) ||
    'Corridas fallidas de pg_cron: ' || failed_runs || chr(10) ||
    'Jobs sin correr en 25 h: ' || stale || chr(10) || chr(10) ||
    'Pistas: 402 = Vercel bloqueó la cuenta o se pasó un límite del plan; 401 = secreto del cron; ' ||
    '403 = protección de Vercel; 3xx = falta www en la URL base; 404 = ruta inexistente; 5xx = error del servidor.' ||
    chr(10) || chr(10) || 'Detalle:' || chr(10) || jsonb_pretty(summary);

  perform net.http_post(
    url => 'https://api.resend.com/emails',
    headers => jsonb_build_object('Authorization', 'Bearer ' || api_key, 'Content-Type', 'application/json'),
    body => jsonb_build_object(
      'from', 'KineFlow <notificaciones@mail.kineflow.ar>',
      'to', jsonb_build_array(alert_to),
      'subject', 'KineFlow: hay crons con fallas',
      'text', body_text
    ),
    timeout_milliseconds => 15000
  );

  return 'avisado';
end;
$$;

revoke all on function public.cron_health_alert_db() from public, anon, authenticated;
grant execute on function public.cron_health_alert_db() to service_role;

-- Comandos de los jobs ---------------------------------------------------------

do $$
declare
  job record;
  cmd text;
begin
  for job in select jobid, jobname from cron.job where jobname like 'kineflow-%' loop
    cmd := case job.jobname
      -- Recordatorio de 24 h: solo si hay turnos en la ventana 24–25 h de
      -- pacientes con consentimiento de WhatsApp.
      when 'kineflow-whatsapp-reminders' then $c$
select public.kineflow_cron_call('/api/cron/appointment-reminders')
where exists (
  select 1 from public.appointments a
  join public.patients p on p.id = a.patient_id
  where a.scheduled_at >= now() + interval '24 hours'
    and a.scheduled_at < now() + interval '25 hours'
    and a.status not in ('cancelled', 'no_show')
    and p.whatsapp_consent and p.phone_e164 is not null
);$c$
      -- Señas: solo si hay turnos esperando el pago con el plazo vencido.
      when 'kineflow-deposit-expirations' then $c$
select public.kineflow_cron_call('/api/cron/deposit-expirations')
where exists (
  select 1 from public.appointments
  where status = 'awaiting_payment' and deposit_expires_at < now()
);$c$
      -- Tokens de Mercado Pago: solo si hay cuentas conectadas.
      when 'kineflow-mp-token-refresh' then $c$
select public.kineflow_cron_call('/api/cron/mp-token-refresh')
where exists (select 1 from public.mp_connections where status = 'active');$c$
      -- Resumen diario por push: solo si alguien activó las notificaciones.
      when 'kineflow-push-daily-agenda' then $c$
select public.kineflow_cron_call('/api/cron/push-daily-agenda')
where exists (select 1 from public.push_subscriptions);$c$
      -- Resumen de borradores de redes: solo si hay borradores pendientes.
      when 'kineflow-content-digest' then $c$
select public.kineflow_cron_call('/api/cron/content-digest', 30000)
where exists (select 1 from public.content_queue where status = 'draft' and scheduled_at > now());$c$
      -- Publicador de redes (hoy pausado): solo si hay algo aprobado.
      when 'kineflow-content-publish' then $c$
select public.kineflow_cron_call('/api/cron/content-publish', 60000)
where exists (select 1 from public.content_queue where status in ('approved', 'publishing'));$c$
      -- Avisos de la prueba: solo si hay pruebas que vencen o vencieron cerca.
      when 'kineflow-trial-reminders' then $c$
select public.kineflow_cron_call('/api/cron/trial-reminders', 60000)
where exists (
  select 1 from public.profiles
  where account_type in ('KINESIOLOGO', 'CONSULTORIO')
    and trial_ends_at between now() - interval '5 days' and now() + interval '16 days'
);$c$
      -- Bienvenida: solo si hay cuentas nuevas desde el 01/12 en los últimos 11 días.
      when 'kineflow-onboarding-emails' then $c$
select public.kineflow_cron_call('/api/cron/onboarding-emails', 60000)
where exists (
  select 1 from public.profiles
  where account_type in ('KINESIOLOGO', 'CONSULTORIO')
    and created_at >= timestamptz '2026-12-01 03:00:00+00'
    and created_at > now() - interval '11 days'
);$c$
      -- Alerta: ahora se resuelve en la base, sin pasar por Vercel.
      when 'kineflow-cron-health-check' then $c$
select public.cron_health_alert_db();$c$
      else null
    end;

    if cmd is not null then
      perform cron.alter_job(job.jobid, command := cmd);
    end if;
  end loop;
end $$;
