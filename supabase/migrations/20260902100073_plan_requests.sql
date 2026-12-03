-- ===========================================================================
-- RecoverEase — 73. Basic and Premium plan requests, approved by the
-- Super Admin
-- ===========================================================================
-- A Clinic Admin asks for Basic or Premium from Settings -> Subscription.
-- The Super Admin approves or declines it from the console's inbox.
--
-- Approving is migration 71's complimentary month, called in the same
-- transaction as the request's status change: no payment row, so never
-- revenue, and assigned by the Super Admin. Declining changes nothing but the
-- request. Payment and checkout are not involved at all.
--
-- Rules the database enforces (never the browser):
--   * One pending request per clinic (a unique partial index).
--   * Only Basic or Premium; the clinic and the sender come from the session.
--   * No request while a paid Basic or Premium is running: approval could
--     never succeed (migration 71 never puts a complimentary month over it).
--   * Approval replaces a running complimentary month or Enterprise plan only
--     when the Super Admin confirms (hint replace_active_required), and never
--     a running paid plan (hint paid_subscription_running).
--   * pending -> approved | declined | withdrawn, once; nothing else.
--   * A clinic sends at most 10 requests a day.
--
-- Who may read and write:
--   * A Clinic Admin: their own clinic's requests (RLS on
--     app_private.admin_clinic_id()), through the functions below.
--   * The Super Admin: every request, through require_super_admin()
--     functions. Counts and plan names only: no doctor or patient names.
--   * Nothing signed in writes the table directly.
--
-- Every function is plpgsql (no BEGIN ATOMIC bodies), so this migration
-- records no dependency on 71's objects and 71 can still be rolled back once
-- 73 is. Roll back in the order 73, 72, 71.
--
-- Rollback: supabase/rollbacks/20260902100073_plan_requests.down.sql
-- ===========================================================================

do $$
begin
  if to_regprocedure('public.super_admin_assign_clinic_plan(uuid, text, bigint, integer, integer, integer, boolean)') is null
     or to_regprocedure('app_private.clinic_plan_usage(uuid)') is null
     or to_regprocedure('app_private.admin_clinic_id()') is null
     or to_regprocedure('app_private.require_super_admin()') is null then
    raise exception 'Migration 73 needs migrations 29, 33 and 71 first. Nothing was applied.';
  end if;
end
$$;

set lock_timeout = '3s';

create table public.plan_request (
  request_id                uuid primary key default gen_random_uuid(),
  clinic_id                 uuid not null references public.clinic (clinic_id),
  requested_plan_code       text not null check (requested_plan_code in ('basic', 'premium')),
  -- The clinic's plan when it asked; the inbox also shows the live one.
  current_plan_code         text not null,
  request_message           text check (request_message is null or char_length(request_message) between 1 and 1000),
  request_status            text not null default 'pending'
                            check (request_status in ('pending', 'approved', 'declined', 'withdrawn')),
  requested_by_user_id      uuid references public.user_account (user_id) on delete set null,
  requested_at              timestamptz not null default now(),
  -- When the Super Admin first saw it in the inbox; unseen pending ones are unread.
  super_admin_seen_at       timestamptz,
  decided_by_user_id        uuid references public.user_account (user_id) on delete set null,
  decided_at                timestamptz,
  response_message          text check (response_message is null or char_length(response_message) between 1 and 1000),
  resulting_subscription_id uuid references public.clinic_subscription (subscription_id),
  withdrawn_at              timestamptz,
  constraint plan_request_status_fields check (
    case request_status
      when 'pending' then decided_at is null and withdrawn_at is null and resulting_subscription_id is null
      when 'approved' then decided_at is not null and resulting_subscription_id is not null and withdrawn_at is null
      when 'declined' then decided_at is not null and resulting_subscription_id is null and withdrawn_at is null
      when 'withdrawn' then withdrawn_at is not null and decided_at is null and resulting_subscription_id is null
    end
  )
);

comment on table public.plan_request is
  'A Clinic Admin''s request for Basic or Premium and the Super Admin''s '
  'decision. Approval is a complimentary month (migration 71), never revenue. '
  'Written only by migration 73''s functions.';

-- At most one pending request per clinic.
create unique index plan_request_one_pending
  on public.plan_request (clinic_id) where request_status = 'pending';
create index plan_request_clinic_recent on public.plan_request (clinic_id, requested_at desc);
create index plan_request_unseen on public.plan_request (requested_at) where request_status = 'pending' and super_admin_seen_at is null;
-- Accounts and subscriptions are referenced: index them.
create index plan_request_requested_by on public.plan_request (requested_by_user_id) where requested_by_user_id is not null;
create index plan_request_decided_by on public.plan_request (decided_by_user_id) where decided_by_user_id is not null;
create index plan_request_subscription on public.plan_request (resulting_subscription_id) where resulting_subscription_id is not null;

alter table public.plan_request enable row level security;

create policy plan_request_select_own_clinic_admin
  on public.plan_request for select to authenticated
  using (clinic_id = (select app_private.admin_clinic_id()));

revoke all on public.plan_request from anon;
revoke insert, update, delete, truncate on public.plan_request from authenticated;

-- ---------------------------------------------------------------------------
-- Shared
-- ---------------------------------------------------------------------------
-- A message or a response: trimmed, blank means none, at most 1,000.
create or replace function app_private.plan_request_text(p_text text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := nullif(btrim(coalesce(p_text, '')), '');
begin
  if v_text is not null and char_length(v_text) > 1000 then
    raise exception 'A message can be at most 1,000 characters' using errcode = 'check_violation';
  end if;
  return v_text;
end;
$$;

-- What approving would do to the clinic's live plan:
--   none          Free (or no active plan): approve directly.
--   blocked_paid  a paid Basic or Premium is running: never replaced.
--   confirm       a complimentary month or Enterprise: the Super Admin confirms.
-- "Paid and running" is migration 71's own test.
create or replace function app_private.plan_request_replacement(p_clinic_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_current public.clinic_subscription;
begin
  select * into v_current
    from public.clinic_subscription s
   where s.clinic_id = p_clinic_id and s.subscription_status = 'active';
  if v_current.subscription_id is null or v_current.plan_code = 'free' then
    return 'none';
  end if;
  if v_current.plan_code in ('basic', 'premium')
     and coalesce(v_current.subscription_period_end > now(), false)
     and exists (
       select 1 from public.subscription_payment sp
        where sp.subscription_id = v_current.subscription_id
          and sp.payment_status = 'paid') then
    return 'blocked_paid';
  end if;
  return 'confirm';
end;
$$;

create or replace function app_private.plan_request_json(p_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_json jsonb;
begin
  select jsonb_build_object(
           'request_id', r.request_id,
           'clinic_id', r.clinic_id,
           'clinic_name', c.clinic_name,
           'requested_plan_code', r.requested_plan_code,
           'current_plan_code', r.current_plan_code,
           'message', r.request_message,
           'status', r.request_status,
           'requested_at', r.requested_at,
           'decided_at', r.decided_at,
           'response', r.response_message,
           'withdrawn_at', r.withdrawn_at)
    into v_json
    from public.plan_request r
    join public.clinic c on c.clinic_id = r.clinic_id
   where r.request_id = p_request_id;
  return v_json;
end;
$$;

revoke all on function app_private.plan_request_text(text) from public, anon, authenticated, service_role;
revoke all on function app_private.plan_request_replacement(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.plan_request_json(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The Clinic Admin's side
-- ---------------------------------------------------------------------------
create or replace function public.clinic_admin_request_plan(p_plan_code text, p_message text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_clinic uuid := app_private.admin_clinic_id();
  v_message text;
  v_current text;
  v_request uuid;
begin
  if v_clinic is null then
    raise exception 'Only a Clinic Admin can request a plan' using errcode = 'insufficient_privilege';
  end if;
  if p_plan_code is null or p_plan_code not in ('basic', 'premium') then
    raise exception 'Choose Basic or Premium' using errcode = 'check_violation';
  end if;
  v_message := app_private.plan_request_text(p_message);

  -- One request at a time per clinic, the way migration 71 locks.
  perform 1 from public.clinic c where c.clinic_id = v_clinic for share;
  perform pg_advisory_xact_lock(hashtextextended('plan_request:' || v_clinic::text, 0));

  if exists (select 1 from public.plan_request r where r.clinic_id = v_clinic and r.request_status = 'pending') then
    raise exception 'Your clinic already has a plan request waiting for review'
      using errcode = 'unique_violation';
  end if;
  if app_private.plan_request_replacement(v_clinic) = 'blocked_paid' then
    raise exception 'Your clinic has a paid plan running, so a request cannot be approved until it ends'
      using errcode = 'object_not_in_prerequisite_state', hint = 'paid_subscription_running';
  end if;
  if (select count(*) from public.plan_request r
       where r.clinic_id = v_clinic and r.requested_at > now() - interval '1 day') >= 10 then
    raise exception 'Too many plan requests today. Please try again tomorrow.'
      using errcode = 'program_limit_exceeded';
  end if;

  select coalesce(
           (select s.plan_code from public.clinic_subscription s
             where s.clinic_id = v_clinic and s.subscription_status = 'active'),
           'free')
    into v_current;

  insert into public.plan_request (clinic_id, requested_plan_code, current_plan_code, request_message, requested_by_user_id)
  values (v_clinic, p_plan_code, v_current, v_message, v_user)
  returning request_id into v_request;

  insert into public.audit_log (user_id, audit_log_action, audit_log_entity, audit_log_entity_id, audit_log_details)
  values (v_user, 'request_plan', 'plan_request', v_request,
          jsonb_build_object('clinic_id', v_clinic, 'requested_plan_code', p_plan_code, 'current_plan_code', v_current));

  return app_private.plan_request_json(v_request);
end;
$$;

create or replace function public.clinic_admin_withdraw_plan_request(p_request_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_clinic uuid := app_private.admin_clinic_id();
  v_status text;
begin
  if v_clinic is null then
    raise exception 'Only a Clinic Admin can withdraw a plan request' using errcode = 'insufficient_privilege';
  end if;
  select r.request_status into v_status
    from public.plan_request r
   where r.request_id = p_request_id and r.clinic_id = v_clinic
   for update;
  if not found then
    raise exception 'That request could not be found' using errcode = 'no_data_found';
  end if;
  if v_status <> 'pending' then
    raise exception 'This request was already %', v_status using errcode = 'object_not_in_prerequisite_state';
  end if;
  update public.plan_request
     set request_status = 'withdrawn', withdrawn_at = now()
   where request_id = p_request_id;
  insert into public.audit_log (user_id, audit_log_action, audit_log_entity, audit_log_entity_id, audit_log_details)
  values (v_user, 'withdraw', 'plan_request', p_request_id, jsonb_build_object('clinic_id', v_clinic));
  return app_private.plan_request_json(p_request_id);
end;
$$;

-- The clinic's latest five requests, newest first. Empty for none.
create or replace function public.clinic_admin_plan_requests()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_clinic uuid := app_private.admin_clinic_id();
begin
  if v_clinic is null then
    raise exception 'Only a Clinic Admin can read plan requests' using errcode = 'insufficient_privilege';
  end if;
  return (
    select coalesce(jsonb_agg(app_private.plan_request_json(r.request_id) order by r.requested_at desc, r.request_id), '[]'::jsonb)
      from (select request_id, requested_at from public.plan_request
             where clinic_id = v_clinic
             order by requested_at desc, request_id
             limit 5) r);
end;
$$;

revoke all on function public.clinic_admin_request_plan(text, text) from public, anon;
revoke all on function public.clinic_admin_withdraw_plan_request(uuid) from public, anon;
revoke all on function public.clinic_admin_plan_requests() from public, anon;
grant execute on function public.clinic_admin_request_plan(text, text) to authenticated;
grant execute on function public.clinic_admin_withdraw_plan_request(uuid) to authenticated;
grant execute on function public.clinic_admin_plan_requests() to authenticated;

-- ---------------------------------------------------------------------------
-- The Super Admin's side
-- ---------------------------------------------------------------------------
-- Pending requests first, then the latest decided ones. Counts and plan
-- names only: nothing names a doctor or a patient.
create or replace function public.super_admin_plan_requests()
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
  select coalesce(jsonb_agg(item order by pending desc, requested_at desc, request_id), '[]'::jsonb)
    into v_rows
    from (
      select r.request_id, r.requested_at, r.request_status = 'pending' as pending,
             app_private.plan_request_json(r.request_id) || jsonb_build_object(
               'seen', r.super_admin_seen_at is not null,
               'live_plan_code', coalesce(s.plan_code, 'free'),
               'live_source', case when s.subscription_id is null then 'free'
                                   else app_private.subscription_source(s.subscription_id) end,
               'live_period_end', s.subscription_period_end,
               'replacement', app_private.plan_request_replacement(r.clinic_id),
               'usage', (select jsonb_build_object(
                                  'clinic_admins', u.clinic_admins,
                                  'active_doctors', u.active_doctors,
                                  'active_patients', u.active_patients)
                           from app_private.clinic_plan_usage(r.clinic_id) u),
               'requested_limits', jsonb_build_object(
                                  'clinic_admins', p.plan_max_clinic_admins,
                                  'active_doctors', p.plan_max_active_doctors,
                                  'active_patients', p.plan_max_active_patients)
             ) as item
        from public.plan_request r
        join public.subscription_plan p on p.plan_code = r.requested_plan_code
        left join public.clinic_subscription s
          on s.clinic_id = r.clinic_id and s.subscription_status = 'active'
       order by (r.request_status = 'pending') desc, r.requested_at desc
       limit 100
    ) x;
  return jsonb_build_object(
    'requests', v_rows,
    'unread_total', (select count(*)::integer from public.plan_request r
                      where r.request_status = 'pending' and r.super_admin_seen_at is null),
    'generated_at', now());
end;
$$;

-- For the navigation badge: pending requests the Super Admin has not seen.
create or replace function public.super_admin_plan_request_unread_count()
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app_private.require_super_admin();
  return (select count(*)::integer from public.plan_request r
           where r.request_status = 'pending' and r.super_admin_seen_at is null);
end;
$$;

create or replace function public.super_admin_mark_plan_requests_seen()
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform app_private.require_super_admin();
  update public.plan_request
     set super_admin_seen_at = now()
   where request_status = 'pending' and super_admin_seen_at is null;
end;
$$;

-- Approve: lock the request, then (in migration 71's own order) the clinic
-- and its live subscription, check the replacement rule, assign the
-- complimentary month through 71, and record the decision. One transaction.
create or replace function public.super_admin_approve_plan_request(
  p_request_id uuid,
  p_response text default null,
  p_replace_active boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_caller uuid := app_private.require_super_admin();
  v_response text := app_private.plan_request_text(p_response);
  v_request public.plan_request;
  v_replacement text;
  v_live text;
  v_new uuid;
begin
  select * into v_request from public.plan_request r where r.request_id = p_request_id for update;
  if not found then
    raise exception 'That request could not be found' using errcode = 'no_data_found';
  end if;
  if v_request.request_status <> 'pending' then
    raise exception 'This request was already %', v_request.request_status
      using errcode = 'object_not_in_prerequisite_state';
  end if;

  perform 1 from public.clinic c where c.clinic_id = v_request.clinic_id for share;
  select s.plan_code into v_live
    from public.clinic_subscription s
   where s.clinic_id = v_request.clinic_id and s.subscription_status = 'active'
   for update;

  v_replacement := app_private.plan_request_replacement(v_request.clinic_id);
  if v_replacement = 'blocked_paid' then
    raise exception 'This clinic has a paid % plan running. A complimentary month cannot replace it; decline the request instead.',
      initcap(v_live)
      using errcode = 'object_not_in_prerequisite_state', hint = 'paid_subscription_running';
  end if;
  if v_replacement = 'confirm' and not coalesce(p_replace_active, false) then
    raise exception 'This clinic is on %. Confirm that approving should replace it.', initcap(v_live)
      using errcode = 'object_not_in_prerequisite_state', hint = 'replace_active_required';
  end if;

  v_new := public.super_admin_assign_clinic_plan(
    v_request.clinic_id, v_request.requested_plan_code, null, null, null, null, false);

  update public.plan_request
     set request_status = 'approved',
         decided_by_user_id = v_caller,
         decided_at = now(),
         response_message = v_response,
         resulting_subscription_id = v_new,
         super_admin_seen_at = coalesce(super_admin_seen_at, now())
   where request_id = p_request_id;

  insert into public.audit_log (user_id, audit_log_action, audit_log_entity, audit_log_entity_id, audit_log_details)
  values (v_caller, 'approve', 'plan_request', p_request_id,
          jsonb_build_object(
            'clinic_id', v_request.clinic_id,
            'requested_plan_code', v_request.requested_plan_code,
            'replaced_plan_code', v_live,
            'subscription_id', v_new,
            'complimentary', true));

  return app_private.plan_request_json(p_request_id);
end;
$$;

-- Decline: the request only. The clinic's subscription is not touched.
create or replace function public.super_admin_decline_plan_request(p_request_id uuid, p_response text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_caller uuid := app_private.require_super_admin();
  v_response text := app_private.plan_request_text(p_response);
  v_request public.plan_request;
begin
  select * into v_request from public.plan_request r where r.request_id = p_request_id for update;
  if not found then
    raise exception 'That request could not be found' using errcode = 'no_data_found';
  end if;
  if v_request.request_status <> 'pending' then
    raise exception 'This request was already %', v_request.request_status
      using errcode = 'object_not_in_prerequisite_state';
  end if;
  update public.plan_request
     set request_status = 'declined',
         decided_by_user_id = v_caller,
         decided_at = now(),
         response_message = v_response,
         super_admin_seen_at = coalesce(super_admin_seen_at, now())
   where request_id = p_request_id;
  insert into public.audit_log (user_id, audit_log_action, audit_log_entity, audit_log_entity_id, audit_log_details)
  values (v_caller, 'decline', 'plan_request', p_request_id,
          jsonb_build_object('clinic_id', v_request.clinic_id, 'requested_plan_code', v_request.requested_plan_code));
  return app_private.plan_request_json(p_request_id);
end;
$$;

revoke all on function public.super_admin_plan_requests() from public, anon;
revoke all on function public.super_admin_plan_request_unread_count() from public, anon;
revoke all on function public.super_admin_mark_plan_requests_seen() from public, anon;
revoke all on function public.super_admin_approve_plan_request(uuid, text, boolean) from public, anon;
revoke all on function public.super_admin_decline_plan_request(uuid, text) from public, anon;
grant execute on function public.super_admin_plan_requests() to authenticated;
grant execute on function public.super_admin_plan_request_unread_count() to authenticated;
grant execute on function public.super_admin_mark_plan_requests_seen() to authenticated;
grant execute on function public.super_admin_approve_plan_request(uuid, text, boolean) to authenticated;
grant execute on function public.super_admin_decline_plan_request(uuid, text) to authenticated;

reset lock_timeout;
