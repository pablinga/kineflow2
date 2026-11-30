-- Consultas de adquisición (atribución first-touch por UTM).
-- Correrlas en el SQL editor de Supabase (QA o prod). Solo lectura, salvo el
-- bloque 0 (carga de envíos de una campaña).
--
-- Tablas:
--   user_attribution   → registros completados (signup_completed), 1 por usuario
--   acquisition_events → landing_view / signup_started / demo_view / profile_*
--                        por visitante anónimo
--   outreach_contacts  → a quién se le envió cada campaña (emails enviados)
--
-- Medición limpia (desde 2026-12-01):
--   * La API de eventos solo guarda en el deploy de producción y pedidos a
--     www.kineflow.ar / kineflow.ar (QA, previews y localhost no guardan).
--   * Las consultas 1–5 excluyen:
--       - cuentas internas: profiles.is_internal (202612010016), emails de
--         dominios de prueba (mismas reglas que isDeliverableEmail de
--         src/lib/trial-reminders.ts), emails @kineflow.ar y los emails que
--         se agreguen a mano en `extra_internal_emails` (cada consulta);
--       - los eventos de los navegadores de esas cuentas (visitor_id de su
--         user_attribution);
--       - las campañas de prueba (utm_campaign con "test" o "prueba").
--   * utm_source 'ig' (links viejos) se cuenta como 'instagram'.
--   is_internal se lee con to_jsonb(p) para que las consultas funcionen aunque
--   la migración todavía no esté aplicada.

-- 0. Cargar los envíos de una campaña (un slug por clínica/contacto; nunca
--    emails ni nombres de personas).
-- insert into public.outreach_contacts (campaign, utm_content, sent_at)
-- values
--   ('clinicas_octubre_2026', 'clinica_abc', '2026-10-06 10:00-03'),
--   ('clinicas_octubre_2026', 'centro_xyz', '2026-10-06 10:00-03')
-- on conflict (campaign, utm_content) do nothing;

-- Bloque común (se repite en cada consulta para poder correrlas sueltas):
--   internal_users  → ids de cuentas internas o de prueba
--   clean_attr      → user_attribution sin cuentas internas ni campañas de prueba
--   clean_events    → acquisition_events sin navegadores internos ni campañas de prueba

-- 1. Registros por utm_source.
with params as (
  select array[]::text[] as extra_internal_emails -- ej. array['mi.cuenta@gmail.com']
), internal_users as (
  select p.id
  from public.profiles p, params
  where coalesce((to_jsonb(p) ->> 'is_internal')::boolean, false)
     or lower(p.email) = any (params.extra_internal_emails)
     or lower(p.email) like '%@kineflow.ar'
     or split_part(lower(p.email), '@', 2) not like '%.%'
     or split_part(lower(p.email), '@', 2) in ('example.com', 'example.org', 'example.net')
     or split_part(lower(p.email), '@', 2) ~ '\.(test|invalid|example|localhost)$'
), clean_attr as (
  select ua.*, case when ua.utm_source = 'ig' then 'instagram' else ua.utm_source end as source
  from public.user_attribution ua
  where ua.user_id not in (select id from internal_users)
    and coalesce(ua.utm_campaign, '') !~ '(test|prueba)'
)
select source as utm_source, count(*) as registros
from clean_attr
group by source
order by registros desc;

-- 2. Registros por campaña.
with params as (
  select array[]::text[] as extra_internal_emails
), internal_users as (
  select p.id
  from public.profiles p, params
  where coalesce((to_jsonb(p) ->> 'is_internal')::boolean, false)
     or lower(p.email) = any (params.extra_internal_emails)
     or lower(p.email) like '%@kineflow.ar'
     or split_part(lower(p.email), '@', 2) not like '%.%'
     or split_part(lower(p.email), '@', 2) in ('example.com', 'example.org', 'example.net')
     or split_part(lower(p.email), '@', 2) ~ '\.(test|invalid|example|localhost)$'
), clean_attr as (
  select ua.*, case when ua.utm_source = 'ig' then 'instagram' else ua.utm_source end as source
  from public.user_attribution ua
  where ua.user_id not in (select id from internal_users)
    and coalesce(ua.utm_campaign, '') !~ '(test|prueba)'
)
select source as utm_source, utm_medium, utm_campaign, count(*) as registros
from clean_attr
group by source, utm_medium, utm_campaign
order by registros desc;

-- 3. Registros por utm_content (prospecto), con la cuenta creada.
with params as (
  select array[]::text[] as extra_internal_emails
), internal_users as (
  select p.id
  from public.profiles p, params
  where coalesce((to_jsonb(p) ->> 'is_internal')::boolean, false)
     or lower(p.email) = any (params.extra_internal_emails)
     or lower(p.email) like '%@kineflow.ar'
     or split_part(lower(p.email), '@', 2) not like '%.%'
     or split_part(lower(p.email), '@', 2) in ('example.com', 'example.org', 'example.net')
     or split_part(lower(p.email), '@', 2) ~ '\.(test|invalid|example|localhost)$'
)
select ua.utm_campaign, ua.utm_content, p.account_type,
       coalesce(nullif(p.organization_name, ''), p.full_name) as cuenta,
       p.email, ua.first_visited_at, ua.registered_at
from public.user_attribution ua
join public.profiles p on p.id = ua.user_id
where ua.user_id not in (select id from internal_users)
  and coalesce(ua.utm_campaign, '') !~ '(test|prueba)'
order by ua.registered_at desc;

-- 4. Conversión por campaña: enviados → visitas → demo → signup iniciado → registro.
with params as (
  select array[]::text[] as extra_internal_emails
), internal_users as (
  select p.id
  from public.profiles p, params
  where coalesce((to_jsonb(p) ->> 'is_internal')::boolean, false)
     or lower(p.email) = any (params.extra_internal_emails)
     or lower(p.email) like '%@kineflow.ar'
     or split_part(lower(p.email), '@', 2) not like '%.%'
     or split_part(lower(p.email), '@', 2) in ('example.com', 'example.org', 'example.net')
     or split_part(lower(p.email), '@', 2) ~ '\.(test|invalid|example|localhost)$'
), internal_visitors as (
  select visitor_id from public.user_attribution
  where visitor_id is not null and user_id in (select id from internal_users)
), clean_events as (
  select e.* from public.acquisition_events e
  where e.visitor_id not in (select visitor_id from internal_visitors)
    and coalesce(e.utm_campaign, '') !~ '(test|prueba)'
), clean_attr as (
  select ua.* from public.user_attribution ua
  where ua.user_id not in (select id from internal_users)
    and coalesce(ua.utm_campaign, '') !~ '(test|prueba)'
), sent as (
  select campaign, count(*) as emails_enviados
  from public.outreach_contacts group by campaign
), visits as (
  select utm_campaign as campaign,
         count(distinct visitor_id) filter (where event_type = 'landing_view') as visitas,
         count(distinct visitor_id) filter (where event_type = 'demo_view') as vieron_demo,
         count(distinct visitor_id) filter (where event_type = 'signup_started') as signup_iniciado
  from clean_events group by utm_campaign
), registros as (
  select utm_campaign as campaign, count(*) as signup_completado
  from clean_attr group by utm_campaign
)
select c.campaign,
       coalesce(s.emails_enviados, 0) as emails_enviados,
       coalesce(v.visitas, 0) as visitas,
       coalesce(v.vieron_demo, 0) as vieron_demo,
       coalesce(v.signup_iniciado, 0) as signup_iniciado,
       coalesce(r.signup_completado, 0) as signup_completado,
       round(100.0 * coalesce(v.visitas, 0) / nullif(s.emails_enviados, 0), 1) as conv_email_visita_pct,
       round(100.0 * coalesce(r.signup_completado, 0) / nullif(v.visitas, 0), 1) as conv_visita_registro_pct,
       round(100.0 * coalesce(r.signup_completado, 0) / nullif(s.emails_enviados, 0), 1) as conv_email_registro_pct
from (
  select campaign from sent
  union select campaign from visits
  union select campaign from registros
) c
left join sent s using (campaign)
left join visits v using (campaign)
left join registros r using (campaign)
where c.campaign is not null
order by c.campaign;

-- 5. Embudo por prospecto (utm_content) de una campaña.
with params as (
  select 'clinicas_octubre_2026'::text as campaign,
         array[]::text[] as extra_internal_emails
), internal_users as (
  select p.id
  from public.profiles p, params
  where coalesce((to_jsonb(p) ->> 'is_internal')::boolean, false)
     or lower(p.email) = any (params.extra_internal_emails)
     or lower(p.email) like '%@kineflow.ar'
     or split_part(lower(p.email), '@', 2) not like '%.%'
     or split_part(lower(p.email), '@', 2) in ('example.com', 'example.org', 'example.net')
     or split_part(lower(p.email), '@', 2) ~ '\.(test|invalid|example|localhost)$'
), internal_visitors as (
  select visitor_id from public.user_attribution
  where visitor_id is not null and user_id in (select id from internal_users)
), clean_events as (
  select e.* from public.acquisition_events e
  where e.visitor_id not in (select visitor_id from internal_visitors)
), clean_attr as (
  select ua.* from public.user_attribution ua
  where ua.user_id not in (select id from internal_users)
),
prospects as (
  select utm_content from public.outreach_contacts, params where outreach_contacts.campaign = params.campaign
  union
  select utm_content from clean_events, params where utm_campaign = params.campaign
  union
  select utm_content from clean_attr, params where utm_campaign = params.campaign
)
select pr.utm_content as prospecto,
       (select oc.sent_at from public.outreach_contacts oc, params
         where oc.campaign = params.campaign and oc.utm_content = pr.utm_content) as enviado,
       (select min(e.created_at) from clean_events e, params
         where e.utm_campaign = params.campaign and e.utm_content = pr.utm_content
           and e.event_type = 'landing_view') as visito,
       (select min(e.created_at) from clean_events e, params
         where e.utm_campaign = params.campaign and e.utm_content = pr.utm_content
           and e.event_type = 'demo_view') as vio_demo,
       (select min(e.created_at) from clean_events e, params
         where e.utm_campaign = params.campaign and e.utm_content = pr.utm_content
           and e.event_type = 'signup_started') as inicio_registro,
       (select min(ua.registered_at) from clean_attr ua, params
         where ua.utm_campaign = params.campaign and ua.utm_content = pr.utm_content) as se_registro
from prospects pr
where pr.utm_content is not null
order by se_registro nulls last, inicio_registro nulls last, visito nulls last, prospecto;

-- 6. Control: cuánto se excluye (para ver que los filtros no se coman datos reales).
with params as (
  select array[]::text[] as extra_internal_emails
), internal_users as (
  select p.id
  from public.profiles p, params
  where coalesce((to_jsonb(p) ->> 'is_internal')::boolean, false)
     or lower(p.email) = any (params.extra_internal_emails)
     or lower(p.email) like '%@kineflow.ar'
     or split_part(lower(p.email), '@', 2) not like '%.%'
     or split_part(lower(p.email), '@', 2) in ('example.com', 'example.org', 'example.net')
     or split_part(lower(p.email), '@', 2) ~ '\.(test|invalid|example|localhost)$'
), internal_visitors as (
  select visitor_id from public.user_attribution
  where visitor_id is not null and user_id in (select id from internal_users)
)
select
  (select count(*) from internal_users) as cuentas_internas,
  (select count(*) from public.user_attribution where user_id in (select id from internal_users)) as registros_internos,
  (select count(*) from public.user_attribution where coalesce(utm_campaign, '') ~ '(test|prueba)') as registros_campana_prueba,
  (select count(*) from public.acquisition_events where visitor_id in (select visitor_id from internal_visitors)) as eventos_internos,
  (select count(*) from public.acquisition_events where coalesce(utm_campaign, '') ~ '(test|prueba)') as eventos_campana_prueba;
