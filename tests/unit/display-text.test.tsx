import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { LABELLED_CLINIC_ID } from '@/lib/demo-label'

const state = vi.hoisted(() => ({
  profile: null as unknown,
  doctorClinic: null as string | null,
}))

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ user: state.profile ? { profile: state.profile } : null }),
}))
vi.mock('@/features/patients/hooks', () => ({
  useMyDoctor: (doctorId: string | undefined) => ({
    data: doctorId ? { clinic_id: state.doctorClinic } : undefined,
  }),
}))

const { ClinicText, DisplayTextProvider } = await import('@/features/auth/display-text')

const OTHER_CLINIC = 'e0d42c98-0000-4000-8000-000000000000'
const STORED = 'Rest the knee. SYNTHETIC DEFENSE DEMO — NOT FOR CLINICAL USE.'

function shown() {
  render(
    <DisplayTextProvider>
      <p data-testid="text">
        <ClinicText>{STORED}</ClinicText>
      </p>
    </DisplayTextProvider>,
  )
  return screen.getByTestId('text').textContent
}

describe('ClinicText', () => {
  it.each([
    ['doctor', { kind: 'doctor', doctor: { clinic_id: LABELLED_CLINIC_ID } }, null],
    ['clinic admin', { kind: 'admin', admin: { clinic_id: LABELLED_CLINIC_ID } }, null],
    ['patient', { kind: 'patient', patient: { doc_id: 'd-1' } }, LABELLED_CLINIC_ID],
  ])('hides the label for a %s of the labelled clinic', (_who, profile, doctorClinic) => {
    state.profile = profile
    state.doctorClinic = doctorClinic
    expect(shown()).toBe('Rest the knee.')
  })

  it.each([
    ['doctor', { kind: 'doctor', doctor: { clinic_id: OTHER_CLINIC } }, null],
    ['patient', { kind: 'patient', patient: { doc_id: 'd-1' } }, OTHER_CLINIC],
    ['super admin', { kind: 'super_admin', superAdmin: {} }, null],
  ])('keeps the text as stored for a %s of any other clinic', (_who, profile, doctorClinic) => {
    state.profile = profile
    state.doctorClinic = doctorClinic
    expect(shown()).toBe(STORED)
  })

  it('shows the text as stored outside the provider', () => {
    render(<ClinicText>{STORED}</ClinicText>)
    expect(screen.getByText(STORED)).toBeInTheDocument()
  })
})
