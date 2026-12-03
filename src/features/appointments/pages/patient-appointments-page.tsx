import { CalendarPlus, CalendarX } from 'lucide-react'
import { useRef, useState, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'

import { FormError } from '@/components/feedback/form-error'
import { EmptyState, StateView } from '@/components/feedback/state-view'
import { EmptyAppointmentsIllustration } from '@/components/illustrations/illustrations'
import { PageHeader } from '@/components/layout/page-header'
import { StatusBadge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardBody } from '@/components/ui/card'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Textarea } from '@/components/ui/field'
import { ListRow, ListRows } from '@/components/ui/list-row'
import { PageSection } from '@/components/ui/section-heading'
import type { Appointment } from '@/features/appointments/api'
import {
  appointmentRequestView,
  appointmentTimeError,
  closedAppointmentPhrase,
  isActiveAppointment,
  isAgreedAppointment,
} from '@/features/appointments/appointment-rules'
import { AppointmentRequestAnswer } from '@/features/appointments/components/appointment-request-answer'
import { useAppointmentAnchor } from '@/features/appointments/use-appointment-anchor'
import {
  useAppointments,
  useCreateAppointment,
  useCreateRescheduleRequest,
  useSetAppointmentStatus,
} from '@/features/appointments/hooks'
import { useCurrentUser } from '@/features/auth/auth-context'
import { useQueryKeys } from '@/features/auth/use-query-keys'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { useFocusRecovery } from '@/hooks/use-focus-recovery'
import { formatDateTime, formatRelative } from '@/lib/format'
import { focusFirstInvalid } from '@/lib/form-focus'
import { appointmentRequestStatus, patientAppointmentStatus, rescheduleRequestStatus } from '@/lib/status'
import { supabase } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import { useQuery } from '@tanstack/react-query'

/** The earliest value the datetime picker accepts: now, rounded to a minute. */
function minimumBookingValue(): string {
  const now = new Date()
  now.setSeconds(0, 0)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`
}

/**
 * Modules 6.1 "Schedule Follow-up Appointment", 6.2 "View Appointment
 * Calendar", 6.5 "Request Appointment Reschedule", 6.6 "Confirm Appointment
 * Attendance" and 6.7 "View Appointment History".
 *
 * There is no doctor picker. Module 6.1 books a follow-up with the patient's
 * own clinician, and a database trigger refuses anything else, so offering a
 * choice would only produce rejected bookings.
 */
/**
 * What the Next appointment card asks of the patient. A request nobody has
 * accepted is not yet an appointment to attend (migration 78).
 */
function nextAppointmentInstruction(appointment: Appointment): string {
  switch (appointmentRequestView(appointment, 'patient')) {
    case 'awaiting_doctor':
      return 'Your doctor has not confirmed this request yet. You can still cancel it.'
    case 'awaiting_you':
      return 'Your doctor booked this time. Confirm or decline it.'
    default:
      return 'Confirm that you will attend, or ask for a different time.'
  }
}

export function PatientAppointmentsPage() {
  const queryKeys = useQueryKeys()
  useDocumentTitle('Appointments')
  // "Confirm" leaves once the appointment is confirmed, as does "Cancel" once
  // its dialog has handed focus back to it: keyboard focus moves to the next
  // action rather than to the top of the page.
  const focusRecovery = useFocusRecovery()
  const user = useCurrentUser()
  const patient =
    user.profile.kind === 'patient' ? user.profile.patient : null
  const patientId = patient?.pat_id ?? ''

  const appointmentsQuery = useAppointments(patientId)
  const createAppointment = useCreateAppointment()
  const setStatus = useSetAppointmentStatus()
  const createReschedule = useCreateRescheduleRequest()
  // A notification's link to one appointment (migration 74).
  const anchor = useAppointmentAnchor(!appointmentsQuery.isPending)

  const [isBookingOpen, setBookingOpen] = useState(false)
  const [bookingValue, setBookingValue] = useState('')
  const [bookingProblem, setBookingProblem] = useState<string | null>(null)
  const [reschedulingId, setReschedulingId] = useState<string | null>(null)
  const [rescheduleValue, setRescheduleValue] = useState('')
  const [rescheduleReason, setRescheduleReason] = useState('')
  const [rescheduleProblem, setRescheduleProblem] = useState<string | null>(null)
  // Cancelling cannot be undone from this screen, and it tells the doctor, so
  // it is confirmed first — as it is on the clinician's side. Held as the
  // appointment rather than a boolean so the dialog can say which one.
  const [cancelling, setCancelling] = useState<{
    id: string
    when: string
  } | null>(null)

  // Set synchronously, before a mutation is dispatched (NA-04). The disabled
  // state that `isPending` drives is committed on a later render, so two
  // clicks in the same task both got through, and React Query does not
  // deduplicate concurrent `mutate()` calls. The same guard the clinician's
  // scheduling dialog has.
  const bookingInFlight = useRef(false)
  const rescheduleInFlight = useRef(false)

  // The patient's own reschedule requests, so a pending one is visible rather
  // than the patient wondering whether the request went anywhere.
  const requestsQuery = useQuery({
    queryKey: queryKeys.appointments.rescheduleRequests(),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('reschedule_request')
        .select('*')
        .order('reschedule_request_created_at', { ascending: false })
      if (error) throw error
      return data
    },
  })

  const now = new Date()
  const upcoming = (appointmentsQuery.data ?? [])
    .filter((a) => new Date(a.appointment_date) >= now)
    .sort(
      (a, b) =>
        new Date(a.appointment_date).getTime() -
        new Date(b.appointment_date).getTime(),
    )
  const past = (appointmentsQuery.data ?? []).filter(
    (a) => new Date(a.appointment_date) < now,
  )

  const pendingRequestFor = (appointmentId: string) =>
    requestsQuery.data?.find(
      (request) =>
        request.appointment_id === appointmentId &&
        request.reschedule_request_status === 'pending',
    )

  /** The status write last attempted on this appointment, if it failed. */
  const failedStatusFor = (appointmentId: string) =>
    setStatus.isError && setStatus.variables?.appointmentId === appointmentId
      ? setStatus.variables.status
      : null

  const openBooking = () => {
    // A failure from an earlier attempt is not this attempt's.
    createAppointment.reset()
    setBookingProblem(null)
    setBookingOpen(true)
  }

  const submitBooking = (event: MouseEvent<HTMLButtonElement>) => {
    if (!patient) return

    // Before anything is sent: the picker's `min` does not stop a typed date,
    // and "Book appointment" is pressable before a time is chosen. A problem
    // is shown beside the field, and focus taken to it.
    const problem = appointmentTimeError(bookingValue)
    flushSync(() => setBookingProblem(problem))
    if (problem) {
      focusFirstInvalid(event.currentTarget.closest('dialog'))
      return
    }

    // Nothing below this line may run twice for one user action.
    if (bookingInFlight.current) return
    bookingInFlight.current = true

    createAppointment.mutate(
      {
        patientId: patient.pat_id,
        doctorId: patient.doc_id,
        scheduledFor: new Date(bookingValue).toISOString(),
      },
      {
        onSuccess: () => {
          setBookingOpen(false)
          setBookingValue('')
        },
        // Released however it ends, so a genuine failure can be retried.
        onSettled: () => {
          bookingInFlight.current = false
        },
      },
    )
  }

  const openReschedule = (appointmentId: string) => {
    createReschedule.reset()
    setRescheduleProblem(null)
    setReschedulingId(appointmentId)
    setRescheduleValue('')
    setRescheduleReason('')
  }

  const submitReschedule = (event: MouseEvent<HTMLButtonElement>) => {
    if (!reschedulingId) return

    const problem = appointmentTimeError(rescheduleValue)
    flushSync(() => setRescheduleProblem(problem))
    if (problem) {
      focusFirstInvalid(event.currentTarget.closest('dialog'))
      return
    }

    // Nothing below this line may run twice for one user action.
    if (rescheduleInFlight.current) return
    rescheduleInFlight.current = true

    createReschedule.mutate(
      {
        appointmentId: reschedulingId,
        userId: user.userId,
        proposedFor: new Date(rescheduleValue).toISOString(),
        reason: rescheduleReason.trim() || null,
      },
      {
        onSuccess: () => {
          setReschedulingId(null)
          setRescheduleValue('')
          setRescheduleReason('')
          void requestsQuery.refetch()
        },
        onSettled: () => {
          rescheduleInFlight.current = false
        },
      },
    )
  }

  /**
   * Everything a patient can do to an appointment that is still going to
   * happen, and the notes that belong with it. Written once and used by both
   * the appointment that is next and the ones behind it, so the two cannot
   * drift apart.
   */
  const actionsFor = (appointment: Appointment, isLead: boolean) => {
    const pending = pendingRequestFor(appointment.appointment_id)
    // Only an appointment that is still going to happen can be moved or
    // called off. 'cancelled', 'completed' and 'no_show' are settled, and
    // offering "Cancel" beside a cancelled appointment invited a second
    // cancellation of something already cancelled - while "Request new time"
    // there was worse than pointless, because approving that request used to
    // put the appointment back to 'scheduled'. The database refuses that now;
    // this keeps the action from being offered in the first place.
    const isOpen = isActiveAppointment(appointment.appointment_status)
    if (!isOpen && appointment.appointment_status !== 'scheduled') return null

    // Migration 78: the doctor booked it, and it is the patient's to answer.
    if (appointmentRequestView(appointment, 'patient') === 'awaiting_you') {
      return (
        <AppointmentRequestAnswer
          appointmentId={appointment.appointment_id}
          description={formatDateTime(appointment.appointment_date)}
          size={isLead ? 'md' : 'sm'}
        />
      )
    }
    // Attendance and a new time wait until the doctor has accepted it.
    const isAgreed = isAgreedAppointment(appointment)

    return (
      <div
        className={cn(
          'grid grid-cols-2 gap-2',
          isLead
            ? 'sm:flex sm:flex-wrap'
            : 'sm:flex sm:flex-wrap sm:justify-end',
        )}
      >
        {appointment.appointment_status === 'scheduled' && isAgreed ? (
          <Button
            size={isLead ? 'md' : 'sm'}
            isLoading={
              setStatus.isPending &&
              setStatus.variables?.appointmentId === appointment.appointment_id
            }
            onClick={() =>
              setStatus.mutate({
                appointmentId: appointment.appointment_id,
                status: 'confirmed',
              })
            }
          >
            Confirm
          </Button>
        ) : null}

        {isOpen && isAgreed && !pending ? (
          <Button
            size={isLead ? 'md' : 'sm'}
            variant="secondary"
            onClick={() => openReschedule(appointment.appointment_id)}
          >
            Request new time
          </Button>
        ) : null}

        {isOpen ? (
          <Button
            size={isLead ? 'md' : 'sm'}
            variant="ghost"
            onClick={() =>
              setCancelling({
                id: appointment.appointment_id,
                when: formatDateTime(appointment.appointment_date),
              })
            }
          >
            Cancel
          </Button>
        ) : null}
      </div>
    )
  }

  /** What the doctor has been asked, and what went wrong, if anything. */
  const notesFor = (appointment: Appointment) => {
    const pending = pendingRequestFor(appointment.appointment_id)
    // A request can outlive its appointment (NA-03): it is not awaiting the
    // doctor once the appointment is closed.
    const closedPhrase = closedAppointmentPhrase(appointment.appointment_status, 'patient')

    return (
      <>
        {pending ? (
          <p className="mt-3 rounded-[var(--radius-md)] bg-surface-sunken px-3 py-2 text-sm leading-relaxed text-body">
            {closedPhrase ? (
              <>
                This appointment {closedPhrase}, so your request to move it to{' '}
                {formatDateTime(pending.reschedule_request_date)} will not be
                acted on.
              </>
            ) : (
              <>
                You asked to move this to{' '}
                {formatDateTime(pending.reschedule_request_date)}. Your doctor
                has not responded yet.
              </>
            )}
          </p>
        ) : null}

        {failedStatusFor(appointment.appointment_id) === 'confirmed' ? (
          <div className="mt-3">
            <FormError
              error={setStatus.error}
              title="Your attendance was not confirmed"
            />
          </div>
        ) : null}
      </>
    )
  }

  const statusesFor = (appointment: Appointment) => {
    const pending = pendingRequestFor(appointment.appointment_id)
    const isOpen = isActiveAppointment(appointment.appointment_status)
    // The appointment this patient has just confirmed, so only its badge
    // settles in - never every badge on the page when it loads.
    const justAnswered =
      setStatus.isSuccess &&
      setStatus.variables?.appointmentId === appointment.appointment_id

    // While it is a request, where the request stands says more than
    // "Scheduled" (migration 78).
    const request = appointmentRequestView(appointment, 'patient')

    return (
      <>
        {request ? (
          <StatusBadge status={appointmentRequestStatus[request]} />
        ) : (
          <StatusBadge
            key={appointment.appointment_status}
            status={patientAppointmentStatus[appointment.appointment_status]}
            className={cn(justAnswered && 'motion-confirm')}
          />
        )}
        {pending && isOpen ? (
          <StatusBadge status={rescheduleRequestStatus.pending} />
        ) : null}
      </>
    )
  }

  // No upcoming appointment to attend. No instruction to confirm attendance:
  // there is nothing here to confirm.
  const noUpcoming = (
    <PageSection title="Upcoming">
      <Card>
        <EmptyState
          icon={CalendarX}
          illustration={<EmptyAppointmentsIllustration />}
          title="No upcoming appointments"
        />
      </Card>
    </PageSection>
  )

  return (
    <>
      {/* The header is inside too, so an action with nothing after it -
          the last upcoming appointment, cancelled - hands focus back to
          "Book a follow-up" rather than to the page. */}
      <div ref={focusRecovery}>
        <PageHeader
          title="Appointments"
          actions={
            <Button className="max-sm:w-full" onClick={openBooking}>
              <CalendarPlus aria-hidden="true" />
              Book a follow-up
            </Button>
          }
        />

        <div className="space-y-section">
          <StateView
            isPending={appointmentsQuery.isPending}
            error={appointmentsQuery.error}
            data={upcoming}
            onRetry={() => void appointmentsQuery.refetch()}
            empty={noUpcoming}
          >
            {(items) => {
              // Sorted soonest first upstream. The one being asked about is
              // the soonest that has not been cancelled - the dashboard's rule
              // - and it is lifted out of the list and given the size its
              // answer deserves. A cancelled visit is never put forward to be
              // attended; it stays in the list below with its status.
              const next = items.find(
                (appointment) => appointment.appointment_status !== 'cancelled',
              )
              const later = items.filter((appointment) => appointment !== next)

              return (
                <>
                  {next ? (
                    <PageSection
                      title="Next appointment"
                      description={nextAppointmentInstruction(next)}
                    >
                      <Card
                        variant="elevated"
                        id={`appointment-${next.appointment_id}`}
                        data-highlighted={anchor === next.appointment_id ? 'true' : undefined}
                      >
                        <CardBody>
                          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
                            <div className="min-w-0">
                              <p
                                className="text-balance text-headline-lg text-heading sm:text-title"
                                data-numeric
                              >
                                {formatDateTime(next.appointment_date)}
                              </p>
                              {/* How far away it is, in words: the date answers
                                  "when", this answers "how soon". */}
                              <p className="mt-1 text-body-md text-muted first-letter:uppercase">
                                {formatRelative(next.appointment_date)}
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              {statusesFor(next)}
                            </div>
                          </div>

                          {notesFor(next)}

                          <div className="mt-5">{actionsFor(next, true)}</div>
                        </CardBody>
                      </Card>
                    </PageSection>
                  ) : (
                    noUpcoming
                  )}

                  {later.length > 0 ? (
                    <PageSection
                      title="Later"
                    >
                      <Card className="overflow-hidden">
                        <ListRows>
                          {later.map((appointment) => (
                            <ListRow
                              key={appointment.appointment_id}
                              id={`appointment-${appointment.appointment_id}`}
                              highlighted={anchor === appointment.appointment_id}
                              title={formatDateTime(appointment.appointment_date)}
                              description={formatRelative(
                                appointment.appointment_date,
                              )}
                              status={statusesFor(appointment)}
                            >
                              {/* Actions live in the row's own block rather than
                                  beside the status, because three of them beside
                                  a date and two badges is more than a 375px line
                                  can carry. */}
                              {actionsFor(appointment, false)}
                              {notesFor(appointment)}
                            </ListRow>
                          ))}
                        </ListRows>
                      </Card>
                    </PageSection>
                  ) : null}
                </>
              )
            }}
          </StateView>

          {/* --- History — module 6.7 -------------------------------------- */}
          <PageSection title="History">
            <Card className="overflow-hidden">
              {past.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-muted sm:px-5">
                  You have no past appointments.
                </p>
              ) : (
                <ListRows>
                  {past.map((appointment) => (
                    <ListRow
                      key={appointment.appointment_id}
                      id={`appointment-${appointment.appointment_id}`}
                      highlighted={anchor === appointment.appointment_id}
                      className="py-3"
                      title={
                        <span className="font-normal text-body">
                          {formatDateTime(appointment.appointment_date)}
                        </span>
                      }
                      status={<PastStatusBadge appointment={appointment} />}
                    />
                  ))}
                </ListRows>
              )}
            </Card>
          </PageSection>
        </div>
      </div>

      {/* --- Cancel confirmation ----------------------------------------- */}
      {cancelling ? (
        <Dialog
          isOpen
          onClose={() => setCancelling(null)}
          title="Cancel this appointment?"
          description={`${cancelling.when}. This appointment will be cancelled. Your doctor is notified, and no reminder is sent for it.`}
          footer={
            <>
              <Button variant="ghost" onClick={() => setCancelling(null)}>
                Keep appointment
              </Button>
              <Button
                variant="danger"
                isLoading={setStatus.isPending}
                loadingLabel="Cancelling…"
                onClick={() =>
                  setStatus.mutate(
                    { appointmentId: cancelling.id, status: 'cancelled' },
                    // Closed only once it has worked. A failure stays on
                    // screen, with the reason, to be tried again (NA-02).
                    { onSuccess: () => setCancelling(null) },
                  )
                }
              >
                Cancel appointment
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            <p className="text-body">
              This cannot be undone from here. Book a follow-up if you still
              need to see your doctor.
            </p>
            {failedStatusFor(cancelling.id) === 'cancelled' ? (
              <FormError
                error={setStatus.error}
                title="The appointment was not cancelled"
              />
            ) : null}
          </div>
        </Dialog>
      ) : null}

      {/* --- Booking dialog ---------------------------------------------- */}
      <Dialog
        isOpen={isBookingOpen}
        onClose={() => setBookingOpen(false)}
        title="Book a follow-up"
        description="This books time with your assigned doctor."
        footer={
          <>
            <Button variant="ghost" onClick={() => setBookingOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={submitBooking}
              isLoading={createAppointment.isPending}
              loadingLabel="Booking…"
            >
              Book appointment
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field
            label="Date and time"
            description="Choose when you would like to be seen. Your doctor will confirm."
            error={bookingProblem ?? undefined}
            required
          >
            <Input
              type="datetime-local"
              min={minimumBookingValue()}
              value={bookingValue}
              onChange={(event) => {
                setBookingValue(event.target.value)
                setBookingProblem(null)
              }}
            />
          </Field>

          {createAppointment.isError ? (
            <FormError
              error={createAppointment.error}
              title="The appointment was not booked"
            />
          ) : null}
        </div>
      </Dialog>

      {/* --- Reschedule dialog -------------------------------------------- */}
      <Dialog
        isOpen={reschedulingId !== null}
        onClose={() => setReschedulingId(null)}
        title="Request a different time"
        description="Your doctor will approve or decline this request."
        footer={
          <>
            <Button variant="ghost" onClick={() => setReschedulingId(null)}>
              Cancel
            </Button>
            <Button
              onClick={submitReschedule}
              isLoading={createReschedule.isPending}
              loadingLabel="Sending request…"
            >
              Send request
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field
            label="Preferred new date and time"
            error={rescheduleProblem ?? undefined}
            required
          >
            <Input
              type="datetime-local"
              min={minimumBookingValue()}
              value={rescheduleValue}
              onChange={(event) => {
                setRescheduleValue(event.target.value)
                setRescheduleProblem(null)
              }}
            />
          </Field>

          <Field
            label="Reason"
            description="Optional, but it helps your doctor decide."
          >
            <Textarea
              rows={3}
              value={rescheduleReason}
              onChange={(event) => setRescheduleReason(event.target.value)}
              placeholder="I have a work commitment that morning."
            />
          </Field>

          {createReschedule.isError ? (
            <FormError
              error={createReschedule.error}
              title="The request was not sent"
            />
          ) : null}
        </div>
      </Dialog>
    </>
  )
}

/**
 * A past appointment's badge: its outcome, or - for a request (migration 78) -
 * Declined, or Not answered when nobody answered it in time.
 */
function PastStatusBadge({ appointment }: { appointment: Appointment }) {
  const request = appointmentRequestView(appointment, 'patient')
  if (request === 'declined') return <StatusBadge status={appointmentRequestStatus.declined} />
  if (request) return <StatusBadge status={appointmentRequestStatus.unanswered} />
  return <StatusBadge status={patientAppointmentStatus[appointment.appointment_status]} />
}
