import { endOfToday, format, startOfToday } from 'date-fns'
import {
  AlarmClock,
  CalendarDays,
  CheckCircle2,
  Flame,
  NotebookPen,
  Target,
} from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { FormError } from '@/components/feedback/form-error'
import { EmptyState, StateView } from '@/components/feedback/state-view'
import {
  EmptyAppointmentsIllustration,
  EmptyTasksIllustration,
  FriendlyDoctorIllustration,
} from '@/components/illustrations/illustrations'
import { Badge, StatusBadge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import { HeroCard } from '@/components/ui/hero-card'
import { ProgressBar } from '@/components/ui/progress'
import { PulseLine } from '@/components/ui/pulse-line'
import { useAppointments, useSetAppointmentStatus } from '@/features/appointments/hooks'
import { useCurrentUser } from '@/features/auth/auth-context'
import { appointmentRequestView } from '@/features/appointments/appointment-rules'
import { patientDoseState, pickNextDose } from '@/features/medications/dose-status'
import { useDoses, useSetDoseStatus } from '@/features/medications/hooks'
import { calculateStreak } from '@/features/recovery-logs/api'
import { useRecoveryLogs } from '@/features/recovery-logs/hooks'
import { summariseGoals } from '@/features/treatment-plans/api'
import { useTreatmentPlans } from '@/features/treatment-plans/hooks'
import { LatestAnnouncementCard } from '@/features/announcements/components/latest-announcement-card'
import { useAnnouncementRealtime } from '@/features/announcements/realtime'
import { isDischarged } from '@/features/patient-care/api'
import { usePatientCare } from '@/features/patient-care/hooks'
import { isOpenCare } from '@/features/treatment-plans/api'
import { CareEndedNotice } from '@/features/treatment-plans/components/care-ended-notice'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { useFocusRecovery } from '@/hooks/use-focus-recovery'
import { useNow } from '@/hooks/use-now'
import { formatDate, formatDateTime, formatTime, toDateKey } from '@/lib/format'
import { appointmentRequestStatus, patientAppointmentStatus, patientDoseStatus } from '@/lib/status'
import { cn } from '@/lib/utils'

function greeting(now = new Date()): string {
  const hour = now.getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

const LINK = 'inline-flex min-h-11 items-center text-sm font-semibold text-brand-700 hover:underline sm:min-h-0'

/**
 * Module 5.6 "View Personal Recovery Dashboard", in the CEO design (p3).
 *
 * It answers one question first: "what do I need to do today?"
 *
 * - **Welcome:** the greeting, the day and how many doses are left, with the
 *   pulse line and the friendly doctor.
 * - **Next up:** the one hero card. The dose to take now (the earliest
 *   running late, otherwise the earliest still to come) and the screen's one
 *   filled button, Mark as taken.
 * - **Later today:** the rest of today's doses by part of the day. Each has a
 *   quieter Mark taken, and a status pill only when something is an
 *   exception.
 * - **How are you feeling today?:** today's recovery entry.
 * - **Today's progress and Upcoming care** sit beside them: doses taken,
 *   the treatment goal and the streak, then the next appointment.
 *
 * On a phone they stack in that order, so the dose that is due is the first
 * thing below the greeting. Every number is one the patient can act on.
 */
export function PatientDashboard() {
  useDocumentTitle('Dashboard')
  // "Mark taken" and "Confirm attendance" leave once they have worked: keyboard
  // focus moves on to the next thing on the page rather than to its top.
  const focusRecovery = useFocusRecovery()
  const user = useCurrentUser()
  const patient =
    user.profile.kind === 'patient' ? user.profile.patient : null

  const patientId = patient?.pat_id ?? ''
  const firstName = patient?.pat_first_name ?? ''

  const dosesQuery = useDoses(
    patientId,
    startOfToday().toISOString(),
    endOfToday().toISOString(),
  )
  const logsQuery = useRecoveryLogs(patientId)
  const appointmentsQuery = useAppointments(patientId)
  const plansQuery = useTreatmentPlans(patientId)
  const setDoseStatus = useSetDoseStatus(patientId)
  // Re-evaluated every minute, so a dose turns Running late while the page is open.
  const now = useNow()
  const setAppointmentStatus = useSetAppointmentStatus()
  // The dose the patient has just marked, so only its badge animates in -
  // never every badge on the page when it loads.
  const [confirmedId, setConfirmedId] = useState<string | null>(null)

  const todayKey = toDateKey()
  const loggedToday = logsQuery.data?.some(
    (log) => log.recovery_log_date === todayKey,
  )
  const streak = logsQuery.data ? calculateStreak(logsQuery.data) : 0

  const nextAppointment = appointmentsQuery.data
    ?.filter(
      (appointment) =>
        new Date(appointment.appointment_date) >= new Date() &&
        appointment.appointment_status !== 'cancelled',
    )
    .sort(
      (a, b) =>
        new Date(a.appointment_date).getTime() -
        new Date(b.appointment_date).getTime(),
    )[0]
  const nextRequest = nextAppointment ? appointmentRequestView(nextAppointment, 'patient') : null

  // Open care: an active plan (migration 61: Active or Discharged).
  const activePlan = plansQuery.data?.find((plan) =>
    isOpenCare(plan.treatment_plan_status),
  )
  // The patient's care (migration 63) - never inferred from their plans.
  const ended = isDischarged(usePatientCare(patientId).data)
  // A newly published announcement replaces the card's while Home is open.
  useAnnouncementRealtime()
  const goalProgress = activePlan
    ? summariseGoals(activePlan.treatment_goal)
    : null
  // The goal to work on next: the earliest target not yet achieved.
  const nextGoal = activePlan?.treatment_goal
    .filter((goal) => goal.treatment_goal_status !== 'achieved')
    .sort((a, b) =>
      (a.treatment_goal_target_date ?? '9999').localeCompare(
        b.treatment_goal_target_date ?? '9999',
      ),
    )[0]

  const doses = dosesQuery.data ?? []
  const takenCount = doses.filter(
    (dose) => dose.medication_log_status === 'taken',
  ).length
  const overdueCount = doses.filter(
    (dose) => patientDoseState(dose, now) === 'overdue',
  ).length
  const remaining = doses.filter(
    (dose) => dose.medication_log_status === 'pending',
  ).length

  const nextDose = pickNextDose(doses, now)
  const laterDoses = doses.filter(
    (dose) => dose.medication_log_id !== nextDose?.medication_log_id,
  )

  const markTaken = (doseId: string) => {
    setConfirmedId(doseId)
    setDoseStatus.mutate({ doseId, status: 'taken' })
  }

  return (
    <div ref={focusRecovery} className="space-y-section lg:space-y-8">
      {/* --- Welcome ----------------------------------------------------- */}
      <section
        aria-labelledby="welcome-heading"
        className="relative overflow-hidden rounded-[var(--radius-hero)] border border-[var(--color-border)] bg-gradient-to-r from-brand-50 to-accent-50 px-6 py-6 sm:px-8"
      >
        <div className="flex items-center justify-between gap-6">
          <div className="min-w-0">
            <h1
              id="welcome-heading"
              className="text-headline-lg text-heading sm:text-title"
            >
              {greeting()}, {firstName}
            </h1>
            <p className="mt-1.5 text-body-md text-muted">
              {format(new Date(now), 'EEEE d MMMM')}
              {doses.length > 0 ? (
                <span data-numeric>
                  {' · '}
                  {remaining === 0
                    ? 'every dose recorded'
                    : `${remaining} ${remaining === 1 ? 'dose' : 'doses'} to go`}
                </span>
              ) : null}
            </p>
            <PulseLine className="mt-3" />
          </div>
          {/* The friendly doctor (p2): decorative, and left out on a phone
              so the dose that is due is the first thing on screen. */}
          <div className="-my-6 hidden w-40 shrink-0 self-end sm:block lg:w-44">
            <FriendlyDoctorIllustration />
          </div>
        </div>
      </section>

      <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start lg:gap-8">
        <div className="min-w-0 space-y-section lg:space-y-6">
          {/* --- Next up: the one thing to do now ----------------------- */}
          {/* Once discharged, doses are history (migration 75): the medication
              page shows them; Home offers nothing to mark. */}
          {ended ? null : dosesQuery.isPending || dosesQuery.error ? (
            <Card>
              <StateView
                isPending={dosesQuery.isPending}
                error={dosesQuery.error}
                data={dosesQuery.data}
                onRetry={() => void dosesQuery.refetch()}
                loadingLabel="Loading today’s doses…"
              >
                {() => null}
              </StateView>
            </Card>
          ) : nextDose ? (
            <NextUpCard
              dose={nextDose}
              now={now}
              isSaving={
                setDoseStatus.isPending &&
                setDoseStatus.variables?.doseId === nextDose.medication_log_id
              }
              onTaken={() => markTaken(nextDose.medication_log_id)}
            />
          ) : (
            <Card>
              <EmptyState
                className="py-8"
                illustration={<EmptyTasksIllustration />}
                title={
                  doses.length === 0
                    ? 'No doses scheduled today'
                    : 'Nothing due right now'
                }
                {...(doses.length === 0 ? {} : { description: 'Every dose for today has been recorded.' })}
              />
            </Card>
          )}

          {/* --- Later today ------------------------------------------- */}
          {!ended && laterDoses.length > 0 ? (
            <Card>
              <CardHeader
                title="Later today"
                size="prominent"
                action={
                  <Link to="/patient/medications" className={LINK}>
                    All medications
                  </Link>
                }
              />
              <DoseGroups
                doses={laterDoses}
                now={now}
                confirmedId={confirmedId}
                savingId={
                  setDoseStatus.isPending
                    ? setDoseStatus.variables?.doseId
                    : undefined
                }
                onTaken={markTaken}
              />
            </Card>
          ) : null}

          {/* --- Today's recovery entry, until care has ended ------------ */}
          {ended ? (
            <CareEndedNotice />
          ) : (
            <Card>
              <CardBody className="flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0 flex-1 basis-64">
                  <h2 className="text-headline-md text-heading">
                    How are you feeling today?
                  </h2>
                  <p className="mt-1 text-sm text-muted">
                    {loggedToday
                      ? 'Recorded. Thank you.'
                      : 'A short note each day is what your doctor reviews before your next appointment.'}
                  </p>
                </div>
                {loggedToday ? (
                  <Badge tone="success">
                    <CheckCircle2 className="size-3.5" aria-hidden="true" />
                    Recorded
                  </Badge>
                ) : null}
                <Link
                  to="/patient/recovery"
                  className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                >
                  {loggedToday ? null : <NotebookPen aria-hidden="true" />}
                  {loggedToday ? 'Edit today’s entry' : 'Log today'}
                </Link>
              </CardBody>
            </Card>
          )}
        </div>

        <div className="min-w-0 space-y-section lg:space-y-6">
          {/* --- Today's progress: doses, goal, streak ------------------ */}
          <Card>
            <CardBody className="space-y-4">
              <h2 className="text-headline-md text-heading">Today’s progress</h2>
              {doses.length > 0 ? (
                <div>
                  <p className="text-sm font-medium text-heading" data-numeric>
                    {takenCount} of {doses.length}{' '}
                    {doses.length === 1 ? 'dose' : 'doses'} taken
                  </p>
                  <ProgressBar
                    className="mt-2"
                    value={Math.round((takenCount / doses.length) * 100)}
                    label="Today’s doses taken"
                    valueText={`${takenCount} of ${doses.length} doses taken`}
                  />
                  {overdueCount > 0 ? (
                    <p className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-warning-800">
                      <AlarmClock className="size-4" aria-hidden="true" />
                      {overdueCount} running late
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className={cn(doses.length > 0 && 'border-t border-[var(--color-border)] pt-4')}>
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-base font-semibold text-heading">
                    Treatment goals
                  </h3>
                  <Link to="/patient/treatment" className={LINK}>
                    View plan
                  </Link>
                </div>
                {plansQuery.isPending ? (
                  <p className="mt-2 text-sm text-muted">Loading…</p>
                ) : goalProgress && goalProgress.total > 0 ? (
                  <>
                    <p className="mt-1 text-sm text-muted">
                      <span className="font-medium text-heading" data-numeric>
                        {goalProgress.achieved} of {goalProgress.total}
                      </span>{' '}
                      achieved
                    </p>
                    {/* The bar repeats the sentence above rather than
                        replacing it, so the information does not depend on
                        seeing it. */}
                    <ProgressBar
                      className="mt-2"
                      value={goalProgress.percentage ?? 0}
                      tone="accent"
                      label="Treatment goals achieved"
                      valueText={`${goalProgress.achieved} of ${goalProgress.total} goals achieved`}
                    />
                    {nextGoal ? (
                      <p className="mt-3 flex items-start gap-2 text-sm text-body">
                        <Target
                          className="mt-0.5 size-4 shrink-0 text-muted"
                          aria-hidden="true"
                        />
                        <span>
                          <span className="text-muted">Next: </span>
                          {nextGoal.treatment_goal_description}
                          {nextGoal.treatment_goal_target_date ? (
                            <span className="text-muted">
                              {' '}
                              · by{' '}
                              {formatDate(nextGoal.treatment_goal_target_date)}
                            </span>
                          ) : null}
                        </span>
                      </p>
                    ) : null}
                  </>
                ) : (
                  <p className="mt-1 text-sm text-muted">
                    Your doctor has not set any goals yet.
                  </p>
                )}
              </div>

              {/* The streak, as encouragement (p3's soft teal note). */}
              <p className="flex items-center gap-2.5 rounded-[var(--radius-md)] bg-accent-50 px-3 py-2.5 text-sm text-accent-800">
                <Flame className="size-4 shrink-0" aria-hidden="true" />
                {streak === 0 ? (
                  'Log today to begin your streak.'
                ) : (
                  <span>
                    <span className="font-semibold" data-numeric>
                      {streak}
                    </span>{' '}
                    {streak === 1 ? 'day logged in a row' : 'days logged in a row'}
                  </span>
                )}
              </p>
            </CardBody>
          </Card>

          {/* --- Latest announcement (migration 76), only when there is one */}
          <LatestAnnouncementCard />

          {/* --- Upcoming care ------------------------------------------ */}
          <Card>
            <CardHeader
              title="Upcoming care"
              size="prominent"
              action={
                <Link to="/patient/appointments" className={LINK}>
                  All appointments
                </Link>
              }
            />
            {appointmentsQuery.isPending ? (
              <CardBody>
                <p className="text-muted">Loading…</p>
              </CardBody>
            ) : nextAppointment ? (
              <CardBody className="space-y-3">
                <div>
                  <p className="text-sm text-muted">Next appointment</p>
                  <p className="mt-0.5 flex items-start gap-2 text-body-lg font-semibold text-heading">
                    <CalendarDays
                      className="mt-1 size-5 shrink-0 text-role"
                      aria-hidden="true"
                    />
                    <span data-numeric>
                      {formatDateTime(nextAppointment.appointment_date)}
                    </span>
                  </p>
                </div>
                {nextRequest ? (
                  <StatusBadge status={appointmentRequestStatus[nextRequest]} />
                ) : (
                  <StatusBadge
                    status={patientAppointmentStatus[nextAppointment.appointment_status]}
                  />
                )}
                {/* Migration 78: the doctor booked it; the answer is given
                    on the appointments page, with its decline confirmation. */}
                {nextRequest === 'awaiting_you' ? (
                  <Link
                    to={`/patient/appointments?appointment=${nextAppointment.appointment_id}`}
                    className={buttonVariants({ variant: 'secondary', block: true })}
                  >
                    Answer request
                  </Link>
                ) : null}
                {nextAppointment.appointment_status === 'scheduled' && !nextRequest ? (
                  <Button
                    block
                    variant="secondary"
                    isLoading={setAppointmentStatus.isPending}
                    onClick={() =>
                      setAppointmentStatus.mutate({
                        appointmentId: nextAppointment.appointment_id,
                        status: 'confirmed',
                      })
                    }
                  >
                    Confirm attendance
                  </Button>
                ) : null}
                {/* A confirmation the server refused says so (NA-02). */}
                {setAppointmentStatus.isError &&
                setAppointmentStatus.variables?.appointmentId ===
                  nextAppointment.appointment_id ? (
                  <FormError
                    error={setAppointmentStatus.error}
                    title="Your attendance was not confirmed"
                  />
                ) : null}
              </CardBody>
            ) : (
              <EmptyState
                className="py-6"
                illustration={<EmptyAppointmentsIllustration />}
                title="No appointments yet."
                action={
                  <Link
                    to="/patient/appointments"
                    className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                  >
                    Book a follow-up
                  </Link>
                }
              />
            )}
          </Card>
        </div>
      </div>
    </div>
  )
}

/* ---- Next up ----------------------------------------------------------- */

type TodayDose = NonNullable<ReturnType<typeof useDoses>['data']>[number]

function doseName(dose: TodayDose): string {
  return dose.medication_schedule?.medication_schedule_name ?? 'Medication'
}

/**
 * The hero card (p1, p3): the dose to take now, with the screen's one filled
 * button. White text on the text-safe brand gradient.
 */
function NextUpCard({
  dose,
  now,
  isSaving,
  onTaken,
}: {
  dose: TodayDose
  now: number
  isSaving: boolean
  onTaken: () => void
}) {
  const name = doseName(dose)
  const time = formatTime(dose.medication_log_scheduled_at)
  const late = patientDoseState(dose, now) === 'overdue'
  return (
    <HeroCard>
      <section
        aria-label="Next up"
        className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4"
      >
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-white">
            <span>
              Next up · <span data-numeric>{time}</span>
            </span>
            {late ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5">
                <AlarmClock className="size-3.5" aria-hidden="true" />
                Running late
              </span>
            ) : null}
          </p>
          <p className="mt-1 text-headline-md text-white">{name}</p>
          {dose.medication_schedule?.medication_schedule_dosage ? (
            <p className="text-body-md text-white">
              {dose.medication_schedule.medication_schedule_dosage}
            </p>
          ) : null}
        </div>
        <Button
          size="lg"
          className="bg-white text-brand-700 hover:bg-brand-50 active:bg-brand-100 max-sm:w-full"
          isLoading={isSaving}
          onClick={onTaken}
        >
          Mark as taken
          <span className="sr-only">
            : {name} at {time}
          </span>
        </Button>
      </section>
    </HeroCard>
  )
}

/* ---- Later today: grouped by part of the day ----------------------------- */

const PARTS = [
  { label: 'Morning', until: 12 },
  { label: 'Afternoon', until: 17 },
  { label: 'Evening', until: 24 },
] as const

function DoseGroups({
  doses,
  now,
  confirmedId,
  savingId,
  onTaken,
}: {
  doses: readonly TodayDose[]
  now: number
  confirmedId: string | null
  savingId: string | undefined
  onTaken: (doseId: string) => void
}) {
  const sorted = doses.toSorted(
    (a, b) =>
      new Date(a.medication_log_scheduled_at).getTime() -
      new Date(b.medication_log_scheduled_at).getTime(),
  )
  const groups = PARTS.map((part, index) => {
    const from = index === 0 ? 0 : PARTS[index - 1]!.until
    return {
      label: part.label,
      items: sorted.filter((dose) => {
        const hour = new Date(dose.medication_log_scheduled_at).getHours()
        return hour >= from && hour < part.until
      }),
    }
  }).filter((group) => group.items.length > 0)

  return (
    <div className="px-4 pb-2 sm:px-5">
      {groups.map((group) => (
        <section key={group.label} aria-label={group.label} className="pt-3">
          <h3 className="border-b border-[var(--color-border)] pb-1.5 text-sm font-semibold text-muted">
            {group.label}
          </h3>
          <ul className="divide-y divide-[var(--color-border)]">
            {group.items.map((dose) => {
              const state = patientDoseState(dose, now)
              const isDone = dose.medication_log_status === 'taken'
              const name = doseName(dose)
              const time = formatTime(dose.medication_log_scheduled_at)
              return (
                <li
                  key={dose.medication_log_id}
                  className={cn(
                    'flex flex-wrap items-center gap-x-4 gap-y-2 py-3',
                    // The tint is a second cue; the words and icon carry it.
                    state === 'overdue' && '-mx-2 rounded-[var(--radius-md)] bg-warning-50 px-2',
                  )}
                >
                  <span className="w-14 shrink-0 font-semibold text-brand-700" data-numeric>
                    {time}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-heading">{name}</p>
                    {dose.medication_schedule?.medication_schedule_dosage ? (
                      <p className="text-sm text-muted">
                        {dose.medication_schedule.medication_schedule_dosage}
                      </p>
                    ) : null}
                  </div>
                  {/* Status pills show only exceptions (p1): a dose still to
                      come needs none. */}
                  {state !== 'due' ? (
                    <StatusBadge
                      key={state}
                      status={patientDoseStatus[state]}
                      className={cn(
                        isDone && confirmedId === dose.medication_log_id && 'motion-confirm',
                      )}
                    />
                  ) : null}
                  {!isDone ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      isLoading={savingId === dose.medication_log_id}
                      onClick={() => onTaken(dose.medication_log_id)}
                    >
                      Mark taken
                      <span className="sr-only">
                        : {name} at {time}
                      </span>
                    </Button>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
