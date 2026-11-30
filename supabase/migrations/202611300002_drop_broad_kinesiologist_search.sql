-- Cierra la lectura amplia de perfiles (SEC-3): cualquier cuenta CONSULTORIO
-- podía leer todas las columnas (email, teléfono, plan, ids de Mercado Pago)
-- de todos los kinesiólogos.
--
-- APLICAR RECIÉN DESPUÉS de desplegar el código que busca con
-- find_kinesiologist_by_email (202611300001). Antes de eso, la pantalla Equipo
-- dejaría de encontrar kinesiólogos para invitar.
--
-- Después del cambio, el staff de una clínica sigue viendo los perfiles de su
-- equipo por "Workspace staff can read clinic professional profiles".

drop policy if exists "Clinics can search kinesiologists" on public.profiles;
