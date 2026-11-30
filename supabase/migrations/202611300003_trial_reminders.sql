-- Avisos por mail del vencimiento de la prueba gratis (/api/cron/trial-reminders).
-- trial_reminder_log: un registro por cuenta y aviso; la clave evita mandar
-- dos veces el mismo. Solo la usa el servidor (service role): RLS sin policies.

create table if not exists public.trial_reminder_log (
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('trial_14d', 'trial_3d', 'trial_ended')),
  sent_at timestamptz not null default now(),
  primary key (user_id, kind)
);

alter table public.trial_reminder_log enable row level security;
revoke all on table public.trial_reminder_log from anon, authenticated;
grant select, insert, delete on table public.trial_reminder_log to service_role;

-- Todos los días a las 12:30 UTC = 09:30 en Argentina. Mismos secretos de
-- vault que los demás crons. cron.schedule con el mismo nombre actualiza el job.
select
  cron.schedule(
    'kineflow-trial-reminders',
    '30 12 * * *',
    $$
    select net.http_get(
      url => (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'kineflow_cron_base_url'
        limit 1
      ) || '/api/cron/trial-reminders',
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
      timeout_milliseconds => 60000
    );
    $$
  );
