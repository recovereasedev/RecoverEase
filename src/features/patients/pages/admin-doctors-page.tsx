import { KeyRound, Pencil, Stethoscope, UserPlus, Users } from 'lucide-react'
import { useState } from 'react'

import { EmptyState, SavedNotice, StateView } from '@/components/feedback/state-view'
import { PageHeader } from '@/components/layout/page-header'
import { StatusBadge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardBody } from '@/components/ui/card'
import { Notice } from '@/components/ui/notice'
import { PlanLimitNotice } from '@/features/billing/components/plan-limit-notice'
import { limitReachedMessage, useMyPlanUsage } from '@/features/billing/plan-limits'
import type { Doctor } from '@/features/patients/api'
import { EditDoctorDialog } from '@/features/patients/components/edit-doctor-dialog'
import { ReassignPatientsDialog } from '@/features/patients/components/reassign-patients-dialog'
import { RegisterAccountDialog } from '@/features/patients/components/register-account-dialog'
import { ResetCredentialDialog } from '@/features/patients/components/reset-credential-dialog'
import { useAllDoctors, useSetDoctorActive } from '@/features/patients/hooks'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { formatDate } from '@/lib/format'
import { doctorAccountStatus } from '@/lib/status'
import { fullName } from '@/lib/utils'

/**
 * Modules 11.1 "View Doctor List", 11.2 "Update Doctor Account" and 11.3
 * "Deactivate / Reactivate Doctor Account".
 *
 * Deactivation is not cosmetic. Every doctor-facing Row Level Security policy
 * is written against an active doctor, so switching this off immediately
 * removes that clinician's access to every patient record — not merely their
 * ability to sign in.
 *
 * There is no delete. Removing a clinician who authored treatment plans and
 * prescriptions would orphan the clinical record, and the foreign keys refuse
 * it.
 */
export function AdminDoctorsPage() {
  useDocumentTitle('Doctor Accounts')
  // Holds the doctor whose credential is being reissued. Null closes the
  // dialog; the object carries the name so the confirmation can say who it
  // is for without another lookup.
  const [resetting, setResetting] = useState<{
    doctorId: string
    name: string
  } | null>(null)
  // The deactivated doctor whose patients are being handed over (D8).
  const [reassigning, setReassigning] = useState<{
    doctorId: string
    name: string
  } | null>(null)
  // The doctor whose details are being edited (module 11.2), as the list
  // held them when Edit was pressed.
  const [editing, setEditing] = useState<Doctor | null>(null)
  // The last edit that was saved: what to say, and when, so the same sentence
  // said twice is announced twice.
  const [saved, setSaved] = useState<{ at: number; message: string } | null>(null)
  const doctorsQuery = useAllDoctors()
  const setActive = useSetDoctorActive()
  const [isRegisterOpen, setRegisterOpen] = useState(false)
  // The clinic's plan (migration 71): at its limit, registering and
  // reactivating are refused by the database, so the buttons say so first.
  const planUsage = useMyPlanUsage().data
  const doctorLimitReached =
    limitReachedMessage(planUsage, 'doctor', '') !== null

  return (
    <>
      <PageHeader
        title="Doctor accounts"
        description="Clinician accounts and their access to the system."
        actions={
          <Button
            className="max-sm:w-full"
            disabled={doctorLimitReached}
            aria-describedby={doctorLimitReached ? 'doctor-plan-limit' : undefined}
            onClick={() => setRegisterOpen(true)}
          >
            <UserPlus aria-hidden="true" />
            Register a doctor
          </Button>
        }
      />

      <div id="doctor-plan-limit">
        <PlanLimitNotice
          usage={planUsage}
          kind="doctor"
          upgradeHint="Upgrade in Settings → Subscription, or deactivate a doctor first."
        />
      </div>

      {setActive.error ? (
        <Notice tone="danger" live="assertive" className="mb-4">
          {setActive.error.message}
        </Notice>
      ) : null}

      <RegisterAccountDialog
        mode="doctor"
        isOpen={isRegisterOpen}
        onClose={() => setRegisterOpen(false)}
      />

      {/* Mounted only while a doctor is selected, so the dialog starts from a
          clean state for each account rather than carrying the previous
          one's result. */}
      {resetting ? (
        <ResetCredentialDialog
          isOpen
          onClose={() => setResetting(null)}
          subject={{
            kind: 'doctor',
            doctorId: resetting.doctorId,
            name: resetting.name,
          }}
        />
      ) : null}

      {/* Mounted only while a doctor is selected, like the reset above, so
          each opening starts from that doctor's details as they are on
          record and carries nothing over from the last one. */}
      {editing ? (
        <EditDoctorDialog
          doctor={editing}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null)
            setSaved({
              at: Date.now(),
              message: `The details for ${name} were updated.`,
            })
          }}
        />
      ) : null}

      {/* Mounted only while a doctor is selected, like the reset above, so
          each opening counts that doctor's patients afresh. */}
      {reassigning ? (
        <ReassignPatientsDialog
          isOpen
          onClose={() => setReassigning(null)}
          from={reassigning}
          doctors={doctorsQuery.data ?? []}
        />
      ) : null}

      {/* Always in the document, so that a saved edit is announced. */}
      <SavedNotice at={saved?.at ?? 0} className="mb-3">
        {saved?.message}
      </SavedNotice>

      <Card>
        <CardBody className="p-0">
          <StateView
            isPending={doctorsQuery.isPending}
            error={doctorsQuery.error}
            data={doctorsQuery.data}
            onRetry={() => void doctorsQuery.refetch()}
            loadingLabel="Loading doctor accounts…"
            empty={
              <EmptyState
                icon={Stethoscope}
                title="No doctor accounts"
                description="Register a doctor to give them access to the system."
              />
            }
          >
            {(doctors) => (
              <ul className="divide-y divide-[var(--color-border)]">
                {doctors.map((doctor) => {
                  const isMutating =
                    setActive.isPending &&
                    setActive.variables?.doctorId === doctor.doc_id

                  return (
                    <li
                      key={doctor.doc_id}
                      // Stacked on a phone. The status and the action belong
                      // together on their own line: a deactivation control
                      // wedged beside a three-line account summary is both
                      // cramped and easy to hit by accident.
                      className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:gap-4 sm:px-5"
                    >
                      <div className="min-w-0 sm:flex-1">
                        <p className="font-medium text-heading">
                          Dr{' '}
                          {fullName(
                            doctor.doc_first_name,
                            doctor.doc_last_name,
                          )}
                        </p>
                        <p className="text-sm text-muted">
                          {doctor.doc_specialization ?? 'No specialisation recorded'}
                          {' · '}
                          <span data-numeric>
                            Licence {doctor.doc_license_no}
                          </span>
                        </p>
                        <p className="text-sm text-muted">
                          Registered {formatDate(doctor.doc_created_at)}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">
                        <StatusBadge
                          status={
                            doctor.doc_is_active
                              ? doctorAccountStatus.active
                              : doctorAccountStatus.inactive
                          }
                        />

                        {/* Module 11.2. Their details only: status, password
                            and patients keep their own controls below. */}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setSaved(null)
                            setEditing(doctor)
                          }}
                        >
                          <Pencil aria-hidden="true" />
                          Edit
                          <span className="sr-only">
                            {' '}
                            Dr{' '}
                            {fullName(
                              doctor.doc_first_name,
                              doctor.doc_last_name,
                            )}
                          </span>
                        </Button>

                        {/* Module 11.2. A temporary password is shown once,
                            and outbound email is not configured, so without
                            this a lost credential leaves the account
                            unreachable. */}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setResetting({
                              doctorId: doctor.doc_id,
                              name: `Dr ${fullName(
                                doctor.doc_first_name,
                                doctor.doc_last_name,
                              )}`,
                            })
                          }
                        >
                          <KeyRound aria-hidden="true" />
                          Reset password
                          <span className="sr-only">
                            {' '}
                            for Dr{' '}
                            {fullName(
                              doctor.doc_first_name,
                              doctor.doc_last_name,
                            )}
                          </span>
                        </Button>

                        {/* D8. A deactivated clinician's patients have
                            nobody who can see their records until they are
                            handed to an active doctor. */}
                        {doctor.doc_is_active ? null : (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setReassigning({
                                doctorId: doctor.doc_id,
                                name: `Dr ${fullName(
                                  doctor.doc_first_name,
                                  doctor.doc_last_name,
                                )}`,
                              })
                            }
                          >
                            <Users aria-hidden="true" />
                            Reassign patients
                            <span className="sr-only">
                              {' '}
                              of Dr{' '}
                              {fullName(
                                doctor.doc_first_name,
                                doctor.doc_last_name,
                              )}
                            </span>
                          </Button>
                        )}

                        <Button
                          size="sm"
                          variant={
                            doctor.doc_is_active ? 'secondary' : 'primary'
                          }
                          isLoading={isMutating}
                          // Reactivating adds an active doctor: not past the
                          // plan's limit (the database refuses it anyway).
                          disabled={!doctor.doc_is_active && doctorLimitReached}
                          onClick={() =>
                            setActive.mutate({
                              doctorId: doctor.doc_id,
                              isActive: !doctor.doc_is_active,
                            })
                          }
                        >
                          {doctor.doc_is_active ? 'Deactivate' : 'Reactivate'}
                          {/* Names the account the button acts on. Several
                              identical "Deactivate" buttons in one list are
                              indistinguishable to a screen reader without
                              it. */}
                          <span className="sr-only">
                            {' '}
                            Dr{' '}
                            {fullName(
                              doctor.doc_first_name,
                              doctor.doc_last_name,
                            )}
                          </span>
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </StateView>
        </CardBody>
      </Card>

      <Notice tone="info" className="mt-4">
        Deactivating a clinician immediately withdraws their access to all
        patient records. Their patients keep their history and remain assigned
        to them until you reassign them to an active doctor in your clinic.
      </Notice>
    </>
  )
}
