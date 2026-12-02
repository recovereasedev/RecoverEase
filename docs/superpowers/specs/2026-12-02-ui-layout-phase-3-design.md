# Phase 3: system-wide layout optimisation and UI cleanup

Status: **Direction A approved by Kean, 2026-12-02; implemented** on this branch.
Branch `feat/ui-layout-optimization-phase-3`, worktree
`.claude/worktrees/ui-layout-phase-3`, from origin/main 75a4f89. Not PR #103.

## Intent

The interface is correct but loose. Some pages scroll further than they need
to, leave a desktop column empty, stack large charts, or repeat a figure the
page has already shown. The goal is a compact, consistent layout across all
four roles, without changing any behaviour, data or safety wording.

**Non-goals.** No new palette, typeface or brand direction. `docs/ui-design.md`
and the approved "Calm, caring, clear" PDF already fix colour, type, contrast
and tone. No schema, RLS, Edge Function, auth, billing, dose or progress
arithmetic changes.

**Anti-goals.** These would make the work a failure even if it shipped:

- hiding medical, privacy, consent or validation wording to save space
- text smaller than the current scale
- touch targets under 44px on a phone
- a chart that stops being keyboard-readable

## How the audit was done

`e2e/layout-audit.spec.ts` (new) signs in as each role against the browser
tests' Supabase stub, so no real data is touched. It opens all 32 signed-in
routes at 1440, 1366, 768 and 390px and asserts no horizontal overflow. With
`LAYOUT_SHOTS=<dir>` it also saves full-page screenshots.

**Baseline: 32/32 routes pass at all four widths. No page overflows today.**
The problems are density and hierarchy, not breakage.

Two blank areas in the screenshots are gaps in the stub, not layout faults,
and are left alone:

- the Clinic Admin dashboard's statistics RPC is not stubbed
- Platform overview's Checkout activity is not stubbed

## Layout inventory

| Page | Now | Verdict |
| --- | --- | --- |
| **Patient · My recovery** | Mood form (2/3) beside a lone streak card (1/3), with the rest of that column empty. The journal lists every entry in full. Below it, two full-width charts are stacked (overall, then the selected indicator), with about 300 words of method text inline. The page is about 2,300px tall at 1440. | **Redesign** (priority) |
| Patient · Dashboard | Today (2/3) and Recovery/Upcoming (1/3). Compact. | Keep |
| Patient · Treatment plan | Plan card and goals side by side. | Keep |
| Patient · Medications | Due today, Coming up and Prescriptions on the left. This week and phone reminders on the right. The reminders card has a 4-bullet explainer that makes the right column about 2× the left. | Trim: explainer into an expandable "About these reminders" (all text kept) |
| Patient · Appointments | Next appointment and History. | Keep |
| Patient · Calendar, Roadmap, Announcements, Notifications | Lists and calendar. Fine. | Keep, spacing check only |
| Patient · Guidance chat | Full-height chat. | Keep |
| Patient · My profile | Contact form (2/3) and record (1/3). The phone-notification card's description is long. | Keep. Light copy check, safety and privacy text kept |
| Doctor · Dashboard | Needs attention and Today's appointments (2/3), Your patients (1/3). | Keep |
| Doctor · Patients, Appointments, Calendar, Reports, Announcements, Profile | Already two-column where it helps. | Keep |
| Doctor · Patient record | Already tabbed, with a stat band. The Recovery tab hosts the shared `RecoveryProgress`, so it changes with My recovery. | Changes via the shared panel only |
| Clinic Admin · Settings | Subscription, then five full-width setting cards, each with a 900px-wide input for a short value (time zone, a number of minutes). About 2,200px tall. | **Two-column grid of setting cards** on desktop, one column below `lg` |
| Clinic Admin · Dashboard, Doctors, Announcements, Audit, Reports, Profile, Checkout | Already structured. | Keep |
| Super Admin · Overview | Platform totals band. An announcements card at half width with an empty right half. A "Subscriptions and revenue" band of 6 tiles that repeats the two panels below it: per-plan clinic counts duplicate Subscription overview, and Total revenue duplicates Revenue overview's "Collected, all time". | **Remove the duplicated tile band**, keep the total-subscribers and revenue figures in their panels, and put announcements beside the totals |
| Super Admin · Clinics, Announcements, Audit | Lists. Fine. | Keep |

## Layout rules (applied everywhere it changes)

1. Two columns on desktop (`lg`, 1024px+) only where two things are read
   together. Collapse to one column below `lg`.
2. A column is never left empty beside a tall sibling. Either fill it with
   related content or stretch the sibling.
3. A figure appears once per page. A panel that shows it in detail owns it.
4. Method notes, long help and "how it is worked out" text go in a
   `<details>` disclosure with a plain label. Safety, privacy, consent and
   "not a medical assessment" lines stay visible.
5. Long lists show the latest few (5) with a **Show all** control that
   expands in place, so nothing moves to a new page.
6. One chart area per panel, switched by the existing radio-group selector.
   Charts are never stacked.
7. Existing tokens only: `gap-section`, `CardBody` padding, the type scale.
   No global spacing token changes, so pages not listed above do not move.

## Directions considered

All three keep the approved palette, type and components. They differ in
layout and density.

**A. Paired columns and disclosure (recommended).** Fix only the pages in
the inventory:

- pair related blocks side by side
- one chart area with the selector
- compact, expandable journal rows with Show all
- method text behind disclosures

*Trade-off:* least risk, and most pages stay as they are. Scrolling is cut
where it is worst: My recovery by roughly a third, Settings by roughly half.

**B. Page-level tabs.** Split long pages into tabs: My recovery as
Today / Progress / Journal, Settings as Clinic / Assistant / Medication.

*Trade-off:* least scrolling, but it hides information behind clicks. It
breaks the design's "knows what to do in three seconds" rule for patients,
because the streak and charts would sit behind a tab.

**C. Global density pass.** Shrink the section gap, card padding and
page-title size in the tokens, then add grids.

*Trade-off:* everything gets denser at once, including the patient screens
built for readability. It moves every page and every e2e layout assertion,
which is the largest regression surface.

## The My recovery design (direction A)

```
Desktop (lg+)
┌──────────────────────────────────────┬──────────────────────┐
│ Log today / Edit today's entry       │ Recovery streak      │
│  mood scale 1–5, notes, Save         │  N days in a row     │
│                                      │  last 7 days: ●●●○●●○│
│                                      │  (logged / not)      │
├──────────────────────────────────────┴──────────────────────┤
│ Recovery progress            26 Nov – 2 Dec     [7d][30d]   │
│  Overall 70% · Mood 4.0/5 · Doses taken 60% · Goals 0 of 1  │  ← summary, once
│  Show: [Overall][Mood][Medication][Treatment goals][Roadmap]│
│  ┌ one chart, ~220px tall ──────────────────────────────┐   │
│  └───────────────────────────────────────────────────────┘   │
│  ▸ How these figures are worked out   [Show the data table] │
│  These figures summarise what has been recorded. They are   │
│  not a medical assessment.                                  │
├─────────────────────────────────────────────────────────────┤
│ Your journal                                                │
│  Yesterday · Felt good · first line of notes…        ▾      │
│  … 5 rows …                                    Show all (N) │
└─────────────────────────────────────────────────────────────┘
Phone: the same blocks stacked in the same order.
```

- **Streak** sits beside the entry form, with a 7-day strip showing which days
  have an entry. It is derived from the journal the page already loads, so
  there is no new query and no new arithmetic.
- **Summary** is the panel's headline figures in one row of type. They are
  stated once there and no longer repeated above each chart.
- **Chart area:** "Overall" joins Mood, Medication, Treatment goals and
  Roadmap in the existing radio group. Overall is selected by default. One
  chart shows at a time.
- **Journal rows** show date, mood and a one-line preview. Each row expands
  (`<details>`) to the full note. The latest 5 show, and the rest come with
  **Show all**.
- Kept as they are:
  - the `#progress-charts` anchor
  - the 7/30-day radio group
  - keyboard chart reading
  - the data table
  - care-ended notice
  - every figure

The same panel renders on the doctor's Recovery tab, so the doctor gets the
same compaction.

## Challenge pass

`grill-me` is not installed, so this was done by hand.

**Does the streak deserve a column?**
- On its own, no. That is why it gains the 7-day strip, which gives it
  meaning beyond a single number.
- The form stays wider (about 2/3). The streak column is about 20rem.

**Is "Overall" as a tab hiding the headline?**
- No. The overall percentage is in the summary row, which is always visible.
- Only the chart switches.

**Does collapsing method text hide anything important?**
- The text explains the arithmetic. It is not a warning.
- The "not a medical assessment" line stays visible.

**Will doctors lose anything?**
- No. Every number and the data table remain.
- Their copy also stops stacking two charts.

**Removing Super Admin's tile band: does a figure vanish?**
- The per-plan counts are in Subscription overview, and total revenue and
  this month are in Revenue overview.
- Total subscribers moves into the Subscription overview header, so nothing
  is lost.

**Settings in two columns: do long descriptions get cramped?**
- At about 520px a card's description runs to 3–4 lines.
- Inputs shrink to a sensible width, which reads better than 900px.

## Tests that pin today's layout (to update deliberately)

`e2e/recovery-progress.spec.ts` asserts:

- the progress heading sits below the journal heading
- the "Based on 5 of 7 days" text and the overall chart's name
- the indicator radios

The Super Admin console spec asserts the overview's totals. Any assertion
changed is listed in the final report as intentional.

## Left to the builder

Exact column ratios, the disclosure labels, and whether Medications' and
Profile's copy trims are worth it once the layout is seen.

## As built (2026-12-03)

- Between 1024 and 1279px the sidebar leaves too little room for two
  columns inside a card. The progress panel's summary-beside-chart split
  overflowed by 58px at 1024px, so it starts at `xl` (1280px). Below that,
  the summary row sits above the chart. Settings' two-column grid also
  starts at `xl`.
- The layout audit now also covers 1280 and 1024px. At 1024 it found a
  2px overflow in the Clinic Admin's Reports header, which predates this
  work. It is fixed in `PageHeader` by capping the actions row at the
  container width, so the buttons wrap.
- Goals were left out of the summary row. Treatment goals and the roadmap
  are snapshots rather than figures for the period, and their own views
  already state them.
- Medications: the reminder notes are medication-safety instructions,
  pinned word for word by tests. They were kept verbatim, and the card was
  moved to a full-width row with its settings beside its notes.
