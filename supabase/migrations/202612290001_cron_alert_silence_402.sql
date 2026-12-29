-- Silencio temporal de la alerta de crons (pedido del usuario, 2026-12-29).
-- La pausa de Vercel (cuenta Hobby bloqueada por "Fluid Active CPU") termina el
-- 18/01/2027. Hasta el 19/01 00:00 hora de Argentina, cron_health_alert_db() no
-- manda mail si las únicas fallas son 402; cualquier otra falla se avisa igual.
-- El silencio vence solo: no hace falta deshacer nada.
-- Aplicada en prod (QA no tiene resend_api_key y sus crons están apagados).

create or replace function public.cron_health_alert_db()
returns text language plpgsql security definer set search_path = '' as $$
declare
  api_key text; alert_to text;
  today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  summary jsonb; body_text text; subject text;
  silence_402_until constant timestamptz := timestamptz '2027-01-19 03:00:00+00';
  only_402 boolean;
begin
  summary := public.get_cron_health_summary(24);

  only_402 := jsonb_array_length(coalesce(summary -> 'failed_runs', '[]'::jsonb)) = 0
    and jsonb_array_length(coalesce(summary -> 'stale_jobs', '[]'::jsonb)) = 0
    and not exists (
      select 1 from jsonb_array_elements(coalesce(summary -> 'http_failures', '[]'::jsonb)) e
      where coalesce(e ->> 'status_code', '') <> '402'
    );
  if now() < silence_402_until and only_402 then
    return 'silenciado hasta el 19/01';
  end if;

  body_text := public.cron_health_alert_text(summary);
  if body_text is null then return 'ok'; end if;
  select decrypted_secret into api_key from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
  if api_key is null then return 'sin resend_api_key'; end if;
  select coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'cron_alert_email' limit 1), 'contacto@kineflow.ar') into alert_to;
  insert into public.cron_health_alert_log (alert_date, summary) values (today, summary) on conflict (alert_date) do nothing;
  if not found then return 'ya avisado hoy'; end if;
  subject := case
    when exists (select 1 from jsonb_array_elements(coalesce(summary -> 'http_failures', '[]'::jsonb)) e where e ->> 'status_code' = '402')
      then 'KineFlow: Vercel está bloqueado y la web no responde'
    else 'KineFlow: hay crons con fallas' end;
  perform net.http_post(
    url => 'https://api.resend.com/emails',
    headers => jsonb_build_object('Authorization', 'Bearer ' || api_key, 'Content-Type', 'application/json'),
    body => jsonb_build_object('from', 'KineFlow <notificaciones@mail.kineflow.ar>', 'to', jsonb_build_array(alert_to),
      'subject', subject, 'text', body_text),
    timeout_milliseconds => 15000);
  return 'avisado';
end; $$;

revoke all on function public.cron_health_alert_db() from public, anon, authenticated;
grant execute on function public.cron_health_alert_db() to service_role;
