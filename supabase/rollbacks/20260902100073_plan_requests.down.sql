-- ===========================================================================
-- Rollback of migration 73 (Basic and Premium plan requests)
-- ===========================================================================
-- Refuses while any request exists: they record clinics' requests and the
-- Super Admin's decisions, and dropping them must be a deliberate decision
-- (export them first). Subscriptions an approval created are migration 71's
-- and stay. Roll back 73 before 72 and 71.
-- ===========================================================================

do $$
begin
  if exists (select 1 from public.plan_request) then
    raise exception 'Plan requests exist; export and remove them deliberately before rolling back migration 73. Nothing was changed.';
  end if;
end
$$;

set lock_timeout = '3s';

drop function if exists public.super_admin_decline_plan_request(uuid, text);
drop function if exists public.super_admin_approve_plan_request(uuid, text, boolean);
drop function if exists public.super_admin_mark_plan_requests_seen();
drop function if exists public.super_admin_plan_request_unread_count();
drop function if exists public.super_admin_plan_requests();
drop function if exists public.clinic_admin_plan_requests();
drop function if exists public.clinic_admin_withdraw_plan_request(uuid);
drop function if exists public.clinic_admin_request_plan(text, text);
drop function if exists app_private.plan_request_json(uuid);
drop function if exists app_private.plan_request_replacement(uuid);
drop function if exists app_private.plan_request_text(text);

drop table if exists public.plan_request;

reset lock_timeout;
