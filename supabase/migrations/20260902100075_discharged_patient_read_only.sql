-- ===========================================================================
-- Migration 75: a discharged patient's account is read-only
-- ===========================================================================
-- Migration 63 froze a discharged patient's care records (plans, goals,
-- roadmap) and check-ins. Their remaining write paths are closed here, in the
-- database, so a direct API call is refused exactly as the hidden button is:
--
--   patient         their own profile (UPDATE). Still allowed: recording
--                   consent (`pat_consent_at`, or the consent screen would
--                   lock them out) and their own reminder preference
--                   (`pat_reminder_is_enabled`, `pat_reminder_preferred_time`).
--   medication_log  marking a dose (UPDATE).
--   chat_session    starting or changing a guidance chat (INSERT, UPDATE).
--   chat_message    sending a chat message (INSERT).
--
-- The guard fires only when the signed-in user IS that patient - also inside
-- a SECURITY DEFINER function they call, since auth.uid() is still theirs.
-- The doctor, the Clinic Admin, the service role and the database's own jobs
-- (no one signed in) are untouched, as in 63.
--
-- Deliberately left open (the discharge exceptions): appointments and
-- reschedule requests, notifications (read flag, migration 74), announcements
-- (read), push-device registration, and everything in Supabase Auth (sign in,
-- password). Account status is never changed by discharge.
--
-- Reopening care (doctor_reopen_patient_care) restores every write: the
-- guard reads the care status at the moment of each write, and nothing is
-- deleted or reset.
--
-- Rollback: supabase/rollbacks/20260902100075_discharged_patient_read_only.down.sql
-- ===========================================================================

set lock_timeout = '3s';

create or replace function public.patient_guard_discharged_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  row_data jsonb := to_jsonb(new);
  target_patient uuid;
  -- What a discharged patient may still change on their own row.
  allowed constant text[] := array['pat_consent_at', 'pat_reminder_is_enabled', 'pat_reminder_preferred_time'];
begin
  if caller is null then
    return new;
  end if;

  target_patient := case tg_table_name
    when 'patient' then (to_jsonb(old) ->> 'pat_id')::uuid
    when 'medication_log' then app_private.patient_of_medication_schedule((row_data ->> 'medication_schedule_id')::uuid)
    when 'chat_session' then (row_data ->> 'pat_id')::uuid
    when 'chat_message' then app_private.patient_of_chat_session((row_data ->> 'chat_session_id')::uuid)
  end;

  -- Only the patient themself is held here.
  if target_patient is null
     or not exists (select 1 from public.patient p where p.pat_id = target_patient and p.user_id = caller) then
    return new;
  end if;

  if tg_table_name = 'patient'
     and (row_data - allowed) = (to_jsonb(old) - allowed) then
    return new;
  end if;

  if app_private.patient_care_is_discharged(target_patient, true) then
    raise exception 'Your care has ended. Your records are read-only; you can still book appointments and read your notifications and announcements.'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

comment on function public.patient_guard_discharged_write() is
  'Migration 75: refuses a discharged patient''s own writes to their profile, '
  'dose marks and guidance chat. Consent and reminder preference stay open.';

revoke all on function public.patient_guard_discharged_write() from public, anon, authenticated;

drop trigger if exists patient_guard_discharged_write on public.patient;
create trigger patient_guard_discharged_write
  before update on public.patient
  for each row execute function public.patient_guard_discharged_write();

drop trigger if exists medication_log_guard_discharged_write on public.medication_log;
create trigger medication_log_guard_discharged_write
  before update on public.medication_log
  for each row execute function public.patient_guard_discharged_write();

drop trigger if exists chat_session_guard_discharged_write on public.chat_session;
create trigger chat_session_guard_discharged_write
  before insert or update on public.chat_session
  for each row execute function public.patient_guard_discharged_write();

drop trigger if exists chat_message_guard_discharged_write on public.chat_message;
create trigger chat_message_guard_discharged_write
  before insert on public.chat_message
  for each row execute function public.patient_guard_discharged_write();

reset lock_timeout;
