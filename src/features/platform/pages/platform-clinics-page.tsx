import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, ChevronRight, Plus, Search } from 'lucide-react'
import { useMemo, useRef, useState, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { Link, useNavigate } from 'react-router-dom'

import { FormError } from '@/components/feedback/form-error'
import { EmptyState, StateView } from '@/components/feedback/state-view'
import { PageHeader } from '@/components/layout/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/field'
import { StatBand } from '@/components/ui/stat-card'
import { useQueryKeys } from '@/features/auth/use-query-keys'
import { usageLabel } from '@/features/billing/plan-limits'
import { GuidanceAssistantSwitch } from '@/features/platform/components/guidance-assistant-switch'
import {
  EMPTY_PLAN_DRAFT,
  PlanFields,
  validatePlanDraft,
  type PlanDraft,
  type PlanProblems,
} from '@/features/platform/components/plan-fields'
import {
  createClinicWithPlan,
  fetchClinicDirectory,
  SOURCE_LABEL,
  type ClinicDirectory,
  type DirectoryClinic,
  type PlanCode,
} from '@/features/platform/subscriptions-api'
import { parseTimezone } from '@/features/system-settings/api'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { useFocusRecovery } from '@/hooks/use-focus-recovery'
import { formatDate } from '@/lib/format'
import { focusFirstInvalid } from '@/lib/form-focus'
import { formatCentavos } from '@/lib/money'

type StatusFilter =
  | 'all'
  | 'paid'
  | 'complimentary'
  | 'free'
  | 'enterprise'
  | 'not_revenue'
  | 'expiring'
  | 'over_limit'
  | 'inactive_clinic'

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'Every subscription' },
  { value: 'paid', label: 'Paid (verified live payment)' },
  { value: 'complimentary', label: 'Complimentary (Super Admin)' },
  { value: 'free', label: 'Free' },
  { value: 'enterprise', label: 'Enterprise agreement' },
  { value: 'not_revenue', label: 'Demo or test-mode payment' },
  { value: 'expiring', label: 'Ending within 7 days' },
  { value: 'over_limit', label: 'Over its plan limits' },
  { value: 'inactive_clinic', label: 'Inactive clinics' },
]

function matchesStatus(clinic: DirectoryClinic, filter: StatusFilter): boolean {
  const sub = clinic.subscription
  switch (filter) {
    case 'all':
      return true
    case 'paid':
      return sub?.source === 'paid'
    case 'complimentary':
      return sub?.source === 'complimentary'
    case 'free':
      return sub?.source === 'free'
    case 'enterprise':
      return sub?.source === 'enterprise_agreement'
    case 'not_revenue':
      return sub?.source === 'demo_simulated' || sub?.source === 'paid_test_mode'
    case 'expiring':
      return sub?.remainingDays !== null && sub?.remainingDays !== undefined && sub.remainingDays <= 7
    case 'over_limit':
      return clinic.planUsage?.overLimit === true
    case 'inactive_clinic':
      return clinic.clinicStatus === 'inactive'
  }
}

/**
 * Every clinic on RecoverEase with its subscription (migration 71): summary
 * figures, search and filters, and a row per clinic that opens its details.
 * Counts only - no doctor or patient is named anywhere on this page.
 *
 * Revenue is verified live PayMongo money alone: a complimentary month, a
 * demo simulation or a test-mode payment never counts.
 */
export function PlatformClinicsPage() {
  const queryKeys = useQueryKeys()
  useDocumentTitle('Clinics')
  const queryClient = useQueryClient()
  const focusRecovery = useFocusRecovery()
  const navigate = useNavigate()

  const directory = useQuery({
    queryKey: queryKeys.platform.clinicDirectory(),
    queryFn: fetchClinicDirectory,
  })

  const [search, setSearch] = useState('')
  const [plan, setPlan] = useState<'all' | PlanCode>('all')
  const [status, setStatus] = useState<StatusFilter>('all')

  // --- New clinic ------------------------------------------------------------
  const [isCreating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [timezone, setTimezone] = useState('')
  const [planDraft, setPlanDraft] = useState<PlanDraft>(EMPTY_PLAN_DRAFT)
  const [problems, setProblems] = useState<{ name?: string | undefined; timezone?: string | undefined } & PlanProblems>(
    {},
  )

  const create = useMutation({
    mutationFn: (input: Parameters<typeof createClinicWithPlan>[0]) => createClinicWithPlan(input),
    onSuccess: (clinicId) => {
      setCreating(false)
      setName('')
      setTimezone('')
      setPlanDraft(EMPTY_PLAN_DRAFT)
      void queryClient.invalidateQueries({ queryKey: queryKeys.platform.all })
      navigate(`/platform/clinics/${clinicId}`)
    },
  })

  // One press, one clinic: the button is not busy until React draws it.
  const creating = useRef(false)

  const openComposer = () => {
    setProblems({})
    create.reset()
    setCreating(true)
  }

  const submitClinic = (event: MouseEvent<HTMLButtonElement>) => {
    if (creating.current) return
    const wanted = name.trim()
    const zone = parseTimezone(timezone)
    const planCheck = validatePlanDraft(planDraft)
    const next: typeof problems = { ...planCheck.problems }
    if (!wanted) next.name = "Enter the clinic's name."
    else if (wanted.length > 120) next.name = 'A clinic name can be at most 120 characters.'
    if (!zone.ok) next.timezone = zone.message
    flushSync(() => setProblems(next))
    if (Object.values(next).some(Boolean) || !zone.ok || !planCheck.assignment) {
      focusFirstInvalid(event.currentTarget.closest('dialog'))
      return
    }
    creating.current = true
    create.mutate(
      { name: wanted, timezone: zone.value, ...planCheck.assignment },
      {
        onSettled: () => {
          creating.current = false
        },
      },
    )
  }

  const visible = useMemo(() => {
    const clinics = directory.data?.clinics ?? []
    const needle = search.trim().toLowerCase()
    return clinics.filter(
      (clinic) =>
        (!needle || clinic.clinicName.toLowerCase().includes(needle)) &&
        (plan === 'all' || clinic.subscription?.planCode === plan) &&
        matchesStatus(clinic, status),
    )
  }, [directory.data, search, plan, status])

  return (
    <>
      <div ref={focusRecovery}>
        <PageHeader
          title="Clinics"
          description="Every clinic on RecoverEase, its subscription and how close it is to its plan's limits."
          actions={
            <Button className="max-sm:w-full" onClick={openComposer}>
              <Plus aria-hidden="true" />
              New clinic
            </Button>
          }
        />

        {/* The platform's half of the adviser's AI Chatbot On/Off. */}
        <div className="mb-6">
          <GuidanceAssistantSwitch />
        </div>

        <StateView
          isPending={directory.isPending}
          error={directory.error}
          data={directory.data}
          onRetry={() => void directory.refetch()}
          loadingLabel="Loading clinics…"
        >
          {(data) => (
            <>
              <DirectorySummary directory={data} />

              <Card className="mt-6 p-4 sm:p-5">
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Search clinics">
                    <div className="relative">
                      <Search
                        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted"
                        aria-hidden="true"
                      />
                      <Input
                        type="search"
                        value={search}
                        className="pl-9"
                        placeholder="Clinic name"
                        onChange={(event) => setSearch(event.target.value)}
                      />
                    </div>
                  </Field>
                  <Field label="Plan">
                    <Select value={plan} onChange={(event) => setPlan(event.target.value as 'all' | PlanCode)}>
                      <option value="all">Every plan</option>
                      <option value="free">Free</option>
                      <option value="basic">Basic</option>
                      <option value="premium">Premium</option>
                      <option value="enterprise">Enterprise</option>
                    </Select>
                  </Field>
                  <Field label="Subscription status">
                    <Select value={status} onChange={(event) => setStatus(event.target.value as StatusFilter)}>
                      {STATUS_FILTERS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                <p className="mt-3 text-sm text-muted" role="status">
                  Showing {visible.length} of {data.clinics.length} {data.clinics.length === 1 ? 'clinic' : 'clinics'}.
                </p>
              </Card>

              {data.clinics.length === 0 ? (
                <Card className="mt-4">
                  <EmptyState
                    icon={Building2}
                    title="No clinics yet"
                    description="Create the first clinic to start adding its Clinic Admin."
                  />
                </Card>
              ) : (
                <Card className="mt-4 overflow-hidden">
                  <ul className="divide-y divide-[var(--color-border)]">
                    {visible.map((clinic) => (
                      <li key={clinic.clinicId}>
                        <ClinicRow clinic={clinic} />
                      </li>
                    ))}
                  </ul>
                  {visible.length === 0 ? (
                    <p className="px-4 py-6 text-sm text-muted sm:px-5">No clinic matches these filters.</p>
                  ) : null}
                </Card>
              )}
            </>
          )}
        </StateView>
      </div>

      {/* --- New clinic ------------------------------------------------------- */}
      <Dialog
        isOpen={isCreating}
        onClose={() => setCreating(false)}
        title="New clinic"
        description="It starts active, with RecoverEase's default settings and none of another clinic's."
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreating(false)}>
              Cancel
            </Button>
            <Button onClick={submitClinic} isLoading={create.isPending} loadingLabel="Creating the clinic…">
              Create clinic
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Clinic name" required error={problems.name}>
            <Input
              value={name}
              autoComplete="off"
              onChange={(event) => {
                setName(event.target.value)
                setProblems((current) => ({ ...current, name: undefined }))
              }}
            />
          </Field>

          <Field
            label="Time zone"
            required
            error={problems.timezone}
            description="The zone the clinic's medication times, reminders and dates are in, such as Asia/Manila."
          >
            <Input
              value={timezone}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(event) => {
                setTimezone(event.target.value)
                setProblems((current) => ({ ...current, timezone: undefined }))
              }}
            />
          </Field>

          <PlanFields draft={planDraft} problems={problems} onChange={setPlanDraft} />

          {create.isError ? <FormError error={create.error} title="The clinic was not created" /> : null}
        </div>
      </Dialog>
    </>
  )
}

function DirectorySummary({ directory }: { directory: ClinicDirectory }) {
  const { summary } = directory
  const subscribersOf = (code: PlanCode) => summary.byPlan.find((p) => p.code === code)?.subscribers ?? 0
  return (
    <StatBand
      label="Clinics and subscriptions"
      className="lg:grid-cols-4"
      items={[
        { label: 'Total clinics', value: summary.totalClinics, detail: `${summary.activeClinics} active` },
        {
          label: 'Active paid subscribers',
          value: summary.activePaidSubscribers,
          detail: 'Verified live payments only',
        },
        { label: 'Free', value: subscribersOf('free') },
        { label: 'Basic', value: subscribersOf('basic') },
        { label: 'Premium', value: subscribersOf('premium') },
        { label: 'Enterprise', value: subscribersOf('enterprise') },
        {
          label: 'Verified live revenue',
          value: formatCentavos(summary.revenue.lifetimeCentavos),
          detail: `${formatCentavos(summary.revenue.thisMonthCentavos)} this month`,
        },
        {
          label: 'Over plan limits',
          value: summary.overLimit,
          detail: `${summary.complimentary} complimentary`,
        },
      ]}
    />
  )
}

function ClinicRow({ clinic }: { clinic: DirectoryClinic }) {
  const sub = clinic.subscription
  const usage = clinic.planUsage
  return (
    <Link
      to={`/platform/clinics/${clinic.clinicId}`}
      className="flex items-start gap-3 px-4 py-4 transition-colors hover:bg-neutral-50 focus-visible:bg-neutral-50 sm:px-5"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-balance text-base font-semibold text-heading">{clinic.clinicName}</h2>
          <Badge tone={clinic.clinicStatus === 'active' ? 'success' : 'neutral'}>
            {clinic.clinicStatus === 'active' ? 'Active' : 'Inactive'}
          </Badge>
          {sub ? <Badge tone="info">{sub.planName}</Badge> : null}
          {usage?.overLimit ? <Badge tone="warning">Over limit</Badge> : null}
        </div>
        <p className="mt-1 text-sm text-muted">
          {sub ? SOURCE_LABEL[sub.source] : 'No active plan'}
          {sub?.periodEnd ? ` · ends ${formatDate(sub.periodEnd)}` : ''}
          {sub?.remainingDays !== null && sub?.remainingDays !== undefined
            ? ` (${sub.remainingDays} ${sub.remainingDays === 1 ? 'day' : 'days'} left)`
            : ''}
        </p>
        {usage ? (
          <p className="mt-1 text-sm text-body" data-numeric>
            {usageLabel(usage, 'clinic_admin')} · {usageLabel(usage, 'doctor')} · {usageLabel(usage, 'patient')}
          </p>
        ) : null}
      </div>
      <ChevronRight className="mt-1 size-5 shrink-0 text-muted" aria-hidden="true" />
      <span className="sr-only">Open {clinic.clinicName}</span>
    </Link>
  )
}
