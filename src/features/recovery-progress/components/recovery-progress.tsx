import { AlertTriangle, ChevronDown, Table2 } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'

import { LoadingState, describeError } from '@/components/feedback/state-view'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DataTable, TBody, TD, TH, THead, TR } from '@/components/ui/data-table'
import { MOOD_OPTIONS } from '@/features/recovery-logs/components/mood-scale'
import { RoadmapProgress } from '@/features/recovery-roadmap/components/roadmap-progress'
import { formatDateRelative } from '@/lib/format'
import { cn } from '@/lib/utils'

import { useRecoveryProgress } from '../hooks'
import {
  formatMoodAverage,
  formatPercent,
  formatPeriod,
  goalSnapshot,
  summariseProgress,
  type DayProgress,
  type ProgressRange,
} from '../progress'
import { ChoiceGroup } from './choice-group'
import { DailyChart, type ChartDay, type ChartTick } from './daily-chart'
import { GoalSnapshotView } from './goal-snapshot'

type Indicator = 'overall' | 'mood' | 'medication' | 'goals' | 'roadmap'

const RANGES = [
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
] as const satisfies readonly { value: ProgressRange; label: string }[]

const INDICATORS = [
  { value: 'overall', label: 'Overall' },
  { value: 'mood', label: 'Mood' },
  { value: 'medication', label: 'Medication' },
  { value: 'goals', label: 'Treatment goals' },
  // Migration 45: the recovery roadmap's activities and phase goals.
  { value: 'roadmap', label: 'Roadmap' },
] as const satisfies readonly { value: Indicator; label: string }[]

const PERCENT_TICKS: ChartTick[] = [0, 25, 50, 75, 100].map((value) => ({
  value,
  label: `${value}%`,
}))

const MOOD_TICKS: ChartTick[] = MOOD_OPTIONS.map((option) => ({
  value: option.value,
  label: String(option.value),
}))

/**
 * Recovery progress (the 2nd-half plan's progress charts), for the patient on
 * My recovery and for their clinician on the record's Recovery tab: one
 * panel, the same in both places.
 *
 * One period - today and the 6 or 29 days before it - scopes everything
 * below it. The period's three figures (overall, mood, doses taken) are
 * stated once, in the summary row; below it one chart area shows one
 * indicator at a time, so the charts are never stacked. Treatment goals and
 * the roadmap are snapshots rather than days, so they keep their own views
 * instead of a day-by-day chart. Each of the three reads behind it loads and
 * fails on its own, so a medication record that will not load leaves the
 * mood chart readable; only the overall score, which needs both, waits for
 * both.
 *
 * Every number on it is worked out in `progress.ts`. What it summarises is
 * what was recorded. It is not an assessment of anyone's health, and says
 * so.
 */
export function RecoveryProgress({
  patientId,
  audience,
  live = false,
}: {
  patientId: string
  /** Whose words the panel uses: the patient's, or the clinician's. */
  audience: 'patient' | 'doctor'
  /** The clinician's copy, which refreshes itself (see `useRecoveryProgress`). */
  live?: boolean
}) {
  const [range, setRange] = useState<ProgressRange>(7)
  const [indicator, setIndicator] = useState<Indicator>('overall')
  const [isTableOpen, setTableOpen] = useState(false)
  const headingId = useId()
  const tableId = useId()

  const progress = useRecoveryProgress(patientId, range, { live })
  const { days, today, logs, doses, plans } = progress
  const period = formatPeriod(days)

  const summary = summariseProgress({
    days,
    logs: logs.data ?? [],
    doses: doses.data ?? [],
  })

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b border-[var(--color-border)] px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <h2 id={headingId} className="text-headline-md text-heading">
              Recovery progress
            </h2>
            <p className="mt-0.5 text-sm text-muted">{period}</p>
          </div>
          <ChoiceGroup
            legend="Period"
            options={RANGES}
            value={range}
            onChange={setRange}
          />
        </div>

        <div
          aria-busy={progress.isSwitching}
          className={cn(
            'space-y-5 p-4 transition-opacity duration-[var(--duration-base)] sm:p-5',
            progress.isSwitching && 'opacity-60',
          )}
        >
          {/* The CEO design (p4): the categories as pills, then the selected
              category's one headline figure, then its chart. Each figure is
              stated once, beside the chart it summarises. */}
          <div className="min-w-0">
            <ChoiceGroup
              legend="Show the chart for"
              options={INDICATORS}
              value={indicator}
              onChange={setIndicator}
              appearance="pills"
              wrapOnPhone
            />
            <Headline
              indicator={indicator}
              days={days}
              summary={summary}
              logs={logs}
              doses={doses}
            />
            <div className="mt-3">
              {indicator === 'overall' ? (
                <OverallChart period={period} summary={summary} logs={logs} doses={doses} />
              ) : indicator === 'mood' ? (
                <MoodChart period={period} summary={summary} logs={logs} />
              ) : indicator === 'medication' ? (
                <MedicationChart period={period} summary={summary} doses={doses} audience={audience} />
              ) : indicator === 'roadmap' ? (
                <section aria-label="Recovery roadmap">
                  {plans.isPending ? (
                    <LoadingState label="Loading the roadmap…" />
                  ) : plans.error ? (
                    <SourceProblem error={plans.error} what="The roadmap" onRetry={() => void plans.refetch()} />
                  ) : (
                    <RoadmapProgress
                      patientId={patientId}
                      plans={plans.data ?? []}
                      range={progress.shownRange}
                      today={today}
                      period={period}
                      live={live}
                    />
                  )}
                </section>
              ) : (
                <section aria-label="Treatment goals">
                  {plans.isPending ? (
                    <LoadingState label="Loading treatment goals…" />
                  ) : plans.error ? (
                    <SourceProblem
                      error={plans.error}
                      what="Treatment goals"
                      onRetry={() => void plans.refetch()}
                    />
                  ) : (
                    <GoalSnapshotView
                      snapshot={goalSnapshot(plans.data ?? [], today)}
                      today={today}
                      audience={audience}
                    />
                  )}
                </section>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-start gap-x-4 gap-y-3 border-t border-[var(--color-border)] pt-4">
            <Button
              variant="outline"
              size="sm"
              aria-expanded={isTableOpen}
              aria-controls={tableId}
              onClick={() => setTableOpen((open) => !open)}
            >
              <Table2 aria-hidden="true" />
              {isTableOpen ? 'Hide the data table' : 'Show the data table'}
            </Button>
            <MethodNotes audience={audience} />
          </div>
          <div id={tableId} hidden={!isTableOpen}>
            {isTableOpen ? (
              <ProgressTable
                period={period}
                days={summary.days}
                moodLoaded={logs.data !== undefined}
                dosesLoaded={doses.data !== undefined}
              />
            ) : null}
          </div>

          <p className="text-xs text-muted">
            These figures summarise what has been recorded. They are not a
            medical assessment.
          </p>
        </div>
      </Card>
    </section>
  )
}

type SourceQuery<T> = {
  data: T | undefined
  error: unknown
  isPending: boolean
  refetch: () => unknown
}

type Summary = ReturnType<typeof summariseProgress>

/* ---- The selected category's figure, stated once --------------------- */

function Headline({
  indicator,
  days,
  summary,
  logs,
  doses,
}: {
  indicator: Indicator
  days: readonly string[]
  summary: Summary
  logs: SourceQuery<unknown>
  doses: SourceQuery<unknown>
}) {
  const moodState = sourceState(logs)
  const dosesState = sourceState(doses)
  const { overall, mood, medication } = summary

  if (indicator === 'overall') {
    return (
      <Figure
        label="Mood and medication combined"
        state={
          moodState === 'failed' || dosesState === 'failed'
            ? 'failed'
            : moodState === 'loading' || dosesState === 'loading'
              ? 'loading'
              : 'ready'
        }
        value={overall.average === null ? null : formatPercent(overall.average)}
        detail={
          overall.average === null
            ? 'No mood rating or resolved dose recorded.'
            : `Based on ${overall.daysWithData} of ${days.length} days with records.`
        }
      />
    )
  }
  if (indicator === 'mood') {
    return (
      <Figure
        label="Average reported mood"
        state={moodState}
        value={
          mood.average === null ? null : (
            <>
              {formatMoodAverage(mood.average)}{' '}
              <span className="text-body-md font-normal text-muted">/ 5</span>
            </>
          )
        }
        detail={
          mood.average === null
            ? 'No mood rating recorded.'
            : `Rated on ${mood.ratedDays} of ${summary.days.length} days`
        }
      />
    )
  }
  if (indicator === 'medication') {
    return (
      <Figure
        label="Doses taken"
        state={dosesState}
        value={medication.rate === null ? null : `${medication.rate}%`}
        detail={
          medication.resolved === 0 && medication.pending === 0
            ? 'No doses were scheduled.'
            : medication.rate === null
              ? `${medication.pending} ${medication.pending === 1 ? 'dose' : 'doses'} not yet recorded.`
              : `${medication.taken} of ${medication.resolved} resolved ${medication.resolved === 1 ? 'dose' : 'doses'} taken${
                  medication.pending > 0 ? ` · ${medication.pending} not yet recorded` : ''
                }`
        }
      />
    )
  }
  // Treatment goals and the roadmap are snapshots: their views state them.
  return null
}

function sourceState(query: SourceQuery<unknown>): 'loading' | 'failed' | 'ready' {
  if (query.error) return 'failed'
  return query.data === undefined ? 'loading' : 'ready'
}

/** One big figure with what it is and what it rests on beside it (p4). */
function Figure({
  label,
  state,
  value,
  detail,
}: {
  label: string
  state: 'loading' | 'failed' | 'ready'
  value: ReactNode
  detail: string
}) {
  const ready = state === 'ready' && value !== null
  return (
    <div className="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
      {ready ? (
        <p className="text-headline-xl text-heading" data-numeric>
          {value}
        </p>
      ) : null}
      <div className="min-w-0 text-sm text-muted" data-numeric>
        <span>{label}</span>
        {' · '}
        <p className="inline">
          {ready
            ? detail
            : state === 'loading'
              ? 'Loading…'
              : state === 'failed'
                ? 'Not available.'
                : detail}
        </p>
      </div>
    </div>
  )
}

/* ---- The chart area: one indicator at a time --------------------------- */

function OverallChart({
  period,
  summary,
  logs,
  doses,
}: {
  period: string
  summary: Summary
  logs: SourceQuery<unknown>
  doses: SourceQuery<unknown>
}) {
  const failed = [
    logs.error ? { what: 'Mood entries', query: logs } : null,
    doses.error ? { what: 'Medication records', query: doses } : null,
  ].filter((source) => source !== null)
  const isReady = logs.data !== undefined && doses.data !== undefined
  const { average, daysWithData } = summary.overall

  return (
    <section aria-label="Overall recovery progress">
      {failed.length > 0 ? (
        <div className="space-y-2">
          {failed.map(({ what, query }) => (
            <SourceProblem
              key={what}
              error={query.error}
              what={what}
              onRetry={() => void query.refetch()}
            />
          ))}
          <p className="text-sm text-muted">
            The overall score needs both, so it is not shown rather than
            worked out from one.
          </p>
        </div>
      ) : !isReady ? (
        <ChartLoading label="Loading recovery progress…" />
      ) : average === null ? (
        <NoData>
          No mood rating or resolved dose was recorded on any of these days.
        </NoData>
      ) : (
        <DailyChart
          kind="line"
          days={summary.days.map(overallDay)}
          domain={[0, 100]}
          ticks={PERCENT_TICKS}
          label={`Overall recovery progress by day, ${period}`}
          description={`Average ${formatPercent(average)}, from ${daysWithData} of ${summary.days.length} days with records.`}
        />
      )}
    </section>
  )
}

function MoodChart({
  period,
  summary,
  logs,
}: {
  period: string
  summary: Summary
  logs: SourceQuery<unknown>
}) {
  const { average, ratedDays } = summary.mood

  return (
    <section aria-label="Mood">
      {logs.error ? (
        <SourceProblem
          error={logs.error}
          what="Mood entries"
          onRetry={() => void logs.refetch()}
        />
      ) : logs.data === undefined ? (
        <ChartLoading label="Loading mood entries…" />
      ) : average === null ? (
        <NoData>No mood rating was recorded on any of these days.</NoData>
      ) : (
        <>
          <DailyChart
            kind="line"
            days={summary.days.map(moodDay)}
            domain={[1, 5]}
            ticks={MOOD_TICKS}
            label={`Mood rating by day, ${period}`}
            description={`Average ${formatMoodAverage(average)} out of 5, from ${ratedDays} rated ${ratedDays === 1 ? 'day' : 'days'}. 1 is very poor and 5 is very good.`}
          />
          <p className="mt-2 text-xs text-muted">
            1 Very poor · 2 Poor · 3 Okay · 4 Good · 5 Very good. Higher is a
            better reported mood; a day without a rating is a gap in the line.
          </p>
        </>
      )}
    </section>
  )
}

/**
 * A dose that was not taken, in the reader's words: the patient's "not taken"
 * (the CEO design) or the clinician's "missed". Display only; the stored
 * status and every figure are the same for both.
 */
const NOT_TAKEN_WORD = { patient: 'not taken', doctor: 'missed' } as const

function MedicationChart({
  period,
  summary,
  doses,
  audience,
}: {
  period: string
  summary: Summary
  doses: SourceQuery<unknown>
  audience: 'patient' | 'doctor'
}) {
  const medication = summary.medication

  return (
    <section aria-label="Medication">
      {doses.error ? (
        <SourceProblem
          error={doses.error}
          what="Medication records"
          onRetry={() => void doses.refetch()}
        />
      ) : doses.data === undefined ? (
        <ChartLoading label="Loading medication records…" />
      ) : medication.resolved === 0 && medication.pending === 0 ? (
        <NoData title="No doses due">No doses were scheduled on these days.</NoData>
      ) : medication.rate === null ? (
        <NoData title="No resolved doses">
          None of the {medication.pending}{' '}
          {medication.pending === 1 ? 'dose' : 'doses'} on these days has
          been recorded as taken, {NOT_TAKEN_WORD[audience]} or skipped yet.
        </NoData>
      ) : (
        <DailyChart
          kind="bar"
          days={summary.days.map(medicationDay)}
          domain={[0, 100]}
          ticks={PERCENT_TICKS}
          label={`Doses taken by day, ${period}`}
          description={`${medication.rate}% of ${medication.resolved} resolved doses taken, with resolved doses on ${medication.daysWithResolved} of ${summary.days.length} days.`}
        />
      )}
    </section>
  )
}

/** How the figures are worked out: the arithmetic, not a warning, so it folds away. */
function MethodNotes({ audience }: { audience: 'patient' | 'doctor' }) {
  return (
    <details className="group min-w-0 flex-1 basis-64 text-sm">
      <summary className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] font-medium text-brand-700 hover:underline">
        <ChevronDown
          className="size-4 transition-transform duration-[var(--duration-fast)] group-open:rotate-180"
          aria-hidden="true"
        />
        How is this calculated?
      </summary>
      <div className="mt-2 max-w-prose space-y-2 text-xs text-muted">
        <p>
          <span className="font-medium text-body">Overall.</span> Each day is
          the average of what was recorded that day: the mood rating on a
          0–100% scale (1 is 0%, 3 is 50%, 5 is 100%) and the share of
          resolved doses taken. A day with neither is left blank, never
          counted as zero, and the headline is the average of the days shown.
          Treatment goals are shown separately, as they stand today.
        </p>
        <p>
          <span className="font-medium text-body">Medication.</span> Each bar
          is one day: doses taken ÷ (taken + {NOT_TAKEN_WORD[audience]} + skipped). Doses not yet
          recorded are left out, and a small ring marks a day with no
          resolved dose. The headline counts every resolved dose in the
          period, so it can differ slightly from the average of the bars.
        </p>
      </div>
    </details>
  )
}

function ProgressTable({
  period,
  days,
  moodLoaded,
  dosesLoaded,
}: {
  period: string
  days: readonly DayProgress[]
  moodLoaded: boolean
  dosesLoaded: boolean
}) {
  const unavailable = 'Not available'
  return (
    <DataTable caption={`Recovery progress by day, ${period}`} containerClassName="mt-4">
      <THead>
        <tr>
          <TH>Date</TH>
          <TH>Mood</TH>
          <TH>Medication</TH>
          <TH>Overall</TH>
        </tr>
      </THead>
      <TBody>
        {days.map((day) => (
          <TR key={day.date}>
            <TH scope="row" className="whitespace-nowrap font-medium text-heading">
              {formatDateRelative(day.date)}
            </TH>
            <TD>{moodLoaded ? moodText(day) : unavailable}</TD>
            <TD>
              {!dosesLoaded
                ? unavailable
                : day.adherence === null
                  ? dosesText(day)
                  : `${formatPercent(day.adherence)} (${dosesText(day)})`}
            </TD>
            <TD data-numeric>
              {moodLoaded && dosesLoaded ? overallText(day) : unavailable}
            </TD>
          </TR>
        ))}
      </TBody>
    </DataTable>
  )
}

/* ---- One day, in words --------------------------------------------------
   The same wording in the tooltip, the announcement and the table. */

function moodText(day: DayProgress): string {
  if (day.mood === null) return 'No rating'
  return `${day.mood} of 5, ${MOOD_OPTIONS[day.mood - 1]?.label ?? ''}`
}

function dosesText(day: DayProgress): string {
  if (day.resolved > 0) {
    return `${day.doses.taken} of ${day.resolved} ${day.resolved === 1 ? 'dose' : 'doses'} taken`
  }
  if (day.doses.pending > 0) return 'No resolved doses yet'
  return 'No doses due'
}

function overallText(day: DayProgress): string {
  return day.overall === null ? 'No data' : formatPercent(day.overall)
}

function overallDay(day: DayProgress): ChartDay {
  const parts = [
    day.moodScore === null ? null : `Mood ${formatPercent(day.moodScore)}`,
    day.adherence === null ? null : `Medication ${formatPercent(day.adherence)}`,
  ].filter((part) => part !== null)
  return {
    date: day.date,
    value: day.overall,
    valueText: overallText(day),
    details: parts.length > 0 ? parts : ['No rating and no resolved doses'],
  }
}

function moodDay(day: DayProgress): ChartDay {
  return { date: day.date, value: day.mood, valueText: moodText(day) }
}

function medicationDay(day: DayProgress): ChartDay {
  return day.adherence === null
    ? { date: day.date, value: null, valueText: dosesText(day) }
    : {
        date: day.date,
        value: day.adherence,
        valueText: formatPercent(day.adherence),
        details: [dosesText(day)],
      }
}

/* ---- States ------------------------------------------------------------- */

function ChartLoading({ label }: { label: string }) {
  // The chart's own height, so the panel does not jump when it arrives.
  return (
    <div className="flex h-45 items-center justify-center sm:h-60">
      <LoadingState label={label} />
    </div>
  )
}

function NoData({
  title = 'No data in this period.',
  children,
}: {
  title?: string
  children: ReactNode
}) {
  return (
    <div className="rounded-[var(--radius-md)] bg-surface-sunken px-4 py-6 text-center">
      <p className="font-semibold text-heading">{title}</p>
      <p className="mt-1 text-sm text-muted">{children}</p>
    </div>
  )
}

function SourceProblem({
  error,
  what,
  onRetry,
}: {
  error: unknown
  what: string
  onRetry: () => void
}) {
  const { kind } = describeError(error)
  const why =
    kind === 'network'
      ? ' Check your internet connection and try again.'
      : kind === 'permission'
        ? ' This account is not permitted to view them.'
        : ' Trying again usually helps.'

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius-md)] bg-surface-sunken px-4 py-3"
    >
      <AlertTriangle className="size-4 shrink-0 text-danger-700" aria-hidden="true" />
      <p className="min-w-0 flex-1 text-sm text-body">
        <span className="font-semibold text-heading">{what} could not be loaded.</span>
        {why}
      </p>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  )
}
