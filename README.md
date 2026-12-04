<div align="center">

<img src="public/icons/icon-192.png" alt="RecoverEase logo" width="88" />

# RecoverEase

**A multi-clinic recovery management platform that connects patients with their care team.**

Treatment plans · medication tracking · appointments · daily recovery monitoring · an AI guidance assistant

[**Live demo →**](https://recoverease-web.vercel.app)

![React](https://img.shields.io/badge/React_19-20232A?logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript_strict-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite_8-646CFF?logo=vite&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_v4-06B6D4?logo=tailwindcss&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-3FCF8E?logo=supabase&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL_RLS-4169E1?logo=postgresql&logoColor=white)
![Playwright](https://img.shields.io/badge/Playwright-2EAD33?logo=playwright&logoColor=white)
![Vercel](https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white)

</div>

---

## Overview

Recovery happens mostly at home, between appointments, where the care team
can't see it. RecoverEase gives patients one place to follow their treatment
plan, take their medication on time and record how they're doing each day.
Their doctor sees that progress as it happens.

It started as a capstone project at the University of Cebu, College of
Computer Studies, built against a 14-module specification. It grew into a
multi-tenant SaaS product with clinic subscriptions, a platform console and
an AI assistant that knows the patient's records. It runs in production.

<table>
  <tr>
    <td align="center" width="34%">
      <img src="public/landing/hero-patient.webp" alt="Patient dashboard on a phone showing today's doses, an overdue dose and the recovery entry" width="260" /><br />
      <sub><b>Patient:</b> today's doses, overdue reminders and the daily recovery entry</sub>
    </td>
    <td align="center" width="66%">
      <img src="public/landing/feature-chat.webp" alt="Guidance chat: a patient asks how to remember an afternoon dose and the assistant answers" /><br />
      <sub><b>AI guidance chat:</b> general recovery guidance with a clear safety notice</sub>
      <br /><br />
      <img src="public/landing/record-doctor.webp" alt="Doctor's view of a patient's recovery log with daily ratings" /><br />
      <sub><b>Doctor:</b> the patient's recovery log, rated day by day</sub>
    </td>
  </tr>
</table>

## Highlights

- **The database enforces security.** Every read and write passes through
  PostgreSQL Row Level Security. Route guards only decide what is *rendered*.
  RLS decides what is *readable*, so a user who gets past a redirect still
  gets zero rows.
- **Four roles, strict boundaries.** Patients see only their own records,
  doctors only their assigned patients, and Clinic Admins manage their clinic
  but **cannot read patient records**. A platform-level Super Admin sits
  behind an authenticator-app (TOTP) gate.
- **An AI assistant that knows the patient's records.** It answers from the
  patient's own medications, appointments and plan. Its replies are
  structured output, checked with Zod before anything is stored or shown.
  Critical concerns are escalated to the care team, and the provider key
  never reaches the browser.
- **Built as SaaS.** Clinics are tenants with subscription plans and plan
  limits. Billing goes through PayMongo, with a sandbox checkout and a signed
  webhook.
- **Installable PWA.** It has an offline page and Web Push reminders for
  medication and appointments.
- **Heavily tested.** About 3,000 automated tests, including 1,100+ database
  tests that run every migration in a real PostgreSQL and attack the RLS
  policies as each role.

## Features

| Area | Patient | Doctor | Clinic Admin | Super Admin |
| --- | :---: | :---: | :---: | :---: |
| Sign-in, account setup, consent gate | ● | ● | ● | ● |
| Treatment plans, goals and a recovery roadmap | ● | ● | | |
| Prescriptions, medication schedules, dose tracking | ● | ● | | |
| Daily recovery log and progress charts | ● | ● | | |
| Appointments, requests and reschedules | ● | ● | | |
| Notifications and Web Push reminders | ● | ● | | |
| AI recovery guidance assistant | ● | ● | ● | |
| Clinical notes, discharge and reopening a case | | ● | | |
| Reports and analytics (PDF / spreadsheet export) | | ● | ● | |
| Doctor accounts, announcements, audit log, settings | | | ● | |
| Clinic subscription and billing | | | ● | ● |
| Platform overview, clinics, Clinic Admins | | | | ● |

## Architecture

```
Browser — React SPA (Vercel, installable PWA)
  │
  ├── supabase-js ──► PostgREST ──► PostgreSQL
  │                                   └── Row Level Security decides
  │                                       every read and write
  │
  └── Edge Functions (Deno) — only for what the browser must not do
        • create-account, reset-account-password   service-role operations
        • chatbot-reply                            AI provider call + escalation
        • paymongo-checkout, paymongo-webhook      billing
        • send-push                                Web Push delivery
```

There is no separate application server. The browser talks to PostgREST
directly and the database decides what each user can see. Work that needs a
privileged credential runs in Edge Functions, next to the data and the
policies it depends on. That keeps one backend, one secret store and one
place to check permissions. I chose this over Next.js server routes, which
would have meant two backends. The reasoning is in
[`docs/architecture.md`](./docs/architecture.md#why-not-nextjs).

### Tech stack

| Layer | Choice |
| --- | --- |
| UI | React 19, TypeScript (strict), Vite 8 |
| Styling | Tailwind CSS v4 with CSS-first design tokens |
| Server state | TanStack Query |
| Forms and validation | React Hook Form + Zod |
| Backend | Supabase: PostgreSQL, Auth, Edge Functions (Deno) |
| Authorization | PostgreSQL Row Level Security |
| AI | OpenAI Responses API, structured output |
| Payments | PayMongo (sandbox) |
| Documents | `pdf-lib` and `fflate`, generated in the browser |
| Testing | Vitest, React Testing Library, PGlite, Playwright, axe-core |
| Hosting | Vercel (frontend), Supabase (backend) |

## Security

- Roles are read from a database table, never from user-editable JWT metadata.
- RLS helper functions live in a private, unexposed schema with `EXECUTE`
  revoked from `PUBLIC`.
- Deactivating a doctor revokes their data access at the database level.
- Doctors can't edit a patient's adherence records, patients can't read
  clinical notes, and Clinic Admins can't read patient records.
- The audit log is append-only for every role. For patient tables it records
  *which* columns changed, never their values, so the admins who read it
  learn nothing about patients.
- Service-role and provider keys exist only as Edge Function secrets. The
  client's environment module declares only the publishable values, so client
  code can't read a secret even by mistake.
- `vercel.json` ships a strict Content-Security-Policy and the standard
  security headers.

The full model, including its known limits, is in
[`docs/security.md`](./docs/security.md).

## Testing

| Suite | What it proves |
| --- | --- |
| **Database** (Vitest + PGlite) | Every migration runs into a real in-process PostgreSQL, no Docker needed. Queries then run as each role to prove tenant isolation, doctor scoping, admin boundaries, blocked privilege escalation, workflow integrity and scheduler idempotency. |
| **Unit and component** (Vitest + RTL) | The logic that can be silently wrong: streaks across time zones, adherence maths, dose identity, loading/empty/error states, route guards and accessibility wiring. |
| **End to end** (Playwright + axe) | Journeys for every role on a production build, on desktop and on a phone viewport, with automated accessibility checks. |

```bash
npm test            # unit + database tests, no configuration needed
npm run test:e2e    # browser journeys
npm run verify      # lint + typecheck + test + build
```

What the tests do *not* cover is listed in [`docs/testing.md`](./docs/testing.md).

## Getting started

**Prerequisites:** Node.js 20.19+ (or 22.12+), plus a Supabase project and the
[Supabase CLI](https://supabase.com/docs/guides/cli) to run the full app.

```bash
git clone https://github.com/recovereasedev/RecoverEase.git
cd RecoverEase
npm install
cp .env.example .env.local   # add your Supabase URL and publishable key
npm run dev
```

Set up the backend:

```bash
supabase link --project-ref <your-project-ref>
supabase db push                         # apply the migrations
supabase functions deploy create-account
supabase functions deploy chatbot-reply
supabase secrets set ALLOWED_ORIGINS="http://localhost:5173"
```

Each variable is explained in [`.env.example`](./.env.example). Only
`VITE_`-prefixed publishable values go to the browser. Without the AI keys,
the assistant reports that it is unavailable and everything else still works.
Full deployment steps, including scheduled jobs and secrets, are in
[`docs/deployment.md`](./docs/deployment.md).

### Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start the dev server |
| `npm run build` | Type-check and build for production |
| `npm run lint` | Lint with oxlint |
| `npm run typecheck` | Type-check without emitting |
| `npm test` | Unit and database tests |
| `npm run test:e2e` | Playwright browser tests |
| `npm run db:types` | Regenerate database types from the migrations |
| `npm run verify` | Lint, typecheck, test and build |

## Project structure

```
src/
  app/          providers, router, route guards, lazy-loaded pages
  components/   UI primitives, layout shell, feedback states
  features/     one folder per feature (api, hooks, components, pages)
  lib/          Supabase client, query keys, formatting, documents, PWA
  types/        database types generated from the migrations
supabase/
  migrations/   versioned SQL, the single source of truth for the schema
  rollbacks/    down migrations
  functions/    Edge Functions and shared code
tests/          unit/ and db/ suites
e2e/            Playwright journeys
docs/           architecture, database, security, testing, deployment
```

## Documentation

| Document | Covers |
| --- | --- |
| [Architecture](./docs/architecture.md) | System design, stack decisions, data flow |
| [Database](./docs/database.md) | Schema, assumptions, indexes |
| [Authentication](./docs/authentication.md) | Provisioning, sessions, consent gate |
| [Security](./docs/security.md) | RLS model, access matrix, PHI handling, limitations |
| [Testing](./docs/testing.md) | Strategy, the RLS test harness, coverage gaps |
| [Deployment](./docs/deployment.md) | Setup, secrets, scheduled jobs, checklist |
| [UI design](./docs/ui-design.md) | Design tokens, contrast, accessibility, responsiveness |

## Author

**Kean Caballero** built this as a capstone project at the University of
Cebu, College of Computer Studies.

## License

All rights reserved. The source is public for portfolio and review purposes.
It may not be reused without permission.
