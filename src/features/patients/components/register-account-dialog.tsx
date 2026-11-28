import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ClipboardPlus, TriangleAlert } from 'lucide-react'
import { useCallback, useState, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { useNavigate } from 'react-router-dom'

import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/field'
import { Notice } from '@/components/ui/notice'
import { useQueryKeys } from '@/features/auth/use-query-keys'
import {
  createDoctorAccount,
  createPatientAccount,
} from '@/features/patients/account-api'
import { TemporaryCredential } from '@/features/patients/components/temporary-credential'
import { focusFirstInvalid } from '@/lib/form-focus'

type Mode = 'patient' | 'doctor'

const COPY = {
  patient: {
    title: 'Register a patient',
    description:
      'This creates their account and gives you a temporary password to hand over. They are assigned to you.',
    submit: 'Register patient',
    handOver: 'Give this password to the patient.',
    lostHint:
      'If it is lost, reset the account from their record to issue a new one.',
  },
  doctor: {
    title: 'Register a doctor',
    description:
      'This creates a clinician account and gives you a temporary password to hand over.',
    submit: 'Register doctor',
    handOver: 'Give this password to the doctor.',
    lostHint:
      'If it is lost, reset the account from the doctor accounts list to issue a new one.',
  },
} as const

/**
 * Modules 2.1 and 2.2.
 *
 * There is no password field: the credential is generated on the server and
 * shown here once, so nobody chooses a weak one and the same value is never
 * reused across accounts. The holder is required to replace it at first
 * sign-in, which is enforced server-side rather than by this dialog.
 *
 * The value is held in component state for exactly as long as the
 * confirmation is on screen and is cleared when the dialog closes. It is not
 * written to storage, a query cache or a log.
 */
export function RegisterAccountDialog({
  mode,
  isOpen,
  onClose,
}: {
  mode: Mode
  isOpen: boolean
  onClose: () => void
}) {
  const queryKeys = useQueryKeys()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const copy = COPY[mode]

  const [email, setEmail] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [licenseNo, setLicenseNo] = useState('')
  const [specialization, setSpecialization] = useState('')
  const [contactNo, setContactNo] = useState('')
  const [birthDate, setBirthDate] = useState('')
  const [problems, setProblems] = useState<
    Partial<Record<'firstName' | 'lastName' | 'email' | 'licenseNo', string>>
  >({})
  const [issued, setIssued] = useState<{
    name: string
    password: string
    profileId: string
  } | null>(null)

  const reset = () => {
    setEmail('')
    setFirstName('')
    setLastName('')
    setLicenseNo('')
    setSpecialization('')
    setContactNo('')
    setBirthDate('')
    setProblems({})
    setIssued(null)
    // Without this the previous attempt's failure is still on screen when the
    // next account is registered, which is what made a second registration
    // look broken when the first one had already been dealt with.
    create.reset()
  }

  // Once the account exists the dialog shows its temporary password, and the
  // button just pressed turns into another - here "Set up care plan", which
  // closes the dialog. A second press would lose a password that is shown
  // only once. Focus goes to the password's Copy button instead: the next
  // thing to do, and one that closes nothing. Stable, so it runs when the
  // password appears and not again on every render after it.
  const focusCredential = useCallback((element: HTMLDivElement | null) => {
    element?.querySelector('button')?.focus()
  }, [])

  const create = useMutation({
    mutationFn: () =>
      mode === 'patient'
        ? createPatientAccount({
            email,
            firstName,
            lastName,
            birthDate: birthDate || null,
            contactNo: contactNo || null,
          })
        : createDoctorAccount({
            email,
            firstName,
            lastName,
            licenseNo,
            specialization: specialization || null,
            contactNo: contactNo || null,
          }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({
        queryKey:
          mode === 'patient' ? queryKeys.patients.all : queryKeys.doctors.all,
      })
      // One more active account against the clinic's plan (migration 71).
      void queryClient.invalidateQueries({ queryKey: queryKeys.planUsage() })

      // The dialog switches to the confirmation rather than closing: the
      // temporary password is shown once and there is no way to retrieve it
      // afterwards, so it must not disappear on its own.
      setIssued({
        name: `${firstName.trim()} ${lastName.trim()}`.trim(),
        password: result.temporaryPassword,
        profileId: result.profileId,
      })
    },
  })

  // The register button is always pressable. It needs what it used to wait
  // for - names, a sign-in email, and a doctor's licence number - and what is
  // missing is said beside its field, with focus taken there, before anything
  // is sent. The address itself is still checked by the server, as before.
  const submit = (event: MouseEvent<HTMLButtonElement>) => {
    const next: typeof problems = {}
    if (!firstName.trim()) next.firstName = 'Enter their first name.'
    if (!lastName.trim()) next.lastName = 'Enter their last name.'
    if (!email.trim()) next.email = 'Enter the email address they will sign in with.'
    if (mode === 'doctor' && !licenseNo.trim()) {
      next.licenseNo = 'Enter their licence number.'
    }
    flushSync(() => setProblems(next))
    if (Object.keys(next).length > 0) {
      focusFirstInvalid(event.currentTarget.closest('dialog'))
      return
    }
    create.mutate()
  }

  /** Clears one field's message once it is being corrected. */
  const corrected = (field: keyof typeof problems) =>
    setProblems((current) => {
      const next = { ...current }
      delete next[field]
      return next
    })

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {
        reset()
        onClose()
      }}
      title={copy.title}
      description={copy.description}
      footer={
        issued ? (
          <>
            <Button
              variant={mode === 'patient' ? 'ghost' : 'primary'}
              onClick={() => {
                reset()
                onClose()
              }}
            >
              Done
            </Button>
            {/* Registering a patient is their first consultation: the
                clinician has just seen them. This goes straight to the care
                plan rather than leaving them to find it, but it creates
                nothing on the way — every clinical value is still entered
                deliberately, and the record is reachable again later if they
                leave now. */}
            {mode === 'patient' ? (
              <Button
                onClick={() => {
                  const destination = `/doctor/patients/${issued.profileId}?tab=treatment`
                  reset()
                  onClose()
                  void navigate(destination)
                }}
              >
                <ClipboardPlus aria-hidden="true" />
                Set up care plan
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <Button
              variant="ghost"
              onClick={() => {
                reset()
                onClose()
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={submit}
              isLoading={create.isPending}
              loadingLabel="Creating the account…"
            >
              {copy.submit}
            </Button>
          </>
        )
      }
    >
      {issued ? (
        <div ref={focusCredential} className="space-y-4">
          <TemporaryCredential
            title="Account created"
            handOver={copy.handOver}
            name={issued.name}
            password={issued.password}
            lostHint={copy.lostHint}
          />

          {mode === 'patient' ? (
            <p className="text-sm text-muted">
              This registration is their first consultation. Continue to set
              up the treatment plan and medication now, or open the patient
              from your list whenever you are ready.
            </p>
          ) : null}
        </div>
      ) : (
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First name" required error={problems.firstName}>
            <Input
              value={firstName}
              onChange={(event) => {
                setFirstName(event.target.value)
                corrected('firstName')
              }}
              autoComplete="off"
            />
          </Field>
          <Field label="Last name" required error={problems.lastName}>
            <Input
              value={lastName}
              onChange={(event) => {
                setLastName(event.target.value)
                corrected('lastName')
              }}
              autoComplete="off"
            />
          </Field>
        </div>

        <Field
          label="Email address"
          // No message is sent here. Onboarding is credential handover, so the
          // address is only ever the sign-in identifier; saying an invitation
          // arrives leaves the creator waiting for an email that is never sent.
          description="This becomes their sign-in address. No email is sent — give them the temporary password yourself."
          required
          error={problems.email}
        >
          <Input
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value)
              corrected('email')
            }}
            autoComplete="off"
            placeholder="name@example.com"
          />
        </Field>

        {mode === 'doctor' ? (
          <>
            <Field
              label="Licence number"
              description="Must be unique. The database rejects a duplicate."
              required
              error={problems.licenseNo}
            >
              <Input
                value={licenseNo}
                onChange={(event) => {
                  setLicenseNo(event.target.value)
                  corrected('licenseNo')
                }}
                autoComplete="off"
              />
            </Field>
            <Field label="Specialisation">
              <Input
                value={specialization}
                onChange={(event) => setSpecialization(event.target.value)}
                placeholder="Orthopaedic rehabilitation"
              />
            </Field>
          </>
        ) : (
          <Field label="Date of birth">
            <Input
              type="date"
              value={birthDate}
              onChange={(event) => setBirthDate(event.target.value)}
            />
          </Field>
        )}

        <Field label="Contact number">
          <Input
            type="tel"
            value={contactNo}
            onChange={(event) => setContactNo(event.target.value)}
          />
        </Field>

        {/* The server says exactly what went wrong — the email is already
            taken, the licence number is a duplicate, the session expired.
            Showing a generic "we could not load this information" instead
            hid the one sentence the clinician needed. */}
        {create.isError ? (
          <Notice
            tone="danger"
            title="The account was not created"
            icon={TriangleAlert}
            live="assertive"
          >
            {create.error instanceof Error
              ? create.error.message
              : 'The account could not be created.'}
          </Notice>
        ) : null}
      </div>
      )}
    </Dialog>
  )
}
