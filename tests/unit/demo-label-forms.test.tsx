import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { LABELLED_CLINIC_ID } from '@/lib/demo-label'

/**
 * The edit boxes for RecoverEase Clinic's labelled records: they show the
 * text without the synthetic-data label, and saving keeps the stored label
 * (an unchanged save sends the stored text exactly). Any other clinic sees
 * and saves the text as stored.
 */

const state = vi.hoisted(() => ({ clinic: '' }))
const calls = vi.hoisted(() => ({
  instructions: [] as unknown[],
  planUpdate: [] as unknown[],
}))

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ user: { profile: { kind: 'doctor', doctor: { clinic_id: state.clinic } } } }),
}))
vi.mock('@/features/patients/hooks', () => ({ useMyDoctor: () => ({ data: undefined }) }))
vi.mock('@/features/medications/hooks', () => ({
  useUpdateMedicationInstructions: () => ({
    mutate: (input: unknown) => calls.instructions.push(input),
    isPending: false,
    isError: false,
  }),
}))
vi.mock('@/features/treatment-plans/hooks', () => ({
  useCreateTreatmentPlan: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useUpdateTreatmentPlan: () => ({
    mutate: (input: unknown) => calls.planUpdate.push(input),
    isPending: false,
    isError: false,
  }),
}))

const { DisplayTextProvider } = await import('@/features/auth/display-text')
const { EditInstructionsAction, INSTRUCTIONS_MAX } = await import(
  '@/features/medications/components/medication-instructions'
)
const { TreatmentPlanForm } = await import('@/features/treatment-plans/components/treatment-plan-form')
const { ActivityForm } = await import('@/features/recovery-roadmap/components/roadmap-editor')
const { DailyEntryForm } = await import('@/features/recovery-logs/components/daily-entry-form')

const OTHER = 'e0d42c98-0000-4000-8000-000000000000'
const L = ' SYNTHETIC DEFENSE DEMO — NOT FOR CLINICAL USE.'

const inClinic = (ui: ReactNode) => render(<DisplayTextProvider>{ui}</DisplayTextProvider>)
const box = () => document.querySelector('textarea') as HTMLTextAreaElement
const type = (value: string) => fireEvent.change(box(), { target: { value } })

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})

beforeEach(() => {
  state.clinic = LABELLED_CLINIC_ID
  calls.instructions = []
  calls.planUpdate = []
})

describe('medicine instructions', () => {
  const schedule = {
    medication_schedule_id: 's-1',
    medication_schedule_name: 'Paracetamol',
    medication_schedule_dosage: '500 mg',
    medication_schedule_instructions: `After meals.${L}`,
  }
  const open = () => {
    inClinic(<EditInstructionsAction patientId="p-1" schedule={schedule} />)
    fireEvent.click(screen.getByRole('button', { name: /Edit instructions/ }))
  }
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save instructions' }))

  it('shows the text without the label and saves it unchanged as stored', () => {
    open()
    expect(box().value).toBe('After meals.')
    save()
    expect(calls.instructions).toEqual([{ scheduleId: 's-1', instructions: `After meals.${L}` }])
  })

  it('keeps the label after an edit, within the field’s limit', () => {
    open()
    type('After breakfast.')
    save()
    expect(calls.instructions).toEqual([{ scheduleId: 's-1', instructions: `After breakfast.${L}` }])
    expect(box().maxLength).toBe(INSTRUCTIONS_MAX - L.length)
  })

  it('removes the instructions when the box is cleared', () => {
    open()
    type('')
    save()
    expect(calls.instructions).toEqual([{ scheduleId: 's-1', instructions: null }])
  })

  it('is left as stored for another clinic', () => {
    state.clinic = OTHER
    open()
    expect(box().value).toBe(`After meals.${L}`)
    type('After breakfast.')
    save()
    expect(calls.instructions).toEqual([{ scheduleId: 's-1', instructions: 'After breakfast.' }])
    expect(box().maxLength).toBe(INSTRUCTIONS_MAX)
  })
})

describe('treatment plan description', () => {
  const plan = {
    treatment_plan_id: 'plan-1',
    treatment_plan_title: 'Knee recovery',
    treatment_plan_description: `Strengthen the knee.${L}`,
    treatment_plan_start_date: '2026-11-01',
    treatment_plan_end_date: null,
    treatment_goal: [],
  } as never
  const save = () => fireEvent.click(screen.getByRole('button', { name: /Save/ }))
  const sent = () =>
    (calls.planUpdate[0] as { changes: { treatment_plan_description: string | null } }).changes
      .treatment_plan_description

  it('shows the text without the label, and keeps it on save', () => {
    inClinic(<TreatmentPlanForm patientId="p-1" doctorId="d-1" plan={plan} />)
    expect(box().value).toBe('Strengthen the knee.')
    save()
    expect(sent()).toBe(`Strengthen the knee.${L}`)
  })

  it('keeps the label after an edit', () => {
    inClinic(<TreatmentPlanForm patientId="p-1" doctorId="d-1" plan={plan} />)
    type('Strengthen and stretch the knee.')
    save()
    expect(sent()).toBe(`Strengthen and stretch the knee.${L}`)
  })

  it('is left as stored for another clinic', () => {
    state.clinic = OTHER
    inClinic(<TreatmentPlanForm patientId="p-1" doctorId="d-1" plan={plan} />)
    expect(box().value).toBe(`Strengthen the knee.${L}`)
  })
})

describe('roadmap activity instructions', () => {
  const plan = { treatment_plan_start_date: '2026-11-01', treatment_plan_end_date: null } as never
  const activity = {
    recovery_activity_title: 'Walk',
    recovery_activity_description: `Ten minutes a day.${L}`,
    recovery_activity_target_date: null,
  } as never

  it('shows the text without the label, keeps it on save, and leaves room for it', async () => {
    const onSubmit = vi.fn(async () => {})
    inClinic(<ActivityForm plan={plan} activity={activity} submitLabel="Save activity" onSubmit={onSubmit} onCancel={() => {}} />)
    expect(box().value).toBe('Ten minutes a day.')
    expect(box().maxLength).toBe(2000 - L.length)
    type('Fifteen minutes a day.')
    fireEvent.click(screen.getByRole('button', { name: 'Save activity' }))
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ description: `Fifteen minutes a day.${L}` }),
    )
  })

  it('is left as stored for another clinic', () => {
    state.clinic = OTHER
    inClinic(<ActivityForm plan={plan} activity={activity} submitLabel="Save activity" onSubmit={vi.fn()} onCancel={() => {}} />)
    expect(box().value).toBe(`Ten minutes a day.${L}`)
  })
})

describe('the patient’s journal note', () => {
  const form = (onSave: (values: unknown) => void) => (
    <DailyEntryForm
      initialMood={4}
      initialNotes={`Knee felt better.${L}`}
      isEditing
      isSaving={false}
      wasJustSaved={false}
      savedAt={0}
      error={null}
      onSave={onSave}
    />
  )

  it('shows the note without the label and keeps it on save', () => {
    const onSave = vi.fn()
    inClinic(form(onSave))
    expect(box().value).toBe('Knee felt better.')
    fireEvent.submit(box().closest('form')!)
    expect(onSave).toHaveBeenCalledWith({ moodRating: 4, notes: `Knee felt better.${L}` })
  })

  it('is left as stored for another clinic', () => {
    state.clinic = OTHER
    inClinic(form(vi.fn()))
    expect(box().value).toBe(`Knee felt better.${L}`)
  })
})
