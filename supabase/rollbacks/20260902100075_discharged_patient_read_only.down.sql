-- ===========================================================================
-- Rollback of migration 75 (a discharged patient's account is read-only)
-- ===========================================================================
-- Removes the four guard triggers and their function. No data is touched:
-- discharged patients can write their profile, doses and chat again, as
-- they could under 63 and 74.
-- ===========================================================================

set lock_timeout = '3s';

drop trigger if exists chat_message_guard_discharged_write on public.chat_message;
drop trigger if exists chat_session_guard_discharged_write on public.chat_session;
drop trigger if exists medication_log_guard_discharged_write on public.medication_log;
drop trigger if exists patient_guard_discharged_write on public.patient;
drop function if exists public.patient_guard_discharged_write();

reset lock_timeout;
