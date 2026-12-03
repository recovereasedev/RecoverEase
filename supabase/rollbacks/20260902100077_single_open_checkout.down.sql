-- Rollback for migration 77: billing_record_checkout as migration 68 defined it.
-- Safe at any time: it only removes the one-open-checkout check.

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
