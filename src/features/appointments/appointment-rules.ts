import type { Appointment, AppointmentStatus } from './api'

/**
 * Where an appointment request stands, from the reader's side (migration 78),
 * or null when there is nothing to say: a confirmed request, or an
 * appointment from before requests existed.
 */
export type AppointmentRequestView = 'awaiting_you' | 'awaiting_doctor' | 'awaiting_patient' | 'declined'

type RequestFields = Partial<
  Pick<Appointment, 'appointment_request_status' | 'appointment_request_recipient' | 'appointment_status'>
>

export function appointmentRequestView(
  appointment: RequestFields,
  viewer: 'patient' | 'doctor',
): AppointmentRequestView | null {
  if (appointment.appointment_request_status === 'declined') return 'declined'
  if (appointment.appointment_request_status !== 'pending') return null
  // Cancelled before anyone answered: withdrawn, so it reads Cancelled.
  if (appointment.appointment_status === 'cancelled') return null
  if (appointment.appointment_request_recipient === viewer) return 'awaiting_you'
  return viewer === 'patient' ? 'awaiting_doctor' : 'awaiting_patient'
}

/**
 * Whether both sides have agreed to the appointment. Only an agreed one can
 * be attended, moved, closed out or reminded about; the database holds the
 * same rule (migration 78). Rows from before 78 are agreed.
 */
export function isAgreedAppointment(appointment: RequestFields): boolean {
  const status = appointment.appointment_request_status
  return status !== 'pending' && status !== 'declined'
}

/**
 * Whether an appointment is still going to happen.
 *
 * 'scheduled' and 'confirmed' are open. 'cancelled', 'completed' and
 * 'no_show' settle an appointment, and the database keeps them settled
 * (migrations 17 and 21), so no screen offers an action on one.
 */
export function isActiveAppointment(status: AppointmentStatus): boolean {
  return status === 'scheduled' || status === 'confirmed'
}

const CLOSED_PHRASE = {
  cancelled: 'was cancelled',
  completed: 'has been completed',
  no_show: 'was marked as a no-show',
} as const

/**
 * How a closed appointment is described in a sentence — "This appointment
 * {phrase}, so …" — or null while it is still open (NA-03). The patient reads
 * "was not attended" where the clinician reads "no-show" (the CEO design).
 */
export function closedAppointmentPhrase(
  status: AppointmentStatus,
  audience: 'patient' | 'clinician' = 'clinician',
): string | null {
  if (status === 'scheduled' || status === 'confirmed') return null
  if (status === 'no_show' && audience === 'patient') return 'was not attended'
  return CLOSED_PHRASE[status]
}

/**
 * Why a chosen time cannot be booked or proposed, or null when it can (NA-05).
 *
 * The picker's `min` only shapes its calendar; a time typed into the field is
 * not held to it, so the check is made here, before anything is sent. `value`
 * is a `datetime-local` value: wall-clock time in the browser's zone. A time
 * must be after now, so the minute already under way is refused too. The
 * wording is the clinician's scheduling dialog's.
 */
export function appointmentTimeError(value: string, now: number = Date.now()): string | null {
  if (!value) return 'Choose a date and time.'
  const when = new Date(value).getTime()
  if (Number.isNaN(when)) return 'That date and time could not be read.'
  if (when <= now) return 'Choose a time in the future.'
  return null
}
