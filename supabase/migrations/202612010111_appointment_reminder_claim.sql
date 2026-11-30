-- AR-8: recordatorios de 24 h sin duplicar.
--
-- El cron /api/cron/appointment-reminders revisaba "ya hay un reminder sent"
-- y después enviaba: dos corridas superpuestas (o un reintento mientras la
-- primera seguía enviando) podían mandar el mismo recordatorio dos veces.
--
-- Ahora el cron primero "reclama" el turno insertando una fila
-- notification_type = 'reminder', status = 'pending' (valor ya permitido por
-- appointment_notifications_status_check) y solo envía si el insert entró.
-- Al terminar la pasa a 'sent' o 'failed'. Este índice único parcial hace que
-- haya como mucho una fila reminder pending/sent por turno: el segundo claim
-- falla con 23505 y ese proceso no envía. Una fila 'failed' no cuenta, así
-- que un recordatorio fallido se puede reintentar.
--
-- Si ya hay duplicados (más de un reminder pending/sent para el mismo turno)
-- el índice no se puede crear: el bloque avisa con un NOTICE y no lo crea.
-- Sin índice el cron sigue funcionando como antes (sin la garantía).
-- Consulta de conteo:
--   select appointment_id, count(*)
--   from public.appointment_notifications
--   where notification_type = 'reminder' and status in ('pending', 'sent')
--   group by appointment_id having count(*) > 1;

do $$
declare
  v_duplicates integer;
begin
  select count(*) into v_duplicates
  from (
    select appointment_id
    from public.appointment_notifications
    where notification_type = 'reminder' and status in ('pending', 'sent')
    group by appointment_id
    having count(*) > 1
  ) duplicated;

  if v_duplicates > 0 then
    raise notice 'appointment_notifications: % turnos con recordatorios duplicados; no se crea el índice único', v_duplicates;
    return;
  end if;

  create unique index if not exists appointment_notifications_reminder_claim_idx
    on public.appointment_notifications (appointment_id)
    where notification_type = 'reminder' and status in ('pending', 'sent');
end;
$$;
