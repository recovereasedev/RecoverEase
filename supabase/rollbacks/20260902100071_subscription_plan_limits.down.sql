-- ===========================================================================
-- Rollback of migration 71 (subscription plan limits)
-- ===========================================================================
-- Removes the limits, the triggers and the Super Admin directory functions,
-- and restores migration 33's pre-check. Roll back migration 72 first if it
-- is applied (it does not depend on 71, but release them together).
--
-- Refuses while a complimentary or Enterprise-with-limits subscription is
-- ACTIVE: without 71's columns such a row would silently become an
-- ordinary paid-looking Basic/Premium month or an Enterprise row without its
-- terms. End or reassign those first. Past (expired/replaced) complimentary
-- rows lose their flag; the audit log keeps the assignment.
-- ===========================================================================

do $$
begin
  if exists (
    select 1 from public.clinic_subscription
     where subscription_status = 'active'
       and (subscription_complimentary or subscription_max_clinic_admins is not null)
  ) then
    raise exception 'A complimentary or Enterprise-with-limits subscription is active; end or reassign it before rolling back migration 71. Nothing was changed.';
  end if;
end
$$;

set lock_timeout = '3s';

drop trigger if exists zz_admin_plan_limit on public.admin;
drop trigger if exists zz_doctor_plan_limit on public.doctor;
drop trigger if exists zz_patient_plan_limit on public.patient;
drop trigger if exists subscription_payment_ends_complimentary on public.subscription_payment;

drop function if exists public.super_admin_clinic_detail(uuid);
drop function if exists public.super_admin_clinic_directory();
drop function if exists public.super_admin_create_clinic_with_plan(text, text, text, bigint, integer, integer, integer);
drop function if exists public.super_admin_assign_clinic_plan(uuid, text, bigint, integer, integer, integer, boolean);
drop function if exists public.my_clinic_plan_usage();
drop function if exists public.plan_capacity_check(text, uuid, uuid);
drop function if exists app_private.subscription_json(uuid);
drop function if exists app_private.plan_usage_json(uuid);
drop function if exists app_private.enforce_patient_plan_limit();
drop function if exists app_private.enforce_doctor_plan_limit();
drop function if exists app_private.enforce_admin_plan_limit();
drop function if exists app_private.require_plan_capacity(uuid, text);
drop function if exists app_private.paid_payment_ends_complimentary();
drop function if exists app_private.subscription_source(uuid);
drop function if exists app_private.clinic_plan_usage(uuid);
drop function if exists app_private.clinic_plan_limits(uuid);

-- Migration 33's pre-check, as it was.
create or replace function public.super_admin_check_clinic_for_admin(target_clinic_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app_private.require_super_admin();
  perform app_private.require_active_clinic(target_clinic_id);
  return true;
end;
$$;

alter table public.clinic_subscription
  drop constraint if exists clinic_subscription_complimentary_rules,
  drop constraint if exists clinic_subscription_limits_enterprise_only,
  drop column if exists subscription_assigned_by_user_id,
  drop column if exists subscription_complimentary,
  drop column if exists subscription_max_active_patients,
  drop column if exists subscription_max_active_doctors,
  drop column if exists subscription_max_clinic_admins;

alter table public.subscription_plan
  drop constraint if exists subscription_plan_limits_rules,
  drop column if exists plan_max_active_patients,
  drop column if exists plan_max_active_doctors,
  drop column if exists plan_max_clinic_admins;

reset lock_timeout;
