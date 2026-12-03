# Patient lifecycle, announcements, Pay Now and appointment requests — Implementation Plan

> **For agentic workers:** executed natively (executing-plans) by the coordinating session. Database work (migrations 74–77, `database.types.ts`, notification constraints) has ONE writer. Steps use `- [ ]`.

**Goal:** Six requirements from Kean's brief of 2026-12-03, built on main `7ca1373`, branch `feat/patient-lifecycle-billing-appointments`.

**Architecture:** Server-side rules live in four additive migrations (74–77), each with a `supabase/rollbacks/*.down.sql` and a catalog-equality rollback test. Frontend changes follow the database rules: hiding a button is never the control.

**Tech stack:** Supabase Postgres (tested in PGlite via `tests/db/helpers/database.ts`), React + TanStack Query, Vitest, Playwright with `e2e/support/supabase-stub.ts`, Deno Edge Functions.

**Spec:** Kean's brief in the session transcript (six features, sections 3–8).

## Global constraints

- No production access. The Supabase MCP tools target production and are not used. Types come from `npm run db:types` (PGlite).
- Nothing is deployed. No migration is applied, no Edge Function is deployed, no environment variables are changed, and PayMongo stays in test mode only.
- Migrations are additive. Existing rows keep their meaning.
- Every SECURITY DEFINER function sets `search_path = ''` and has explicit revoke/grant statements.
- DB test suites run one file at a time, because PGlite can run out of memory.

## Audit facts that the plan depends on

- Migration 63 already provides `app_private.patient_care_is_discharged(pat, hold)` and blocks writes to care records and recovery logs.
- These write paths are still open after discharge:
  - the patient's own `patient` row (`patient_update`)
  - `medication_log` patient update (mark dose)
  - `chat_session` insert/update and `chat_message` insert
  - the `chatbot-reply` Edge Function (service role)
- `notification` has soft `notification_appointment_id` (migration 53, deliberately no FK). It has no announcement reference. The CHECK constraints `notification_source_known` and `notification_source_shape` list the allowed sources. `notification_update_own` allows any column to be updated.
- An announcement is published when `announcement_published_at` is non-null, and the client sets that time (clinic admin and doctor). Patient SELECT policy is `announcement_select_published` (migration 36). There is no detail route and realtime is not used anywhere.
- `appointment_status` = scheduled/confirmed/completed/cancelled/no_show. Here 'confirmed' means "the patient confirmed attendance". Only patients (own record) and doctors (`is_my_patient`) may insert. Reminders are selected in three places: the `dispatch_appointment_reminders` dispatcher, `app_private.push_source_is_current`, and `src/features/reminders/reminder-items.ts`.
- `billing_apply_paid_checkout`: a same-plan payment extends from `greatest(period_end, paid_at)`; a different plan replaces the subscription immediately. Idempotency comes from the unique checkout and payment ids plus the webhook event primary key. Checkout uses `payment_method_types: ['card']` (`supabase/functions/_shared/paymongo.ts:72`). The demo simulator (`clinic_admin_simulate_demo_payment`) supports `qr_wallet` and `card`. Its same-plan path is also an advance renewal.
- PayMongo Checkout `payment_method_types` values, from docs.paymongo.com/reference/create-a-checkout: `card`, `qrph`, `gcash`, `paymaya`, `grab_pay`, `shopee_pay`, `dob`, `dob_ubp`, `brankas_*`, `billease`.

## Decisions

1. **Registered filter: not built.** No genuine registration-status source exists:
   - `pat_created_at` is the creation date.
   - `pat_consent_at` records consent, not registration.
   - `must_change_password` lives in auth `app_metadata`, which doctors cannot read.
   - The `initial_password_setup` audit event is admin-only and missing for older accounts.

   Reported as a missing business definition.
2. **Ready for Discharge: not built.** It exists only in superseded migration 57. The current lifecycle is `in_care | discharged`.
3. **What a discharged patient may still change on their own row:** only `pat_consent_at` (so ConsentGate cannot lock them out) and `pat_reminder_is_enabled` / `pat_reminder_preferred_time` (a notification preference).
4. **Announcement notification policy:** one notification per patient per announcement, ever.
   - A partial unique index on (user_id, announcement_id) plus `on conflict do nothing`.
   - Editing, unpublishing, republishing or retrying never notifies again.
   - The server stamps `announcement_published_at = now()` on null → non-null.
5. **Announcement audience** mirrors the patient SELECT policy:
   - Clinic Admin announcement → every patient of that clinic.
   - Doctor announcement → that doctor's patients, while the doctor is active.
   - Platform announcement (clinic NULL) → no fan-out. The platform audience rule, "everyone signed in can read it", is unchanged and does not become a clinic notification.
   - Discharged patients and inactive accounts are included.
6. **Notification links:** add `notification_announcement_id uuid references announcement on delete cascade`. Keep migration 53's soft `notification_appointment_id`, because its rationale still holds: reminder rows outlive nothing, and appointments are never deleted. New sources are `announcement_published`, `appointment_request` and `appointment_request_decision`, with `notification_purpose` NULL, so the push queue is untouched. Patients may update only `notification_is_read` (column grant).
7. **Pay Now:**
   - Shown only for an active, non-complimentary Basic/Premium subscription with a period end. It is hidden for Free, Enterprise and complimentary rows.
   - It renews the current plan code. Routing order is demo simulator → PayMongo checkout → hidden, the same as the plan card.
   - Methods: `card` → `['card']`; `qr_wallet` → `['qrph','gcash','paymaya','grab_pay']`. `shopee_pay` is excluded because the docs disagree on its identifier. Any other value is rejected (400).
   - No database migration is needed. The advance period is the existing same-plan branch, pinned by new tests.
8. **Appointment requests:** a separate field, so `appointment_status` keeps its meaning.
   - `appointment_request_status` enum pending/confirmed/declined, default 'confirmed'. Existing rows are backfilled to confirmed.
   - `appointment_requested_by` (user id) and `appointment_request_recipient` ('patient'|'doctor').
   - `appointment_request_responded_by` and `appointment_request_responded_at`.
   - A BEFORE INSERT trigger forces pending for any `authenticated` insert. Service and seed inserts stay confirmed.
   - Decisions are made only through `respond_appointment_request(appointment_id, decision)`. Direct client writes to the request columns are refused.
   - A decline also sets `appointment_status='cancelled'` (frees the slot). The cancellation notice skips declined rows.
   - When the patient confirms a doctor's request, attendance is also set to 'confirmed'.
   - While a request is pending, attendance-confirm, complete, no_show and reschedule are refused.
   - Reminders require a confirmed request in all three places.

## Tasks

### Task 1: migration 74, shared notification links
- Files: `supabase/migrations/20260902100074_notification_links.sql`, `supabase/rollbacks/20260902100074_notification_links.down.sql`, `tests/db/notification-links.test.ts`.
- Tests (fail first):
  - the column exists with FK cascade;
  - the new sources pass the CHECK constraints only with the right tag columns;
  - a patient can mark their notification read;
  - a patient cannot change `notification_message`, `notification_announcement_id`, `notification_appointment_id` or `user_id`;
  - a patient cannot read another user's notifications;
  - the rollback restores the catalog.

### Task 2: migration 75, discharged patient read-only
- Files: `…075_discharged_patient_read_only.sql` + down, `tests/db/discharged-read-only.test.ts`, update `tests/db/patient-care-lifecycle.test.ts:264` (it now expects denial; deliberate flip).
- Trigger `app_private.patient_guard_discharged_write()`:
  - fires when `auth.uid()` is the row's patient user (so it also catches SECURITY DEFINER RPCs called by the patient);
  - calls `patient_care_is_discharged(pat, true)` and raises `check_violation` 'CARE_ENDED_READ_ONLY';
  - covers `patient` UPDATE (allowlist in decision 3), `medication_log` UPDATE, `chat_session` INSERT/UPDATE and `chat_message` INSERT.
- Tests:
  - every blocked write fails;
  - reads still work;
  - booking an appointment, the reschedule request and marking a notification read still work;
  - consent and reminder preferences can be updated;
  - after the doctor reopens care, writes work again;
  - doctor writes are unaffected;
  - rollback.
- `chatbot-reply`: refuse (403 `care_ended`) when `pat_care_status='discharged'`, with a unit test.
- Frontend: gate "mark taken", chat send and profile edit on `isDischarged(usePatientCare(...))`, and invalidate patient-care queries on reopen.

### Task 3: doctor patient filters (frontend only)
- Files: `src/features/patients/patient-filters.ts` (pure), `doctor-patients-page.tsx`, `tests/unit/doctor-patient-filters.test.ts(x)`, an e2e case in `e2e/clinician-and-admin.spec.ts`, plus fixtures (an inactive patient and a discharged patient).
- `filterPatients(patients, { search, account: 'all'|'active'|'inactive', care: 'all'|'in_care'|'discharged' })`.
- UI: `Field`+`Select`, "Clear filters", a "Showing X of Y" count and an empty state. No new table column.

### Task 4: migration 76, announcement notifications, latest card, detail route
- DB: a BEFORE trigger stamps the server publish time. An AFTER INSERT / UPDATE OF published_at trigger fans out when the value goes null → non-null. Add `announcement` to `supabase_realtime` only if the publication exists.
- Tests:
  - clinic audience;
  - doctor audience;
  - another clinic's patient excluded;
  - discharged patient included;
  - drafts produce nothing;
  - editing produces nothing;
  - unpublish then republish produces no duplicate;
  - re-running the update produces nothing;
  - the message contains the title and preview;
  - `notification_announcement_id` is set;
  - rollback.
- Frontend:
  - `fetchLatestAnnouncement()` (published only, ordered by published_at desc, limit 1);
  - `LatestAnnouncementCard` on the patient dashboard, rendered only when an announcement exists;
  - route `/patient/announcements/:announcementId`;
  - `useAnnouncementRealtime()` (channel with `removeChannel` cleanup, invalidates `queryKeys.announcements.all`) plus a 60 s `refetchInterval` fallback;
  - the notification row links to the announcement or appointment from its structured id.

### Task 5: Pay Now
- `_shared/paymongo.ts`: `CheckoutMethod = 'card'|'qr_wallet'`, `paymentMethodTypesFor(method)`, `buildCheckoutBody(..., method)`.
- Handler `validateRequest` accepts an optional `method` (default card) and rejects unknown values.
- `src/features/billing`: a Pay Now button plus a method dialog in `clinic-subscription-section.tsx`, with eligibility in a pure `payNowEligibility(subscription, availability)`.
- Tests:
  - unit: the method mapping, rejection of an unknown method, the body has the right types, and Pay Now visibility for paid basic/premium, free, enterprise and complimentary;
  - DB: an early renewal keeps the period start and extends from the old end; a duplicate payment event changes nothing; a failed or cancelled payment changes nothing; two paid checkouts for the same plan each add exactly one month and leave one active row.

### Task 6: migration 77, appointment requests
- DB as in decision 8. Notifications: `appointment_request` to the recipient on insert, and `appointment_request_decision` to both parties on decision, with `notification_appointment_id` set. Each is inserted once, guarded by the state transition.
- Tests:
  - a patient booking starts pending, recipient doctor;
  - a doctor booking starts pending, recipient patient;
  - the creator's direct update or RPC call is refused;
  - the recipient can confirm or decline;
  - a decline frees the slot without a cancellation notice;
  - both parties are notified;
  - pending and declined appointments get no reminders (dispatcher and push-current);
  - existing rows stay confirmed;
  - cancellation and reschedule still work on confirmed appointments;
  - a discharged patient can book and respond;
  - rollback.
- Update the deliberate flips in `rls.test.ts`, `appointment-cancellation`, `appointment-outcomes` and the `asUser` inserts.
- Frontend: request badges ("Awaiting doctor", "Awaiting your reply", "Declined"), Confirm/Decline for the recipient only, `useRespondAppointmentRequest`, `reminder-items.ts` filter, chatbot `patient-context.ts` labels, and stub support.

### Task 7: regression and visuals
- Run DB suites serially, then unit, typecheck, lint, build and the full e2e suite.
- Check any failure against detached `7ca1373` before calling it pre-existing.
- Visual checks only against the Playwright stub (no `.env` exists, so nothing points at production). Desktop and mobile.

### Commits (four workstreams)
1. Discharge read-only + doctor filters (with migration 74).
2. Announcements.
3. Pay Now.
4. Appointment requests.

## Review focus
- A discharged patient who never gave consent can still pass ConsentGate.
- A doctor creates an appointment while a reschedule request is pending, then the patient declines it. The slot frees and no stale reminder is sent.
- An announcement edited after publishing, or published by a deactivated doctor: no new notifications.
- Pay Now clicked twice: two pending checkouts, each payment applies once, and still one active row.
- A legacy `pat_status='discharged'` account appears only under "All" in the account-status filter.
