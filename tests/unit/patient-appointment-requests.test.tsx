import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Migration 78 from the patient's side: an appointment is a request until the
 * other side answers. What the database allows is
 * tests/db/appointment-requests.test.ts; this is what the screens offer.
 */

const api = vi.hoisted(() => ({
  fetchAppointments: vi.fn(),
  fetchRescheduleRequests: vi.fn(),
  setAppointmentStatus: vi.fn(),
  decideRescheduleRequest: vi.fn(),
  createAppointment: vi.fn(),
  createRescheduleRequest: vi.fn(),
  respondAppointmentRequest: vi.fn(),
}))
vi.mock('@/features/appointments/api', () => api)
vi.mock('@/features/announcements/components/latest-announcement-card', () => ({ LatestAnnouncementCard: () => null }))
vi.mock('@/features/announcements/realtime', () => ({ useAnnouncementRealtime: () => undefined, ANNOUNCEMENT_POLL_MS: 60_000 }))
vi.mock('@/lib/supabase/client', () => ({
  supabase: { from: () => ({ select: () => ({ order: async () => ({ data: [], error: null }) }) }) },
}))
vi.mock('@/features/auth/auth-context', () => ({
  useCurrentUser: () => ({
    userId: 'u-alice',
    role: 'patient',
    displayName: 'Alice',
    profile: { kind: 'patient', patient: { pat_id: 'p-1', doc_id: 'd-1', pat_first_name: 'Alice', pat_last_name: 'Santos' } },
  }),
}))
vi.mock('@/features/medications/hooks', () => ({
  useDoses: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
  useSetDoseStatus: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
}))
vi.mock('@/features/recovery-logs/hooks', () => ({
  useRecoveryLogs: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
}))
vi.mock('@/features/treatment-plans/hooks', () => ({
  useTreatmentPlans: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
}))

const { PatientAppointmentsPage } = await import('@/features/appointments/pages/patient-appointments-page')
const { PatientDashboard } = await import('@/features/dashboard/pages/patient-dashboard')
const { appointmentRequestView } = await import('@/features/appointments/appointment-rules')
const { appointmentReminders } = await import('@/features/reminders/reminder-items')

const DAY = 86_400_000
const at = (ms: number) => new Date(Date.now() + ms).toISOString()

function appointment(id: string, days: number, request: Record<string, unknown> = {}) {
  return {
    appointment_id: id,
    pat_id: 'p-1',
    doc_id: 'd-1',
    appointment_date: at(days * DAY),
    appointment_status: 'scheduled',
    appointment_created_at: at(-30 * DAY),
    appointment_reminder_sent_at: null,
    appointment_request_status: 'confirmed',
    appointment_requested_by: null,
    appointment_request_recipient: null,
    appointment_request_responded_by: null,
    appointment_request_responded_at: null,
    patient: null,
    ...request,
  }
}
const ASKED_BY_ME = { appointment_request_status: 'pending', appointment_request_recipient: 'doctor', appointment_requested_by: 'u-alice' }
const ASKED_OF_ME = { appointment_request_status: 'pending', appointment_request_recipient: 'patient', appointment_requested_by: 'u-doc' }

function renderAt(ui: ReactElement, path = '/patient/appointments') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  api.fetchRescheduleRequests.mockResolvedValue([])
  api.respondAppointmentRequest.mockResolvedValue(undefined)
})

describe('appointmentRequestView', () => {
  it('names whose turn it is, from the reader’s side', () => {
    expect(appointmentRequestView(appointment('a', 1, ASKED_BY_ME) as never, 'patient')).toBe('awaiting_doctor')
    expect(appointmentRequestView(appointment('a', 1, ASKED_BY_ME) as never, 'doctor')).toBe('awaiting_you')
    expect(appointmentRequestView(appointment('a', 1, ASKED_OF_ME) as never, 'patient')).toBe('awaiting_you')
    expect(appointmentRequestView(appointment('a', 1, ASKED_OF_ME) as never, 'doctor')).toBe('awaiting_patient')
    expect(
      appointmentRequestView(appointment('a', 1, { appointment_request_status: 'declined' }) as never, 'patient'),
    ).toBe('declined')
  })
  it('says nothing about a request that was cancelled before anyone answered: it reads Cancelled', () => {
    for (const asked of [ASKED_BY_ME, ASKED_OF_ME]) {
      const withdrawn = appointment('a', 1, { ...asked, appointment_status: 'cancelled' }) as never
      expect(appointmentRequestView(withdrawn, 'patient')).toBeNull()
      expect(appointmentRequestView(withdrawn, 'doctor')).toBeNull()
    }
  })
  it('says nothing about a confirmed request or an appointment from before requests', () => {
    expect(appointmentRequestView(appointment('a', 1) as never, 'patient')).toBeNull()
    expect(appointmentRequestView({ appointment_status: 'scheduled' } as never, 'doctor')).toBeNull()
  })
})

describe('the ten-minute appointment reminder', () => {
  const EMPTY = { dismissed: new Set<string>(), snoozedUntil: {} }
  it('is never shown for a request nobody has accepted', () => {
    const soon = (request: Record<string, unknown>) => ({ ...appointment('a', 0, request), appointment_date: at(5 * 60_000) })
    expect(appointmentReminders([soon(ASKED_BY_ME)] as never, Date.now(), EMPTY, { role: 'doctor' })).toEqual([])
    expect(appointmentReminders([soon({})] as never, Date.now(), EMPTY, { role: 'doctor' })).toHaveLength(1)
  })
})

describe('the patient’s appointments page', () => {
  it('a request the patient made waits for the doctor: no attendance or new-time actions, but it can be cancelled', async () => {
    api.fetchAppointments.mockResolvedValue([appointment('a-1', 3, ASKED_BY_ME)])
    renderAt(<PatientAppointmentsPage />)
    expect(await screen.findByText('Awaiting doctor')).toBeInTheDocument()
    expect(screen.queryByText('Scheduled')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Confirm/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Request new time/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })

  it('a doctor’s booking asks the patient: confirming sends the answer', async () => {
    api.fetchAppointments.mockResolvedValue([appointment('a-2', 3, ASKED_OF_ME)])
    renderAt(<PatientAppointmentsPage />)
    expect(await screen.findByText('Awaiting your reply')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm appointment' }))
    await waitFor(() => expect(api.respondAppointmentRequest).toHaveBeenCalledWith('a-2', 'confirmed'))
    expect(api.setAppointmentStatus).not.toHaveBeenCalled()
  })

  it('declining asks first, then sends the answer', async () => {
    api.fetchAppointments.mockResolvedValue([appointment('a-2', 3, ASKED_OF_ME)])
    renderAt(<PatientAppointmentsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }))
    const dialog = screen.getByRole('dialog', { name: /decline this appointment/i })
    expect(api.respondAppointmentRequest).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Decline appointment' }))
    await waitFor(() => expect(api.respondAppointmentRequest).toHaveBeenCalledWith('a-2', 'declined'))
  })

  it('shows the server’s refusal', async () => {
    api.fetchAppointments.mockResolvedValue([appointment('a-2', 3, ASKED_OF_ME)])
    api.respondAppointmentRequest.mockRejectedValue({ message: 'This request has already been answered', code: '23514' })
    renderAt(<PatientAppointmentsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm appointment' }))
    expect(await screen.findByText(/already been answered/)).toBeInTheDocument()
  })

  it('a declined request reads Declined, in the history too', async () => {
    api.fetchAppointments.mockResolvedValue([
      appointment('a-3', -3, { appointment_request_status: 'declined', appointment_status: 'cancelled', appointment_request_recipient: 'doctor' }),
    ])
    renderAt(<PatientAppointmentsPage />)
    expect(await screen.findByText('Declined')).toBeInTheDocument()
  })

  it('an appointment from before requests behaves as it always has', async () => {
    api.fetchAppointments.mockResolvedValue([appointment('a-4', 3)])
    renderAt(<PatientAppointmentsPage />)
    expect(await screen.findByText('Scheduled')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Request new time' })).toBeInTheDocument()
  })

  it('the Next appointment instruction matches whose turn it is', async () => {
    const ATTEND = 'Confirm that you will attend, or ask for a different time.'
    api.fetchAppointments.mockResolvedValue([appointment('a-7', 3, ASKED_BY_ME)])
    const mine = renderAt(<PatientAppointmentsPage />)
    expect(await screen.findByText('Your doctor has not confirmed this request yet. You can still cancel it.')).toBeInTheDocument()
    expect(screen.queryByText(ATTEND)).toBeNull()
    mine.unmount()

    api.fetchAppointments.mockResolvedValue([appointment('a-8', 3, ASKED_OF_ME)])
    const theirs = renderAt(<PatientAppointmentsPage />)
    expect(await screen.findByText('Your doctor booked this time. Confirm or decline it.')).toBeInTheDocument()
    expect(screen.queryByText(ATTEND)).toBeNull()
    theirs.unmount()

    api.fetchAppointments.mockResolvedValue([appointment('a-9', 3)])
    renderAt(<PatientAppointmentsPage />)
    expect(await screen.findByText(ATTEND)).toBeInTheDocument()
  })

  it('a request cancelled before anyone answered reads Cancelled, upcoming and past', async () => {
    api.fetchAppointments.mockResolvedValue([
      appointment('a-10', 3, { ...ASKED_BY_ME, appointment_status: 'cancelled' }),
      appointment('a-11', -3, { ...ASKED_BY_ME, appointment_status: 'cancelled' }),
    ])
    renderAt(<PatientAppointmentsPage />)
    expect(await screen.findAllByText('Cancelled')).toHaveLength(2)
    expect(screen.queryByText('Awaiting doctor')).toBeNull()
    expect(screen.queryByText('Not answered')).toBeNull()
  })

  it('a notification’s link marks the appointment it is about', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    api.fetchAppointments.mockResolvedValue([appointment('a-5', 3), appointment('a-6', 5, ASKED_OF_ME)])
    const { container } = renderAt(<PatientAppointmentsPage />, '/patient/appointments?appointment=a-6')
    await screen.findByText('Awaiting your reply')
    await waitFor(() => expect(container.querySelector('#appointment-a-6')).toHaveAttribute('data-highlighted', 'true'))
    expect(container.querySelector('#appointment-a-5')).not.toHaveAttribute('data-highlighted')
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
  })
})

describe('Patient Home', () => {
  it('does not ask to confirm attendance of a request the doctor has not accepted', async () => {
    api.fetchAppointments.mockResolvedValue([appointment('a-1', 3, ASKED_BY_ME)])
    renderAt(<PatientDashboard />, '/patient')
    expect(await screen.findByText('Awaiting doctor')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirm attendance' })).toBeNull()
  })

  it('sends the patient to answer a doctor’s booking', async () => {
    api.fetchAppointments.mockResolvedValue([appointment('a-2', 3, ASKED_OF_ME)])
    renderAt(<PatientDashboard />, '/patient')
    expect(await screen.findByRole('link', { name: 'Answer request' })).toHaveAttribute(
      'href',
      '/patient/appointments?appointment=a-2',
    )
  })
})
