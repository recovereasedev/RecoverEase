import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, UserPlus } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'

import { FormError } from '@/components/feedback/form-error'
import { StateView } from '@/components/feedback/state-view'
import { PageHeader } from '@/components/layout/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog } from '@/components/ui/dialog'
import { Notice } from '@/components/ui/notice'
import { PageSection } from '@/components/ui/section-heading'
import { useQueryKeys } from '@/features/auth/use-query-keys'
import { limitReachedMessage, usageLabel } from '@/features/billing/plan-limits'
import { setClinicStatus } from '@/features/platform/api'
import { AddClinicAdminDialog } from '@/features/platform/components/add-clinic-admin-dialog'
import {
  EMPTY_PLAN_DRAFT,
  PlanFields,
  validatePlanDraft,
  type PlanDraft,
  type PlanProblems,
} from '@/features/platform/components/plan-fields'
import {
  assignClinicPlan,
  fetchClinicDetail,
  PlanChangeError,
  SOURCE_LABEL,
  type ClinicDetail,
  type ClinicSubscription,
  type PlanAssignment,
} from '@/features/platform/subscriptions-api'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { formatDate, formatDateTime } from '@/lib/format'
import { formatCentavos } from '@/lib/money'

const STATUS_LABEL: Record<string, string> = {
  active: 'Active',
  expired: 'Expired',
  replaced: 'Replaced',
}

function priceText(sub: ClinicSubscription): string {
  if (sub.planCode === 'free') return '₱0 forever'
  if (sub.priceCentavos === null) return 'Price per agreement'
  const amount = formatCentavos(sub.priceCentavos)
  return sub.complimentary ? `${amount}/month list price, given free` : `${amount}/month`
}

/**
 * One clinic for the Super Admin (migration 71): its details and Clinic Admin
 * contacts, its subscription (plan, price, where it came from, dates), its
 * active accounts against the plan's limits, the subscription history and
 * the payments. Counts only for doctors and patients - never a name, and
 * nothing clinical.
 */
export function PlatformClinicDetailPage() {
  const { clinicId = '' } = useParams()
  const queryKeys = useQueryKeys()
  const queryClient = useQueryClient()
  const detail = useQuery({
    queryKey: queryKeys.platform.clinicDetail(clinicId),
    queryFn: () => fetchClinicDetail(clinicId),
    enabled: Boolean(clinicId),
  })
  useDocumentTitle('Clinic Details')

  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.platform.all })

  const [isAddingAdmin, setAddingAdmin] = useState(false)
  const [confirmDeactivate, setConfirmDeactivate] = useState(false)
  const status = useMutation({
    mutationFn: (next: 'active' | 'inactive') => setClinicStatus(clinicId, next),
    onSuccess: () => {
      setConfirmDeactivate(false)
      void invalidate()
    },
  })

  return (
    <>
      <Link
        to="/platform/clinics"
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-body hover:text-heading"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        All clinics
      </Link>

      <StateView
        isPending={detail.isPending}
        error={detail.error}
        data={detail.data}
        onRetry={() => void detail.refetch()}
        loadingLabel="Loading the clinic…"
      >
        {(data) => {
          const isActive = data.clinic.clinicStatus === 'active'
          const adminBlocked = limitReachedMessage(
            data.planUsage,
            'clinic_admin',
            'Change the plan below, or raise the Enterprise limits.',
          )
          return (
            <>
              <PageHeader
                title={data.clinic.clinicName}
                description={`${data.clinic.clinicTimezone} · Added ${formatDate(data.clinic.clinicCreatedAt)}`}
                actions={
                  <div className="flex flex-wrap gap-2">
                    {isActive ? (
                      <Button
                        variant="secondary"
                        disabled={adminBlocked !== null}
                        onClick={() => setAddingAdmin(true)}
                      >
                        <UserPlus aria-hidden="true" />
                        Add Clinic Admin
                      </Button>
                    ) : null}
                    {isActive ? (
                      <Button variant="ghost" onClick={() => setConfirmDeactivate(true)}>
                        Deactivate
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        isLoading={status.isPending}
                        loadingLabel="Reactivating…"
                        onClick={() => status.mutate('active')}
                      >
                        Reactivate
                      </Button>
                    )}
                  </div>
                }
              />

              {status.isError && !confirmDeactivate ? (
                <div className="mb-4">
                  <FormError error={status.error} title="The clinic's status did not change" />
                </div>
              ) : null}
              {isActive && adminBlocked ? (
                <Notice tone="warning" title="Clinic Admin limit reached" className="mb-4">
                  {adminBlocked}
                </Notice>
              ) : null}

              <div className="grid gap-section lg:grid-cols-2">
                <SubscriptionCard detail={data} clinicId={clinicId} onChanged={() => void invalidate()} />
                <UsageCard detail={data} />
              </div>

              <div className="mt-section grid gap-section lg:mt-section-lg lg:grid-cols-2">
                <PageSection title="Clinic Admins" description="The clinic's administrators and how to reach them.">
                  <Card className="p-4 sm:p-5">
                    {data.clinicAdmins.length === 0 ? (
                      <p className="text-sm text-muted">No Clinic Admin yet.</p>
                    ) : (
                      <ul className="divide-y divide-[var(--color-border)]">
                        {data.clinicAdmins.map((admin) => (
                          <li key={admin.adminId} className="py-2 first:pt-0 last:pb-0">
                            <p className="font-medium text-heading">
                              {admin.firstName} {admin.lastName}
                            </p>
                            <p className="text-sm text-muted">
                              <a className="underline" href={`mailto:${admin.email}`}>
                                {admin.email}
                              </a>{' '}
                              · since {formatDate(admin.createdAt)}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Card>
                </PageSection>

                <PageSection title="Subscription history" description="Every plan this clinic has had, newest first.">
                  <Card className="p-4 sm:p-5">
                    <ul className="divide-y divide-[var(--color-border)]">
                      {data.history.map((sub) => (
                        <li key={sub.subscriptionId} className="py-2 first:pt-0 last:pb-0">
                          <p className="flex flex-wrap items-center gap-2 font-medium text-heading">
                            {sub.planName}
                            <Badge tone={sub.status === 'active' ? 'success' : 'neutral'}>
                              {STATUS_LABEL[sub.status] ?? sub.status}
                            </Badge>
                          </p>
                          <p className="text-sm text-muted">
                            {SOURCE_LABEL[sub.source]} · {formatDate(sub.periodStart)}
                            {sub.periodEnd ? ` to ${formatDate(sub.periodEnd)}` : ' onwards'}
                          </p>
                        </li>
                      ))}
                    </ul>
                  </Card>
                </PageSection>
              </div>

              <PageSection
                className="mt-section lg:mt-section-lg"
                title="Payments"
                description="Only a paid, live PayMongo payment is revenue. Test-mode and demo payments are listed but never counted."
              >
                <Card className="p-4 sm:p-5">
                  {data.payments.length === 0 ? (
                    <p className="text-sm text-muted">No payments.</p>
                  ) : (
                    <ul className="divide-y divide-[var(--color-border)]">
                      {data.payments.map((payment) => (
                        <li key={payment.paymentId} className="flex flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0">
                          <span className="font-medium text-heading">{payment.planName}</span>
                          <span data-numeric>{formatCentavos(payment.amountCentavos)}</span>
                          <Badge
                            tone={
                              payment.status === 'paid' ? 'success' : payment.status === 'failed' ? 'danger' : 'neutral'
                            }
                          >
                            {payment.status[0]!.toUpperCase() + payment.status.slice(1)}
                          </Badge>
                          <Badge tone="neutral" className="border-dashed bg-transparent">
                            {payment.provider === 'demo_simulator'
                              ? 'Simulated'
                              : payment.livemode
                                ? 'Live'
                                : 'Test mode'}
                          </Badge>
                          <span className="text-sm text-muted">
                            {formatDateTime(payment.paidAt ?? payment.createdAt)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </PageSection>

              <AddClinicAdminDialog
                clinic={
                  isAddingAdmin
                    ? {
                        clinic_id: data.clinic.clinicId,
                        clinic_name: data.clinic.clinicName,
                        clinic_status: data.clinic.clinicStatus,
                        clinic_timezone: data.clinic.clinicTimezone,
                        clinic_created_at: data.clinic.clinicCreatedAt,
                        clinic_updated_at: data.clinic.clinicCreatedAt,
                        clinic_admin_count: data.clinicAdmins.length,
                      }
                    : null
                }
                onClose={() => setAddingAdmin(false)}
              />

              <Dialog
                isOpen={confirmDeactivate}
                onClose={() => setConfirmDeactivate(false)}
                title={`Deactivate ${data.clinic.clinicName}?`}
                description="You can reactivate it at any time."
                footer={
                  <>
                    <Button variant="ghost" onClick={() => setConfirmDeactivate(false)}>
                      Keep it active
                    </Button>
                    <Button
                      variant="danger"
                      isLoading={status.isPending}
                      loadingLabel="Deactivating…"
                      onClick={() => status.mutate('inactive')}
                    >
                      Deactivate
                    </Button>
                  </>
                }
              >
                <p className="text-body">
                  Its doctors, patients and records stay exactly as they are. While it is inactive it cannot take a new
                  Clinic Admin.
                </p>
                {status.isError ? (
                  <div className="mt-4">
                    <FormError error={status.error} title="The clinic was not deactivated" />
                  </div>
                ) : null}
              </Dialog>
            </>
          )
        }}
      </StateView>
    </>
  )
}

function SubscriptionCard({
  detail,
  clinicId,
  onChanged,
}: {
  detail: ClinicDetail
  clinicId: string
  onChanged: () => void
}) {
  const sub = detail.subscription
  const [isChanging, setChanging] = useState(false)
  const [draft, setDraft] = useState<PlanDraft>(EMPTY_PLAN_DRAFT)
  const [problems, setProblems] = useState<PlanProblems>({})
  // The database refused because a paid subscription is running; ask first.
  const [pendingReplace, setPendingReplace] = useState<PlanAssignment | null>(null)

  const change = useMutation({
    mutationFn: (input: { assignment: PlanAssignment; replacePaid: boolean }) =>
      assignClinicPlan(clinicId, input.assignment, input.replacePaid),
    onSuccess: () => {
      setChanging(false)
      setPendingReplace(null)
      onChanged()
    },
    onError: (error, input) => {
      if (error instanceof PlanChangeError && error.needsReplaceConfirmation && !input.replacePaid) {
        setPendingReplace(input.assignment)
      }
    },
  })

  const open = () => {
    setDraft({ ...EMPTY_PLAN_DRAFT, planCode: sub?.planCode ?? 'free' })
    setProblems({})
    setPendingReplace(null)
    change.reset()
    setChanging(true)
  }

  const submit = () => {
    const checked = validatePlanDraft(draft)
    setProblems(checked.problems)
    if (!checked.assignment) return
    change.mutate({ assignment: checked.assignment, replacePaid: false })
  }

  return (
    <PageSection title="Subscription" description="The plan this clinic is on now.">
      <Card className="p-4 sm:p-5">
        {sub ? (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <div className="col-span-2">
              <dt className="text-muted">Plan</dt>
              <dd className="flex flex-wrap items-center gap-2 text-lg font-semibold text-heading">
                {sub.planName}
                <Badge tone="success">{STATUS_LABEL[sub.status] ?? sub.status}</Badge>
                {sub.remainingDays !== null && sub.remainingDays <= 7 ? (
                  <Badge tone="warning">Ends soon</Badge>
                ) : null}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Price</dt>
              <dd className="text-heading" data-numeric>
                {priceText(sub)}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Source</dt>
              <dd className="text-heading">{SOURCE_LABEL[sub.source]}</dd>
            </div>
            <div>
              <dt className="text-muted">Start date</dt>
              <dd className="text-heading">{formatDate(sub.periodStart)}</dd>
            </div>
            <div>
              <dt className="text-muted">End date</dt>
              <dd className="text-heading">{sub.periodEnd ? formatDate(sub.periodEnd) : 'No end date'}</dd>
            </div>
            <div>
              <dt className="text-muted">Renewal date</dt>
              <dd className="text-heading">
                {sub.renewalDate
                  ? `${formatDate(sub.renewalDate)} (when paid again)`
                  : sub.complimentary
                    ? 'None: returns to Free unless the clinic pays'
                    : 'Not applicable'}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Remaining</dt>
              <dd className="text-heading" data-numeric>
                {sub.remainingDays === null
                  ? 'Open-ended'
                  : `${sub.remainingDays} ${sub.remainingDays === 1 ? 'day' : 'days'}`}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="text-sm text-muted">This clinic has no active plan.</p>
        )}
        <div className="mt-4">
          <Button size="sm" variant="secondary" onClick={open}>
            Change plan
          </Button>
        </div>
      </Card>

      <Dialog
        isOpen={isChanging}
        onClose={() => setChanging(false)}
        title="Change plan"
        description="Basic and Premium given here are a complimentary month: no payment and never revenue. They never replace a running paid subscription."
        footer={
          <>
            <Button variant="ghost" onClick={() => setChanging(false)}>
              Cancel
            </Button>
            {pendingReplace ? (
              <Button
                variant="danger"
                isLoading={change.isPending}
                onClick={() => change.mutate({ assignment: pendingReplace, replacePaid: true })}
              >
                End the paid plan and switch
              </Button>
            ) : (
              <Button isLoading={change.isPending} onClick={submit}>
                Save plan
              </Button>
            )}
          </>
        }
      >
        <div className="space-y-4">
          <PlanFields
            draft={draft}
            problems={problems}
            onChange={(next) => {
              setDraft(next)
              setPendingReplace(null)
            }}
          />
          {change.isError ? (
            <Notice tone={pendingReplace ? 'warning' : 'danger'} live="assertive">
              {change.error.message}
            </Notice>
          ) : null}
          <p className="text-sm text-muted">
            Lowering the plan never removes or deactivates anyone. If the clinic has more active accounts than the new
            plan allows, it is marked over its limit and cannot add or reactivate accounts until it is back within it.
          </p>
        </div>
      </Dialog>
    </PageSection>
  )
}

function UsageCard({ detail }: { detail: ClinicDetail }) {
  const usage = detail.planUsage
  return (
    <PageSection title="Accounts against plan limits" description="Active accounts only; deactivated ones do not count.">
      <Card className="p-4 sm:p-5">
        {usage ? (
          <>
            <ul className="space-y-2 text-sm" aria-label="Usage">
              {(['clinic_admin', 'doctor', 'patient'] as const).map((kind) => (
                <li key={kind} className="flex items-center justify-between gap-2">
                  <span className="text-heading" data-numeric>
                    {usageLabel(usage, kind)}
                  </span>
                  {usage.canAdd[kind] ? (
                    <Badge tone="success">Room to add</Badge>
                  ) : (
                    <Badge tone="warning">At or over limit</Badge>
                  )}
                </li>
              ))}
            </ul>
            {usage.overLimit ? (
              <Notice tone="warning" title="Over its plan's limits" className="mt-4">
                Nobody is removed or deactivated. The clinic cannot add or reactivate accounts of a kind that is at or
                over its limit until it is back within it.
              </Notice>
            ) : null}
          </>
        ) : (
          <p className="text-sm text-muted">Usage is not available.</p>
        )}
      </Card>
    </PageSection>
  )
}
