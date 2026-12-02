import { format, subDays } from 'date-fns'
import { ChevronDown, Flame } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { LoadingState, StateView } from '@/components/feedback/state-view'
import { PageHeader } from '@/components/layout/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardBody } from '@/components/ui/card'
import { PageSection } from '@/components/ui/section-heading'
import { useCurrentUser } from '@/features/auth/auth-context'
import { calculateStreak, type RecoveryLog } from '@/features/recovery-logs/api'
import { DailyEntryForm } from '@/features/recovery-logs/components/daily-entry-form'
import {
  useRecoveryLogs,
  useSaveRecoveryLog,
} from '@/features/recovery-logs/hooks'
import { RecoveryProgress } from '@/features/recovery-progress/components/recovery-progress'
import { isDischarged } from '@/features/patient-care/api'
import { usePatientCare } from '@/features/patient-care/hooks'
import { CareEndedNotice } from '@/features/treatment-plans/components/care-ended-notice'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { formatDateRelative, toDateKey } from '@/lib/format'
import { cn } from '@/lib/utils'

/**
 * Modules 5.9 "Log Daily Recovery Progress", 5.10 "Maintain Recovery
 * Journal", 5.11 "View Recovery Trend Charts" and 5.12 "View Recovery
 * Streak".
 *
 * One entry per day, which the database enforces. Re-submitting today edits
 * the existing entry rather than failing, so a patient who wants to add
 * something later in the day simply can.
 *
 * Layout (Phase 3): today's entry beside the streak, then the trend charts
 * (5.11) - the recovery progress panel, full width - then the journal. The
 * panel replaced the fortnight of mood columns that once sat here: its mood
 * chart covers the same entries over 7 or 30 days,
 * alongside medication and treatment goals.
 */
export function RecoveryPage() {
  useDocumentTitle('My Recovery')
  const user = useCurrentUser()
  const patientId =
    user.profile.kind === 'patient' ? user.profile.patient.pat_id : ''

  const logsQuery = useRecoveryLogs(patientId)
  const saveLog = useSaveRecoveryLog(patientId)
  // Once the doctor has discharged the patient, the database refuses new
  // check-ins (migration 63); the form gives way to saying so, and the
  // journal below stays. Read fresh on every visit, so a reopened case brings
  // the form straight back.
  const careQuery = usePatientCare(patientId)
  const ended = isDischarged(careQuery.data)

  // Arriving from the Recovery Roadmap's "View Progress Charts", the page
  // opens at the charts. A client-side link does not scroll to a fragment.
  const chartsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (window.location.hash === '#progress-charts') chartsRef.current?.scrollIntoView()
  }, [])

  const todayKey = toDateKey()
  const todaysLog = logsQuery.data?.find(
    (log) => log.recovery_log_date === todayKey,
  )

  const streak = logsQuery.data ? calculateStreak(logsQuery.data) : 0
  const loggedDays = useMemo(
    () => new Set((logsQuery.data ?? []).map((log) => log.recovery_log_date)),
    [logsQuery.data],
  )

  return (
    <>
      <PageHeader
        title="My recovery"
        description="Record how each day goes. Your doctor sees these entries."
      />

      {/* --- Today's entry beside the streak (5.9, 5.12) ------------------ */}
      <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-8">
        {careQuery.isPending ? (
          <LoadingState label="Checking your care…" />
        ) : ended ? (
          <CareEndedNotice />
        ) : (
          <PageSection
            title={todaysLog ? 'Edit today’s entry' : 'Log today'}
            description={formatDateRelative(new Date())}
          >
            <Card variant="elevated">
              <CardBody>
                {logsQuery.isPending ? (
                  <LoadingState label="Loading today's entry…" />
                ) : (
                  /* Keyed on the entry being edited. A new key remounts the
                     form with the saved values as its initial state, instead
                     of copying them in with an effect after the first
                     render. */
                  <DailyEntryForm
                    key={todaysLog?.recovery_log_id ?? 'new-entry'}
                    initialMood={todaysLog?.recovery_log_mood_rating ?? null}
                    initialNotes={todaysLog?.recovery_log_notes ?? ''}
                    isEditing={Boolean(todaysLog)}
                    isSaving={saveLog.isPending}
                    wasJustSaved={saveLog.isSuccess}
                    savedAt={saveLog.submittedAt}
                    error={saveLog.error}
                    onSave={(values) =>
                      saveLog.mutate({ date: todayKey, ...values })
                    }
                  />
                )}
              </CardBody>
            </Card>
          </PageSection>
        )}

        <PageSection title="Recovery streak">
          <Card>
            <CardBody>
              <StreakCard streak={streak} loggedDays={loggedDays} />
            </CardBody>
          </Card>
        </PageSection>
      </div>

      {/* --- Trend charts: module 5.11 ------------------------------------- */}
      {/* The Recovery Roadmap's "View Progress Charts" lands here. */}
      <div id="progress-charts" ref={chartsRef} className="mt-section scroll-mt-28 lg:mt-8">
        <RecoveryProgress patientId={patientId} />
      </div>

      {/* --- Journal: module 5.10 ------------------------------------------ */}
      <PageSection
        className="mt-section lg:mt-8"
        title="Your journal"
        description="Most recent first."
      >
        <Card className="overflow-hidden">
          <StateView
            isPending={logsQuery.isPending}
            error={logsQuery.error}
            data={logsQuery.data}
            onRetry={() => void logsQuery.refetch()}
            empty={
              <div className="px-4 py-6 sm:px-5">
                <p className="font-medium text-heading">No entries yet</p>
                <p className="mt-1 text-sm text-muted">
                  Your first entry will appear here once you save it.
                </p>
              </div>
            }
          >
            {(logs) => <Journal logs={logs} />}
          </StateView>
        </Card>
      </PageSection>
    </>
  )
}

/** The latest entries first; the rest on request, in place. */
const JOURNAL_PREVIEW = 5

function Journal({ logs }: { logs: readonly RecoveryLog[] }) {
  const [showAll, setShowAll] = useState(false)
  const shown = showAll ? logs : logs.slice(0, JOURNAL_PREVIEW)
  const hidden = logs.length - JOURNAL_PREVIEW

  return (
    <>
      <ul className="divide-y divide-[var(--color-border)]">
        {shown.map((log) => (
          <li key={log.recovery_log_id}>
            <JournalEntry log={log} />
          </li>
        ))}
      </ul>
      {hidden > 0 ? (
        <div className="border-t border-[var(--color-border)] px-2 py-1.5 sm:px-3">
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={showAll}
            onClick={() => setShowAll((open) => !open)}
          >
            {showAll ? 'Show fewer' : `Show all ${logs.length} entries`}
          </Button>
        </div>
      ) : null}
    </>
  )
}

/**
 * One day: the date and mood always, the note as one line that opens to the
 * patient's own words in full.
 */
function JournalEntry({ log }: { log: RecoveryLog }) {
  const heading = (
    <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <span className="font-semibold text-heading">
        {formatDateRelative(log.recovery_log_date)}
      </span>
      {log.recovery_log_mood_rating ? (
        <span className="text-sm text-muted">
          Felt{' '}
          <span className="font-medium text-body">
            {MOOD_WORDS[log.recovery_log_mood_rating - 1]}
          </span>
        </span>
      ) : null}
    </span>
  )

  if (!log.recovery_log_notes) {
    return (
      <div className="px-4 py-3 sm:px-5">
        {heading}
        <p className="mt-0.5 text-sm text-muted">No notes recorded for this day.</p>
      </div>
    )
  }

  // One element for the note: a single line while closed, the patient's own
  // words in full once opened. Nothing is duplicated for assistive
  // technology, which reads the whole note either way.
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-start gap-3 px-4 py-3 hover:bg-surface-sunken/60 sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          {heading}
          <span className="mt-0.5 block truncate text-sm text-body group-open:mt-1.5 group-open:overflow-visible group-open:whitespace-pre-wrap group-open:text-base group-open:leading-relaxed">
            {log.recovery_log_notes}
          </span>
        </span>
        <ChevronDown
          className="mt-1 size-4 shrink-0 text-muted transition-transform duration-[var(--duration-fast)] group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
    </details>
  )
}

/**
 * Module 5.12: the streak, with the last seven days beside it so a single
 * number has something to read against. Both come from the journal already
 * on the page; nothing new is fetched or counted differently.
 */
function StreakCard({
  streak,
  loggedDays,
}: {
  streak: number
  loggedDays: ReadonlySet<string>
}) {
  const week = lastSevenDays()

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Flame className="size-6 shrink-0 text-warning-700" aria-hidden="true" />
        <p className="text-body">
          <span className="text-headline-md text-heading" data-numeric>
            {streak}
          </span>{' '}
          {streak === 1 ? 'day in a row' : 'days in a row'}
        </p>
      </div>
      <div>
        <p className="text-sm text-muted">Last 7 days</p>
        <ol
          className="mt-2 grid grid-cols-7 gap-1 text-center"
          aria-label="Entries in the last 7 days"
        >
          {week.map((day) => {
            const logged = loggedDays.has(toDateKey(day))
            return (
              <li key={toDateKey(day)} className="flex flex-col items-center gap-1">
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-6 rounded-full border-2',
                    logged
                      ? 'border-accent-600 bg-accent-500'
                      : 'border-[var(--color-border-strong)] bg-surface',
                  )}
                />
                <span aria-hidden="true" className="text-xs text-muted">
                  {format(day, 'EEE')}
                </span>
                <span className="sr-only">
                  {formatDateRelative(day)}: {logged ? 'entry recorded' : 'no entry'}
                </span>
              </li>
            )
          })}
        </ol>
      </div>
    </div>
  )
}

/** Today and the six days before it, oldest first, in local time. */
function lastSevenDays(): Date[] {
  const today = new Date()
  return Array.from({ length: 7 }, (_, index) => subDays(today, 6 - index))
}

const MOOD_WORDS = ['very poor', 'poor', 'okay', 'good', 'very good'] as const
