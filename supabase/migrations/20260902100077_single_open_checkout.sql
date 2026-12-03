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
-- The demo simulator (migration 70) is untouched: it records nothing pending.
--
-- Rollback: supabase/rollbacks/20260902100077_single_open_checkout.down.sql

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
