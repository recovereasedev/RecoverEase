-- Rollback for migration 78 (appointment requests).
--
-- Refused while any appointment is a pending or declined request: dropping the
-- columns would turn an unanswered request into an agreed appointment (and a
-- declined one into a plain cancellation). Answer or cancel them first.

do $$
declare
  v_open integer;
begin
  select count(*) into v_open from public.appointment where appointment_request_status <> 'confirmed';
  if v_open > 0 then
    raise exception 'Rollback of migration 78 refused: % appointment request(s) are pending or declined', v_open;
  end if;
end;
$$;

CREATE OR REPLACE FUNCTION public.dispatch_appointment_reminders(lead_hours integer DEFAULT 24)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  dispatched integer;
begin
  -- Each message's date and time are in the clinic of the appointment's
  -- doctor - the patient's clinic too, since a patient only ever moves to a
  -- doctor in the same one.
  with due as (
    select a.appointment_id,
           a.appointment_date,
           c.clinic_timezone as zone,
           d.user_id as doctor_user_id,
           d.doc_appointment_reminder_is_enabled as doctor_wants_reminder,
           p.user_id as patient_user_id,
           p.pat_first_name,
           p.pat_last_name
      from public.appointment a
      join public.patient p on p.pat_id = a.pat_id
      join public.doctor  d on d.doc_id = a.doc_id
      join public.clinic  c on c.clinic_id = d.clinic_id
     where a.appointment_status in ('scheduled', 'confirmed')
       and a.appointment_reminder_sent_at is null
       and a.appointment_date > now()
       and a.appointment_date <= now() + make_interval(hours => lead_hours)
  ),
  stamped as (
    update public.appointment a
       set appointment_reminder_sent_at = now()
      from due
     where a.appointment_id = due.appointment_id
       and a.appointment_reminder_sent_at is null
    returning a.appointment_id
  )
  insert into public.notification (
    user_id, notification_type, notification_message,
    notification_source, notification_purpose,
    notification_medication_log_id, notification_appointment_id
  )
  select recipient.user_id, 'appointment', recipient.message,
         'appointment_reminder', 'reminder', null, due.appointment_id
    from due
    join stamped on stamped.appointment_id = due.appointment_id
    cross join lateral (
      values
        (
          -- The doctor's, unless they have turned their reminders off.
          due.doctor_wants_reminder,
          due.doctor_user_id,
          format(
            'Upcoming appointment with %s on %s at %s.',
            trim(due.pat_first_name || ' ' || due.pat_last_name),
            to_char(due.appointment_date at time zone due.zone, 'FMDay, FMDD FMMonth'),
            to_char(due.appointment_date at time zone due.zone, 'HH24:MI')
          )
        ),
        (
          -- The patient's, always.
          true,
          due.patient_user_id,
          format(
            'You have an upcoming appointment on %s at %s.',
            to_char(due.appointment_date at time zone due.zone, 'FMDay, FMDD FMMonth'),
            to_char(due.appointment_date at time zone due.zone, 'HH24:MI')
          )
        )
    ) as recipient(is_sent, user_id, message)
   where recipient.is_sent;

  get diagnostics dispatched = row_count;
  return dispatched;
end;
$function$;

drop trigger appointment_on_cancellation on public.appointment;
create trigger appointment_on_cancellation
  after update of appointment_status on public.appointment
  for each row
  when (
    old.appointment_status in ('scheduled', 'confirmed')
    and new.appointment_status = 'cancelled'
    and new.appointment_date > now()
  )
  execute function public.appointment_notify_cancellation();

drop function public.respond_appointment_request(uuid, text);
drop trigger reschedule_request_requires_confirmed on public.reschedule_request;
drop function public.reschedule_request_requires_confirmed();
drop trigger appointment_guard_pending_request on public.appointment;
drop function public.appointment_guard_pending_request();
drop trigger appointment_request_notify on public.appointment;
drop function public.appointment_request_notify();
drop trigger appointment_request_on_insert on public.appointment;
drop function public.appointment_request_on_insert();
drop function app_private.appointment_when_text(timestamptz, uuid);

-- Table-wide INSERT and UPDATE again, as before 78 (this also removes 78's
-- column grants).
revoke insert, update on public.appointment from authenticated;
grant insert, update on public.appointment to authenticated;

alter table public.appointment
  drop constraint appointment_request_shape,
  drop column appointment_request_status,
  drop column appointment_requested_by,
  drop column appointment_request_recipient,
  drop column appointment_request_responded_by,
  drop column appointment_request_responded_at;

drop type public.appointment_request_status;
