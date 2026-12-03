# Basic and Premium plan requests: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans (Native, inline). Steps use checkbox (`- [ ]`) syntax.

- **Goal:** Clinic Admins request Basic or Premium, and the Super Admin approves (a complimentary month) or declines it from an inbox.
- **Architecture:** Migration 73 adds the `plan_request` table and its security-definer functions. Approval reuses migration 71's `super_admin_assign_clinic_plan` in the same transaction. The React side adds a request dialog and a status card on Settings → Subscription, and a Plan requests page with a nav badge in the platform console.
- **Tech stack:** Postgres and PGlite db tests (Vitest `--project db`), React 19, TanStack Query, Vitest with Testing Library.
- **Spec:** `docs/superpowers/specs/2026-12-03-plan-requests-design.md`

## Global constraints

- **Do not edit migrations 71 and 72.** Migration 73 is `supabase/migrations/20260902100073_plan_requests.sql`, with rollback `supabase/rollbacks/20260902100073_plan_requests.down.sql`.
- **Never write a payment row, and never count revenue.** A complimentary plan's source stays `complimentary`.
- **No doctor or patient names** in any Super Admin payload. Counts only.
- **Required copy:** "Submitting this request does not charge your clinic. The Super Admin must review and approve it."
- **Errors use migration 71's conventions:** 42501 means not allowed, 23514 means bad input, 55000 means a state conflict (hints `replace_active_required` and `paid_subscription_running`), and 23505 means a request is already pending.
- **No production changes:** no migration applied, no function deployed, no Vercel change.

## Review focus

1. **Double approval or a race.** Two approvals of the same request: the second must fail on "no longer pending", and only one subscription is created. Pinned in Task 1.
2. **Withdrawn after the inbox loaded.** Approving a request that was withdrawn must fail, and the subscription stays the same. Pinned in Task 1.
3. **Paid plan started between submit and approve.** Approval must be refused, and the request stays pending. Pinned in Task 1.
4. **Another clinic's request id.** A Clinic Admin withdrawing a request id from another clinic is refused. Pinned in Task 1.
5. **Message length.** A message of only spaces is stored as null, and one over 1,000 characters is refused (23514). Pinned in Task 1.

---

### Task 1: Migration 73, the request model (db, test first)

**Files:**
- Create: `tests/db/plan-requests.test.ts`
- Create: `supabase/migrations/20260902100073_plan_requests.sql`
- Create: `supabase/rollbacks/20260902100073_plan_requests.down.sql`
- Modify: the table list in `tests/db/schema.test.ts`

**Produces these functions.** Every one is security definer with `search_path = ''`. Execute is granted to `authenticated` and revoked from public and anon.

| Function | Returns | Notes |
|---|---|---|
| `clinic_admin_request_plan(p_plan_code text, p_message text default null)` | jsonb request | |
| `clinic_admin_withdraw_plan_request(p_request_id uuid)` | jsonb request | |
| `clinic_admin_plan_requests()` | jsonb array, latest 5 | |
| `super_admin_plan_requests()` | jsonb | `{requests: [...], unread_total, generated_at}` |
| `super_admin_plan_request_unread_count()` | integer | |
| `super_admin_mark_plan_requests_seen()` | void | |
| `super_admin_approve_plan_request(p_request_id uuid, p_response text default null, p_replace_active boolean default false)` | jsonb request | |
| `super_admin_decline_plan_request(p_request_id uuid, p_response text default null)` | jsonb request | |

**Request JSON fields:**
- `request_id`, `clinic_id`, `clinic_name`
- `requested_plan_code`, `current_plan_code`
- `message`, `status`, `requested_at`
- `decided_at`, `response`, `withdrawn_at`

**Additional inbox fields:**
- `live_plan_code` and `live_source`
- `live_period_end`
- `usage`: `{clinic_admins, active_doctors, active_patients}`
- `requested_limits`: `{clinic_admins, active_doctors, active_patients}`
- `replacement`: `none`, `confirm` or `blocked_paid`
- `seen`

- [ ] **Step 1: Write the failing tests.** In `tests/db/plan-requests.test.ts`, use the harness from `subscription-plan-limits.test.ts` (`planLimits` triggers on, `assuredSuperAdmin`, `addClinic`, `addAdmin`, `payBasic`).
  - Basic submission: the status is `pending`, `current_plan_code` is `free`, and the message is trimmed.
  - Premium submission from another clinic.
  - Duplicate pending → 23505. A withdraw, then a new request, works.
  - Clinic isolation:
    - RLS select returns only the clinic's own rows.
    - Withdrawing another clinic's id → `no_data_found`.
    - A doctor or a patient calling the functions → 42501.
    - A direct insert → 42501.
    - A Clinic Admin calling `super_admin_*` → 42501.
  - Approve:
    - The subscription is `basic`, complimentary, assigned by the Super Admin, with a period of at least 28 days.
    - There are 0 payment rows and the lifetime revenue is unchanged.
    - The request is `approved` and its `resulting_subscription_id` is the new subscription.
    - It is audited.
  - Decline: the status is `declined` and the response is stored. The active subscription id is unchanged.
  - Approve again, or approve after a withdraw → 55000, and the subscription is unchanged.
  - A complimentary month is running: approving without confirmation → 55000 with hint `replace_active_required`. With `p_replace_active = true` it is replaced.
  - A paid plan is running → 55000 with hint `paid_subscription_running`. The request stays pending, and it can still be declined.
  - Expiry: push the period end into the past, run `expire_lapsed_subscriptions()`, and the clinic is on `free`.
  - Over the limit after expiry: on Free with 2 active doctors, `over_limit` is true, nobody is removed, and adding a doctor → P0001 `plan_limit_reached`.
  - Unread: the count is 2 after two submissions, then 0 after `mark_seen`. A new request makes it 1. Withdrawn and decided requests don't count.
  - Messages: whitespace only → null, and 1,001 characters → 23514.
  - Rollback: it refuses while rows exist. After the rows are deleted, it drops the table and functions.
- [ ] **Step 2:** Run `npx vitest run --project db tests/db/plan-requests.test.ts`. Expect it to FAIL, because the function does not exist.
- [ ] **Step 3: Write migration 73 and the rollback.**
  - The data model follows the spec.
  - Each function locks first. Approve takes the request `for update`, then the clinic's active subscription `for update`.
  - **Replacement:**
    - `blocked_paid` is a migration 71 paid-running test (basic or premium, period end in the future, has a paid payment).
    - `confirm` means the active plan is not Free and is not blocked.
    - Approval then calls `public.super_admin_assign_clinic_plan(clinic, plan, null, null, null, null, false)`.
  - Submissions are limited to 10 a day per clinic (54000 `program_limit_exceeded`).
- [ ] **Step 4:** Run the new file plus `subscription-plan-limits`, `schema` and `clinic-subscriptions`. All pass.
- [ ] **Step 5:** Commit with `feat(db): migration 73, Basic/Premium plan requests with Super Admin approval`.

### Task 2: Clinic Admin request flow (UI, test first)

**Files:**
- Create: `src/features/billing/plan-requests-api.ts`
- Create: `src/features/billing/components/plan-request-dialog.tsx`
- Create: `src/features/billing/components/plan-request-status.tsx`
- Modify: `clinic-subscription-section.tsx` (PlanCard and the section)
- Modify: `src/lib/query-keys.ts` (`admin.planRequests()`)
- Modify: `src/types/database.types.ts` (the 8 functions)
- Test: create `tests/unit/plan-requests.test.tsx`; update `tests/unit/demo-checkout.test.tsx`

**Produces these types and functions:**
- `type PlanRequest = { requestId; clinicId; clinicName; requestedPlanCode: 'basic'|'premium'; currentPlanCode; message: string|null; status: 'pending'|'approved'|'declined'|'withdrawn'; requestedAt; decidedAt: string|null; response: string|null; withdrawnAt: string|null }`
- `parsePlanRequest(raw: unknown): PlanRequest | null`
- `fetchMyPlanRequests(): Promise<PlanRequest[]>`. It returns `[]` if the function is missing (before migration 73).
- `requestPlan(plan, message): Promise<PlanRequest>`
- `withdrawPlanRequest(id): Promise<PlanRequest>`

- [ ] **Step 1: Write the failing tests.**
  - With no checkout and no simulator, Basic and Premium show "Request Basic" and "Request Premium", and the "Online payment is not available yet" sentence is gone.
  - With the simulator, "Subscribe to Basic" and "Request Basic" both show.
  - Enterprise keeps "Contact us", and Free keeps the current-plan badge.
  - **The dialog** shows:
    - "Current plan: Free" and "Requested plan: Basic"
    - ₱999.00 per month
    - limits of 2 Clinic Admins, 5 doctors and 50 patients
    - the "does not charge" sentence
    - an optional message
  - Submitting calls `requestPlan('basic', msg)`, then shows "Pending review".
  - While a request is pending, both Request buttons are replaced by "Request pending" text and a **Withdraw request** button. Withdrawing calls `withdrawPlanRequest`.
  - A declined request shows "Declined" and the response text.
  - On the current Basic, the button reads "Request another month".
  - In `demo-checkout.test.tsx`, the line expecting two "Online payment is not available yet" now expects two "Request" buttons.
- [ ] **Step 2:** Run `npx vitest run tests/unit/plan-requests.test.tsx tests/unit/demo-checkout.test.tsx`. It fails.
- [ ] **Step 3:** Implement. Request is primary when there is no Subscribe, and outline beside Subscribe.
- [ ] **Step 4:** Run the same command. It passes.
- [ ] **Step 5:** Commit with `feat(billing): Clinic Admins request Basic or Premium for Super Admin review`.

### Task 3: Super Admin Plan requests inbox (UI, test first)

**Files:**
- Modify: `src/features/platform/subscriptions-api.ts` (inbox, count, seen, approve, decline)
- Create: `src/features/platform/pages/platform-plan-requests-page.tsx`
- Modify: `router.tsx`, `lazy-pages.ts`, `navigation.ts` (item "Plan requests", badge `plan_requests_unread`), `app-shell.tsx` (badge), `query-keys.ts`
- Test: create `tests/unit/platform-plan-requests.test.tsx`

**Produces:**
- `fetchPlanRequestInbox(): Promise<{ requests: PlanRequestInboxItem[]; unreadTotal: number }>`
- `fetchPlanRequestUnreadCount(): Promise<number>`. It returns 0 on any error.
- `markPlanRequestsSeen()`
- `approvePlanRequest(id, response, replaceActive)`
- `declinePlanRequest(id, response)`

- [ ] **Step 1: Write the failing tests.**
  - Each row shows the clinic name, the current plan, the requested plan, the date, the usage counts, the requested limits, the message and the status.
  - No row carries a doctor or patient field.
  - Approve calls the API with `false`.
  - When the error hint is `replace_active_required`, a confirmation appears: "Replace the clinic's current {plan}?". Confirming calls the API with `true`.
  - A `blocked_paid` row's Approve is disabled, with an explanation.
  - Decline sends the optional response.
  - The page calls `markPlanRequestsSeen` once.
  - The nav badge shows the unread count.
- [ ] **Step 2:** Run it. It fails.
- [ ] **Step 3:** Implement the page with Card, Badge, Button, Dialog and Notice.
- [ ] **Step 4:** Run it. It passes.
- [ ] **Step 5:** Commit with `feat(platform): Super Admin Plan requests inbox with approve/decline and unread badge`.

### Task 4: Verify and update PR #103

- [ ] Run tsc, lint, the full unit suite (`--maxWorkers=4`), `npm run test:db` (serially) and the build.
- [ ] Run the e2e specs for the subscription and super-admin pages (`--workers=2`).
- [ ] Update `docs/subscription-plan-limits.md`: add a plan requests section and migration 73 in the release order.
- [ ] Commit and push to `feat/subscription-plan-limits`, which is a fast-forward of 900879d. Patch the PR #103 body over REST. It stays a draft.
