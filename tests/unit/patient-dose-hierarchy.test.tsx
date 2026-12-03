import { act, render, screen, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * QA 9/13 on the patient's own screens: each of today's doses reads Due,
 * Overdue or Missed by its time, an Overdue dose can still be recorded, and a
 * page left open moves a dose from Due to Overdue as its time passes.
 */

const doses = vi.hoisted(() => ({ today: [] as unknown[] }))

// Patient Home's latest-announcement card and its realtime feed (migration
// 76) are covered in latest-announcement.test.tsx.
vi.mock('@/features/announcements/components/latest-announcement-card', () => ({
  LatestAnnouncementCard: () => null,
}))
vi.mock('@/features/announcements/realtime', () => ({
  useAnnouncementRealtime: () => undefined,
  ANNOUNCEMENT_POLL_MS: 60_000,
}))

vi.mock('@/features/medications/hooks', () => ({
  // Dose conflicts (migration 48): none here.
  useMedicationConflicts: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
  // Only the "today" window is filled, so each badge appears once.
  useDoses: (_patientId: string, from: string) => {
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)
    return {
      data: from === startOfToday.toISOString() ? doses.today : [],
      isPending: false,
      error: null,
      refetch: vi.fn(),
    }
  },
  useMedicationSchedules: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
  useSetDoseStatus: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
}))

vi.mock('@/features/auth/auth-context', () => ({
  useCurrentUser: () => ({
    userId: 'u-1',
    role: 'patient',
    profile: {
      kind: 'patient',
      patient: { pat_id: 'p-1', doc_id: 'd-1', pat_first_name: 'Alice', pat_last_name: 'Santos' },
    },
  }),
}))

// The printed prescription's letterhead names the patient's doctor.
vi.mock('@/features/patients/hooks', () => ({
  useMyDoctor: () => ({ data: null, isPending: false, error: null }),
}))

// The dashboard's other cards.
vi.mock('@/features/appointments/hooks', () => ({
  useAppointments: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
  useSetAppointmentStatus: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    variables: undefined,
  }),
}))
vi.mock('@/features/recovery-logs/hooks', () => ({
  useRecoveryLogs: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
}))
// The patient's care (migration 63): in care.
vi.mock('@/features/patient-care/hooks', () => ({
  usePatientCare: () => ({ data: { pat_care_status: 'in_care' }, isPending: false, error: null }),
}))

vi.mock('@/features/treatment-plans/hooks', () => ({
  useTreatmentPlans: () => ({ data: [], isPending: false, error: null, refetch: vi.fn() }),
}))

const { PatientMedicationsPage } = await import(
  '@/features/medications/pages/patient-medications-page'
)
const { PatientDashboard } = await import('@/features/dashboard/pages/patient-dashboard')

/** Today, at a wall-clock time in the browser's zone. */
const at = (hours: number, minutes = 0, seconds = 0) =>
  new Date(2026, 8, 13, hours, minutes, seconds, 0)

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

// A dose's row, or Patient Home's "Next up" hero card that holds one dose.
const row = (name: string) =>
  within(screen.getByText(name).closest('li, section[aria-label="Next up"]') as HTMLElement)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(at(12))
  doses.today = [
    dose('d1', 'Early tablet', 'missed', at(2)),
    dose('d2', 'Breakfast tablet', 'taken', at(7)),
    dose('d3', 'Morning tablet', 'pending', at(8)),
    dose('d4', 'Noon tablet', 'pending', at(12)),
    dose('d5', 'Evening tablet', 'pending', at(20)),
  ]
})

afterEach(() => {
  vi.useRealTimers()
})

describe.each([
  ['medication page', () => <PatientMedicationsPage />, /^Mark taken/],
  [
    'dashboard',
    () => (
      <MemoryRouter>
        <PatientDashboard />
      </MemoryRouter>
    ),
    // The hero card's button is "Mark as taken"; the rows', "Mark taken".
    /^Mark (as )?taken/,
  ],
] as [string, () => ReactElement, string | RegExp][])(
  'today’s doses on the %s',
  (label, page, recordName) => {
    // Phase 4 (the CEO design, p1): Patient Home's status pills show only
    // exceptions, so a dose still to come carries no "Due" there.
    const expectDue = (name: string) => {
      if (label === 'dashboard') expect(row(name).queryByText('Running late')).not.toBeInTheDocument()
      else expect(row(name).getByText('Due')).toBeInTheDocument()
    }
    // Phase 4 words (the CEO design, p1): Not taken and Running late.
    it('reads each dose by its time: Not taken, Running late, then Due', () => {
      render(page())

      expect(row('Early tablet').getByText('Not taken')).toBeInTheDocument()
      expect(row('Morning tablet').getByText('Running late')).toBeInTheDocument()
      // Exactly at its time a dose is still Due.
      expectDue('Noon tablet')
      expectDue('Evening tablet')
      expect(row('Breakfast tablet').getByText('Taken')).toBeInTheDocument()
    })

    it('still lets a dose running late be recorded', () => {
      render(page())

      expect(
        row('Morning tablet').getByRole('button', { name: recordName }),
      ).toBeInTheDocument()
    })

    it('moves a dose from Due to Running late while the page is open', () => {
      vi.setSystemTime(at(19, 59, 30))
      render(page())
      expectDue('Evening tablet')

      act(() => {
        vi.advanceTimersByTime(60_000)
      })

      expect(row('Evening tablet').getByText('Running late')).toBeInTheDocument()
      expect(row('Evening tablet').queryByText('Due')).not.toBeInTheDocument()
    })
  },
)

// The CEO design (p1): one filled button per screen. With two doses running
// late, only the earliest gets the filled Mark taken; the other keeps its own,
// quieter button and its Running late pill, so no action is lost.
describe('the medication page with two doses running late', () => {
  it('fills only the earliest one’s Mark taken, and keeps every dose’s action', () => {
    doses.today = [
      dose('d1', 'Early tablet', 'pending', at(8)),
      dose('d2', 'Late tablet', 'pending', at(10)),
      dose('d3', 'Evening tablet', 'pending', at(20)),
    ]
    render(<PatientMedicationsPage />)

    const buttons = screen.getAllByRole('button', { name: /^Mark taken/ })
    expect(buttons).toHaveLength(3)
    const filled = buttons.filter((button) => button.className.includes('bg-[var(--color-action)]'))
    expect(filled).toHaveLength(1)
    expect(filled[0]).toHaveAccessibleName(/Early tablet/)
    expect(row('Late tablet').getByText('Running late')).toBeInTheDocument()
  })
})
