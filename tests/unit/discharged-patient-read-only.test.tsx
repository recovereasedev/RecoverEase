import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Migration 75 on the patient's screens: once discharged, the patient keeps
 * every record in view but is no longer offered the writes the database now
 * refuses - marking doses and editing their contact details. Their reminder
 * preference stays theirs to change. In care, nothing changes.
 */

const state = vi.hoisted(() => ({
  care: 'discharged' as 'in_care' | 'discharged',
  today: [] as unknown[],
  updateMutate: vi.fn(),
}))

// Patient Home's latest-announcement card and its realtime feed (migration
// 76) are covered in latest-announcement.test.tsx.
vi.mock('@/features/announcements/components/latest-announcement-card', () => ({
  LatestAnnouncementCard: () => null,
}))
vi.mock('@/features/announcements/realtime', () => ({
  useAnnouncementRealtime: () => undefined,
  ANNOUNCEMENT_POLL_MS: 60_000,
}))

vi.mock('@/features/patient-care/hooks', () => ({
  usePatientCare: () => ({ data: { pat_care_status: state.care }, isPending: false, error: null }),
}))

vi.mock('@/features/medications/hooks', () => ({
  useMedicationConflicts: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
  useDoses: (_patientId: string, from: string) => {
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)
    return {
      data: from === startOfToday.toISOString() ? state.today : [],
      isPending: false,
      error: null,
      refetch: vi.fn(),
    }
  },
  useMedicationSchedules: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
  useSetDoseStatus: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
}))

const patient = {
  pat_id: 'p-1',
  doc_id: 'd-1',
  pat_first_name: 'Alice',
  pat_last_name: 'Santos',
  pat_contact_no: '0917',
  pat_address: 'Manila',
  pat_birth_date: null,
  pat_status: 'active',
  pat_care_status: 'discharged',
  pat_reminder_preferred_time: null,
  pat_reminder_is_enabled: true,
}

vi.mock('@/features/auth/auth-context', () => ({
  useCurrentUser: () => ({
    userId: 'u-1',
    role: 'patient',
    email: 'alice@example.com',
    profile: { kind: 'patient', patient },
  }),
  useAuth: () => ({ refresh: vi.fn() }),
}))

vi.mock('@/features/patients/hooks', () => ({
  useMyDoctor: () => ({ data: null, isPending: false, error: null, isLoading: false }),
  useUpdatePatient: () => ({
    mutate: state.updateMutate,
    reset: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
    submittedAt: undefined,
  }),
}))

vi.mock('@/features/appointments/hooks', () => ({
  useAppointments: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
  useSetAppointmentStatus: () => ({ mutate: vi.fn(), isPending: false, isError: false, variables: undefined }),
}))
vi.mock('@/features/recovery-logs/hooks', () => ({
  useRecoveryLogs: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
}))
vi.mock('@/features/treatment-plans/hooks', () => ({
  useTreatmentPlans: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
}))

const { PatientMedicationsPage } = await import('@/features/medications/pages/patient-medications-page')
const { PatientProfilePage } = await import('@/features/patients/pages/patient-profile-page')
const { PatientDashboard } = await import('@/features/dashboard/pages/patient-dashboard')

const at = (hours: number) => new Date(2026, 8, 13, hours, 0, 0, 0)

function dose(id: string, name: string, status: string, scheduled: Date) {
  return {
    medication_log_id: id,
    medication_schedule_id: 'ms-1',
    medication_log_scheduled_at: scheduled.toISOString(),
    medication_log_taken_at: status === 'taken' ? scheduled.toISOString() : null,
    medication_log_status: status,
    medication_log_follow_up_sent_at: null,
    medication_log_pre_dose_sent_at: null,
    medication_schedule: {
      medication_schedule_id: 'ms-1',
      medication_schedule_name: name,
      medication_schedule_dosage: '500mg',
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(at(12))
  state.updateMutate.mockReset()
  state.today = [dose('d1', 'Breakfast tablet', 'taken', at(7)), dose('d2', 'Evening tablet', 'pending', at(20))]
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the medication page', () => {
  it('shows a discharged patient their doses, without Mark taken or Undo', () => {
    state.care = 'discharged'
    render(<MemoryRouter><PatientMedicationsPage /></MemoryRouter>)

    expect(screen.getAllByText('Evening tablet').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: /^Mark taken/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument()
  })

  it('keeps Mark taken for a patient in care', () => {
    state.care = 'in_care'
    render(<MemoryRouter><PatientMedicationsPage /></MemoryRouter>)
    expect(screen.getByRole('button', { name: /^Mark taken/ })).toBeInTheDocument()
  })
})

describe('the profile page', () => {
  it('shows a discharged patient their contact details read-only, and saves only the reminder preference', () => {
    state.care = 'discharged'
    render(<MemoryRouter><PatientProfilePage /></MemoryRouter>)

    expect(screen.getByLabelText('Contact number')).toBeDisabled()
    expect(screen.getByLabelText('Address')).toBeDisabled()

    fireEvent.click(screen.getByRole('checkbox', { name: /send me medication reminders/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(state.updateMutate).toHaveBeenCalledWith(
      { pat_reminder_preferred_time: null, pat_reminder_is_enabled: false },
      expect.anything(),
    )
  })

  it('keeps contact details editable in care', () => {
    state.care = 'in_care'
    render(<MemoryRouter><PatientProfilePage /></MemoryRouter>)
    expect(screen.getByLabelText('Contact number')).toBeEnabled()
  })
})

describe('Patient Home', () => {
  it('offers a discharged patient no dose to mark, and the care-ended notice instead', () => {
    state.care = 'discharged'
    state.today = [...state.today, dose('d3', 'Morning tablet', 'pending', at(8))]
    render(<MemoryRouter><PatientDashboard /></MemoryRouter>)
    expect(screen.queryByRole('button', { name: /^Mark taken/ })).not.toBeInTheDocument()
    expect(screen.getByText(/Your care has ended/)).toBeInTheDocument()
  })

  it('keeps Mark taken in care', () => {
    state.care = 'in_care'
    state.today = [...state.today, dose('d3', 'Morning tablet', 'pending', at(8))]
    render(<MemoryRouter><PatientDashboard /></MemoryRouter>)
    expect(screen.getAllByRole('button', { name: /^Mark taken/ }).length).toBeGreaterThan(0)
  })
})
