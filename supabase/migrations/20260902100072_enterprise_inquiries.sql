-- ===========================================================================
-- RecoverEase — 72. Enterprise requests: a two-way in-app conversation
-- between a clinic's Clinic Admins and the Super Admin
-- ===========================================================================
-- A Clinic Admin asks about Enterprise from Settings -> Subscription; the
-- Super Admin sees an unread badge and an inbox, and both sides reply. One
-- conversation per clinic, kept for good, with a status the Super Admin sets:
-- New, In Progress, Contacted, Closed. A Clinic Admin writing to a Closed
-- conversation opens it again as New.
--
-- In-app only: no email, no push, nothing leaves the database.
--
-- Who may read and write:
--   * A Clinic Admin: their own clinic's conversation only (RLS on
--     app_private.admin_clinic_id()). No doctor, patient or other clinic.
--   * The Super Admin: every conversation, through the assured functions
--     below (require_super_admin: a session verified with their authenticator
--     app). There is no Super Admin policy on the tables themselves.
--   * Nothing signed in writes the tables directly: every write goes through
--     the functions, which take the clinic and the sender from the caller.
--
-- Rollback: supabase/rollbacks/20260902100072_enterprise_inquiries.down.sql
-- ===========================================================================

do $$
begin
  if to_regprocedure('app_private.require_super_admin()') is null
     or to_regprocedure('app_private.admin_clinic_id()') is null
     or to_regclass('public.clinic_subscription') is null then
    raise exception 'Migration 72 needs migrations 29, 33 and 68 first. Nothing was applied.';
  end if;
end
$$;

set lock_timeout = '3s';

create table public.enterprise_inquiry (
  inquiry_id                uuid primary key default gen_random_uuid(),
  -- One conversation per clinic.
  clinic_id                 uuid not null unique references public.clinic (clinic_id),
  inquiry_status            text not null default 'new'
                            check (inquiry_status in ('new', 'in_progress', 'contacted', 'closed')),
  inquiry_created_by_user_id uuid references public.user_account (user_id) on delete set null,
  inquiry_created_at        timestamptz not null default now(),
  inquiry_updated_at        timestamptz not null default now(),
  inquiry_last_message_at   timestamptz not null default now(),
  -- What each side has read up to; a message after it is unread.
  clinic_last_read_at       timestamptz,
  super_admin_last_read_at  timestamptz
);

comment on table public.enterprise_inquiry is
  'One Enterprise conversation per clinic between its Clinic Admins and the '
  'Super Admin, with its status. Written only by migration 72''s functions.';

create table public.enterprise_inquiry_message (
  message_id          uuid primary key default gen_random_uuid(),
  inquiry_id          uuid not null references public.enterprise_inquiry (inquiry_id),
  sender_user_id      uuid references public.user_account (user_id) on delete set null,
  sender_role         text not null check (sender_role in ('clinic_admin', 'super_admin')),
  message_body        text not null
                      check (char_length(btrim(message_body)) between 1 and 2000),
  message_created_at  timestamptz not null default now()
);

comment on table public.enterprise_inquiry_message is
  'A message in a clinic''s Enterprise conversation. Append-only; written '
  'only by migration 72''s functions.';

create index enterprise_inquiry_message_thread
  on public.enterprise_inquiry_message (inquiry_id, message_created_at);
create index enterprise_inquiry_last_message
  on public.enterprise_inquiry (inquiry_last_message_at desc);
-- Accounts can be deleted (ON DELETE SET NULL): their references are indexed.
create index enterprise_inquiry_created_by
  on public.enterprise_inquiry (inquiry_created_by_user_id)
  where inquiry_created_by_user_id is not null;
create index enterprise_inquiry_message_sender
  on public.enterprise_inquiry_message (sender_user_id)
  where sender_user_id is not null;

alter table public.enterprise_inquiry enable row level security;
alter table public.enterprise_inquiry_message enable row level security;

create policy enterprise_inquiry_select_own_clinic_admin
  on public.enterprise_inquiry for select to authenticated
  using (clinic_id = (select app_private.admin_clinic_id()));

create policy enterprise_inquiry_message_select_own_clinic_admin
  on public.enterprise_inquiry_message for select to authenticated
  using (exists (
    select 1 from public.enterprise_inquiry i
     where i.inquiry_id = enterprise_inquiry_message.inquiry_id
       and i.clinic_id = (select app_private.admin_clinic_id())));

revoke all on public.enterprise_inquiry from anon;
revoke all on public.enterprise_inquiry_message from anon;
revoke insert, update, delete, truncate on public.enterprise_inquiry from authenticated;
revoke insert, update, delete, truncate on public.enterprise_inquiry_message from authenticated;

-- ---------------------------------------------------------------------------
-- Shared
-- ---------------------------------------------------------------------------
create or replace function app_private.enterprise_message_body(p_body text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_body text := btrim(coalesce(p_body, ''));
begin
  if v_body = '' then
    raise exception 'Write a message first' using errcode = 'check_violation';
  end if;
  if char_length(v_body) > 2000 then
    raise exception 'A message can be at most 2,000 characters' using errcode = 'check_violation';
  end if;
  return v_body;
end;
$$;

create or replace function app_private.enterprise_thread_json(p_inquiry_id uuid, p_reader text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'inquiry_id', i.inquiry_id,
    'clinic_id', i.clinic_id,
    'clinic_name', c.clinic_name,
    'status', i.inquiry_status,
    'created_at', i.inquiry_created_at,
    'last_message_at', i.inquiry_last_message_at,
    'unread', (
      select count(*)::integer from public.enterprise_inquiry_message m
       where m.inquiry_id = i.inquiry_id
         and m.sender_role <> p_reader
         and m.message_created_at > coalesce(
               case p_reader when 'clinic_admin' then i.clinic_last_read_at
                             else i.super_admin_last_read_at end, '-infinity')),
    'messages', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'message_id', m.message_id,
               'sender_role', m.sender_role,
               -- A Clinic Admin's name for the Super Admin and their own
               -- colleagues; the Super Admin is always "RecoverEase".
               'sender_name', case m.sender_role
                                when 'super_admin' then 'RecoverEase'
                                else coalesce((select a.admin_first_name || ' ' || a.admin_last_name
                                                 from public.admin a where a.user_id = m.sender_user_id),
                                              'Clinic Admin') end,
               'body', m.message_body,
               'created_at', m.message_created_at
             ) order by m.message_created_at, m.message_id), '[]'::jsonb)
        from public.enterprise_inquiry_message m
       where m.inquiry_id = i.inquiry_id)
  )
    from public.enterprise_inquiry i
    join public.clinic c on c.clinic_id = i.clinic_id
   where i.inquiry_id = p_inquiry_id
$$;

revoke all on function app_private.enterprise_message_body(text) from public, anon, authenticated, service_role;
revoke all on function app_private.enterprise_thread_json(uuid, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The Clinic Admin's side
-- ---------------------------------------------------------------------------
create or replace function public.clinic_admin_send_enterprise_message(p_body text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_clinic uuid := app_private.admin_clinic_id();
  v_body text;
  v_inquiry uuid;
begin
  if v_clinic is null then
    raise exception 'Only a Clinic Admin can contact RecoverEase about Enterprise'
      using errcode = 'insufficient_privilege';
  end if;
  v_body := app_private.enterprise_message_body(p_body);

  insert into public.enterprise_inquiry (clinic_id, inquiry_created_by_user_id, clinic_last_read_at)
  values (v_clinic, v_user, now())
  on conflict (clinic_id) do update
     set inquiry_status = case when public.enterprise_inquiry.inquiry_status = 'closed'
                               then 'new' else public.enterprise_inquiry.inquiry_status end,
         inquiry_updated_at = now()
  returning inquiry_id into v_inquiry;

  -- A plain guard against a stuck button or a script: 20 messages an hour.
  if (select count(*) from public.enterprise_inquiry_message m
       where m.inquiry_id = v_inquiry and m.sender_role = 'clinic_admin'
         and m.message_created_at > now() - interval '1 hour') >= 20 then
    raise exception 'Too many messages in the last hour. Please wait before sending another.'
      using errcode = 'program_limit_exceeded';
  end if;

  insert into public.enterprise_inquiry_message (inquiry_id, sender_user_id, sender_role, message_body)
  values (v_inquiry, v_user, 'clinic_admin', v_body);

  update public.enterprise_inquiry
     set inquiry_last_message_at = now(), clinic_last_read_at = now()
   where inquiry_id = v_inquiry;

  return app_private.enterprise_thread_json(v_inquiry, 'clinic_admin');
end;
$$;

-- Null when the clinic has never written.
create or replace function public.clinic_admin_enterprise_thread()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_clinic uuid := app_private.admin_clinic_id();
  v_inquiry uuid;
begin
  if v_clinic is null then
    raise exception 'Only a Clinic Admin can read the Enterprise conversation'
      using errcode = 'insufficient_privilege';
  end if;
  select i.inquiry_id into v_inquiry from public.enterprise_inquiry i where i.clinic_id = v_clinic;
  if v_inquiry is null then
    return null;
  end if;
  return app_private.enterprise_thread_json(v_inquiry, 'clinic_admin');
end;
$$;

create or replace function public.clinic_admin_mark_enterprise_read()
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_clinic uuid := app_private.admin_clinic_id();
begin
  if v_clinic is null then
    raise exception 'Only a Clinic Admin can read the Enterprise conversation'
      using errcode = 'insufficient_privilege';
  end if;
  update public.enterprise_inquiry set clinic_last_read_at = now() where clinic_id = v_clinic;
end;
$$;

revoke all on function public.clinic_admin_send_enterprise_message(text) from public, anon;
revoke all on function public.clinic_admin_enterprise_thread() from public, anon;
revoke all on function public.clinic_admin_mark_enterprise_read() from public, anon;
grant execute on function public.clinic_admin_send_enterprise_message(text) to authenticated;
grant execute on function public.clinic_admin_enterprise_thread() to authenticated;
grant execute on function public.clinic_admin_mark_enterprise_read() to authenticated;

-- ---------------------------------------------------------------------------
-- The Super Admin's side
-- ---------------------------------------------------------------------------
create or replace function public.super_admin_enterprise_inbox()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  perform app_private.require_super_admin();
  select coalesce(jsonb_agg(r.item order by r.last_at desc, r.inquiry_id), '[]'::jsonb)
    into v_rows
    from (
      select i.inquiry_id, i.inquiry_last_message_at as last_at,
             jsonb_build_object(
               'inquiry_id', i.inquiry_id,
               'clinic_id', i.clinic_id,
               'clinic_name', c.clinic_name,
               'status', i.inquiry_status,
               'created_at', i.inquiry_created_at,
               'last_message_at', i.inquiry_last_message_at,
               'last_message_preview', (
                 select left(m.message_body, 140) from public.enterprise_inquiry_message m
                  where m.inquiry_id = i.inquiry_id
                  order by m.message_created_at desc, m.message_id desc limit 1),
               'unread', (
                 select count(*)::integer from public.enterprise_inquiry_message m
                  where m.inquiry_id = i.inquiry_id and m.sender_role = 'clinic_admin'
                    and m.message_created_at > coalesce(i.super_admin_last_read_at, '-infinity'))
             ) as item
        from public.enterprise_inquiry i
        join public.clinic c on c.clinic_id = i.clinic_id
    ) r;
  return jsonb_build_object(
    'inquiries', v_rows,
    'unread_total', (select coalesce(sum((e ->> 'unread')::integer), 0) from jsonb_array_elements(v_rows) e),
    'generated_at', now());
end;
$$;

-- For the navigation badge: unread Clinic Admin messages across all clinics.
create or replace function public.super_admin_enterprise_unread_count()
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app_private.require_super_admin();
  return (
    select count(*)::integer
      from public.enterprise_inquiry_message m
      join public.enterprise_inquiry i on i.inquiry_id = m.inquiry_id
     where m.sender_role = 'clinic_admin'
       and m.message_created_at > coalesce(i.super_admin_last_read_at, '-infinity'));
end;
$$;

create or replace function public.super_admin_enterprise_thread(p_inquiry_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app_private.require_super_admin();
  if not exists (select 1 from public.enterprise_inquiry i where i.inquiry_id = p_inquiry_id) then
    raise exception 'That conversation could not be found' using errcode = 'no_data_found';
  end if;
  return app_private.enterprise_thread_json(p_inquiry_id, 'super_admin');
end;
$$;

create or replace function public.super_admin_mark_enterprise_read(p_inquiry_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform app_private.require_super_admin();
  update public.enterprise_inquiry set super_admin_last_read_at = now() where inquiry_id = p_inquiry_id;
  if not found then
    raise exception 'That conversation could not be found' using errcode = 'no_data_found';
  end if;
end;
$$;

create or replace function public.super_admin_reply_enterprise(p_inquiry_id uuid, p_body text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_caller uuid := app_private.require_super_admin();
  v_body text := app_private.enterprise_message_body(p_body);
begin
  update public.enterprise_inquiry
     set inquiry_status = case when inquiry_status = 'new' then 'in_progress' else inquiry_status end,
         inquiry_last_message_at = now(),
         super_admin_last_read_at = now(),
         inquiry_updated_at = now()
   where inquiry_id = p_inquiry_id;
  if not found then
    raise exception 'That conversation could not be found' using errcode = 'no_data_found';
  end if;
  insert into public.enterprise_inquiry_message (inquiry_id, sender_user_id, sender_role, message_body)
  values (p_inquiry_id, v_caller, 'super_admin', v_body);
  return app_private.enterprise_thread_json(p_inquiry_id, 'super_admin');
end;
$$;

create or replace function public.super_admin_set_enterprise_status(p_inquiry_id uuid, p_status text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_caller uuid := app_private.require_super_admin();
  v_old text;
begin
  if p_status is null or p_status not in ('new', 'in_progress', 'contacted', 'closed') then
    raise exception 'A request is New, In Progress, Contacted or Closed' using errcode = 'check_violation';
  end if;
  select i.inquiry_status into v_old from public.enterprise_inquiry i
   where i.inquiry_id = p_inquiry_id for update;
  if not found then
    raise exception 'That conversation could not be found' using errcode = 'no_data_found';
  end if;
  update public.enterprise_inquiry
     set inquiry_status = p_status, inquiry_updated_at = now()
   where inquiry_id = p_inquiry_id;
  insert into public.audit_log (user_id, audit_log_action, audit_log_entity, audit_log_entity_id, audit_log_details)
  values (v_caller, 'update', 'enterprise_inquiry', p_inquiry_id,
          jsonb_build_object('from_status', v_old, 'to_status', p_status));
  return app_private.enterprise_thread_json(p_inquiry_id, 'super_admin');
end;
$$;

revoke all on function public.super_admin_enterprise_inbox() from public, anon;
revoke all on function public.super_admin_enterprise_unread_count() from public, anon;
revoke all on function public.super_admin_enterprise_thread(uuid) from public, anon;
revoke all on function public.super_admin_mark_enterprise_read(uuid) from public, anon;
revoke all on function public.super_admin_reply_enterprise(uuid, text) from public, anon;
revoke all on function public.super_admin_set_enterprise_status(uuid, text) from public, anon;
grant execute on function public.super_admin_enterprise_inbox() to authenticated;
grant execute on function public.super_admin_enterprise_unread_count() to authenticated;
grant execute on function public.super_admin_enterprise_thread(uuid) to authenticated;
grant execute on function public.super_admin_mark_enterprise_read(uuid) to authenticated;
grant execute on function public.super_admin_reply_enterprise(uuid, text) to authenticated;
grant execute on function public.super_admin_set_enterprise_status(uuid, text) to authenticated;

reset lock_timeout;
