# Testing

```bash
npm test              # unit + database — 149 tests
npm run test:unit     # component and pure-function tests (jsdom)
npm run test:db       # schema and RLS tests (real PostgreSQL)
npm run test:e2e      # browser journeys — 42 tests (Playwright)
npm run verify        # lint + typecheck + test + build
```

## Two suites, two environments

Vitest is split into projects because the two kinds of test need different
worlds:

| Project | Environment | Tests |
| --- | --- | --- |
| `unit` | jsdom | Component behaviour, pure domain logic |
| `db` | node | Schema, constraints, RLS policies |

Playwright runs a third suite in a real browser; see *Browser journeys* below.

## Row Level Security is tested, not assumed

The `db` project boots **PGlite** — a real PostgreSQL compiled to WebAssembly,
running in-process — replays every migration file from
`supabase/migrations/`, and then issues real queries as different principals.

Why not the Supabase CLI: it needs Docker, which is not installed on this
machine and is a heavy dependency for CI. PGlite runs anywhere Node runs, in
about two seconds, so the RLS suite is part of `npm test` rather than a
separate ritual someone might skip.

The harness reconstructs just enough of Supabase for the policies to behave
exactly as they do in production:

```sql
create schema auth;
create table auth.users (id uuid primary key, email text not null);

create function auth.uid() returns uuid as $$
  select nullif(
    coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::json ->> 'sub',
    ''
  )::uuid
$$;

create role anon; create role authenticated; create role service_role;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
```

Note what is **not** granted: `SELECT` on `auth.users`. A signed-in role can
resolve its own id and nothing more, matching production.

### The `coalesce` is load-bearing, and was added after a real finding

An unauthenticated request leaves `request.jwt.claims` empty, and casting
`''` to `json` raises *invalid input syntax for type json*. That error
surfaced as a **thrown query** — which a denial-checking assertion happily
accepts as a refusal.

So every anonymous test had been passing without RLS refusing anything. The
policies were in fact correct, but the tests were not proving it. Returning
`NULL` cleanly forces the policies themselves to do the denying, which is
what those assertions were supposed to be checking all along.

It surfaced because a later suite ran an `UPDATE` whose audit trigger calls
`auth.uid()` outside a policy, where the same error was fatal rather than
conveniently interpreted as a denial.

Impersonation runs inside a transaction so `set local` reverts automatically
and a denial cannot leave the session half-configured for the next assertion:

```ts
await database.asUser(aliceUserId, 'select * from patient')
await database.asAnon('select * from patient')
await database.asService('insert into patient ...')   // bypasses RLS, for fixtures
```

### The fixture is adversarial on purpose

```
doctorA ──► alice, bob     ← two patients sharing one doctor
doctorB ──► carol
doctorC ──► dave           ← doctorC is deactivated
admin
```

Alice and Bob share a doctor, which catches the subtle bug a single-tenant
fixture would miss: a policy scoped **by doctor** instead of **by patient**
would leak Bob's record to Alice and still look correct.

Having two active doctors means every test can distinguish "this doctor cannot
see that patient" from "no doctor can see any patient" — a policy that denies
everything passes a one-sided fixture while being completely broken.

### `expectDenied` treats both refusal shapes as denial

RLS refuses in two different ways, and a test checking only one is weak:

- a blocked `SELECT` or `UPDATE` returns **zero rows**, silently;
- a blocked `INSERT` **raises** "violates row-level security policy".

`expectDenied` accepts either, and — importantly — **fails when the statement
succeeds and returns rows**.

### What the 89 database tests cover

| Area | Examples |
| --- | --- |
| Anonymous access | Every patient-data table returns nothing to `anon` |
| Patient isolation | Alice cannot see Bob (same doctor) or Carol (different doctor) |
| Doctor scoping | doctorA sees exactly alice + bob; doctorB sees neither |
| Deactivation | doctorC, still able to authenticate, gets zero patients |
| Admin boundaries | Admin reads doctors and the audit log, and **no** patient, plan, prescription, recovery log, note, chat message or dose |
| Aggregates | `admin_dashboard_stats()` returns correct counts and refuses non-admins |
| **PHI leakage** | No patient name, prescription note or plan title appears in audit details |
| Escalation | Patient cannot change their doctor, status, or role; deactivated doctor cannot reactivate themselves; nobody can forge or delete audit rows |
| Workflow | Patient cannot approve their own reschedule; approving moves the appointment; doctor cannot edit adherence; patient cannot book with another doctor or on another patient's behalf |
| Notifications | Users see only their own; a doctor may notify their own patient but not someone else's |
| Dose identity and clock changes (migration 48, `medication-dose-identity.test.ts`) | Existing doses keep every value through the backfill and any later time zone change; each occurrence appears once as a dose or a conflict through Manila/UTC/Los Angeles changes and several in a row, with repeated runs; New York spring-forward (02:30 held, 03:30 kept, either order) and fall-back (01:30 held), Lord Howe half-hour changes; only the active treating doctor resolves, with a reason, a future moment on the same date at no other dose's moment, once; patient and treating doctor read conflicts, nobody writes them; no reminder or missed marking for a conflict, one reminder for a rescheduled dose, one doctor alert when found and one 24 hours before; end dates by a dose's own date; schedule shape fixed; the per-schedule lock held by the generator, a resolution and the end-of-course trigger (prepared transactions); rollback refuses while conflicts exist, otherwise returns to exactly 47 and reapplies |
| Medication reminders | One reminder per dose however often the scheduler fires; honours the opt-out and preferred time; reaches only the dose owner; slot generation idempotent; doses generated at clinic-local wall-clock time; the functions refuse `authenticated` and `anon` |
| Recovery roadmap (migration 45, `recovery-roadmap.test.ts`) | The assigned doctor builds phases and activities, numbered in order; another doctor, a deactivated one and one in another clinic are refused, and Bob, the Clinic Admin and a visitor read nothing; dates in order and inside the plan; one-call reordering, refusing a partial or foreign order; the patient marks their own activity done at the server's time, with an event, once - a second press is refused and writes nothing - and can undo it; nobody else may, and nobody writes a completion or an event directly; archived rows and inactive plans refused, history kept; goals link only to a current phase of their own plan, and every status change is recorded with who; the migration leaves doses, appointments, check-ins, plans and goals unchanged, invents no history, runs again from the top, and rolls back to exactly what 44 left. Under concurrency (PGlite has one connection, so the locks are read off the page with `pageinspect` inside the transaction): placing a goal holds its phase `FOR SHARE`; a reorder locks the current rows before checking and leaves an archived or moved-out row alone; a reorder that goes through holds its rows until it ends (one refused after a savepoint shows only that the lock was taken, since rolling back to the savepoint releases it); marking or undoing holds the phase and plan `FOR SHARE`, and an activity added, moved or restored holds its phase, each checked to be the open transaction's own lock; with a prepared transaction as a second lock holder (NOWAIT checks only; PGlite cannot run two waiting transactions), an archive in progress holds its phase and goals and a goal joining that phase is refused at once, goals joining a phase hold it back from an archive, and a patient's mark holds back an archive and a plan change; another user's completion attempt is refused before taking any lock; restoring keeps what was done, and an activity comes back only into a current phase |

Every guard test asserts the refusal **and** that the legitimate action still
works. A guard that blocked everything would otherwise pass.

### Schema tests

`tests/db/schema.test.ts` asserts structural facts that reviewing SQL by eye
does not catch:

- every migration applies cleanly
- **RLS is enabled on every table in `public`** — no exceptions
- every table has at least one policy
- `audit_log` has no write policy for any role
- `app_private` is not granted to `anon`
- every foreign key whose parent can be deleted is indexed

That last test found six genuinely missing indexes on the first run. Two were
added; four are exempted with a recorded reason (their parents are never
deleted and no module queries through them). The exemption list is in the
test, so the rule still holds for everything else.

## Component and unit tests

71 component and unit tests, chosen for logic that can be silently wrong rather than for
coverage percentage.

**Recovery streak** — the only number on the patient dashboard that is
computed rather than fetched. Covers gaps, month boundaries, unordered input,
and the timezone case that shaped the implementation: a patient in UTC+8
logging at 07:00 is still on the previous UTC day, so ISO date keys would
report a broken streak every morning.

**Adherence** — pins the clinical rule that doses not yet due are not
failures, and separates "no rate yet" from a real 0%.

**StateView** — guards the ordering that stops a slow request rendering as
"nothing here", including the case where stale empty data is present during a
refetch. Also asserts that a resolved-but-undefined query is an error, not an
empty list, so a broken request cannot hide behind an empty state.

**Error translation** — asserts a policy denial reaches the user in plain
language, and that neither "row-level security" nor the table name leaks into
the message.

**Accessibility** — label association, required state announced as a word
rather than an asterisk, errors wired with `aria-describedby`, status badges
keeping their text label in icon-only mode, buttons announcing loading, and
the tab list exposing exactly one tab stop with arrow/Home/End navigation.
These break silently: nothing looks wrong on screen when a label stops being
associated with its input.

**Route guards** — `loading` waits instead of redirecting; a deactivated
clinician gets an explanation rather than the login form; a patient on an
admin route is sent home.

### PostgreSQL 17 (production's major version)

Production runs PostgreSQL 17; the project's PGlite runs 18. Before a
migration that changes scheduling or time arithmetic goes to production, the
`db` suite is also run on PGlite 0.3.16 (PostgreSQL 17.5) from outside the
repository, by aliasing `@electric-sql/pglite` in a throwaway Vitest config.
For migration 48 (2026-11-08): 853 of 869 passed; the 3 per-schedule-lock
tests and migration 45's concurrency suite cannot run there (PGlite 0.3
ignores `startParams`, so prepared transactions stay disabled, and its
`pageinspect` is a different build) and pass on PostgreSQL 18. The lock key
(`hashtextextended`) is identical on both, and the DST conversions were also
checked on production's 17.6 with a read-only expression that reads no
table.

What migration 48's tests do **not** prove (implementation review,
2026-11-09), because PGlite is one connection with no pg_cron and no lock
timeouts:

- **No two transactions ever run at the same moment.** The lock tests prove
  each writer takes the per-schedule lock and holds it until it commits
  (prepared transactions), and that a second decision is refused after the
  first commits; a real race is left to PostgreSQL's lock rules.
- **The rollback's table lock** is checked by its order in the script (lock,
  then the emptiness check, then the drop), not by staging a write in the
  window between them.
- **The resolution's re-check under the lock** (the conflict still exists, the
  caller is still the treating doctor) cannot be reached with a change
  made while the call waits.
- **The alert job's pg_cron schedule** and the rollback's unschedule never
  run in a test; production verification checks `cron.job_run_details`
  (`docs/deployment.md`, migration 48).

## Test environment configuration

`src/lib/env.ts` validates configuration at import time and throws when it is
missing — deliberately, so a misconfigured deployment fails at startup rather
than at the first sign-in. Tests import modules downstream of it, so the
`unit` project supplies obvious placeholder values. **No test makes a network
call**: everything exercises pure functions or renders components with data
passed directly.

## Browser journeys (Playwright)

42 tests against a **production build** served by `vite preview` — not the dev
server. The dev server transforms modules on demand and chunks differently, so
testing it would leave the artefact that actually ships unexercised, including
the lazy route chunks where a code-splitting mistake shows up.

Two projects: `desktop` (Chrome) and `mobile` (Pixel 7). The mobile project
runs only `responsive.spec.ts`, and the desktop project explicitly ignores it —
asserting a bottom bar at desktop width would fail on something correctly
absent.

**Production's headers.** `vite preview` sends the headers `vercel.json`
gives production — the Content-Security-Policy among them — read from that
file by `scripts/vercel-headers.ts`, so every spec runs under the policy the
site is served with; `security-headers.spec.ts` fails if the server stops
sending them. Without them, Print's PDF frame passed every test while
production's policy blocked it.

**A third project, `desktop-pdf-viewer`,** runs `print-under-csp.spec.ts` in
Google Chrome (`channel: 'chrome'`; install it with `npx playwright install
chrome`). Playwright's own headless Chromium has no PDF viewer, so Print
takes its tab route there and the frame is never tried. Under the served
policy it prints the prescription (patient and doctor) and the treatment
plan from the frame, opens the PDF in a tab where there is no viewer, and
reproduces the old failure under the policy without `frame-src`.

### What the browser suite covers

| Area | Examples |
| --- | --- |
| Public pages | Landing states there is no public sign-up and offers no sign-up link; unknown paths reach the not-found page; the landing page signs in through `/sign-in`, its anchors land clear of the sticky header, each section is revealed once and everything is shown at once under reduced motion, every picture loads, the hero portrait is within its 150KB budget, and nothing scrolls sideways at 360px |
| Recovery roadmap | The patient's page shows the plan's progress (activities and phase goals only), each phase's state and what is coming up, linked to where each is done; an activity is marked done from the keyboard with one call to the database's function; View Progress Charts lands on the charts with the 7- and 30-day periods and the Roadmap view; 360px without sideways scroll; the doctor's editor shows completions with their dates and adds a phase and an activity and reorders |
| Recovery progress | The patient's panel between today's entry and the journal and the clinician's above the recovery log both average the seeded week to 70% on 5 of 7 days; the period and indicator are radio groups driven by the arrow keys; a chart is read a day at a time from the keyboard and announced; the 30-day table has a row a day; 360px with the tooltip held inside the chart; contrast of charts, tooltip, table and goal snapshot in both themes |
| Sign in | Field-level validation; the failure message does not distinguish an unknown address from a wrong password; password reveal; landing on the correct role home |
| Route guards | Four protected paths redirect a signed-out visitor; a patient on an admin route is sent home; a signed-in user is moved off the landing page |
| Session | Survives a hard reload without bouncing to sign in; signing out locks the app again |
| Consent gate | Blocks a patient who has not consented, including via a deep link; releases once accepted |
| Patient | Logs a day and sees it in the journal; marks a dose taken; confirms an appointment; books a follow-up; requests a reschedule; Escape closes a dialog |
| Doctor | Caseload lists only their own patients; search; keyboard tab navigation on a patient record; writes a clinical note; registration dialog has no password field |
| Administrator | No patient section in navigation; dashboard shows counts and no patient name; audit log shows changed column names and not values; deactivates a doctor; cannot reach a patient screen by URL |
| Chatbot | With the Edge Function unavailable, the UI says so and keeps the patient's message rather than inventing a reply |
| Responsive | No horizontal scroll on a phone; bottom bar capped at five items; drawer opens and closes on Escape; tables become cards; touch targets clear 44px |

### Layout audit (opt-in)

`e2e/layout-audit.spec.ts` opens every signed-in route for the four roles
(33 routes, the doctor's Recovery tab among them). Each route is checked at
1440, 1366, 1280, 1024, 768 and 390px, against the same stub as the rest of
the suite.

- **It fails a route on** any horizontal page overflow at any width, or an
  uncaught script error.
- **It takes about five minutes,** so the regular suite skips it unless
  `RUN_LAYOUT_AUDIT=1` is set.
- **When to run it:** after any change to page layout, the shell or a shared
  component.

PowerShell:

```powershell
$env:RUN_LAYOUT_AUDIT = '1'; npx playwright test e2e/layout-audit.spec.ts --project=desktop; Remove-Item Env:RUN_LAYOUT_AUDIT
```

Bash:

```bash
RUN_LAYOUT_AUDIT=1 npx playwright test e2e/layout-audit.spec.ts --project=desktop
```

To keep full-page screenshots of every route at every width, set
`LAYOUT_SHOTS` to an existing folder outside the repository as well. It
writes one PNG per route and width, for example `patient_recovery--390.png`.

```powershell
$env:RUN_LAYOUT_AUDIT = '1'; $env:LAYOUT_SHOTS = "$env:TEMP\layout-shots"; New-Item -ItemType Directory -Force $env:LAYOUT_SHOTS | Out-Null; npx playwright test e2e/layout-audit.spec.ts --project=desktop
```

### What the browser suite deliberately does not test

**Authorization.** Supabase endpoints are intercepted and answered by a
PostgREST-shaped stub, so no policy is evaluated. That is not a shortcut, it
is the correct division: pointing a browser at a stub proves the interface
behaves; pointing SQL at PostgreSQL proves the data is protected. Testing
authorization through a stub would only prove the stub agrees with itself.

The stub answers *per principal* — a doctor's dataset contains only their own
patients, an administrator's contains no patient rows — so the browser tests
assert what each role is actually shown, without pretending to enforce it.

### Previewing the Super Admin console locally

The platform console can be looked at and clicked through before any real
Super Admin exists, against the same stub:

```bash
npm run preview:super-admin
```

That opens a browser at each starting point in turn - a new Super Admin
setting up an authenticator, a later sign-in entering its code, and a
session already verified - and moves to the next when the window is closed.
Add `-- --project=enrol`, `verify` or `console` for one. The authenticator
code is `123456`. Clinics, Clinic Admin invitations, the guidance
assistant's platform switch, platform announcements and the audit log are
kept in memory (`e2e/support/platform-preview.ts`); a second clinic is
refused, as production refuses it until migration 34. The overview at
`/platform` counts that memory, so its doctors and patients are always
none: the preview has no clinical people, as the console never reaches any.
`PREVIEW_SMOKE=1` runs it headless and clicks through each state itself.

None of it can reach production or ship with the website:

- **Its own build.** `playwright.preview.config.ts` builds the website into
  `.preview-dist/`, not `dist/`, with `VITE_SUPABASE_URL` set to
  `https://supabase.preview.invalid`. `.invalid` is reserved never to exist,
  and there is no key. `scripts/check-preview-build.ts` refuses to serve the
  build if it contains any real Supabase project address, and the server
  listens on `127.0.0.1` only.
- **No network beyond this machine.** Every Supabase request is answered in
  the browser by the stub, and a guard on the whole preview browser - every
  tab - aborts any request that is not to the local server or the `.invalid`
  address. The smoke run proves it blocks a Supabase-shaped address and a
  page opened in a second tab. The preview browser ignores the
  Content-Security-Policy `vite preview` serves: its `connect-src` allows
  only `*.supabase.co`, so it would refuse the `.invalid` address, and it
  is no barrier to production anyway - the guard is.
- **Not in the website.** The mock lives under `e2e/`, which nothing in
  `src/` imports, so `npm run build` - what Vercel runs - never contains it.
  `tests/unit/preview-isolation.test.ts` fails if that changes, if the build
  check stops refusing real addresses, or if the preview address could
  resolve.

What it cannot show is everything the database and Supabase Auth decide: a
real authenticator code, `aal2` and the checks behind every Super Admin
function, Row Level Security, `create-account` creating a sign-in and its
email being delivered. Those are covered by `tests/db/super-admin.test.ts`
and by the first real Super Admin.

### Two real defects this suite found

Both were invisible to jsdom tests and to manual clicking.

1. **A missing timestamp blanked an entire route.** `date-fns` `format()`
   throws `RangeError` on an invalid date. Called during render, that reached
   the router's error boundary and replaced the whole screen. Every formatter
   in `src/lib/format.ts` now degrades to `—`: a clinician losing a patient
   record because one value was null is far worse than a dash where a time
   should be.

2. **A save confirmation could never appear.** The recovery entry form is
   keyed on the saved entry's id so its initial values come from props rather
   than an effect. A successful save assigns that id, which changed the key
   and remounted the component — wiping the local "Saved." flag before it
   rendered. The confirmation now lives with the mutation that owns it.

## Defects that only the live database found

Two bugs survived every local suite and were caught by running against a real
Supabase project. Both are the same shape: a behaviour that is only wrong when
two clocks, or two engines, disagree — and the local harness had neither
disagreement.

1. **Doses generated eight hours early.** A schedule of 08:00 and 20:00 with
   `app.timezone = Asia/Manila` materialised at 00:00 and 12:00 Manila.
   `generate_series(date, date, interval)` resolves to the **timestamptz**
   overload, so the series value was already zone-aware and `AT TIME ZONE`
   converted *out* of the zone instead of into it. PGlite resolved the overload
   differently, so the assertion passed locally and failed on real PostgreSQL.
   Fixed by casting the series value to `date` (migration 13). The test now
   asserts the full set of dose times rather than only the earliest.

2. **Patients could not log their recovery entry for eight hours a day.**
   Saving the daily entry returned `23514` — "A recovery log cannot be dated in
   the future" — for any patient logging between midnight and 08:00 local. The
   database runs in UTC; the browser sends the patient's *local* date on
   purpose; the guard compared the two. For the first eight hours of every
   Manila day they disagreed and the guard read the patient's own today as
   tomorrow. This broke the single most important daily action in the product,
   during the morning, which is when a recovery app is most used. Fixed by
   resolving every calendar date through `public.app_today()` (migration 14).

Why no local suite could have caught the second one: every test ran the
database and the assertions on one clock and built dates with `current_date`,
so client and server always agreed — which is precisely the condition under
which the bug does not exist. `tests/db/application-timezone.test.ts` now pulls
the clocks apart deliberately, pinning the server to `Pacific/Niue` (UTC-11)
and the clinic to `Pacific/Kiritimati` (UTC+14). That 25-hour spread is wider
than a day, so the clinic's date is strictly ahead of the server's at *every*
instant — the mismatch is exercised on every run rather than during a lucky
window. The tests were confirmed to fail against the pre-fix schema and pass
against the fixed one.

The general lesson is not that the tests were weak. It is that a compatibility
layer can differ from the engine on overload resolution, and that a suite whose
clocks all agree cannot test clock disagreement. Both are reasons live
verification is a separate phase rather than a formality.

## What is not covered

Stated plainly rather than implied:

- **The Edge Functions have no automated tests.** They need a Deno runtime and
  live credentials. Their logic is deliberately thin — verify caller, check
  role, write, audit — with the real rules in the database. Both functions were
  confirmed to boot and to reject unauthenticated calls in production, but the
  guidance assistant's model path is exercised in production rather than by
  the suite: a real Gemini request was verified end to end through the UI.
  Everything either side of that call — authentication, authorisation, CORS,
  data minimisation, response validation and every failure branch — is tested
  here and was also verified against the deployed function.

  One bug reached production that only a real request could find. The turn
  type for a prior assistant message is `model_output`; both `model_response`
  and `model_response_step` appear in the documentation and both are rejected.
  Because the payload only contains a model turn once a conversation already
  has a reply, the first message in any conversation succeeded and the
  follow-up failed. The suite now pins the accepted value.
- **The browser suite runs against a stub, not a server.** Playwright drives a
  local production build with Supabase intercepted, so it tests the client's
  behaviour and not the database's. Anything enforced by a trigger or a policy
  is invisible to it — which is why it could not have found either defect
  above.
- **Load, concurrency and long-horizon scheduling are untested.** The pg_cron
  jobs have been confirmed to be registered and the dose generator to be
  idempotent on a second run, but no test covers a month of accumulated
  scheduling or simultaneous writers beyond the single duplicate-guard case in
  the reminder tests.
