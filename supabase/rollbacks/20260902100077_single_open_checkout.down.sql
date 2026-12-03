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

-- The quote as migration 68 left it.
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
