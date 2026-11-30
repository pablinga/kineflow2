# Diferencias de esquema QA ↔ producción (relevado 2026-11-30)

Relevamiento **solo lectura** (consultas a catálogos con el conector de Supabase; no se leyeron filas de usuarios ni se cambió nada).
QA = `ttqngkxfsladketsrnfj`, prod = `vpibqrsccntykhdeavbk`. Se cubrieron el schema `public` (tablas, RLS, columnas, funciones,
grants, policies, triggers, constraints, índices, enums), las policies de `storage`, los buckets, los jobs de `pg_cron` y las extensiones.
Las consultas quedaron en `scripts/schema-drift-queries.sql` para repetirlo.

## Lo que está igual en los dos ambientes

- Las mismas **42 tablas**, con RLS activada igual en todas (`relrowsecurity` / `force` idénticos).
- Columnas idénticas en 41 de 42 tablas (solo cambia `profiles`).
- **Grants**: privilegios de tabla para `anon` / `authenticated` idénticos en las 42 tablas; grants por columna (`mp_connections`,
  `workspace_public_profiles`) idénticos; `EXECUTE` de `anon` / `authenticated` idéntico en todas las funciones que existen en los dos lados.
- **Storage**: los mismos 5 buckets (`estudios-complementarios`, `firmas-turnos`, `ordenes-medicas`, `social`, `tratamiento-archivos`,
  todos privados) con los mismos límites y tipos MIME; las policies de `storage.objects` son idénticas.
- **Cron**: los mismos 7 jobs, mismo schedule, todos activos, misma ruta destino (la base URL y el secreto salen de vault en los dos):
  `kineflow-content-digest` (45 11 * * *) → `/api/cron/content-digest`, `kineflow-content-publish` (*/15) → `/api/cron/content-publish`,
  `kineflow-deposit-expirations` (*/5) → `/api/cron/deposit-expirations`, `kineflow-mp-token-refresh` (17 9 * * *) → `/api/cron/mp-token-refresh`,
  `kineflow-push-daily-agenda` (0 10 * * *) → `/api/cron/push-daily-agenda`, `kineflow-trial-reminders` (30 12 * * *) → `/api/cron/trial-reminders`,
  `kineflow-whatsapp-reminders` (0 * * * *) → `/api/cron/appointment-reminders`. Tres comandos difieren solo en espacios.
- Extensiones iguales (pg_cron 1.6.4, pg_net 0.20.4, pgcrypto, supabase_vault, uuid-ossp, pg_stat_statements).
- Todo lo de `202611300001`–`0004` (guardas de autoedición, `find_kinesiologist_by_email`, trial reminders, plan de clínica) está
  igual en los dos lados.
- **24 funciones** que a primera vista diferían (`is_workspace_admin`, `is_workspace_member`, `set_record_workspace_id`,
  `ensure_clinic_workspace`, `has_active_paid_plan`, etc.) son **idénticas salvo espacios / finales de línea** (se compararon con el
  `CREATE` completo normalizado). No requieren acción.

## Tabla resumen

| # | Objeto | QA | Prod | Repo coincide con | Riesgo |
|---|---|---|---|---|---|
| **Riesgo alto** |||||
| A1 | Archivos de tratamiento: policy `tratamiento_archivos` "Treatment files read access" + funciones `can_insert_treatment_file`, `can_insert_treatment_storage_object`, `can_select_treatment_storage_object`, `can_update_treatment_file`, `can_delete_treatment_file` | usan `can_access_workspace_treatment` / `is_workspace_admin` | usan `can_access_treatment_file_treatment` / `can_admin_treatment_file_treatment` (esta última no existe en QA) | **prod** (`202608040001`) | Alto: permisos sobre archivos clínicos |
| **Riesgo medio** |||||
| M1 | `enforce_patient_plan_limit()` + su trigger en `patients` | límite de pacientes por workspace, trigger solo `BEFORE INSERT`, **no** chequea solo lectura | solo `raise_if_account_read_only(owner_id)`, `BEFORE INSERT OR UPDATE` | **prod** (`202608190003`) | Medio (drift conocido) |
| M2 | `get_workspace_patient_limit_block_message()` | cuenta todos los pacientes, `>`, texto "por espacio de trabajo" | solo pacientes particulares (`clinic_id is null`), `>=` | **prod** (`202607020001`) | Medio |
| M3 | `ensure_profile_personal_workspace()` / `ensure_kinesiologist_personal_workspace(uuid)` | lógica inline, sin lock ni backfill; la segunda no existe | delega en `ensure_kinesiologist_personal_workspace` | **prod** (`202607220001`) | Medio (drift conocido; `/api/workspaces/ensure-personal` falla en QA) |
| M4 | `get_clinic_professional_invitation(uuid)` | **no existe** | existe (SECURITY DEFINER, `anon` + `authenticated`) | **prod** (`202607020002`) | Medio: `/invitacion` y `/registro` la llaman → invitaciones rotas en QA |
| M5 | Policy `clinic_professionals` "Professionals can read their invitations" | solo `professional_id = auth.uid()` y KINESIOLOGO | además `professional_id is null and professional_email = current_user_email()` | **prod** (`202606300003`) | Medio: en QA no se ven invitaciones por email |
| M6 | Triggers `profiles.set_default_plan_values` y `profiles.prevent_profile_billing_self_update` (y sus funciones) | existen | no existen | **prod** (los borra `202606050001`) | Medio: en QA un cambio de `plan` reescribe `limite_pacientes` / `cantidad_kinesiologos` |
| M7 | Policies solo en prod: `workspaces` "select_own_or_member_workspaces", `workspace_members` "select_own_memberships" | no existen | existen | **ninguno** (no están en el repo) | Medio: RLS creada a mano, sin rastro |
| **Riesgo bajo** |||||
| B1 | `profiles_plan_check` | `FREE, INDEPENDIENTE, CLINICA` | + `CONSULTORIO_2/5/10` | prod (`202605270004`) / QA bootstrap (`202605310001`) también los tiene | Bajo |
| B2 | 9 columnas viejas de `profiles` (`cancel_request_code`, `cancelled_at`, `mercado_pago_preapproval_id`, `mercado_pago_status`, `plan_status`, `subscription_canceled_at`, `subscription_current_period_end`, `subscription_provider`, `subscription_started_at`) | no existen | existen (text / timestamptz, nullable) | prod (`202605300001`) | Bajo: el código no las usa |
| B3 | FKs `workspace_id` de `appointments`, `evolutions`, `patients`, `treatments` | `ON DELETE RESTRICT` | sin acción (`NO ACTION`) | QA (`202606300001`) | Bajo (en la práctica equivalentes) |
| B4 | FK `subscriptions.workspace_id` | `ON DELETE SET NULL` | sin acción | QA (`202606300001`) | Bajo: en prod borrar un workspace con suscripción falla |
| B5 | FK `patients_assigned_professional_id_fkey` → `auth.users` `ON DELETE SET NULL` | existe | no existe | QA (`202607020001`) | Bajo: en prod puede quedar un id de usuario borrado |
| B6 | Índices duplicados `idx_{appointments,evolutions,patients,subscriptions,treatments}_workspace_id`, `idx_patients_assigned_professional_id` | no existen | existen | ninguno | Bajo: duplican `*_workspace_id_idx` / `patients_assigned_professional_id_idx` |
| B7 | Trigger `treatments.set_treatments_updated_at` | no existe | existe | prod (`202606050004`) | Bajo: en QA `treatments.updated_at` no se actualiza |
| B8 | Policies extra en `subscriptions`: "Service role full access" (`auth.role() = 'service_role'`) y "Users can view own subscription" (`account_id = auth.uid()`, rol `public`) | existen | no existen | ninguno | Bajo: subconjunto de "Users can read own subscriptions" |
| B9 | `can_access_patient(uuid)` | sin la rama `can_access_workspace_patient` | con ella | prod (`202606300001`) | Bajo: no la usa ninguna policy ni el código |
| B10 | `search_ar_localities(text, int)` | orden simple (empieza con → largo) | orden con coincidencia exacta / alias y aglomerados | prod (`202610210002`) | Bajo: solo cambia el orden de sugerencias |
| B11 | `debug_can_create_independent()` | existe (`anon` puede ejecutarla) | no existe | ninguno | Bajo: función de depuración olvidada |
| B12 | `get_account_patient_limit(uuid)` | no existe | existe (solo `authenticated`) | prod (`202606050003`) | Bajo: no la usa el código |

## Detalle

### A1 — Archivos de tratamiento (alto)

Prod y el repo (`202608040001_create_treatment_files_storage_rls.sql`; `can_access_treatment_file_treatment` se actualizó en
`202609250001` para incluir RECEPCION) usan funciones propias de archivos. QA tiene otra versión que **no está en ningún archivo del repo**:

| Función / policy | QA | Prod / repo |
|---|---|---|
| "Treatment files read access" | `can_access_workspace_treatment(tratamiento_id)` | `can_access_treatment_file_treatment(tratamiento_id)` |
| `can_select_treatment_storage_object` | idem QA | idem prod |
| `can_insert_treatment_file`, `can_insert_treatment_storage_object` | exige `can_access_workspace_treatment` | exige `can_access_treatment_file_treatment` |
| `can_update_treatment_file`, `can_delete_treatment_file` | admin = `is_workspace_admin` | admin = `can_admin_treatment_file_treatment` (solo en prod) |

`is_workspace_admin` y `can_admin_treatment_file_treatment` son equivalentes (miembro ADMIN aceptado), así que editar/borrar se
comporta igual. **Leer y subir no**: `can_access_workspace_treatment` = admin o `can_access_workspace_patient` (staff,
paciente asignado, turnos de clínica activos con el paciente, etc.), mientras que `can_access_treatment_file_treatment` exige,
para un profesional de clínica, que esté asignado **y** que la clínica le haya habilitado `can_view_assigned_patients`.
Consecuencia: una prueba de permisos de archivos en QA no predice lo que pasa en prod.

Acción: decidir cuál es la regla buena. Si es la de prod (la del repo), volver a aplicar en QA la parte de funciones y policy de
`202608040001` (con `can_access_treatment_file_treatment` vigente de `202609250001`, que ya es igual en los dos). Si es la de QA,
escribir una migración nueva que la lleve a prod y al repo. Recomendación: la de prod, porque está versionada y respeta el
permiso `can_view_assigned_patients` que la clínica controla desde Equipo.

### M1 / M2 — Límite de pacientes y solo lectura

`enforce_patient_plan_limit` en QA es la versión de `202606300002` (límite por workspace con el mensaje "Tu plan Free permite hasta %
pacientes activos por espacio de trabajo"); prod tiene la de `202608190003` (solo `raise_if_account_read_only`, sobre insert y
update). En QA, por lo tanto, una cuenta en solo lectura **puede** cargar y editar pacientes, y una cuenta Free choca con un
límite que en prod no existe. `get_workspace_patient_limit_block_message` sigue el mismo patrón (QA = `202606300002`,
prod = `202607020001`). Ya estaba anotado en CLAUDE.md; se confirma.

Acción: en QA, reaplicar la definición de `enforce_patient_plan_limit` + trigger de `202608190003` y la de
`get_workspace_patient_limit_block_message` de `202607020001` (solo esos bloques, no los archivos completos).

### M3 — Workspace personal

Confirmado el drift de CLAUDE.md: en QA falta `ensure_kinesiologist_personal_workspace(uuid)` y el trigger tiene la lógica inline
(sin `pg_advisory_xact_lock`, sin mover turnos/evoluciones/tratamientos huérfanos al workspace). Acción: aplicar en QA las dos
funciones de `202607220001` (solo las funciones; el backfill de datos no hace falta) y después el `revoke` de `202611300001`
(sección 6), que en QA se salteó porque la función no existía.

### M4 — `get_clinic_professional_invitation`

No existe en QA. `src/app/invitacion/page.tsx` y `src/app/registro/page.tsx` la llaman por RPC: en QA el flujo de invitación por
link no puede mostrar la invitación. Acción: aplicar en QA la función y su `grant` de `202607020002`. Nota de seguridad (prod): es
SECURITY DEFINER ejecutable por `anon` y devuelve el email invitado y el nombre de la clínica a quien tenga el id de la invitación
(uuid). Es el diseño del flujo por link; está bien mientras el id solo viaje en el mail.

### M5 — Lectura de invitaciones por email

Prod (= `202606300003`) deja leer una invitación pendiente sin `professional_id` si el email coincide; QA no. Acción: recrear la
policy en QA con la definición de `202606300003` (con un bloque `do $$ … $$` si el conector cancela el `drop policy`).

### M6 — Triggers viejos de plan en `profiles` (solo QA)

`set_default_plan_values` (BEFORE INSERT OR UPDATE OF plan, cantidad_kinesiologos) fija `limite_pacientes` = 5 / -1 y
`cantidad_kinesiologos`; `prevent_profile_billing_self_update` bloquea cambios de plan desde el cliente (hoy lo cubre
`guard_profile_self_update`, que está en los dos). `202606050001` los borra; en prod no existen. Acción: en QA,
`drop trigger` + `drop function` de los dos (pide confirmación en el conector; hacerlo con el OK del usuario o por CLI).

### M7 — Policies de SELECT en prod sin migración

- `workspaces` "select_own_or_member_workspaces": `owner_id = auth.uid() or id in (miembros accepted)`.
- `workspace_members` "select_own_memberships": `user_id = auth.uid()` (incluye invitaciones pending/rejected propias).

No están en ningún archivo del repo ni en QA. Por ser permisivas se suman a las policies versionadas ("Members can read their
workspaces", "Members can read workspace members"), así que prod puede dejar ver filas que QA no (ej. el dueño de un workspace
sin fila en `workspace_members`, o las invitaciones propias rechazadas). Acción: decidir. Si se quieren, escribir una migración que
las cree (idempotente) y aplicarla en QA; si no, borrarlas en prod después de verificar que la app no depende de ellas (probar
Agenda, selector de espacios y aceptación de invitaciones).

### Bajo

- **B1** `profiles_plan_check`: QA no acepta `CONSULTORIO_*`. No hay filas así en el código actual (los planes viven en
  `subscriptions`), pero conviene alinear QA a la definición de prod.
- **B2** Columnas viejas de cancelación en `profiles` (solo prod): restos de `202605300001`. Se pueden borrar en prod más adelante
  (no las lee ni escribe `src/`), o crearlas en QA si se prefiere no tocar prod. Recomendación: dejarlas y anotarlas.
- **B3 / B4 / B5** FKs: prod se creó antes de que existiera la cláusula `on delete` (el `add column if not exists` no la volvió a
  definir). B4 sí cambia el comportamiento: borrar un workspace con suscripción falla en prod. B5: en prod
  `patients.assigned_professional_id` no tiene FK.
- **B6** Índices `idx_*` en prod duplican los `*_idx` que existen en los dos: se pueden borrar en prod (ahorra escritura).
- **B7** `set_treatments_updated_at` falta en QA: crear el trigger de `202606050004`.
- **B8 / B11** Restos en QA: policies redundantes de `subscriptions` y `debug_can_create_independent()`; borrar.
- **B9 / B10 / B12** Funciones que en QA quedaron en una versión anterior a la del repo (o no existen); reaplicar la del repo.

## Plan sugerido para alinear

Todo en una migración nueva (p. ej. `202612010001_align_qa_with_prod.sql`, revisar que el timestamp esté libre), idempotente,
pensada para correr **solo en QA** primero; los pasos que tocan prod van aparte y con OK explícito.

1. **QA — funciones y policies que deben quedar como prod/repo** (create or replace, sin borrar datos):
   `can_admin_treatment_file_treatment` + las 5 funciones de archivos + policy "Treatment files read access" (A1, si se elige la regla
   de prod); `enforce_patient_plan_limit` + trigger `BEFORE INSERT OR UPDATE` (M1); `get_workspace_patient_limit_block_message` (M2);
   `ensure_kinesiologist_personal_workspace` + `ensure_profile_personal_workspace` y luego el `revoke` de la sección 6 de
   `202611300001` (M3); `get_clinic_professional_invitation` + grant (M4); policy "Professionals can read their invitations" (M5);
   `can_access_patient`, `search_ar_localities` (B9, B10); `get_account_patient_limit` + grant de `202611300001` (B12);
   trigger `set_treatments_updated_at` (B7); `profiles_plan_check` con `CONSULTORIO_*` (B1); FK de `subscriptions.workspace_id`
   sin cambios en QA (ya es la del repo).
2. **QA — borrar restos** (pide confirmación en el conector): triggers y funciones `set_default_plan_values`,
   `prevent_profile_billing_self_update` (M6), `debug_can_create_independent` (B11), policies "Service role full access" y
   "Users can view own subscription" de `subscriptions` (B8).
3. **QA — verificar**: volver a correr `scripts/schema-drift-queries.sql` en los dos ambientes; correr `npm run test:rls` y
   `npm run test:flows` contra QA; probar alta de paciente con cuenta en solo lectura (debe rechazar), invitación por link
   (`/invitacion`) y archivos de tratamiento con un profesional de clínica.
4. **Decisión del usuario sobre M7** (policies sueltas de prod): versionarlas (migración + aplicarla en QA) o borrarlas en prod.
5. **Prod — con OK explícito, después de 1–3**: FK `subscriptions.workspace_id` → `on delete set null` (B4) y FK
   `patients_assigned_professional_id_fkey` (B5, verificar antes que no haya ids huérfanos); opcional: borrar los índices
   duplicados `idx_*_workspace_id` (B6) y las columnas viejas de `profiles` (B2). Las FKs `RESTRICT` vs. `NO ACTION` (B3) pueden quedar.
6. **Repo**: anotar en CLAUDE.md qué drift se resolvió y actualizar la nota "Drift QA ↔ prod conocido".

## Cómo se hizo / cómo repetirlo

`scripts/schema-drift-queries.sql` arma una lista `(categoría, grupo, clave, valor)` por ambiente y devuelve un hash por grupo
(tabla o función). Se corre en los dos proyectos, se comparan los hashes y se pide el detalle solo de los grupos distintos (el
mismo archivo trae la consulta de detalle comentada). Las funciones se comparan con el `CREATE` normalizado (sin espacios ni
mayúsculas) porque QA y prod difieren mucho en formato. De cron solo se compara schedule, estado, ruta destino y un md5 del
comando: los comandos leen secretos de vault y no se exponen.
