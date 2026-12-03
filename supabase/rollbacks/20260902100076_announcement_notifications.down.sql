-- ===========================================================================
-- Rollback of migration 76 (publishing an announcement notifies its patients)
-- ===========================================================================
-- Stops new announcement notifications and the server publish stamp, and
-- takes the table out of the realtime publication. Notifications already
-- sent are kept (migration 74 still allows them); roll back 74 to remove
-- the link column, after deciding what to do with them.
-- ===========================================================================

set lock_timeout = '3s';

do $$
begin
  if exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'announcement'
  ) then
    alter publication supabase_realtime drop table public.announcement;
  end if;
end
$$;

drop trigger if exists announcement_notify_patients on public.announcement;
drop function if exists public.announcement_notify_patients();
drop function if exists app_private.announcement_notification_text(text, text);
drop trigger if exists announcement_stamp_published_at on public.announcement;
drop function if exists public.announcement_stamp_published_at();
drop index if exists public.notification_announcement_once;

reset lock_timeout;
