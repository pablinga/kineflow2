-- Mails de bienvenida a cuentas nuevas (/api/cron/onboarding-emails).
-- onboarding_email_log: un registro por cuenta y mail; la clave evita mandar
-- dos veces el mismo. Solo la usa el servidor (service role): RLS sin policies.

create table if not exists public.onboarding_email_log (
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('onboarding_patients', 'onboarding_booking', 'onboarding_profile')),
  sent_at timestamptz not null default now(),
  primary key (user_id, kind)
);

alter table public.onboarding_email_log enable row level security;
revoke all on table public.onboarding_email_log from anon, authenticated;
grant select, insert, delete on table public.onboarding_email_log to service_role;

-- Todos los días a las 13:10 UTC = 10:10 en Argentina (40 min después de los
-- avisos de la prueba). Mismos secretos de vault que los demás crons.
-- cron.schedule con el mismo nombre actualiza el job.
select
  cron.schedule(
    'kineflow-onboarding-emails',
    '10 13 * * *',
    $$
    select net.http_get(
      url => (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'kineflow_cron_base_url'
        limit 1
      ) || '/api/cron/onboarding-emails',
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
