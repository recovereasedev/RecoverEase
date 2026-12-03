-- Migration 78: appointment requests.
--
-- An appointment booked by a patient, or scheduled by a doctor, is now a
-- request until the other side answers it.
--
--   appointment_request_status   pending | confirmed | declined - its own
--                                field: appointment_status keeps its meaning
--                                (scheduled; the patient confirmed attendance;
--                                completed; cancelled; no_show).
--   appointment_requested_by     the auth user who booked it.
--   appointment_request_recipient 'patient' or 'doctor': who must answer.
--   appointment_request_responded_by / _at  who answered, and when.
--
-- Rules, all in the database:
--   * A signed-in user's booking is always a pending request from them: a
--     trigger sets all five fields, and signed-in users have no INSERT or
--     UPDATE privilege on them, so they can be neither forged nor changed.
--   * Only the recipient answers, through respond_appointment_request:
--     confirm, or decline (which cancels the appointment and frees the slot).
--     A patient who confirms a doctor's booking has confirmed attendance too.
--   * While a request is not confirmed the appointment cannot be marked
--     attended, completed or no-show, moved, or given a reschedule request.
--     Either side may still cancel it.
--   * Only confirmed requests get the ordinary upcoming-appointment
--     reminder. A declined request sends a decision, not a cancellation notice.
--   * Notifications (migration 74's sources, with notification_appointment_id):
--     the recipient on a new request; both sides on the answer.
--
-- Existing rows: every appointment from before 78 is a confirmed request with
-- no requester (the column default), so its status, reminders and history do
-- not change. Server-side writes (no signed-in user) also default to
-- confirmed.
--
-- Discharged patients (migration 75) can still book and answer: no guard of
-- 75 covers appointments.
--
-- Rollback: supabase/rollbacks/20260902100078_appointment_requests.down.sql
-- (refused while a request is pending or declined).

create type public.appointment_request_status as enum ('pending', 'confirmed', 'declined');

alter table public.appointment
  add column appointment_request_status public.appointment_request_status not null default 'confirmed',
  -- auth user ids, kept as plain values like subscription_payment.created_by_user_id.
  add column appointment_requested_by uuid,
  add column appointment_request_recipient text
    check (appointment_request_recipient in ('patient', 'doctor')),
  add column appointment_request_responded_by uuid,
  add column appointment_request_responded_at timestamptz,
  -- Before 78 (or written by the server): no recipient, and confirmed.
  -- A request: a recipient, and an answer time exactly when answered.
  add constraint appointment_request_shape check (
    (appointment_request_recipient is null and appointment_request_status = 'confirmed'
       and appointment_request_responded_at is null)
    or (appointment_request_recipient is not null
       and (appointment_request_status = 'pending') = (appointment_request_responded_at is null))
  );
comment on column public.appointment.appointment_request_status is
  'Whether the other side has accepted the booking (migration 78): pending, '
  'confirmed or declined. Rows from before 78 are confirmed. Separate from '
  'appointment_status, which is attendance.';

-- Signed-in users may write every column they could before, and none of 78's.
-- (anon keeps Supabase's default grants; with no policy it reaches no row.)
revoke insert, update on public.appointment from authenticated;
grant insert (appointment_id, pat_id, doc_id, appointment_date, appointment_status, appointment_created_at,
              appointment_reminder_sent_at, appointment_follow_up_of_care_event_id, appointment_follow_up_of_plan_id)
  on public.appointment to authenticated;
grant update (appointment_id, pat_id, doc_id, appointment_date, appointment_status, appointment_created_at,
              appointment_reminder_sent_at, appointment_follow_up_of_care_event_id, appointment_follow_up_of_plan_id)
  on public.appointment to authenticated;

-- ---------------------------------------------------------------------------
-- "Monday, 22 December at 10:00", in the clinic of the appointment's doctor.
create function app_private.appointment_when_text(p_date timestamptz, p_doc_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select to_char(p_date at time zone c.clinic_timezone, 'FMDay, FMDD FMMonth')
         || ' at ' || to_char(p_date at time zone c.clinic_timezone, 'HH24:MI')
    from public.doctor d
    join public.clinic c on c.clinic_id = d.clinic_id
   where d.doc_id = p_doc_id
$$;
revoke all on function app_private.appointment_when_text(timestamptz, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- A signed-in user's booking is a pending request from them.
create function public.appointment_request_on_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller uuid := auth.uid();
begin
  -- Server-side writes (no signed-in user) keep the column defaults.
  if v_caller is null then
    return new;
  end if;

  -- A booking starts as scheduled, whatever status the client sent: only
  -- then can the request be answered (respond_appointment_request requires
  -- it), and attendance, completion or cancellation follow as updates.
  new.appointment_status := 'scheduled';
  new.appointment_request_status := 'pending';
  new.appointment_requested_by := v_caller;
  new.appointment_request_responded_by := null;
  new.appointment_request_responded_at := null;

  if v_caller = (select p.user_id from public.patient p where p.pat_id = new.pat_id) then
    new.appointment_request_recipient := 'doctor';
  elsif v_caller = (select d.user_id from public.doctor d where d.doc_id = new.doc_id) then
    new.appointment_request_recipient := 'patient';
  else
    raise exception 'Only the patient or their doctor can book this appointment'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
revoke all on function public.appointment_request_on_insert() from public, anon, authenticated;

create trigger appointment_request_on_insert
  before insert on public.appointment
  for each row execute function public.appointment_request_on_insert();

-- The recipient is told about a new request.
create function public.appointment_request_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_when text := app_private.appointment_when_text(new.appointment_date, new.doc_id);
  v_patient record;
  v_doctor record;
begin
  select p.user_id, trim(p.pat_first_name || ' ' || p.pat_last_name) as name
    into v_patient from public.patient p where p.pat_id = new.pat_id;
  select d.user_id, trim(d.doc_first_name || ' ' || d.doc_last_name) as name
    into v_doctor from public.doctor d where d.doc_id = new.doc_id;

  insert into public.notification
    (user_id, notification_type, notification_message, notification_source, notification_appointment_id)
  values (
    case new.appointment_request_recipient when 'doctor' then v_doctor.user_id else v_patient.user_id end,
    'appointment',
    case new.appointment_request_recipient
      when 'doctor' then format('%s asked for an appointment on %s.', v_patient.name, v_when)
      else format('Dr. %s scheduled an appointment for you on %s. Please confirm or decline.', v_doctor.name, v_when)
    end,
    'appointment_request',
    new.appointment_id
  );
  return null;
end;
$$;
revoke all on function public.appointment_request_notify() from public, anon, authenticated;

create trigger appointment_request_notify
  after insert on public.appointment
  for each row
  when (new.appointment_request_status = 'pending')
  execute function public.appointment_request_notify();

-- While a request is not confirmed: cancel only. The status may still move
-- to confirmed/cancelled inside respond_appointment_request, because there
-- the request status changes in the same update.
create function public.appointment_guard_pending_request()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.appointment_request_status <> 'confirmed'
     and (
       (new.appointment_status is distinct from old.appointment_status and new.appointment_status <> 'cancelled')
       or new.appointment_date is distinct from old.appointment_date
     ) then
    raise exception 'This appointment request has not been confirmed yet'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function public.appointment_guard_pending_request() from public, anon, authenticated;

create trigger appointment_guard_pending_request
  before update on public.appointment
  for each row execute function public.appointment_guard_pending_request();

-- No reschedule request for an appointment that is not yet agreed.
create function public.reschedule_request_requires_confirmed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.appointment a
     where a.appointment_id = new.appointment_id
       and a.appointment_request_status <> 'confirmed'
  ) then
    raise exception 'This appointment request has not been confirmed yet'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function public.reschedule_request_requires_confirmed() from public, anon, authenticated;

create trigger reschedule_request_requires_confirmed
  before insert on public.reschedule_request
  for each row execute function public.reschedule_request_requires_confirmed();

-- ---------------------------------------------------------------------------
-- The recipient's answer.
create function public.respond_appointment_request(p_appointment_id uuid, p_decision text)
returns public.appointment
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller uuid := auth.uid();
  v_row public.appointment;
  v_patient record;
  v_doctor record;
  v_when text;
  v_confirm boolean;
begin
  if p_decision is null or p_decision not in ('confirmed', 'declined') then
    raise exception 'Choose confirm or decline' using errcode = 'check_violation';
  end if;
  v_confirm := p_decision = 'confirmed';

  select * into v_row from public.appointment where appointment_id = p_appointment_id for update;
  if not found or v_caller is null or not (select app_private.can_access_patient(v_row.pat_id)) then
    raise exception 'Appointment not found' using errcode = 'no_data_found';
  end if;

  select p.user_id, trim(p.pat_first_name || ' ' || p.pat_last_name) as name
    into v_patient from public.patient p where p.pat_id = v_row.pat_id;
  select d.user_id, trim(d.doc_first_name || ' ' || d.doc_last_name) as name
    into v_doctor from public.doctor d where d.doc_id = v_row.doc_id;

  if v_row.appointment_request_status <> 'pending' then
    raise exception 'This request has already been answered' using errcode = 'check_violation';
  end if;
  if (v_row.appointment_request_recipient = 'doctor' and v_caller is distinct from v_doctor.user_id)
     or (v_row.appointment_request_recipient = 'patient' and v_caller is distinct from v_patient.user_id) then
    raise exception 'Only the person this request was sent to can answer it'
      using errcode = 'insufficient_privilege';
  end if;
  if v_row.appointment_status <> 'scheduled' then
    raise exception 'This appointment is no longer active' using errcode = 'check_violation';
  end if;
  if v_row.appointment_date <= now() then
    raise exception 'This appointment time has passed' using errcode = 'check_violation';
  end if;

  update public.appointment
     set appointment_request_status = p_decision::public.appointment_request_status,
         appointment_request_responded_by = v_caller,
         appointment_request_responded_at = now(),
         appointment_status = case
           when not v_confirm then 'cancelled'::public.appointment_status
           -- A patient accepting the doctor's booking has confirmed attendance.
           when v_row.appointment_request_recipient = 'patient' then 'confirmed'::public.appointment_status
           else appointment_status
         end
   where appointment_id = p_appointment_id
  returning * into v_row;

  v_when := app_private.appointment_when_text(v_row.appointment_date, v_row.doc_id);

  insert into public.notification
    (user_id, notification_type, notification_message, notification_source, notification_appointment_id)
  select recipient.user_id, 'appointment', recipient.message, 'appointment_request_decision', p_appointment_id
    from (
      values
        -- The patient.
        (v_patient.user_id,
         case
           when v_row.appointment_request_recipient = 'doctor' and v_confirm
             then format('Dr. %s confirmed your appointment on %s.', v_doctor.name, v_when)
           when v_row.appointment_request_recipient = 'doctor'
             then format('Dr. %s declined your appointment request for %s.', v_doctor.name, v_when)
           when v_confirm
             then format('You confirmed your appointment with Dr. %s on %s.', v_doctor.name, v_when)
           else format('You declined the appointment with Dr. %s on %s.', v_doctor.name, v_when)
         end),
        -- The doctor.
        (v_doctor.user_id,
         case
           when v_row.appointment_request_recipient = 'doctor' and v_confirm
             then format('You confirmed the appointment with %s on %s.', v_patient.name, v_when)
           when v_row.appointment_request_recipient = 'doctor'
             then format('You declined the appointment request from %s for %s.', v_patient.name, v_when)
           when v_confirm
             then format('%s confirmed the appointment on %s.', v_patient.name, v_when)
           else format('%s declined the appointment on %s.', v_patient.name, v_when)
         end)
    ) as recipient(user_id, message)
   where recipient.user_id is not null;

  return v_row;
end;
$$;
revoke all on function public.respond_appointment_request(uuid, text) from public, anon;
grant execute on function public.respond_appointment_request(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- A declined request is a decision, not a cancellation: no "cancelled" notice.
drop trigger appointment_on_cancellation on public.appointment;
create trigger appointment_on_cancellation
  after update of appointment_status on public.appointment
  for each row
  when (
    old.appointment_status in ('scheduled', 'confirmed')
    and new.appointment_status = 'cancelled'
    and new.appointment_date > now()
    and new.appointment_request_status <> 'declined'
  )
  execute function public.appointment_notify_cancellation();

-- Only a confirmed request gets the upcoming-appointment reminder. (A push
-- reminder only ever starts from this dispatcher's notification, and a
-- confirmed request cannot become pending again, so the push queue's own
-- check, app_private.push_source_is_current, needs no change.)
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
       -- (78) Only an answered request: never a pending or declined one.
       and a.appointment_request_status = 'confirmed'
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

-- ---------------------------------------------------------------------------
-- The Clinic Admin's upcoming-appointment count (module 10.1, and the system
-- report snapshot built from it) counts agreed appointments only: a request
-- nobody has accepted is not yet an appointment. Migration 30's body with the
-- one added condition; its grants are kept by create or replace.
-- ---------------------------------------------------------------------------

create or replace function public.admin_dashboard_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  result      jsonb;
  this_clinic uuid := (select app_private.admin_clinic_id());
begin
  if this_clinic is null then
    raise exception 'Administrator privileges are required'
      using errcode = 'insufficient_privilege';
  end if;

  select jsonb_build_object(
    'patients', jsonb_build_object(
      'total',  (select count(*) from public.patient p
                   join public.doctor d on d.doc_id = p.doc_id
                  where d.clinic_id = this_clinic),
      'active', (select count(*) from public.patient p
                   join public.doctor d on d.doc_id = p.doc_id
                  where d.clinic_id = this_clinic
                    and p.pat_status = 'active')
    ),
    'doctors', jsonb_build_object(
      'total',  (select count(*) from public.doctor d
                  where d.clinic_id = this_clinic),
      'active', (select count(*) from public.doctor d
                  where d.clinic_id = this_clinic and d.doc_is_active)
    ),
    'accounts', (
      select jsonb_object_agg(user_role, role_count)
        from (select ua.user_role, count(*) as role_count
                from public.user_account ua
               where app_private.clinic_of_user(ua.user_id) = this_clinic
               group by ua.user_role) counts
    ),
    'appointments', jsonb_build_object(
      'upcoming', (select count(*) from public.appointment ap
                     join public.patient p on p.pat_id = ap.pat_id
                     join public.doctor d on d.doc_id = p.doc_id
                    where d.clinic_id = this_clinic
                      and ap.appointment_date >= now()
                      and ap.appointment_status in ('scheduled', 'confirmed')
                      and ap.appointment_request_status = 'confirmed')
    ),
    'generated_at', now()
  ) into result;

  return result;
end;
$$;
