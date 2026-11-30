-- Comparación de esquema QA ↔ prod (SOLO LECTURA: catálogos, nunca filas de usuarios).
--
-- Uso: correr el mismo SQL en los dos proyectos (QA = ttqngkxfsladketsrnfj,
-- prod = vpibqrsccntykhdeavbk) con el conector de Supabase (execute_sql) o con
--   npx supabase db query --linked --project-ref <ref> -f scripts/schema-drift-queries.sql
-- y comparar las salidas.
--
-- La CTE `items` devuelve una fila por objeto: (cat, grp, key, val).
--   cat  = categoría (table, column, function, fgrant, policy, trigger, constraint,
--          index, tgrant, cgrant, enum, bucket, cron, extension)
--   grp  = agrupador (tabla o nombre de función) para comparar por "baldes"
--   key  = identificador único dentro de la categoría
--   val  = descripción normalizada (lo que se compara; se hashea con md5)
--
-- Paso 1 (barato): hash por balde -> comparar las dos listas y quedarse con los
--   baldes distintos.  Paso 2: correr la consulta de detalle filtrando esos baldes.
-- Los comandos de cron NO se exponen: solo nombre, schedule, active y la URL destino.

with items as (
  -- Tablas / vistas: tipo y RLS
  select 'table'::text cat, c.relname::text grp, c.relname::text key,
         c.relkind::text || '|rls=' || c.relrowsecurity || '|force=' || c.relforcerowsecurity
         || case when c.relkind in ('v','m') then '|' || md5(pg_get_viewdef(c.oid)) else '' end val
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p','v','m')
    and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
  union all
  -- Columnas
  select 'column', c.table_name, c.table_name || '.' || c.column_name,
         c.data_type || '/' || c.udt_name || '|null=' || c.is_nullable || '|def=' || coalesce(c.column_default, '')
         || coalesce('|gen=' || c.generation_expression, '')
  from information_schema.columns c
  where c.table_schema = 'public'
  union all
  -- Funciones: hash del CREATE completo sin espacios ni mayúsculas (QA y prod
  -- difieren mucho en finales de línea / indentación: sin normalizar, 24 de 34
  -- "diferencias" eran solo espacios) + security definer + search_path
  select 'function', p.proname, p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
         md5(regexp_replace(lower(pg_get_functiondef(p.oid)), '\s+', '', 'g')) || '|secdef=' || p.prosecdef || '|cfg=' || coalesce(array_to_string(p.proconfig, ','), '')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind in ('f','p')
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  union all
  -- EXECUTE de funciones para anon / authenticated
  select 'fgrant', p.proname, p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
         'anon=' || has_function_privilege('anon', p.oid, 'execute')
         || '|auth=' || has_function_privilege('authenticated', p.oid, 'execute')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind in ('f','p')
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  union all
  -- Policies RLS (public y storage)
  select 'policy', schemaname || '.' || tablename, schemaname || '.' || tablename || ':' || policyname,
         cmd || '|' || permissive || '|' || array_to_string(roles, ',') || '|q=' || coalesce(qual, '') || '|wc=' || coalesce(with_check, '')
  from pg_policies where schemaname in ('public', 'storage')
  union all
  -- Triggers
  select 'trigger', c.relname, c.relname || ':' || t.tgname, pg_get_triggerdef(t.oid) || '|en=' || t.tgenabled::text
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and not t.tgisinternal
  union all
  -- Constraints (check, unique, pk, fk, exclusion)
  select 'constraint', coalesce(cl.relname, '(dominio)'), coalesce(cl.relname, '') || ':' || co.conname,
         co.contype::text || '|' || pg_get_constraintdef(co.oid)
  from pg_constraint co join pg_namespace n on n.oid = co.connamespace
  left join pg_class cl on cl.oid = co.conrelid
  where n.nspname = 'public'
  union all
  -- Índices
  select 'index', tablename, tablename || ':' || indexname, indexdef
  from pg_indexes where schemaname = 'public'
  union all
  -- Privilegios de tabla para anon / authenticated
  select 'tgrant', c.relname, c.relname || ':' || r.rolname,
         coalesce((select string_agg(a.privilege_type, ',' order by a.privilege_type)
                   from aclexplode(c.relacl) a where a.grantee = r.oid), '-')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  cross join (select oid, rolname from pg_roles where rolname in ('anon', 'authenticated')) r
  where n.nspname = 'public' and c.relkind in ('r','p','v','m')
  union all
  -- Privilegios por columna para anon / authenticated
  select 'cgrant', c.relname, c.relname || '.' || at.attname || ':' || r.rolname,
         string_agg(a.privilege_type, ',' order by a.privilege_type)
  from pg_attribute at join pg_class c on c.oid = at.attrelid join pg_namespace n on n.oid = c.relnamespace
  cross join lateral aclexplode(at.attacl) a
  join pg_roles r on r.oid = a.grantee and r.rolname in ('anon', 'authenticated')
  where n.nspname = 'public' and at.attacl is not null and at.attnum > 0 and not at.attisdropped
  group by c.relname, at.attname, r.rolname
  union all
  -- Enums
  select 'enum', t.typname, t.typname, string_agg(e.enumlabel, ',' order by e.enumsortorder)
  from pg_type t join pg_enum e on e.enumtypid = t.oid join pg_namespace n on n.oid = t.typnamespace
  where n.nspname = 'public' group by t.typname
  union all
  -- Buckets de storage
  select 'bucket', 'storage', b.id,
         'public=' || b.public || '|size=' || coalesce(b.file_size_limit::text, '') || '|mime=' || coalesce(array_to_string(b.allowed_mime_types, ','), '')
  from storage.buckets b
  union all
  -- Jobs de pg_cron: sin el comando (puede tener secretos). Se expone solo la ruta
  -- destino (/api/...; la base URL sale de vault) y un md5 del comando sin espacios.
  select 'cron', 'cron', j.jobname,
         j.schedule || '|active=' || j.active
         || '|path=' || coalesce(substring(j.command from '/api/[A-Za-z0-9/_-]+'), '?')
         || '|cmd=' || left(md5(regexp_replace(j.command, '\s+', '', 'g')), 8)
  from cron.job j
  union all
  -- Extensiones
  select 'extension', 'ext', e.extname, e.extversion from pg_extension e
)
-- Paso 1: hash por balde
select cat, grp, count(*) n, left(md5(string_agg(key || '=' || val, E'\n' order by key)), 8) h
from items group by cat, grp order by cat, grp;

-- Paso 2 (detalle): reemplazar el select final por, por ejemplo,
--   select cat, key, left(md5(val), 8) h, val from items
--   where (cat, grp) in (('function','is_workspace_admin'), ('policy','public.patients'))
--   order by cat, key;
