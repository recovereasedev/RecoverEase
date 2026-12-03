-- ===========================================================================
-- Migration 74: structured notification links
-- ===========================================================================
-- One notification model for the two new kinds of event (migrations 76, 77):
--
--   * `notification_announcement_id`: the announcement a notification is
--     about. A real foreign key, ON DELETE CASCADE - an announcement is only
--     ever deleted on purpose, and a notification pointing at nothing is
--     noise. (Migration 53's `notification_appointment_id` stays a soft
--     reference, for the reasons given there.)
--   * Three new sources, each with its own shape:
--       announcement_published        -> notification_announcement_id
--       appointment_request           -> notification_appointment_id
--       appointment_request_decision  -> notification_appointment_id
--     All three leave `notification_purpose` null, so migration 53's push
--     queue (which fires only when a purpose is set) does not see them.
--   * The addressee may update only `notification_is_read`. Until now
--     `notification_update_own` let them rewrite any column of their own
--     rows - the message, and now the link a click follows. Row Level
--     Security still decides WHICH rows; the column grant decides WHAT.
--
-- Rollback: supabase/rollbacks/20260902100074_notification_links.down.sql
-- ===========================================================================

set lock_timeout = '3s';

alter table public.notification
  add column notification_announcement_id uuid
    references public.announcement (announcement_id) on delete cascade;

comment on column public.notification.notification_announcement_id is
  'Migration 74: the announcement this notification is about (source '
  '''announcement_published''); null otherwise.';

create index notification_announcement_idx
  on public.notification (notification_announcement_id)
  where notification_announcement_id is not null;

alter table public.notification
  drop constraint notification_source_known,
  drop constraint notification_source_shape;

alter table public.notification
  add constraint notification_source_known check (
    notification_source is null
    or notification_source in (
      'medication_pre_dose', 'medication_follow_up',
      'appointment_reminder', 'appointment_cancellation',
      'announcement_published',
      'appointment_request', 'appointment_request_decision'
    )
  ),
  -- Each sourced branch is reached only with a source: in a CHECK, a null
  -- source would otherwise make every `notification_source = ...` branch
  -- NULL, and NULL passes (migration 53's version let a sourceless row carry
  -- a link that way).
  add constraint notification_source_shape check (
    (notification_source is null
       and notification_purpose is null
       and notification_medication_log_id is null
       and notification_appointment_id is null
       and notification_announcement_id is null)
    or notification_source is not null and (
       (notification_source in ('medication_pre_dose', 'medication_follow_up')
       and notification_purpose = 'reminder'
       and notification_appointment_id is null
       and notification_announcement_id is null)
    or (notification_source = 'appointment_reminder'
       and notification_purpose = 'reminder'
       and notification_medication_log_id is null
       and notification_announcement_id is null)
    or (notification_source = 'appointment_cancellation'
       and notification_purpose = 'update'
       and notification_medication_log_id is null
       and notification_announcement_id is null)
    or (notification_source = 'announcement_published'
       and notification_purpose is null
       and notification_medication_log_id is null
       and notification_appointment_id is null
       and notification_announcement_id is not null)
    or (notification_source in ('appointment_request', 'appointment_request_decision')
       and notification_purpose is null
       and notification_medication_log_id is null
       and notification_appointment_id is not null
       and notification_announcement_id is null))
  );

-- A doctor's message still carries no source and no link.
drop policy if exists notification_insert_doctor_to_patient on public.notification;

create policy notification_insert_doctor_to_patient
  on public.notification for insert to authenticated
  with check (
    (select app_private.is_user_my_patient(user_id))
    and notification_type = 'general'
    and chat_session_id is null
    and notification_is_read = false
    and char_length(btrim(notification_message)) between 1 and 1000
    and notification_source is null
    and notification_purpose is null
    and notification_medication_log_id is null
    and notification_appointment_id is null
    and notification_announcement_id is null
  );

comment on policy notification_insert_doctor_to_patient on public.notification is
  'Module 7.1: an active doctor may send their own patient a general, unread '
  'message of up to 1,000 characters, with no source and no link '
  '(migrations 41, 53, 74). Every other notification is written by SECURITY '
  'DEFINER functions or the service role.';

-- The read flag is the only thing a signed-in user ever changes.
revoke update on public.notification from authenticated, anon;
grant update (notification_is_read) on public.notification to authenticated;

reset lock_timeout;
