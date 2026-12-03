# Phase 4: the CEO's design system, applied

- **Source of truth:** `RecoverEase-Dashboard-Redesign (1).pdf`, kept in Downloads and never in the repo. It has four pages:
  1. The system sheet
  2. The illustration set
  3. The Patient Home mockup
  4. The My recovery mockup
- **Branch:** `feat/ceo-design-system-phase-4`, worktree `.claude/worktrees/ceo-design-phase-4`, from origin/main 478eb41.
- **Out of scope:** PR #103 is not touched.

## Audit: what main already has, against the PDF

Phase 2A (PR #81) built the tokens from this same PDF. These already match it, and `docs/ui-design.md` measures them:

| Already done | Where |
|---|---|
| Every light and dark colour named on page 1, as semantic tokens | `src/index.css`, `tests/unit/theme-tokens.test.ts` |
| The brand gradient #2563EB → #1B8FCB → #14B8A6, plus a text-safe variant | `--color-gradient-*`, `.brand-gradient` |
| Self-hosted Figtree; 36/700 page title, 22/700 section, 17/400 body, 15/400 helper | `text-title`, `text-headline-md`, `text-base`, `text-sm` |
| 16px cards with a 1px line and no heavy shadow | `Card`, `--radius-lg` |
| Light, Dark and System themes | `theme-control`, `:root[data-theme='dark']` |
| Teal for done; amber for late; red kept for emergencies | `src/lib/status.ts`, token families |

What the PDF asks for and main **does not** do yet. The list comes from `docs/ui-design.md` › "Left for later phases" plus a page-by-page comparison with the mockups:

| # | Gap | PDF |
|---|---|---|
| G1 | `text-xs` and `text-label-sm` are 12px. 88 uses. | "Never below 14" |
| G2 | The dark theme's primary button is #2563EB under white. The design's dark primary is #6B9BFF, which needs dark text. | p1 dark mode |
| G3 | Buttons have an 8px radius | "Radius 14" |
| G4 | No hero card: 20px radius, logo gradient, faint plus | p1 "Hero card" |
| G5 | No pulse line under page titles, in loading, or in empty states | p1 "The pulse line" |
| G6 | Secondary buttons are teal-outlined. The design's quieter button is a blue outline. | p1 "Outline", "Small outline" |
| G7 | Patient dose words are "Overdue" and "Missed" (red) | "Say 'Not taken', never 'Missed'", "Running late" in amber |
| G8 | No illustrations in the app | p2, nine subjects |
| G9 | Patient Home is a list-first layout | p3: welcome hero, Next up hero card, Later today, Today's progress, Upcoming care, mood prompt |
| G10 | My recovery has the entry and streak on top, then the full-width panel, then the journal | p4: entry and Recent entries on the left, the progress card on the right, the streak as a pill by the title |

Draft PR #82 (Phase 2B, from an older main, unmerged) covers part of G1 and G7 in shared components. Its code is **not** merged into this branch, because it would conflict. Its decisions are carried over where they still apply: no shared status red, and shared components at 15px.

## Design-system specification (what this phase adds)

**Tokens** (`src/index.css`, light and dark, and the light island inside dark):

- `--radius-control: 14px`, used by buttons. `--radius-hero: 20px`, used by hero cards.
- `--color-action`, `--color-action-hover`, `--color-action-active`, `--color-on-action`:
  - **Light:** #2563EB, #1D4FC4, #183F9C, with white text.
  - **Dark:** #6B9BFF, #8DB3FF, #A9C6FF, with #0B1220 text.
  - The primary button reads only these.
- `text-xs` and `text-label-sm` become 14/20, the floor. No component sets a smaller size.

**Components:**

| Component | Rule |
|---|---|
| `Button` | Primary fill (`action` tokens), 14px radius. `secondary` becomes the blue outline (the "quieter" action). `outline` stays neutral. One filled primary per screen. |
| `HeroCard` (new) | 20px radius, text-safe brand gradient (white text measured ≥ 4.5:1 along its length), faint plus at 10% opacity, at most one per screen. No small text on it below 15px. |
| `PulseLine` (new) | The logo's ECG stroke, blue → teal. It sits under every page title, for every role (p1: "sits under each page title"; widened in the compliance review), and on Patient Home's welcome. Decorative (`aria-hidden`). |
| `EmptyState` (`InlineEmpty` + illustration) | Soft blue tint, an illustration or the pulse, and one short line. |
| Illustrations (new, `src/components/illustrations/`) | Nine inline-SVG components. 3px #0F2747 outline, round caps and joins, flat fills from the p2 palette, a soft circle backdrop, adult proportions, varied skin and hair. `role="img"` with a title, or `aria-hidden` when the text beside them says the same thing. |
| Status words (patient only) | Dose `overdue` → "Running late" (amber). `missed` → "Not taken" (amber, not red). Clinician screens keep the clinical words. |

**Where illustrations go (p2's own captions), and where they never go:**

| Subject | Where |
|---|---|
| Friendly doctor | Patient Home welcome hero |
| Healthcare assistant | Guidance chat, before the first message |
| Recovering at home | Treatment plan, when there is no plan yet |
| Medicine | Medications, nothing due today |
| Recovery milestones | Recovery roadmap header |
| Doctor and patient | Appointments, next-appointment banner area |
| Empty: notifications | Notifications, "You're all caught up." |
| Empty: appointments | Upcoming care and Appointments, when there are none |
| Empty: nothing to do | Patient Home and Medications, when nothing is due |

None go on the doctor's patient record, reports, any table, or any Clinic Admin or Super Admin screen. Those stay compact and dense; they get the shared tokens, buttons, cards, type and the 14px floor only.

## Patient Home (p3)

```
[ Welcome hero: "Good morning, Alice" · date · "N doses to go" · pulse | doctor illustration ]
[ Next up hero card: time · name · dose · (Mark as taken) ]  | [ Today's progress: doses bar · goal · streak nudge ]
[ Later today: grouped Morning/Afternoon/Evening, outline Mark taken ] | [ Upcoming care: next or illustrated empty + Book a follow-up ]
[ How are you feeling today? · Log today / Edit entry ]
```

- **Data and actions are the existing ones:**
  - `useDoses`, `useSetDoseStatus`, `patientDoseState`
  - appointments and Confirm attendance
  - plans and goals, streak, care-ended notice
- **"Next up":** the earliest dose not yet taken, a running-late dose first.
- **One filled button:** "Mark as taken" on the hero, which is white on the gradient. The others are outlined.

## My recovery (p4)

```
title + "N days in a row" pill
[ How are you today? (mood faces, optional) · note · Update entry ] | [ Recovery progress card                     ]
[ Recent entries: 7-day strip · 5 latest, expand · Show all        ] | [ 7/30 · pill tabs · headline · chart · How… ]
```

- **Kept from Phase 3:**
  - journal expand and Show all
  - the 7-day strip, moved into Recent entries
  - one chart at a time
  - Overall, Mood, Medication, Treatment goals and Roadmap
  - folded method notes
  - the "not a medical assessment" line
- **The progress card shows one headline figure for the selected category,** as p4 does, in place of Phase 3's three-figure summary. Each figure still appears once.
- **No calculation changes:** `progress.ts` is untouched.

## Not changed

- Schema, RLS, authentication, Edge Functions
- Medication schedules and dose logic
- Recovery, subscription and payment calculations
- Appointment logic, and the chatbot's safety rules

## Verification

- `RUN_LAYOUT_AUDIT=1`: 33 routes at 1440, 1366, 1280, 1024, 768 and 390px. It is extended to run in Light and Dark.
- Before and after screenshots.
- Typecheck, lint, unit, E2E and build.
- Tests that pin old words or layout are updated deliberately and listed.
