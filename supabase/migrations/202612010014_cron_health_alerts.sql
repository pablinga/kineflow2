-- Alertas de crons (/api/cron/health-check).
--
-- Problema: cron.job_run_details marca "succeeded" apenas net.http_get encola el
-- pedido; la respuesta HTTP real (401, 500, timeout, 308) solo queda en
-- net._http_response, que pg_net borra a las 6 h (pg_net.ttl). Así, un cron que
-- responde 401 todos los días nunca aparece como fallado.
--
-- 1) capture_cron_http_failures(): cada hora copia las respuestas con error de
--    net._http_response a cron_http_failures (se guardan 30 días).
-- 2) get_cron_health_summary(): resume las últimas 24 h (corridas fallidas de
--    pg_cron, respuestas con error de nuestros crons y jobs activos sin corridas).
-- 3) Cron diario kineflow-cron-health-check → /api/cron/health-check, que manda
--    un mail como máximo una vez por día (cron_health_alert_log) si hay fallas.
--
-- Correlación respuesta ↔ job: net._http_response no guarda la URL. Las
-- respuestas de Vercel traen x-matched-path (la ruta, ej. /api/cron/trial-reminders):
-- eso identifica el cron. Sin ese header (timeout, error de red) se anotan como
-- candidatos los jobs que arrancaron en los 5 s previos (`job_guess`); puede haber
-- más de uno porque varios crons corren en el mismo minuto. Las respuestas de
-- otros servidores (llamadas manuales con net.http_get, ej. descargas de datos)
-- se guardan como 'externo' y no disparan alertas.
--
-- Todo es solo service role: RLS sin policies y revoke a anon/authenticated.

create table if not exists public.cron_http_failures (
  response_id bigint not null,
  created timestamptz not null,
  status_code integer,
  timed_out boolean,
  error_msg text,
  -- Ruta de Vercel (x-matched-path), 'vercel', 'sin identificar' o 'externo'.
  source text not null,
  -- true = cuenta para la alerta (todo salvo 'externo').
  is_ours boolean not null,
  -- Jobs que arrancaron justo antes, cuando no hay x-matched-path.
  job_guess text,
  -- Primeros caracteres de la respuesta (solo de nuestras rutas: JSON de error).
  snippet text,
  captured_at timestamptz not null default now(),
  primary key (response_id, created)
);

create index if not exists cron_http_failures_created_idx
  on public.cron_http_failures (created desc);

alter table public.cron_http_failures enable row level security;
revoke all on table public.cron_http_failures from anon, authenticated;
grant select, insert, delete on table public.cron_http_failures to service_role;

create table if not exists public.cron_health_alert_log (
  -- Fecha de Argentina del aviso: uno por día como máximo.
  alert_date date primary key,
  sent_at timestamptz not null default now(),
  summary jsonb
);

alter table public.cron_health_alert_log enable row level security;
revoke all on table public.cron_health_alert_log from anon, authenticated;
grant select, insert, delete on table public.cron_health_alert_log to service_role;

create or replace function public.capture_cron_http_failures()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  inserted integer;
begin
  insert into public.cron_http_failures (
    response_id, created, status_code, timed_out, error_msg, source, is_ours, job_guess, snippet
  )
  select
    r.id,
    r.created,
    r.status_code,
    r.timed_out,
    left(r.error_msg, 300),
    c.source,
    c.source <> 'externo',
    case
      when c.source in ('sin identificar', 'vercel') then (
        select string_agg(distinct j.jobname, ', ' order by j.jobname)
        from cron.job_run_details d
        join cron.job j on j.jobid = d.jobid
        where d.start_time between r.created - interval '5 seconds' and r.created + interval '1 second'
      )
    end,
    case when c.source <> 'externo' then left(r.content, 160) end
  from net._http_response r
  cross join lateral (
    select case
      when r.headers ->> 'x-matched-path' is not null then r.headers ->> 'x-matched-path'
      when r.headers ? 'x-vercel-id' then 'vercel'
      when r.status_code is null or r.timed_out or r.error_msg is not null then 'sin identificar'
      else 'externo'
    end as source
  ) c
  where r.created > now() - interval '7 hours'
    -- 3xx también es falla: pg_net no sigue redirecciones (ej. base URL sin www → 308).
    and (r.status_code is null or r.status_code >= 300 or r.timed_out or r.error_msg is not null)
  on conflict (response_id, created) do nothing;

  get diagnostics inserted = row_count;

  delete from public.cron_http_failures where created < now() - interval '30 days';
  delete from public.cron_health_alert_log where alert_date < current_date - 90;

  return inserted;
end;
$$;

revoke all on function public.capture_cron_http_failures() from public, anon, authenticated;
grant execute on function public.capture_cron_http_failures() to service_role;

create or replace function public.get_cron_health_summary(p_hours integer default 24)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  since timestamptz := now() - make_interval(hours => greatest(1, least(coalesce(p_hours, 24), 168)));
  result jsonb;
begin
  -- Lo más nuevo de net._http_response antes de resumir.
  perform public.capture_cron_http_failures();

  select jsonb_build_object(
    'since', since,
    'generated_at', now(),
    'failed_runs', coalesce((
      select jsonb_agg(x order by x ->> 'jobname')
      from (
        select jsonb_build_object(
          'jobname', coalesce(j.jobname, 'job ' || d.jobid),
          'count', count(*),
          'last_at', max(d.start_time),
          'last_message', left((array_agg(d.return_message order by d.start_time desc))[1], 200)
        ) as x
        from cron.job_run_details d
        left join cron.job j on j.jobid = d.jobid
        where d.start_time >= since and d.status = 'failed'
        group by coalesce(j.jobname, 'job ' || d.jobid)
      ) s
    ), '[]'::jsonb),
    'http_failures', coalesce((
      select jsonb_agg(x order by x ->> 'source', (x ->> 'status_code'))
      from (
        select jsonb_build_object(
          'source', f.source,
          'status_code', f.status_code,
          'timed_out', coalesce(f.timed_out, false),
          'count', count(*),
          'last_at', max(f.created),
          'job_guess', max(f.job_guess),
          'last_snippet', (array_agg(f.snippet order by f.created desc))[1]
        ) as x
        from public.cron_http_failures f
        where f.created >= since and f.is_ours
        group by f.source, f.status_code, coalesce(f.timed_out, false)
      ) s
    ), '[]'::jsonb),
    'external_failures', (
      select count(*) from public.cron_http_failures f
      where f.created >= since and not f.is_ours
    ),
    -- Todos los crons corren al menos una vez por día: un job activo sin
    -- corridas en 25 h está trabado o mal programado.
    'stale_jobs', coalesce((
      select jsonb_agg(jsonb_build_object('jobname', j.jobname, 'last_run', lr.last_run) order by j.jobname)
      from cron.job j
      left join lateral (
        select max(d.start_time) as last_run from cron.job_run_details d where d.jobid = j.jobid
      ) lr on true
      where j.active
        and j.jobname <> 'kineflow-cron-health-check'
        -- Sin ninguna corrida = job recién creado: todavía no le tocó.
        and lr.last_run is not null
        and lr.last_run < now() - interval '25 hours'
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

revoke all on function public.get_cron_health_summary(integer) from public, anon, authenticated;
grant execute on function public.get_cron_health_summary(integer) to service_role;

-- Captura cada hora (SQL puro, sin HTTP): con el ttl de 6 h de pg_net no se pierde nada.
select cron.schedule(
  'kineflow-cron-http-capture',
  '50 * * * *',
  $$ select public.capture_cron_http_failures(); $$
);

-- Chequeo diario a las 11:20 UTC = 08:20 en Argentina (después del push de las
-- 07:00 y del refresco de tokens de MP). Mismos secretos de vault que los demás crons.
select cron.schedule(
  'kineflow-cron-health-check',
  '20 11 * * *',
  $$
  select net.http_get(
    url => (
      select decrypted_secret
      from vault.decrypted_secrets
      where name = 'kineflow_cron_base_url'
      limit 1
    ) || '/api/cron/health-check',
    headers => jsonb_build_object(
      'x-vercel-protection-bypass',
      (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'vercel_automation_bypass_secret'
        limit 1
      ),
      'Authorization',
      'Bearer ' || (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'kineflow_cron_secret'
        limit 1
      )
    ),
    timeout_milliseconds => 30000
  );
  $$
);
