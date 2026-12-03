-- Migration 77: one open PayMongo checkout per clinic at a time.
--
-- Pay Now (Clinic Admin -> System Settings -> Subscription) lets a clinic pay
-- for its next month at any time. billing_apply_paid_checkout (migration 68)
-- already applies each payment exactly once and extends the running period
-- from its end. What it could not stop is a double click or a second tab
-- opening two checkouts for the same renewal, both paid.
--
-- billing_record_checkout now:
--   * locks the clinic's row, so two checkouts recorded at the same moment
--     are taken one after the other;
--   * refuses while the clinic has a PayMongo checkout still pending that was
--     opened in the last 30 minutes. The Edge Function expires the new
--     PayMongo session when recording fails, so nothing can be paid on it.
--
-- A checkout abandoned for longer than 30 minutes no longer blocks. If it is
-- paid after all it still applies once and buys a further month - money is
-- never lost and the subscription never overlaps.
--
-- billing_checkout_quote now also refuses a clinic on an active Enterprise
-- agreement (check_violation), so a PayMongo purchase of Basic or Premium can
-- never replace that agreement. The Edge Function quotes before it creates a
-- PayMongo session, and billing_record_checkout quotes again, so neither step
-- goes ahead. The demo simulator already refused Enterprise (migration 70).
--
-- The demo simulator (migration 70) is untouched: it records nothing pending.
--
-- Rollback: supabase/rollbacks/20260902100077_single_open_checkout.down.sql

-- The quote (migration 68's body, with the Enterprise refusal added). Its
-- grants are kept by create or replace: service_role only.
create or replace function public.billing_checkout_quote(
  p_user_id uuid,
  p_plan_code text
)
returns table (
  clinic_id uuid,
  plan_code text,
  plan_name text,
  amount_centavos bigint,
  currency text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_clinic uuid;
begin
  select a.clinic_id into v_clinic
    from public.admin a
    join public.user_account ua on ua.user_id = a.user_id
    join public.clinic c on c.clinic_id = a.clinic_id
   where a.user_id = p_user_id
     and ua.user_role = 'admin'
     and c.clinic_status = 'active';

  if v_clinic is null then
    raise exception 'Only a Clinic Admin of an active clinic can subscribe'
      using errcode = 'insufficient_privilege';
  end if;

  -- An Enterprise agreement is changed with RecoverEase, never replaced by an
  -- online purchase (as the demo simulator already refuses, migration 70).
  -- billing_record_checkout quotes through here, so both are refused.
  if exists (
    select 1 from public.clinic_subscription s
     where s.clinic_id = v_clinic
       and s.subscription_status = 'active'
       and s.plan_code = 'enterprise'
  ) then
    raise exception 'An Enterprise agreement is changed with RecoverEase, not here'
      using errcode = 'check_violation';
  end if;

  if p_plan_code is null or p_plan_code not in ('basic', 'premium') then
    raise exception 'Only Basic or Premium can be bought online'
      using errcode = 'check_violation';
  end if;

  return query
    select v_clinic, p.plan_code, p.plan_name, p.plan_price_centavos, p.plan_currency
      from public.subscription_plan p
     where p.plan_code = p_plan_code
       and p.plan_price_centavos > 0;
end;
$$;

create or replace function public.billing_record_checkout(
  p_user_id uuid,
  p_plan_code text,
  p_checkout_id text,
  p_payment_intent_id text
)
returns public.subscription_payment
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quote record;
  v_row public.subscription_payment;
begin
  select * into v_quote from public.billing_checkout_quote(p_user_id, p_plan_code);
  if v_quote is null or v_quote.clinic_id is null then
    raise exception 'That plan has no price' using errcode = 'check_violation';
  end if;
  if p_checkout_id is null or p_checkout_id !~ '^cs_[A-Za-z0-9]+$' then
    raise exception 'Not a PayMongo checkout id' using errcode = 'check_violation';
  end if;

  -- One checkout at a time per clinic.
  perform 1 from public.clinic where clinic_id = v_quote.clinic_id for update;
  if exists (
    select 1
      from public.subscription_payment
     where clinic_id = v_quote.clinic_id
       and payment_provider = 'paymongo'
       and payment_status = 'pending'
       and payment_created_at > now() - interval '30 minutes'
  ) then
    raise exception 'A payment is already in progress. Finish it, or try again in a few minutes.'
      using errcode = 'unique_violation';
  end if;

  insert into public.subscription_payment
    (clinic_id, plan_code, plan_name_snapshot, payment_amount_centavos, payment_currency,
     provider_checkout_id, provider_payment_intent_id, created_by_user_id)
  values
    (v_quote.clinic_id, v_quote.plan_code, v_quote.plan_name, v_quote.amount_centavos,
     v_quote.currency, p_checkout_id, p_payment_intent_id, p_user_id)
  returning * into v_row;

  return v_row;
end;
$$;
revoke all on function public.billing_record_checkout(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.billing_record_checkout(uuid, text, text, text) to service_role;
