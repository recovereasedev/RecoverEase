-- ===========================================================================
-- Rollback of migration 74 (structured notification links)
-- ===========================================================================
-- Refuses while any notification uses a source 74 introduced: those rows
-- would break migration 53's constraints. Roll back 77 and 76 first, then
-- export or delete those notifications deliberately.
-- ===========================================================================

do $$
begin
  if exists (
    select 1 from public.notification
     where notification_announcement_id is not null
        or notification_source in ('announcement_published', 'appointment_request', 'appointment_request_decision')
  ) then
    raise exception 'Notifications use migration 74''s sources or links; remove them deliberately before rolling back migration 74. Nothing was changed.';
  end if;
end
$$;

set lock_timeout = '3s';

-- 74 revoked table-wide UPDATE from both roles; give both back, as 73 had it.
revoke update (notification_is_read) on public.notification from authenticated;
grant update on public.notification to authenticated, anon;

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
  );

comment on policy notification_insert_doctor_to_patient on public.notification is
  'Module 7.1: an active doctor may send their own patient a general, unread '
  'message of up to 1,000 characters, with no source (migrations 41, 53). '
  'Every other notification is written by SECURITY DEFINER functions or the '
  'service role.';

alter table public.notification
  drop constraint notification_source_known,
  drop constraint notification_source_shape;

alter table public.notification
  add constraint notification_source_known check (
    notification_source is null
    or notification_source in (
      'medication_pre_dose', 'medication_follow_up',
      'appointment_reminder', 'appointment_cancellation'
    )
  ),
  add constraint notification_source_shape check (
    (notification_source is null
       and notification_purpose is null
       and notification_medication_log_id is null
       and notification_appointment_id is null)
    or (notification_source in ('medication_pre_dose', 'medication_follow_up')
       and notification_purpose = 'reminder'
       and notification_appointment_id is null)
    or (notification_source = 'appointment_reminder'
       and notification_purpose = 'reminder'
       and notification_medication_log_id is null)
    or (notification_source = 'appointment_cancellation'
       and notification_purpose = 'update'
       and notification_medication_log_id is null)
  );

drop index if exists public.notification_announcement_idx;
alter table public.notification drop column if exists notification_announcement_id;

reset lock_timeout;
