-- ===========================================================================
-- Migration 76: publishing an announcement notifies its patients
-- ===========================================================================
-- In the database, not the browser: whichever way an announcement becomes
-- published (a Clinic Admin's or doctor's own write, a script, a retry), its
-- patient audience gets one notification each, linked to it through
-- `notification_announcement_id` (migration 74).
--
-- Audience - the patients the announcement_select_published policy
-- (migration 36) lets read it:
--   * a Clinic Admin's (clinic, no doctor): every patient whose doctor is in
--     that clinic;
--   * a doctor's: that doctor's patients, while the doctor is active;
--   * a platform announcement (no clinic): none. Everyone signed in can read
--     it, as before; it is not turned into a clinic notification.
-- Care status and account status do not narrow it: a discharged patient
-- still reads announcements, so they are notified too.
--
-- Publication policy: ONE notification per patient per announcement, ever.
-- A partial unique index and ON CONFLICT DO NOTHING make it atomic. Editing
-- a published announcement, unpublishing and republishing it, or repeating
-- the publishing statement notifies no one again.
--
-- The publish time is the server's: on becoming published,
-- announcement_published_at is set to now(), whatever the browser sent; while
-- published, it does not move.
--
-- Realtime: the announcement table joins the `supabase_realtime`
-- publication where it exists (Supabase), so the Patient Home card can follow
-- a new announcement. Postgres Changes apply the same RLS to each event.
--
-- Rollback: supabase/rollbacks/20260902100076_announcement_notifications.down.sql
-- ===========================================================================

set lock_timeout = '3s';

create unique index notification_announcement_once
  on public.notification (user_id, notification_announcement_id)
  where notification_announcement_id is not null;

-- ---------------------------------------------------------------------------
-- The server's publish time
-- ---------------------------------------------------------------------------
create or replace function public.announcement_stamp_published_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.announcement_published_at is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.announcement_published_at is not null then
    new.announcement_published_at := old.announcement_published_at;
  else
    new.announcement_published_at := now();
  end if;
  return new;
end;
$$;

comment on function public.announcement_stamp_published_at() is
  'Migration 76: an announcement is published at the server''s time, which '
  'does not move while it stays published.';

revoke all on function public.announcement_stamp_published_at() from public, anon, authenticated;

drop trigger if exists announcement_stamp_published_at on public.announcement;
create trigger announcement_stamp_published_at
  before insert or update of announcement_published_at on public.announcement
  for each row execute function public.announcement_stamp_published_at();

-- ---------------------------------------------------------------------------
-- The notification text: title and a short preview, at most 200 characters
-- ---------------------------------------------------------------------------
create or replace function app_private.announcement_notification_text(title text, content text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when char_length(full_text) > 200
              then left(full_text, 199) || '…'
              else full_text end
    from (select btrim(regexp_replace(title, '\s+', ' ', 'g'))
                 || ': '
                 || btrim(regexp_replace(content, '\s+', ' ', 'g')) as full_text) t;
$$;

revoke all on function app_private.announcement_notification_text(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Fan-out on publishing
-- ---------------------------------------------------------------------------
create or replace function public.announcement_notify_patients()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.announcement_published_at is null
     or (tg_op = 'UPDATE' and old.announcement_published_at is not null)
     or new.clinic_id is null then
    return null;
  end if;

  insert into public.notification
    (user_id, notification_type, notification_message,
     notification_source, notification_announcement_id)
  select p.user_id,
         'announcement',
         app_private.announcement_notification_text(new.announcement_title, new.announcement_content),
         'announcement_published',
         new.announcement_id
    from public.patient p
    join public.doctor d on d.doc_id = p.doc_id
   where (new.doc_id is null and d.clinic_id = new.clinic_id)
      or (new.doc_id is not null and d.doc_id = new.doc_id and d.doc_is_active)
  on conflict (user_id, notification_announcement_id)
     where notification_announcement_id is not null
  do nothing;

  return null;
end;
$$;

comment on function public.announcement_notify_patients() is
  'Migration 76: on publishing, one notification per patient in the '
  'announcement''s audience (clinic or doctor; platform ones none), ever.';

revoke all on function public.announcement_notify_patients() from public, anon, authenticated;

drop trigger if exists announcement_notify_patients on public.announcement;
create trigger announcement_notify_patients
  after insert or update of announcement_published_at on public.announcement
  for each row execute function public.announcement_notify_patients();

-- ---------------------------------------------------------------------------
-- Realtime, where the publication exists
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'announcement'
     ) then
    alter publication supabase_realtime add table public.announcement;
  end if;
end
$$;

reset lock_timeout;
