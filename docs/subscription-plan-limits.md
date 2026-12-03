# Subscription plan limits, the Super Admin clinic directory and Enterprise requests

Migrations **71** (`20260902100071_subscription_plan_limits.sql`), **72** (`20260902100072_enterprise_inquiries.sql`) and **73** (`20260902100073_plan_requests.sql`, Basic and Premium requests), plus the `create-account` Edge Function and the web app.

**Status:** draft PR only. Nothing is applied to production, deployed or released. Release only **after the 4 Dec 2026 defense**, with Kean's approval (see "Release order").

## Decisions (Kean, 29 Nov 2026)

| # | Decision |
|---|---|
| 1 | Build now and release after 4 Dec. |
| 2 | The Super Admin may see, for each clinic: plan, source, dates, limits against usage **counts**, subscription history, payments, and the Clinic Admins' names and emails. **Never** a doctor's or patient's name, and nothing clinical. This replaces migration 68's "platform totals only" rule for clinics. |
| 3 | A Basic or Premium plan that the Super Admin assigns is a **complimentary one-month** assignment. It has no payment row, is never revenue, and lapses to Free through the existing expiry job. It never replaces a running subscription that is backed by a paid payment. |
| 4 | Enterprise "Contact us" is a **two-way in-app conversation** with unread badges and a New / In Progress / Contacted / Closed status. It sends no email or push. |
| 5 | **Only deactivated accounts** are excluded from the limits. A patient discharged from care still counts while their account is active (`pat_status <> 'inactive'`). |
| 6 | The platform-wide clinic creation limit is separate from each clinic's quotas. Its data model is proposed below and is **not implemented** until approved. |

## The limits

| Plan | Clinic Admins | Active doctors | Active patients |
|---|---|---|---|
| Free | 1 | 1 | 10 |
| Basic | 2 | 5 | 50 |
| Premium | 5 | 15 | 250 |
| Enterprise | per agreement | per agreement | per agreement |

- **Where they live:**
  - Free, Basic and Premium: `subscription_plan.plan_max_*`.
  - Enterprise: `clinic_subscription.subscription_max_*`, set by the Super Admin together with the agreed monthly price.
- **What decides:** the clinic's **active** subscription always does, so an upgrade or a downgrade takes effect at once.
- **Unset Enterprise limits:** an Enterprise row whose limits were never set is "not configured", and adding is refused until they are set. No numbers are invented (SaaS decision 2).

### What a limit does, and never does

- **Refuses adding:**
  - a new Clinic Admin, doctor or patient;
  - reactivating a deactivated doctor or patient account;
  - moving an active account into the clinic.
- **Never removes anyone:** it never deactivates, locks or hides anyone or anything. A downgrade or an expiry leaves every account and record in place.
- **Over-limit clinics:** a clinic with more active accounts than its plan allows is marked **over limit**, and adding stays blocked until it is back within the limit.
- **Clinics already over (production, 29 Nov):**
  - Harborview: 10 doctors and 11 patients.
  - RecoverEase Clinic: 3 doctors.
  - Sample2: 2 doctors.
  - All three stay exactly as they are.
- **Harborview after migration 71 (expected, accepted; its subscription is not changed):**
  - It stays on **Free** (1 Clinic Admin, 1 doctor, 10 patients). No Enterprise terms and no complimentary Basic or Premium are assigned to it.
  - Everyone keeps working: its 10 doctors and 11 patients stay active, sign in, and keep every record, prescription, schedule and message.
  - It shows as **over limit** in the Super Admin directory and in its own Settings → Subscription.
  - Refused until it is back within the limits or its plan changes: registering a new doctor or patient, reactivating a deactivated one, and adding a second Clinic Admin. The Add and Reactivate buttons are disabled with the reason, and the database refuses the same actions from any other path.
  - Not affected: deactivating, editing, discharging or reopening a patient, and reassigning a patient to another of its doctors.
  - Consequence for production smoke tests: no new `@smoke.invalid` doctor or patient can be registered there. Use existing accounts, or a clinic with room.

### Enforcement

1. **The database decides** (migration 71).
   - **Triggers:** `zz_admin_plan_limit`, `zz_doctor_plan_limit` and `zz_patient_plan_limit` run BEFORE INSERT or UPDATE on the columns that add a counted account.
   - **The check:** each calls `app_private.require_plan_capacity(clinic, kind)`, which:
     - takes a **per-clinic transaction advisory lock** (`pg_advisory_xact_lock`), so concurrent adds queue instead of both passing;
     - counts what is committed;
     - refuses with SQLSTATE **P0001** and the hint `plan_limit_reached:<kind>`, with a plain message. PostgREST answers HTTP 400; a class-53 code would have read as a 503 outage.
   - **Who it applies to:** every caller, including the service role.
   - **Repeated inserts:** an insert for a user who already has that profile (an `on conflict do nothing` re-run) is let through to its conflict and not counted again.
2. **`create-account` asks first.** It calls `plan_capacity_check` (service role only) **before** creating any login, so a full clinic never leaves an orphan login, and it answers HTTP 409 with the database's message.
   - **Super Admin path:** `super_admin_check_clinic_for_admin` now also asks about Clinic Admin room.
   - **Without migration 71:** registering a doctor or patient fails closed with a 503 before any login is created.
   - **A complimentary month the clinic then pays for:** paying for the same plan renews the row (migrations 68 and 70). A trigger clears `subscription_complimentary` when a paid payment attaches, so the row becomes a paid subscription with a renewal date.
3. **The UI disables the button.** It reads `my_clinic_plan_usage()` (for a Clinic Admin or doctor, counts only), then:
   - disables **Register a doctor**, **Reactivate** (for an inactive doctor) and **Register a patient** at the limit;
   - shows the reason and where to upgrade.

   The Super Admin's **Add Clinic Admin** is disabled the same way. The UI is a convenience; the database is the guard.

## Subscription source and revenue

`app_private.subscription_source()` labels each subscription. The label is for display only; it never feeds revenue.

| Source | Meaning | Revenue? |
|---|---|---|
| `free` | Free plan | – |
| `paid` | Backed by a **paid, live** PayMongo payment | Yes (its payment) |
| `paid_test_mode` | PayMongo sandbox payment | **No** |
| `demo_simulated` | Internal demo simulator (migration 70) | **No** |
| `complimentary` | Assigned by the Super Admin, no payment | **No** |
| `enterprise_agreement` | Enterprise terms set by the Super Admin | No payment recorded |

- **Revenue:** unchanged from migration 69. It is `payment_status = 'paid' AND payment_livemode`, and the directory also requires `payment_provider = 'paymongo'`.
- **Active paid subscribers:** clinics whose current subscription source is `paid`, which means live money only.

## Super Admin screens

- **`/platform/clinics`:**
  - Summary figures: total clinics, active paid subscribers, Free, Basic, Premium and Enterprise counts, verified live revenue (total and this month), and the over-limit and complimentary counts.
  - Search, a plan filter and a subscription-status filter.
  - One clickable row per clinic.
  - The New Clinic dialog has a required **Subscription plan** select that defaults to Free. Enterprise asks for its price and its three limits.
- **`/platform/clinics/:clinicId`:**
  - Clinic information and Clinic Admin contacts.
  - The current plan with its price, source, start date, end date, renewal date, remaining days and status.
  - Usage against limits, subscription history and payments, each marked Live, Test mode or Simulated.
  - Actions: Change plan (with a confirmation step before ending a running paid subscription), Add Clinic Admin, and Deactivate or Reactivate.
- **`/platform/enterprise`:** the inbox with unread counts, the conversation, the reply box and the status. The console header has an Enterprise bell with the unread total.

## Clinic Admin screens

- **Settings → Subscription:**
  - Every plan card lists its limits.
  - The current plan shows its usage counts and an over-limit warning.
  - A complimentary month is labelled as one, with its end date.
  - Switching to Free warns when the clinic would be over Free's limits.
  - **Enterprise → Contact us** opens the conversation pop-up, with an unread-reply count on the button.
  - **If migration 71 is missing** (not yet applied, or rolled back while this web app is live), the page reads the plans and subscription again without 71's columns and shows them without limits, instead of an error. Any other error is still shown.
- **Menu:** "Settings" carries the same unread-reply count as the Contact us button (same query, same database function, so the clinic always comes from the signed-in Clinic Admin). Reading the conversation clears both. Nothing is shown when there are none, before migration 72, or on an error.
- **Doctors** (Clinic Admin) and **Patients** (doctor): the Add button is disabled at the limit, with the reason shown.

## Basic and Premium plan requests (migration 73, 3 Dec 2026)

Design: `docs/superpowers/specs/2026-12-03-plan-requests-design.md`.

- **Clinic Admin (Settings → Subscription):**
  - Basic and Premium have **Request Basic** and **Request Premium**.
    - Where checkout or the demo simulator is on, the button sits beside Subscribe.
    - Elsewhere it replaces the old "Online payment is not available yet" sentence.
    - On a complimentary plan the clinic is already on, it reads **Request another month**.
  - The dialog shows:
    - the current plan, the requested plan, the advertised price and the limits
    - "Submitting this request does not charge your clinic. The Super Admin must review and approve it."
    - an optional message
  - **The latest request:**
    - "Pending review" with **Withdraw request**, or the decision with the Super Admin's response.
    - A withdrawn request is not shown.
  - **No request is offered or accepted while a paid Basic or Premium is running.** Approval could never replace it.
- **Super Admin (`/platform/plan-requests`, menu "Plan requests" with an unseen-count badge):**
  - Each request shows the clinic, its live plan and source, the requested plan, the date, active-account counts against the requested limits, the message and the status.
  - Approve and Decline each take an optional response.
  - Opening the inbox marks pending requests as seen.
  - Counts only: no doctor or patient names.
- **Approval:**
  - It calls migration 71's `super_admin_assign_clinic_plan` in the same transaction. That gives a complimentary month from approval, assigned by the Super Admin, with no payment row, so it is never revenue.
  - Replacing a running complimentary month or Enterprise plan needs the Super Admin's confirmation (`replace_active_required`).
  - A running paid plan is never replaced (`paid_subscription_running`).
  - Each request is decided once.
- **Decline** changes only the request.
- **Expiry:** migration 68's job returns the clinic to Free. Migration 71's limits apply, and nobody is removed.

## The demo payment simulator (decided) and two known payment-classification issues

1. **The demo payment simulator grants a plan from a button press.** Requirement 7 says paid entitlement must follow verified payment confirmation.
   - **How it works now:** migration 70's simulator (enabled only for the Defense Demo Clinic `e0d42c98…`) activates Basic or Premium from a simulated payment. It is never revenue and is labelled `demo_simulated`, but **its limits apply**.
   - **Decided (Kean, 29 Nov 2026): switch the simulator off after the 4 Dec defense.** Until then it stays exactly as it is; this PR does not change it. Afterwards: remove the Vercel Production switch, remove the clinic from the database allowlist, return the Defense Demo Clinic to Free through the Super Admin, keep every simulated payment record, and verify that no simulated Premium remains. These are production steps outside this PR, each with approval.
2. **Known, documented, not changed:** two places treat any `paid` payment as a real one, whatever its provider or mode (simulated, or PayMongo test mode):
   - `paid_payment_ends_complimentary` ends a complimentary month on any paid payment, so the page then shows "paid until".
   - `v_paid_running` in `super_admin_assign_clinic_plan` refuses a complimentary month, and asks to confirm ending the plan, over any paid subscription.
   - Revenue and paid-subscriber figures are **not** affected: they count only live PayMongo payments.
   - With the simulator off and PayMongo checkout off in production, nothing can create such a payment. Revisit both before PayMongo checkout is ever switched on.

## Not decided

- **The platform-wide clinic creation limit (requirement 8).** It is proposed below and not built.

### Proposed data model for the clinic creation limit (not implemented)

A clinic's subscription governs **that clinic's** accounts. It must not restrict the Super Admin from creating unrelated customer clinics, so the clinic count belongs to a different owner:

- **A platform setting:** `platform_setting('platform.max_clinics')`, an integer or null.
  - Null means no platform cap. This is the default, so nothing changes until it is set.
  - When set, `super_admin_create_clinic*` refuses a new **active** clinic once `count(active clinics) >= max_clinics`.
  - It is set only by the Super Admin, through an audited function.
  - Inactive clinics do not count.
- **The plans' "Clinics: 1" row** stays informational. Each subscription covers exactly one clinic. "Configurable" for Enterprise would need an *organisation* (a customer owning several clinics/branches under one agreement):
  - an `organization` table;
  - `clinic.organization_id`;
  - `organization.max_clinics` from its Enterprise agreement.

  That is a separate, larger change (multi-branch was decided as "an entitlement flag only, no branch UI yet"). I recommend the platform setting now and the organisation model only if multi-branch Enterprise is actually sold.

## Release order (after 4 Dec, each step with approval)

1. Take a manual backup (Free plan, no PITR), as before every production migration.
2. Apply migration **71**, then **72**, then **73**, in a quiet window clear of the cron buffers. Record them in migration history.
3. Deploy **`create-account`** after 71. Deployed before 71, it refuses every doctor and patient registration with a 503.
4. Merge the PR (Vercel promotes it). The web app must come after 71, 72 and 73: the new screens read their functions and columns.
5. Smoke-test as the Super Admin, a Clinic Admin and a doctor.

**Rollback:** run `supabase/rollbacks/20260902100073_plan_requests.down.sql`, then `…072_enterprise_inquiries.down.sql`, then `…071_subscription_plan_limits.down.sql`.
- **73's rollback** refuses while any plan request exists. 73 must go first: its table references `clinic_subscription`.
- **72's rollback** refuses while any conversation exists.
- **71's rollback** refuses while a complimentary or Enterprise-with-limits subscription is active.
- **Neither** touches accounts or clinical data.

## Tests

- **Database:** `tests/db/subscription-plan-limits.test.ts` covers:
  - the limits at N and N+1 for every kind;
  - deactivated accounts not counted, and discharged-but-active patients counted;
  - reactivation;
  - re-run inserts;
  - downgrades and over-limit clinics;
  - the advisory lock;
  - complimentary months: not revenue, lapsing to Free, and never over a paid subscription;
  - Enterprise terms;
  - no clinical names in the directory or details;
  - access refusals;
  - the Enterprise thread and its RLS;
  - both rollbacks.
- **Database, migration 73:** `tests/db/plan-requests.test.ts` covers:
  - Basic and Premium submission
  - duplicates, withdrawal, and refusal while a paid plan runs
  - clinic isolation and unauthorised access
  - approval as a complimentary month with no payment or revenue
  - decline
  - deciding once, and never deciding a withdrawn request
  - confirmation before replacing a complimentary month
  - protection of a paid plan
  - expiry to Free and over-limit behaviour
  - the unread count
  - the rollback
- **Unit, migration 73:**
  - `tests/unit/plan-requests.test.tsx` covers the Clinic Admin's buttons, dialog, status and withdrawal.
  - `tests/unit/platform-plan-requests.test.tsx` covers the inbox, approve and decline, the replace confirmation, the paid block, and the badge.
- **Other suites:** they run with the three triggers **off** (`createTestDatabase({ planLimits: true })` keeps them on). The shared fixture predates the limits.
- **Unit:**
  - `tests/unit/create-account-handler.test.ts`: the capacity check runs before the login exists.
  - `tests/unit/plan-limits.test.tsx`: the parser, messages, disabled buttons, the Enterprise pop-up and the inbox.
  - `tests/unit/platform-console.test.tsx`: the directory, filters, New Clinic with a plan, clinic details, and the replace-paid confirmation.
  - `tests/unit/billing-api.test.ts`: the Settings → Subscription read with migration 71 and without it (the missing-column fallback), and that other errors still surface.
  - `tests/unit/enterprise-unread-badge.test.tsx`: the Settings menu badge: the count and its spoken label, 9+, nothing when zero, without a conversation or on an error, other roles never ask, and reading the conversation clears it.
- **Limitation:** PGlite has a single connection, so two truly concurrent adds cannot be raced in the test suite. The test shows the lock is held for the transaction, which is what serialises them in PostgreSQL.
