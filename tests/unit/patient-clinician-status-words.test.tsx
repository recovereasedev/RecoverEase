import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { closedAppointmentPhrase } from '@/features/appointments/appointment-rules'
import { appointmentEvents } from '@/features/calendar/calendar-model'
import { GoalSnapshotView } from '@/features/recovery-progress/components/goal-snapshot'
import type { GoalSnapshot } from '@/features/recovery-progress/progress'
import {
  appointmentStatus,
  patientAppointmentStatus,
  patientTreatmentGoalStatus,
  treatmentGoalStatus,
} from '@/lib/status'

/**
 * The CEO design (p1) never says "Missed" to a patient. A no-show and a goal
 * past its target date are worded for the patient; the clinician keeps the
 * clinical words, and the stored statuses (`no_show`, `missed`) do not change.
 */
describe('a no-show appointment', () => {
  it('reads "Not attended" to the patient and "Missed" to the clinician', () => {
    expect(patientAppointmentStatus.no_show.label).toBe('Not attended')
    expect(appointmentStatus.no_show.label).toBe('Missed')
  })

  it('changes only that one word for the patient', () => {
    for (const status of ['scheduled', 'confirmed', 'completed', 'cancelled'] as const) {
      expect(patientAppointmentStatus[status]).toEqual(appointmentStatus[status])
    }
    expect(patientAppointmentStatus.no_show.tone).toBe(appointmentStatus.no_show.tone)
  })

  it('is "not attended" in the patient’s sentence and a "no-show" in the clinician’s', () => {
    expect(closedAppointmentPhrase('no_show', 'patient')).toBe('was not attended')
    expect(closedAppointmentPhrase('no_show')).toBe('was marked as a no-show')
    expect(closedAppointmentPhrase('cancelled', 'patient')).toBe('was cancelled')
  })

  it('is worded for whoever reads the calendar', () => {
    const appointment = {
      appointment_id: 'a-1',
      appointment_date: '2026-11-07T06:00:00Z',
      appointment_status: 'no_show',
      doc_id: 'd-1',
      pat_id: 'p-1',
      patient: { pat_first_name: 'Alice', pat_last_name: 'Santos' },
    } as never
    expect(appointmentEvents([appointment], 'Asia/Manila', { doctor: null })[0]!.status!.label).toBe('Not attended')
    expect(appointmentEvents([appointment], 'Asia/Manila', 'patient')[0]!.status!.label).toBe('Missed')
  })
})

describe('a treatment goal past its target date', () => {
  it('reads "Target date passed" to the patient and "Missed" to the clinician', () => {
    expect(patientTreatmentGoalStatus.missed.label).toBe('Target date passed')
    expect(treatmentGoalStatus.missed.label).toBe('Missed')
    for (const status of ['pending', 'in_progress', 'achieved'] as const) {
      expect(patientTreatmentGoalStatus[status]).toEqual(treatmentGoalStatus[status])
    }
  })

  const snapshot: GoalSnapshot = {
    plans: [{ id: 'plan-1', title: 'Knee', achieved: 0, total: 1 }],
    total: 1,
    achieved: 0,
    percentage: 0,
    byStatus: { pending: 0, in_progress: 0, achieved: 0, missed: 1 },
    pastTarget: 0,
    nextTarget: null,
  } as never

  it('is worded for whoever reads the recovery progress', () => {
    const { unmount } = render(<GoalSnapshotView snapshot={snapshot} today="2026-11-07" audience="patient" />)
    expect(screen.getByText('Target date passed')).toBeInTheDocument()
    expect(screen.queryByText('Missed')).not.toBeInTheDocument()
    unmount()

    render(<GoalSnapshotView snapshot={snapshot} today="2026-11-07" audience="doctor" />)
    expect(screen.getByText('Missed')).toBeInTheDocument()
  })
})
