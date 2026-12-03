import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** Migration 78 from the doctor's side. tests/db/appointment-requests.test.ts holds the rules. */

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
vi.mock('@/features/patients/hooks', () => ({
  useMyPatients: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
}))
vi.mock('@/features/auth/auth-context', () => ({
  useCurrentUser: () => ({
    userId: 'u-doctor',
    role: 'doctor',
    profile: { kind: 'doctor', doctor: { doc_id: 'd-1', doc_first_name: 'Alan' } },
  }),
}))

const { DoctorAppointmentsPage } = await import('@/features/appointments/pages/doctor-appointments-page')

const DAY = 86_400_000
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString()
function appointment(id: string, days: number, request: Record<string, unknown> = {}) {
  return {
    appointment_id: id,
    pat_id: 'p-1',
    doc_id: 'd-1',
    appointment_date: at(days),
    appointment_status: 'scheduled',
    appointment_created_at: at(-30),
    appointment_reminder_sent_at: null,
    appointment_request_status: 'confirmed',
    appointment_requested_by: null,
    appointment_request_recipient: null,
    appointment_request_responded_by: null,
    appointment_request_responded_at: null,
    patient: { pat_id: 'p-1', pat_first_name: 'Alice', pat_last_name: 'Santos' },
    ...request,
  }
}
const FROM_PATIENT = { appointment_request_status: 'pending', appointment_request_recipient: 'doctor', appointment_requested_by: 'u-alice' }
const FROM_ME = { appointment_request_status: 'pending', appointment_request_recipient: 'patient', appointment_requested_by: 'u-doctor' }

function renderAt(ui: ReactElement, path = '/doctor/appointments') {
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

describe('the doctor’s appointments page', () => {
  it('a patient’s request waits for the doctor, who confirms it', async () => {
    api.fetchAppointments.mockResolvedValue([appointment('a-1', 3, FROM_PATIENT)])
    renderAt(<DoctorAppointmentsPage />)
    expect(await screen.findByText('Awaiting your reply')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm appointment' }))
    await waitFor(() => expect(api.respondAppointmentRequest).toHaveBeenCalledWith('a-1', 'confirmed'))
  })

  it('declining asks first', async () => {
    api.fetchAppointments.mockResolvedValue([appointment('a-1', 3, FROM_PATIENT)])
    renderAt(<DoctorAppointmentsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }))
    const dialog = screen.getByRole('dialog', { name: /decline this appointment/i })
    expect(dialog).toHaveTextContent('Alice Santos')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Decline appointment' }))
    await waitFor(() => expect(api.respondAppointmentRequest).toHaveBeenCalledWith('a-1', 'declined'))
  })

  it('the doctor’s own booking waits for the patient: nothing to answer, but it can be cancelled', async () => {
    api.fetchAppointments.mockResolvedValue([appointment('a-2', 3, FROM_ME)])
    renderAt(<DoctorAppointmentsPage />)
    expect(await screen.findByText('Awaiting patient')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirm appointment' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })

  it('an unanswered request whose time has passed cannot be closed out as attended', async () => {
    api.fetchAppointments.mockResolvedValue([appointment('a-3', -2, FROM_PATIENT)])
    renderAt(<DoctorAppointmentsPage />)
    expect(await screen.findByText('Not answered')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mark completed' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Mark no-show' })).toBeNull()
  })

  it('a past appointment from before requests can still be closed out', async () => {
    api.fetchAppointments.mockResolvedValue([appointment('a-4', -2)])
    renderAt(<DoctorAppointmentsPage />)
    expect(await screen.findByRole('button', { name: 'Mark completed' })).toBeInTheDocument()
  })

  it('a declined request reads Declined', async () => {
    api.fetchAppointments.mockResolvedValue([
      appointment('a-5', 3, { appointment_request_status: 'declined', appointment_status: 'cancelled', appointment_request_recipient: 'doctor' }),
    ])
    renderAt(<DoctorAppointmentsPage />)
    expect(await screen.findByText('Declined')).toBeInTheDocument()
  })

  it('a notification’s link marks the appointment it is about', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    api.fetchAppointments.mockResolvedValue([appointment('a-6', 3), appointment('a-7', 4, FROM_PATIENT)])
    const { container } = renderAt(<DoctorAppointmentsPage />, '/doctor/appointments?appointment=a-7')
    await screen.findByText('Awaiting your reply')
    await waitFor(() => expect(container.querySelector('#appointment-a-7')).toHaveAttribute('data-highlighted', 'true'))
  })
})
