-- ===========================================================================
-- RecoverEase — 71. Subscription plan limits, complimentary plan assignments,
-- and the Super Admin's clinic directory and clinic details
-- ===========================================================================
-- Until now a plan changed what a clinic is billed and what the Super Admin
-- sees, never what anyone can do (migration 68). From here each clinic's
-- current plan caps how many ACTIVE accounts it may hold:
--
--                     Clinic Admins   Active doctors   Active patients
--     Free                 1                1                10
--     Basic                2                5                50
--     Premium              5               15               250
--     Enterprise      per agreement   per agreement    per agreement
--
-- What counts (Kean, 29 Nov 2026):
--   * Clinic Admins: every Clinic Admin of the clinic (they cannot be
--     deactivated today).
--   * Doctors: `doc_is_active`. A deactivated doctor does not count.
--   * Patients: every patient whose ACCOUNT is not deactivated
--     (`pat_status <> 'inactive'`). A patient discharged from care
--     (`pat_care_status`) still counts while their account is active.
--
-- What a limit does:
--   * It refuses ADDING: a new account, a reactivation, or a move into the
--     clinic, once the clinic is at its limit. That is all.
--   * It never removes, deactivates, locks or hides anyone. A clinic that is
--     over its limit (a downgrade, an expiry, or the clinics that were already
--     over before this migration) keeps every person and record, and can add
--     again once it is back under.
--
-- Enforced in the database, whatever the caller: a trigger on admin, doctor
-- and patient takes a per-clinic transaction lock, counts, and refuses with
-- SQLSTATE P0001 and the hint 'plan_limit_reached:<kind>' (PostgREST answers
-- 400; a class-53 code would read as a 503 outage). The lock makes two adds
-- at the same moment queue, so they cannot both slip under the limit.
-- `create-account` also asks first (plan_capacity_check), so a refusal comes
-- before any login exists; the trigger is the backstop.
--
-- Enterprise limits are stored on the clinic's subscription, set by the
-- Super Admin with the agreed price. Never invented: an Enterprise
-- subscription without limits (none exist; only tests make one by hand) is
-- treated as "not configured" and refuses adds until they are set.
--
-- Complimentary plans: the Super Admin may give a clinic Basic or Premium for
-- one month. No payment row is made, so it is never revenue; it is marked
-- `subscription_complimentary`; it lapses to Free through the existing expiry
-- job; and it is REFUSED while the clinic holds a subscription backed by a
-- paid payment that is still running.
--
-- The Super Admin now sees, per clinic: plan, source, dates, limits against
-- usage counts, subscription history, payment history, and the Clinic
-- Admins' names and emails (Kean, 29 Nov 2026, replacing migration 68's
-- "totals only" rule for clinics). Still never: a doctor's or patient's name,
-- or anything clinical.
--
-- Rollback: supabase/rollbacks/20260902100071_subscription_plan_limits.down.sql
-- ===========================================================================

do $$
begin
  if to_regclass('public.clinic_subscription') is null
     or to_regprocedure('app_private.require_super_admin()') is null
     or to_regprocedure('public.super_admin_create_clinic(text, text)') is null
     or not exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'subscription_payment'
          and column_name = 'payment_demo_method'
     ) then
    raise exception 'Migration 71 needs migrations 33, 68, 69 and 70 first. Nothing was applied.';
  end if;
end
$$;

set lock_timeout = '3s';

-- ---------------------------------------------------------------------------
-- The limits
-- ---------------------------------------------------------------------------
alter table public.subscription_plan
  add column plan_max_clinic_admins   integer check (plan_max_clinic_admins > 0),
  add column plan_max_active_doctors  integer check (plan_max_active_doctors > 0),
  add column plan_max_active_patients integer check (plan_max_active_patients > 0);

comment on column public.subscription_plan.plan_max_clinic_admins is
  'Most Clinic Admins a clinic on this plan may have. Null for Enterprise: '
  'set per agreement on the subscription (migration 71).';
comment on column public.subscription_plan.plan_max_active_doctors is
  'Most active doctors a clinic on this plan may have (migration 71).';
comment on column public.subscription_plan.plan_max_active_patients is
  'Most patients with an active (not deactivated) account (migration 71).';

update public.subscription_plan set
  plan_max_clinic_admins = case plan_code when 'free' then 1 when 'basic' then 2 when 'premium' then 5 end,
  plan_max_active_doctors = case plan_code when 'free' then 1 when 'basic' then 5 when 'premium' then 15 end,
  plan_max_active_patients = case plan_code when 'free' then 10 when 'basic' then 50 when 'premium' then 250 end
where plan_code in ('free', 'basic', 'premium');

alter table public.subscription_plan
  add constraint subscription_plan_limits_rules check (
    case plan_code
      when 'enterprise' then plan_max_clinic_admins is null
                         and plan_max_active_doctors is null
                         and plan_max_active_patients is null
      else plan_max_clinic_admins is not null
       and plan_max_active_doctors is not null
       and plan_max_active_patients is not null
    end
  );

alter table public.clinic_subscription
  add column subscription_max_clinic_admins   integer check (subscription_max_clinic_admins > 0),
  add column subscription_max_active_doctors  integer check (subscription_max_active_doctors > 0),
  add column subscription_max_active_patients integer check (subscription_max_active_patients > 0),
  -- A Basic or Premium month the Super Admin gave without payment.
  add column subscription_complimentary       boolean not null default false,
  -- The Super Admin who assigned this plan, when one did.
  add column subscription_assigned_by_user_id uuid references public.user_account (user_id) on delete set null;

-- Parent rows (accounts) can be deleted (ON DELETE SET NULL): indexed.
create index clinic_subscription_assigned_by
  on public.clinic_subscription (subscription_assigned_by_user_id)
  where subscription_assigned_by_user_id is not null;

comment on column public.clinic_subscription.subscription_complimentary is
  'True for a Basic or Premium month given by the Super Admin without '
  'payment. Never revenue (migration 71).';

alter table public.clinic_subscription
  add constraint clinic_subscription_limits_enterprise_only check (
    plan_code = 'enterprise'
    or (subscription_max_clinic_admins is null
        and subscription_max_active_doctors is null
        and subscription_max_active_patients is null)
  ),
  add constraint clinic_subscription_complimentary_rules check (
    not subscription_complimentary
    or (plan_code in ('basic', 'premium') and subscription_period_end is not null)
  );

-- ---------------------------------------------------------------------------
-- A clinic's limits, usage and the subscription's source
-- ---------------------------------------------------------------------------
-- Limits of the clinic's ACTIVE subscription. Null in a column means "not
-- configured" (an Enterprise row without terms): adding is refused.
create or replace function app_private.clinic_plan_limits(p_clinic_id uuid)
returns table (
  plan_code text,
  plan_name text,
  max_clinic_admins integer,
  max_active_doctors integer,
  max_active_patients integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.plan_code, p.plan_name,
         coalesce(s.subscription_max_clinic_admins, p.plan_max_clinic_admins),
         coalesce(s.subscription_max_active_doctors, p.plan_max_active_doctors),
         coalesce(s.subscription_max_active_patients, p.plan_max_active_patients)
    from public.clinic_subscription s
    join public.subscription_plan p on p.plan_code = s.plan_code
   where s.clinic_id = p_clinic_id
     and s.subscription_status = 'active'
  union all
  -- A clinic with no active subscription (never expected) is held to Free.
  select p.plan_code, p.plan_name, p.plan_max_clinic_admins, p.plan_max_active_doctors,
         p.plan_max_active_patients
    from public.subscription_plan p
   where p.plan_code = 'free'
     and not exists (
       select 1 from public.clinic_subscription s
        where s.clinic_id = p_clinic_id and s.subscription_status = 'active'
     )
$$;

create or replace function app_private.clinic_plan_usage(p_clinic_id uuid)
returns table (clinic_admins integer, active_doctors integer, active_patients integer)
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select count(*)::integer
       from public.admin a
       join public.user_account ua on ua.user_id = a.user_id
      where a.clinic_id = p_clinic_id and ua.user_role = 'admin'),
    (select count(*)::integer
       from public.doctor d
      where d.clinic_id = p_clinic_id and d.doc_is_active),
    (select count(*)::integer
       from public.patient p
       join public.doctor d on d.doc_id = p.doc_id
      where d.clinic_id = p_clinic_id and p.pat_status <> 'inactive')
$$;

-- Where a subscription came from, for display. Never decides revenue
-- (revenue stays "paid AND live", migration 69).
--   free | enterprise_agreement | complimentary | paid | paid_test_mode |
--   demo_simulated | unknown
create or replace function app_private.subscription_source(p_subscription_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
           when s.plan_code = 'free' then 'free'
           when s.plan_code = 'enterprise' then 'enterprise_agreement'
           when pay.payment_provider = 'demo_simulator' then 'demo_simulated'
           when pay.payment_provider = 'paymongo' and pay.payment_livemode then 'paid'
           when pay.payment_provider = 'paymongo' then 'paid_test_mode'
           when s.subscription_complimentary then 'complimentary'
           else 'unknown'
         end
    from public.clinic_subscription s
    left join lateral (
      select sp.payment_provider, sp.payment_livemode
        from public.subscription_payment sp
       where sp.subscription_id = s.subscription_id
         and sp.payment_status = 'paid'
       order by sp.payment_paid_at desc nulls last
       limit 1
    ) pay on true
   where s.subscription_id = p_subscription_id
$$;

revoke all on function app_private.clinic_plan_limits(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.clinic_plan_usage(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.subscription_source(uuid) from public, anon, authenticated, service_role;

-- A complimentary month that a payment then extends (paying for the same
-- plan renews the current row, migrations 68 and 70) is no longer
-- complimentary: from that payment on it is a paid subscription, with a
-- renewal date.
create or replace function app_private.paid_payment_ends_complimentary()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.payment_status = 'paid' and new.subscription_id is not null then
    update public.clinic_subscription
       set subscription_complimentary = false,
           subscription_updated_at = now()
     where subscription_id = new.subscription_id
       and subscription_complimentary;
  end if;
  return null;
end;
$$;

revoke all on function app_private.paid_payment_ends_complimentary() from public, anon, authenticated, service_role;

create trigger subscription_payment_ends_complimentary
  after insert or update of payment_status, subscription_id on public.subscription_payment
  for each row execute function app_private.paid_payment_ends_complimentary();

-- ---------------------------------------------------------------------------
-- The check, with its lock
-- ---------------------------------------------------------------------------
-- p_kind: 'clinic_admin' | 'doctor' | 'patient'. Takes the clinic's lock for
-- the rest of the transaction, counts what is committed, and refuses when
-- one more would exceed the limit.
create or replace function app_private.require_plan_capacity(p_clinic_id uuid, p_kind text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_limits record;
  v_usage record;
  v_max integer;
  v_used integer;
  v_noun text;
begin
  if p_clinic_id is null then
    return;
  end if;
  if p_kind not in ('clinic_admin', 'doctor', 'patient') then
    raise exception 'Unknown account kind' using errcode = 'check_violation';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('recoverease.plan_limit:' || p_clinic_id::text, 0));

  select * into v_limits from app_private.clinic_plan_limits(p_clinic_id) limit 1;
  select * into v_usage from app_private.clinic_plan_usage(p_clinic_id);

  if p_kind = 'clinic_admin' then
    v_max := v_limits.max_clinic_admins; v_used := v_usage.clinic_admins;
    v_noun := 'Clinic Admin';
  elsif p_kind = 'doctor' then
    v_max := v_limits.max_active_doctors; v_used := v_usage.active_doctors;
    v_noun := 'active doctor';
  else
    v_max := v_limits.max_active_patients; v_used := v_usage.active_patients;
    v_noun := 'active patient';
  end if;

  if v_max is null then
    raise exception 'This clinic''s % plan has no account limits set yet, so no % can be added. RecoverEase sets them with the agreement.',
      v_limits.plan_name, v_noun
      using errcode = 'raise_exception', hint = 'plan_limit_reached:' || p_kind;
  end if;

  if v_used >= v_max then
    raise exception 'This clinic''s % plan allows % %, and it has %. Upgrade the plan, or deactivate one first.',
      v_limits.plan_name, v_max, v_noun || case when v_max = 1 then '' else 's' end, v_used
      using errcode = 'raise_exception', hint = 'plan_limit_reached:' || p_kind;
  end if;
end;
$$;

revoke all on function app_private.require_plan_capacity(uuid, text) from public, anon, authenticated, service_role;

-- The backstop triggers. Each fires only when the row would become one more
-- counted account in a clinic: an insert, a reactivation, or a move.
--
-- An insert for a user who already has that profile (user_id is unique on
-- each table) is not one more account: it is about to conflict - an
-- `on conflict do nothing` re-run, such as the staging seed's - so it is let
-- through to that conflict rather than refused as if it were new.
create or replace function app_private.enforce_admin_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and exists (select 1 from public.admin a where a.user_id = new.user_id) then
    return new;
  end if;
  if tg_op = 'INSERT' or new.clinic_id is distinct from old.clinic_id then
    perform app_private.require_plan_capacity(new.clinic_id, 'clinic_admin');
  end if;
  return new;
end;
$$;

create or replace function app_private.enforce_doctor_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and exists (select 1 from public.doctor d where d.user_id = new.user_id) then
    return new;
  end if;
  if new.doc_is_active
     and (tg_op = 'INSERT'
          or not old.doc_is_active
          or new.clinic_id is distinct from old.clinic_id) then
    perform app_private.require_plan_capacity(new.clinic_id, 'doctor');
  end if;
  return new;
end;
$$;

create or replace function app_private.enforce_patient_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new_clinic uuid;
begin
  if new.pat_status = 'inactive'
     or (tg_op = 'INSERT' and exists (select 1 from public.patient p where p.user_id = new.user_id)) then
    return new;
  end if;
  select d.clinic_id into v_new_clinic from public.doctor d where d.doc_id = new.doc_id;
  if tg_op = 'INSERT'
     or old.pat_status = 'inactive'
     or v_new_clinic is distinct from (select d.clinic_id from public.doctor d where d.doc_id = old.doc_id) then
    perform app_private.require_plan_capacity(v_new_clinic, 'patient');
  end if;
  return new;
end;
$$;

revoke all on function app_private.enforce_admin_plan_limit() from public, anon, authenticated, service_role;
revoke all on function app_private.enforce_doctor_plan_limit() from public, anon, authenticated, service_role;
revoke all on function app_private.enforce_patient_plan_limit() from public, anon, authenticated, service_role;

-- Named to sort after every existing BEFORE trigger on these tables (they run
-- in name order), so a clinic filled in by an earlier trigger is seen.
create trigger zz_admin_plan_limit
  before insert or update of clinic_id on public.admin
  for each row execute function app_private.enforce_admin_plan_limit();

create trigger zz_doctor_plan_limit
  before insert or update of doc_is_active, clinic_id on public.doctor
  for each row execute function app_private.enforce_doctor_plan_limit();

create trigger zz_patient_plan_limit
  before insert or update of pat_status, doc_id on public.patient
  for each row execute function app_private.enforce_patient_plan_limit();

-- ---------------------------------------------------------------------------
-- Asking first: create-account (service role) and the Super Admin path
-- ---------------------------------------------------------------------------
-- Refuses (P0001, hint plan_limit_reached:<kind>) when the clinic is full,
-- before any login is made.
-- Advisory only: the trigger decides at the insert. For a patient, pass the
-- registering doctor; the clinic is theirs.
create or replace function public.plan_capacity_check(
  p_kind text,
  p_clinic_id uuid default null,
  p_doc_id uuid default null
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_clinic uuid := p_clinic_id;
begin
  if p_doc_id is not null then
    select d.clinic_id into v_clinic from public.doctor d where d.doc_id = p_doc_id;
  end if;
  if v_clinic is null then
    raise exception 'That clinic could not be found' using errcode = 'no_data_found';
  end if;
  perform app_private.require_plan_capacity(v_clinic, p_kind);
  return true;
end;
$$;

comment on function public.plan_capacity_check(text, uuid, uuid) is
  'Refuses (P0001, hint plan_limit_reached:<kind>) when the clinic has no '
  'room for one more clinic_admin, '
  'doctor or patient under its current plan. Service role only, for '
  'create-account before it makes a login (migration 71).';

revoke all on function public.plan_capacity_check(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.plan_capacity_check(text, uuid, uuid) to service_role;

-- Migration 33's pre-check, same signature, now also asking about room for
-- one more Clinic Admin.
create or replace function public.super_admin_check_clinic_for_admin(target_clinic_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform app_private.require_super_admin();
  perform app_private.require_active_clinic(target_clinic_id);
  perform app_private.require_plan_capacity(target_clinic_id, 'clinic_admin');
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- What the signed-in Clinic Admin or doctor sees about their own clinic
-- ---------------------------------------------------------------------------
create or replace function app_private.plan_usage_json(p_clinic_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'plan_code', l.plan_code,
    'plan_name', l.plan_name,
    'limits', jsonb_build_object(
      'clinic_admins', l.max_clinic_admins,
      'active_doctors', l.max_active_doctors,
      'active_patients', l.max_active_patients),
    'usage', jsonb_build_object(
      'clinic_admins', u.clinic_admins,
      'active_doctors', u.active_doctors,
      'active_patients', u.active_patients),
    'can_add', jsonb_build_object(
      'clinic_admin', coalesce(u.clinic_admins < l.max_clinic_admins, false),
      'doctor', coalesce(u.active_doctors < l.max_active_doctors, false),
      'patient', coalesce(u.active_patients < l.max_active_patients, false)),
    'over_limit', coalesce(u.clinic_admins > l.max_clinic_admins, false)
               or coalesce(u.active_doctors > l.max_active_doctors, false)
               or coalesce(u.active_patients > l.max_active_patients, false)
  )
    from (select * from app_private.clinic_plan_limits(p_clinic_id) limit 1) l
    cross join app_private.clinic_plan_usage(p_clinic_id) u
$$;

revoke all on function app_private.plan_usage_json(uuid) from public, anon, authenticated, service_role;

-- The caller's own clinic only (a Clinic Admin or a doctor). Counts, never
-- names. Null for a patient or anyone without a clinic.
create or replace function public.my_clinic_plan_usage()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_clinic uuid;
begin
  select coalesce(
           (select a.clinic_id from public.admin a where a.user_id = (select auth.uid())),
           (select d.clinic_id from public.doctor d where d.user_id = (select auth.uid())))
    into v_clinic;
  if v_clinic is null then
    return null;
  end if;
  return app_private.plan_usage_json(v_clinic);
end;
$$;

comment on function public.my_clinic_plan_usage() is
  'The calling Clinic Admin''s or doctor''s own clinic: plan, limits, active '
  'account counts and whether one more of each may be added. No names '
  '(migration 71).';

revoke all on function public.my_clinic_plan_usage() from public, anon;
grant execute on function public.my_clinic_plan_usage() to authenticated;

-- ---------------------------------------------------------------------------
-- The Super Admin assigns a plan
-- ---------------------------------------------------------------------------
-- Free; Basic or Premium as a complimentary month; or Enterprise with its
-- agreed monthly price and limits. Never makes a payment row, so it is never
-- revenue. A clinic whose current subscription is backed by a paid payment
-- and still running is never given a complimentary month over it; moving it
-- to Free or Enterprise needs p_replace_paid = true (the console asks first).
create or replace function public.super_admin_assign_clinic_plan(
  p_clinic_id uuid,
  p_plan_code text,
  p_agreed_price_centavos bigint default null,
  p_max_clinic_admins integer default null,
  p_max_active_doctors integer default null,
  p_max_active_patients integer default null,
  p_replace_paid boolean default false
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_caller uuid := app_private.require_super_admin();
  v_current public.clinic_subscription;
  v_paid_running boolean := false;
  v_new uuid;
begin
  if p_plan_code is null or p_plan_code not in ('free', 'basic', 'premium', 'enterprise') then
    raise exception 'Choose Free, Basic, Premium or Enterprise' using errcode = 'check_violation';
  end if;
  perform 1 from public.clinic c where c.clinic_id = p_clinic_id for share;
  if not found then
    raise exception 'That clinic could not be found' using errcode = 'no_data_found';
  end if;

  if p_plan_code = 'enterprise' then
    if coalesce(p_agreed_price_centavos, 0) <= 0 then
      raise exception 'Enter the agreed monthly price for Enterprise' using errcode = 'check_violation';
    end if;
    if coalesce(p_max_clinic_admins, 0) not between 1 and 1000
       or coalesce(p_max_active_doctors, 0) not between 1 and 10000
       or coalesce(p_max_active_patients, 0) not between 1 and 1000000 then
      raise exception 'Enter Enterprise limits for Clinic Admins, active doctors and active patients (each at least 1)'
        using errcode = 'check_violation';
    end if;
  elsif p_agreed_price_centavos is not null or p_max_clinic_admins is not null
        or p_max_active_doctors is not null or p_max_active_patients is not null then
    raise exception 'Only Enterprise takes an agreed price and limits' using errcode = 'check_violation';
  end if;

  select * into v_current
    from public.clinic_subscription s
   where s.clinic_id = p_clinic_id and s.subscription_status = 'active'
   for update;

  if v_current.subscription_id is not null then
    v_paid_running := v_current.plan_code in ('basic', 'premium')
      and coalesce(v_current.subscription_period_end > now(), false)
      and exists (
        select 1 from public.subscription_payment sp
         where sp.subscription_id = v_current.subscription_id
           and sp.payment_status = 'paid'
      );
  end if;

  if v_paid_running and p_plan_code in ('basic', 'premium') then
    raise exception 'This clinic has a paid % subscription running until %. A complimentary month cannot replace it.',
      initcap(v_current.plan_code), to_char(v_current.subscription_period_end at time zone 'Asia/Manila', 'DD Mon YYYY')
      using errcode = 'object_not_in_prerequisite_state';
  end if;
  if v_paid_running and not coalesce(p_replace_paid, false) then
    raise exception 'This clinic has a paid % subscription running until %. Confirm that it should end now.',
      initcap(v_current.plan_code), to_char(v_current.subscription_period_end at time zone 'Asia/Manila', 'DD Mon YYYY')
      using errcode = 'object_not_in_prerequisite_state', hint = 'replace_paid_required';
  end if;

  if v_current.subscription_id is not null and p_plan_code = 'free' and v_current.plan_code = 'free' then
    return v_current.subscription_id;
  end if;

  if v_current.subscription_id is not null then
    update public.clinic_subscription
       set subscription_status = 'replaced',
           subscription_period_end = greatest(now(), subscription_period_start + interval '1 second'),
           subscription_updated_at = now()
     where subscription_id = v_current.subscription_id;
  end if;

  insert into public.clinic_subscription (
    clinic_id, plan_code, subscription_status, subscription_billing_interval,
    subscription_period_start, subscription_period_end,
    subscription_agreed_price_centavos,
    subscription_max_clinic_admins, subscription_max_active_doctors, subscription_max_active_patients,
    subscription_complimentary, subscription_assigned_by_user_id)
  values (
    p_clinic_id, p_plan_code, 'active',
    case p_plan_code when 'free' then 'forever' when 'enterprise' then 'custom' else 'month' end,
    now(),
    case when p_plan_code in ('basic', 'premium') then now() + interval '1 month' end,
    case when p_plan_code = 'enterprise' then p_agreed_price_centavos end,
    case when p_plan_code = 'enterprise' then p_max_clinic_admins end,
    case when p_plan_code = 'enterprise' then p_max_active_doctors end,
    case when p_plan_code = 'enterprise' then p_max_active_patients end,
    p_plan_code in ('basic', 'premium'),
    v_caller)
  returning subscription_id into v_new;

  insert into public.audit_log (
    user_id, audit_log_action, audit_log_entity, audit_log_entity_id, audit_log_details)
  values (
    v_caller, 'assign_plan', 'clinic_subscription', v_new,
    jsonb_build_object(
      'clinic_id', p_clinic_id,
      'plan_code', p_plan_code,
      'complimentary', p_plan_code in ('basic', 'premium'),
      'replaced_plan_code', v_current.plan_code,
      'replaced_paid', v_paid_running));

  return v_new;
end;
$$;

comment on function public.super_admin_assign_clinic_plan(uuid, text, bigint, integer, integer, integer, boolean) is
  'Puts a clinic on Free, a complimentary one-month Basic or Premium, or '
  'Enterprise with its agreed price and limits. No payment, never revenue. '
  'Refuses a complimentary month over a running paid subscription. Super '
  'Admin only; audited (migration 71).';

revoke all on function public.super_admin_assign_clinic_plan(uuid, text, bigint, integer, integer, integer, boolean) from public, anon;
grant execute on function public.super_admin_assign_clinic_plan(uuid, text, bigint, integer, integer, integer, boolean) to authenticated;

-- New clinic with its plan, in one transaction.
create or replace function public.super_admin_create_clinic_with_plan(
  p_clinic_name text,
  p_clinic_timezone text,
  p_plan_code text default 'free',
  p_agreed_price_centavos bigint default null,
  p_max_clinic_admins integer default null,
  p_max_active_doctors integer default null,
  p_max_active_patients integer default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_clinic uuid;
begin
  perform app_private.require_super_admin();
  if coalesce(p_plan_code, '') not in ('free', 'basic', 'premium', 'enterprise') then
    raise exception 'Choose the clinic''s subscription plan' using errcode = 'check_violation';
  end if;
  select c.clinic_id into v_clinic
    from public.super_admin_create_clinic(p_clinic_name, p_clinic_timezone) c;
  if p_plan_code <> 'free' then
    perform public.super_admin_assign_clinic_plan(
      v_clinic, p_plan_code, p_agreed_price_centavos,
      p_max_clinic_admins, p_max_active_doctors, p_max_active_patients, false);
  end if;
  return v_clinic;
end;
$$;

comment on function public.super_admin_create_clinic_with_plan(text, text, text, bigint, integer, integer, integer) is
  'Creates a clinic and puts it on the chosen plan in one transaction. Super '
  'Admin only (migration 71).';

revoke all on function public.super_admin_create_clinic_with_plan(text, text, text, bigint, integer, integer, integer) from public, anon;
grant execute on function public.super_admin_create_clinic_with_plan(text, text, text, bigint, integer, integer, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- The Super Admin's clinic directory and clinic details
-- ---------------------------------------------------------------------------
create or replace function app_private.subscription_json(p_subscription_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'subscription_id', s.subscription_id,
    'plan_code', s.plan_code,
    'plan_name', p.plan_name,
    'status', s.subscription_status,
    'source', app_private.subscription_source(s.subscription_id),
    'complimentary', s.subscription_complimentary,
    'billing_interval', s.subscription_billing_interval,
    'price_centavos', case when s.plan_code = 'enterprise'
                           then s.subscription_agreed_price_centavos
                           else p.plan_price_centavos end,
    'period_start', s.subscription_period_start,
    'period_end', s.subscription_period_end,
    -- A paid month renews only when paid again; its renewal date is its end.
    'renewal_date', case when s.plan_code in ('basic', 'premium') and not s.subscription_complimentary
                         then s.subscription_period_end end,
    'remaining_days', case when s.subscription_status = 'active' and s.subscription_period_end is not null
                           then greatest(0, ceil(extract(epoch from (s.subscription_period_end - now())) / 86400))::integer end,
    'created_at', s.subscription_created_at
  )
    from public.clinic_subscription s
    join public.subscription_plan p on p.plan_code = s.plan_code
   where s.subscription_id = p_subscription_id
$$;

revoke all on function app_private.subscription_json(uuid) from public, anon, authenticated, service_role;

create or replace function public.super_admin_clinic_directory()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_this_month date := date_trunc('month', now() at time zone 'Asia/Manila')::date;
  v_clinics jsonb;
begin
  perform app_private.require_super_admin();

  select coalesce(jsonb_agg(x.item order by lower(x.clinic_name), x.clinic_id), '[]'::jsonb)
    into v_clinics
    from (
      select c.clinic_id, c.clinic_name,
             jsonb_build_object(
               'clinic_id', c.clinic_id,
               'clinic_name', c.clinic_name,
               'clinic_status', c.clinic_status,
               'clinic_timezone', c.clinic_timezone,
               'clinic_created_at', c.clinic_created_at,
               'subscription', (select app_private.subscription_json(s.subscription_id)
                                  from public.clinic_subscription s
                                 where s.clinic_id = c.clinic_id and s.subscription_status = 'active'),
               'plan_usage', app_private.plan_usage_json(c.clinic_id)
             ) as item
        from public.clinic c
    ) x;

  return jsonb_build_object(
    'summary', jsonb_build_object(
      'total_clinics', (select count(*) from public.clinic),
      'active_clinics', (select count(*) from public.clinic where clinic_status = 'active'),
      -- Paid = the current subscription is backed by a PayMongo LIVE payment.
      -- Never a complimentary month, a demo simulation or a test-mode payment.
      'active_paid_subscribers', (
        select count(*) from public.clinic_subscription s
         where s.subscription_status = 'active'
           and app_private.subscription_source(s.subscription_id) = 'paid'),
      'complimentary', (
        select count(*) from public.clinic_subscription s
         where s.subscription_status = 'active' and s.subscription_complimentary),
      'over_limit', (select count(*) from jsonb_array_elements(v_clinics) e
                      where (e -> 'plan_usage' ->> 'over_limit')::boolean),
      'by_plan', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'code', p.plan_code,
                 'name', p.plan_name,
                 'price_centavos', p.plan_price_centavos,
                 'billing_interval', p.plan_billing_interval,
                 'subscribers', (select count(*) from public.clinic_subscription s
                                  where s.subscription_status = 'active' and s.plan_code = p.plan_code)
               ) order by p.plan_sort_order), '[]'::jsonb)
          from public.subscription_plan p),
      -- Verified live revenue only, as migration 69.
      'revenue', jsonb_build_object(
        'currency', 'PHP',
        'lifetime_centavos', (
          select coalesce(sum(payment_amount_centavos), 0) from public.subscription_payment
           where payment_status = 'paid' and payment_livemode and payment_provider = 'paymongo'),
        'this_month_centavos', (
          select coalesce(sum(payment_amount_centavos), 0) from public.subscription_payment
           where payment_status = 'paid' and payment_livemode and payment_provider = 'paymongo'
             and (payment_paid_at at time zone 'Asia/Manila') >= v_this_month))
    ),
    'clinics', v_clinics,
    'generated_at', now()
  );
end;
$$;

comment on function public.super_admin_clinic_directory() is
  'Every clinic with its current subscription, limits and active-account '
  'counts, plus platform summary figures. Counts only: no doctor or patient '
  'name, nothing clinical. Super Admin only (migration 71).';

revoke all on function public.super_admin_clinic_directory() from public, anon;
grant execute on function public.super_admin_clinic_directory() to authenticated;

create or replace function public.super_admin_clinic_detail(p_clinic_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_clinic public.clinic;
begin
  perform app_private.require_super_admin();
  select * into v_clinic from public.clinic c where c.clinic_id = p_clinic_id;
  if not found then
    raise exception 'That clinic could not be found' using errcode = 'no_data_found';
  end if;

  return jsonb_build_object(
    'clinic', jsonb_build_object(
      'clinic_id', v_clinic.clinic_id,
      'clinic_name', v_clinic.clinic_name,
      'clinic_status', v_clinic.clinic_status,
      'clinic_timezone', v_clinic.clinic_timezone,
      'clinic_created_at', v_clinic.clinic_created_at),
    -- Clinic Admin contacts: the only people named here.
    'clinic_admins', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'admin_id', a.admin_id,
               'first_name', a.admin_first_name,
               'last_name', a.admin_last_name,
               'email', ua.user_email,
               'created_at', a.admin_created_at
             ) order by a.admin_created_at), '[]'::jsonb)
        from public.admin a
        join public.user_account ua on ua.user_id = a.user_id
       where a.clinic_id = p_clinic_id and ua.user_role = 'admin'),
    'subscription', (select app_private.subscription_json(s.subscription_id)
                       from public.clinic_subscription s
                      where s.clinic_id = p_clinic_id and s.subscription_status = 'active'),
    'plan_usage', app_private.plan_usage_json(p_clinic_id),
    'history', (
      select coalesce(jsonb_agg(app_private.subscription_json(s.subscription_id)
                                order by s.subscription_created_at desc), '[]'::jsonb)
        from public.clinic_subscription s
       where s.clinic_id = p_clinic_id),
    'payments', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'payment_id', sp.payment_id,
               'plan_code', sp.plan_code,
               'plan_name', sp.plan_name_snapshot,
               'amount_centavos', sp.payment_amount_centavos,
               'currency', sp.payment_currency,
               'status', sp.payment_status,
               'provider', sp.payment_provider,
               'livemode', sp.payment_livemode,
               'method', sp.payment_demo_method,
               'created_at', sp.payment_created_at,
               'paid_at', sp.payment_paid_at
             ) order by sp.payment_created_at desc), '[]'::jsonb)
        from public.subscription_payment sp
       where sp.clinic_id = p_clinic_id),
    'generated_at', now()
  );
end;
$$;

comment on function public.super_admin_clinic_detail(uuid) is
  'One clinic for the Super Admin: details, Clinic Admin contacts, current '
  'subscription with source and dates, limits against active-account '
  'counts, subscription history and payments. No doctor or patient name, '
  'nothing clinical. Super Admin only (migration 71).';

revoke all on function public.super_admin_clinic_detail(uuid) from public, anon;
grant execute on function public.super_admin_clinic_detail(uuid) to authenticated;

reset lock_timeout;
