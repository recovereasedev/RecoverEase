-- ===========================================================================
-- Rollback of migration 72 (Enterprise requests)
-- ===========================================================================
-- Refuses while any conversation exists: they are messages between clinics
-- and RecoverEase, and dropping them must be a deliberate decision (export
-- them first). Nothing else depends on these tables.
-- ===========================================================================

do $$
begin
  if exists (select 1 from public.enterprise_inquiry) then
    raise exception 'Enterprise conversations exist; export and remove them deliberately before rolling back migration 72. Nothing was changed.';
  end if;
end
$$;

set lock_timeout = '3s';

drop function if exists public.super_admin_set_enterprise_status(uuid, text);
drop function if exists public.super_admin_reply_enterprise(uuid, text);
drop function if exists public.super_admin_mark_enterprise_read(uuid);
drop function if exists public.super_admin_enterprise_thread(uuid);
drop function if exists public.super_admin_enterprise_unread_count();
drop function if exists public.super_admin_enterprise_inbox();
drop function if exists public.clinic_admin_mark_enterprise_read();
drop function if exists public.clinic_admin_enterprise_thread();
drop function if exists public.clinic_admin_send_enterprise_message(text);
drop function if exists app_private.enterprise_thread_json(uuid, text);
drop function if exists app_private.enterprise_message_body(text);

drop table if exists public.enterprise_inquiry_message;
drop table if exists public.enterprise_inquiry;

reset lock_timeout;
