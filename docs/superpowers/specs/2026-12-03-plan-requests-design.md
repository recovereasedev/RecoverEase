# Basic and Premium plan requests (PR #103 addition)

Kean asked for this on 3 December 2026. It finishes the Clinic Admin's subscription page:
- A Clinic Admin can **request** Basic or Premium.
- The Super Admin approves or declines the request from an inbox.
- Approving gives the clinic the complimentary one-month plan that PR #103 already defines.

## Intent

**Before this change:**
- Production has no online checkout.
- A Clinic Admin on Basic or Premium reads "Online payment is not available yet. Contact RecoverEase to change plans."
- That sentence is misleading, because it offers no way to make contact.

**The fix:** a request the clinic sends in the app, and the Super Admin decides on. It is complimentary, never revenue, and recorded and audited.

## Goals

- **Request buttons:**
  - Basic gets **Request Basic** and Premium gets **Request Premium**.
  - Enterprise keeps **Contact us** (the migration 72 conversation).
  - Free keeps its current-plan indicator.
- **The request dialog** shows:
  - the current plan and the requested plan
  - the advertised monthly price and the plan's limits
  - an optional message to the Super Admin
  - this line: "Submitting this request does not charge your clinic. The Super Admin must review and approve it."
- **After submitting, the Clinic Admin can:**
  - see "Pending review"
  - withdraw the request while it is pending
  - read the Super Admin's response after a decision
- **The Super Admin's Plan requests inbox** shows:
  - clinic name, current plan, requested plan, request date
  - current account counts and the requested plan's limits
  - the Clinic Admin's message and the request's status
  - **Approve** and **Decline**, each with an optional response
  - an unread badge
- **Approving:**
  - It assigns the plan for one month (start now, end one month later).
  - The assignment is complimentary and records the Super Admin who assigned it.
  - It never creates a payment row, so it is never revenue.
  - This is migration 71's `super_admin_assign_clinic_plan`, unchanged.
- **Declining** never changes the subscription.

## Non-goals and anti-goals

- **No patient or doctor names, and no clinical data,** anywhere in the inbox. Counts only.
- **No payment, checkout or PayMongo involvement.** No Edge Function changes.
- **Migrations 71 and 72 are not edited.** They are reviewed and their rollbacks are tested.
- **Never trust the browser** for the plan, the price, the limits or the clinic. The database decides each one from the caller's own session.

## Approaches considered

1. **A new `plan_request` table and functions in migration 73. Chosen.**
   - One row per request, with a clear status: pending, approved, declined or withdrawn.
   - A unique partial index allows one pending request per clinic.
   - It uses the same RLS and function pattern as migration 72.
   - Approval calls migration 71's assignment in the same transaction.
2. **Reuse the Enterprise conversation (72). Rejected.**
   - It allows one ongoing thread per clinic.
   - Its statuses (New, In Progress, Contacted, Closed) don't describe approve, decline or withdraw.
   - It would mean editing a reviewed migration.
3. **One generic request table for every plan, Enterprise included. Rejected.**
   - It would duplicate 72.
   - It adds scope before the defense.

## Decided (Kean, 3 Dec)

- **Where checkout or the demo simulator is on:** Basic and Premium keep **Subscribe** and gain an outlined **Request** button beside it.
- **Where neither is on:** **Request** replaces the "Online payment is not available yet" sentence.
- **Replacing another plan:**
  - A clinic on **Free** is approved directly.
  - A running **complimentary month** or **Enterprise** plan is replaced only after the Super Admin confirms. Without that, the database refuses with hint `replace_active_required`.
  - A running **paid** Basic or Premium is never replaced. The database refuses, as migration 71 already does. The request stays pending, and the Super Admin can decline it with a message.
- **No requests while a paid plan runs (my call):** while a paid Basic or Premium is running, the clinic cannot send a request, because approval could never succeed. The Request buttons are hidden, and the database refuses with hint `paid_subscription_running`.
- **"Another month" starts from approval (my call):** migration 71 always starts a plan now. Approving another month of a running complimentary plan therefore starts a fresh month from approval. The remaining days are not added, and the dialog says "one month from approval".
- **Unread badge:** pending requests the Super Admin has not seen yet. Opening the inbox marks them seen.
- **The Clinic Admin's view:**
  - Their latest requests and their status appear on the Subscription page.
  - They get no badge.
- **A clinic already on Basic or Premium** can ask for another month of the same plan. The button reads "Request another month".
- **Expiry:** migration 68's `expire_lapsed_subscriptions` puts the clinic back on Free.
  - A complimentary plan can never sit on top of a paid one, so nothing paid is lost.
- **Over-limit clinics:** migration 71's rules apply. Nobody is removed, and nothing can be added until the clinic is within its limits.

## Data model (migration 73)

`public.plan_request` has these columns:
- `request_id`
- `clinic_id`, which references `clinic`
- `requested_plan_code`: `basic` or `premium`
- `current_plan_code`: a snapshot taken when the request is sent
- `request_message`: up to 1,000 characters, or null
- `request_status`: pending, approved, declined or withdrawn
- `requested_by_user_id` and `requested_at`
- `super_admin_seen_at`
- `decided_by_user_id`, `decided_at` and `response_message` (up to 1,000 characters)
- `resulting_subscription_id`, which references `clinic_subscription`
- `withdrawn_at`

**Constraints:**
- A unique index on `clinic_id` where the status is pending.
- A check that ties each status to its fields:
  - pending has no decision
  - approved has a subscription and a decision time
  - declined has a decision time
  - withdrawn has a withdrawal time

**RLS:**
- A Clinic Admin can select their own clinic's rows (`app_private.admin_clinic_id()`).
- Nobody signed in can insert, update or delete.
- The Super Admin reads and writes only through `require_super_admin()` functions.

**Clinic Admin functions:**

| Function | What it does |
|---|---|
| `clinic_admin_request_plan(plan, message)` | Sends a request |
| `clinic_admin_withdraw_plan_request(id)` | Withdraws a pending request |
| `clinic_admin_plan_requests()` | Returns the clinic's latest 5 requests |

**Super Admin functions:**

| Function | What it does |
|---|---|
| `super_admin_plan_requests()` | Returns the inbox, with live plan, usage counts, requested limits, and the replacement rule that would apply |
| `super_admin_plan_request_unread_count()` | Returns the badge count |
| `super_admin_mark_plan_requests_seen()` | Marks pending requests as seen |
| `super_admin_approve_plan_request(id, response, replace_active)` | Approves |
| `super_admin_decline_plan_request(id, response)` | Declines |

**Approval and decline:**
- Approval locks the request, then the active subscription. It applies the replacement rule above, then calls `super_admin_assign_clinic_plan`.
- It marks the request approved with the new subscription id, and audits the change. All of this happens in one transaction.
- A second approval of the same request fails, because the request is no longer pending.
- Each decision is written to `audit_log`.

**Guards and rollback:**
- A clinic can send at most 10 requests a day, to protect against scripts.
- Rollback `supabase/rollbacks/20260902100073_plan_requests.down.sql` refuses while any request rows exist, as 72's does.

**Release order:** backup, then 71, then 72, then 73, then the `create-account` deploy, then merge. Every step needs Kean's approval.

## Left to the builder

- Component layout within the existing Card, Dialog, Badge and Button primitives.
- The exact wording of errors.
- Where the inbox sits in the platform navigation, next to "Enterprise requests".
