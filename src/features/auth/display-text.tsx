import { createContext, useCallback, useContext, type ReactNode } from 'react'

import { useAuth } from '@/features/auth/auth-context'
import { useMyDoctor } from '@/features/patients/hooks'
import { withoutDemoLabel } from '@/lib/demo-label'

/** The signed-in user's clinic, for `withoutDemoLabel`. */
const ClinicContext = createContext<string | null>(null)

export function DisplayTextProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const profile = user?.profile
  // A patient's clinic is their doctor's.
  const myDoctor = useMyDoctor(profile?.kind === 'patient' ? profile.patient.doc_id : undefined)

  const clinicId =
    profile?.kind === 'doctor'
      ? profile.doctor.clinic_id
      : profile?.kind === 'admin'
        ? profile.admin.clinic_id
        : profile?.kind === 'patient'
          ? (myDoctor.data?.clinic_id ?? null)
          : null

  return <ClinicContext.Provider value={clinicId}>{children}</ClinicContext.Provider>
}

/** Formats stored clinical text for display (see `lib/demo-label`). */
export function useDisplayText() {
  const clinicId = useContext(ClinicContext)
  return useCallback(
    <T extends string | null | undefined>(text: T): T => withoutDemoLabel(text, clinicId),
    [clinicId],
  )
}

/** Stored clinical text, as `useDisplayText` shows it. */
export function ClinicText({ children }: { children: string | null | undefined }) {
  const display = useDisplayText()
  return <>{display(children)}</>
}
