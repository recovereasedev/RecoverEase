import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClipboardCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { EmptyState, StateView } from '@/components/feedback/state-view'
import { PageHeader } from '@/components/layout/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog } from '@/components/ui/dialog'
import { Field, Textarea } from '@/components/ui/field'
import { Notice } from '@/components/ui/notice'
import { useQueryKeys } from '@/features/auth/use-query-keys'
import { PLAN_REQUEST_MESSAGE_MAX, PLAN_REQUEST_STATUS_LABEL } from '@/features/billing/plan-requests-api'
import {
  approvePlanRequest,
  declinePlanRequest,
  fetchPlanRequestInbox,
  markPlanRequestsSeen,
  PlanRequestDecisionError,
  SOURCE_LABEL,
  type PlanRequestInboxItem,
} from '@/features/platform/subscriptions-api'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { formatDate, formatDateTime } from '@/lib/format'
import type { StatusTone } from '@/lib/status'

/** How often the inbox is read again: requests arrive in-app only. */
export const PLAN_REQUESTS_REFRESH_MS = 30_000

const PLAN_NAME: Record<string, string> = { free: 'Free', basic: 'Basic', premium: 'Premium', enterprise: 'Enterprise' }
const planName = (code: string) => PLAN_NAME[code] ?? code

const STATUS_TONE: Record<PlanRequestInboxItem['status'], StatusTone> = {
  pending: 'warning',
  approved: 'success',
  declined: 'neutral',
  withdrawn: 'neutral',
}

/**
 * Basic and Premium requests (migration 73): every clinic's request, pending
 * first, with its live plan and account COUNTS against the requested plan's
 * limits. Approving gives the complimentary month of migration 71 (no
 * payment, never revenue); declining changes nothing. No doctor or patient
 * is named anywhere here.
 */
export function PlatformPlanRequestsPage() {
  useDocumentTitle('Plan Requests')
  const queryKeys = useQueryKeys()
  const queryClient = useQueryClient()

  const inbox = useQuery({
    queryKey: queryKeys.platform.planRequests(),
    queryFn: fetchPlanRequestInbox,
    refetchInterval: PLAN_REQUESTS_REFRESH_MS,
  })

  // Opening the inbox sees what is waiting: the badge clears.
  const seen = useMutation({
    mutationFn: markPlanRequestsSeen,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.platform.planRequestsUnread() }),
  })
  const unread = inbox.data?.unreadTotal ?? 0
  useEffect(() => {
    if (unread > 0 && !seen.isPending) seen.mutate()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unread])

  return (
    <>
      <PageHeader
        title="Plan requests"
        description="Clinic Admins asking for Basic or Premium. Approving gives a complimentary month: no payment, never revenue. Declining changes nothing."
      />
      <StateView
        isPending={inbox.isPending}
        error={inbox.error}
        data={inbox.data}
        onRetry={() => void inbox.refetch()}
        loadingLabel="Loading plan requests…"
      >
        {(data) =>
          data.requests.length === 0 ? (
            <Card>
              <EmptyState
                icon={ClipboardCheck}
                title="No plan requests yet"
                description="When a Clinic Admin requests Basic or Premium from their Settings, the request appears here."
              />
            </Card>
          ) : (
            <ul className="space-y-3" aria-label="Plan requests">
              {data.requests.map((item) => (
                <li key={item.requestId}>
                  <RequestCard item={item} />
                </li>
              ))}
            </ul>
          )
        }
      </StateView>
    </>
  )
}

function UsageRow({ label, used, limit }: { label: string; used: number; limit: number }) {
  const over = used > limit
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className={over ? 'font-medium text-warning-800' : 'text-body'} data-numeric>
        {`${used.toLocaleString()} of ${limit.toLocaleString()}`}
        {over ? <span className="sr-only"> (over the requested plan's limit)</span> : null}
      </dd>
    </>
  )
}

function RequestCard({ item }: { item: PlanRequestInboxItem }) {
  const queryKeys = useQueryKeys()
  const queryClient = useQueryClient()
  const [response, setResponse] = useState('')
  const [confirming, setConfirming] = useState(false)

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.platform.planRequests() })
    void queryClient.invalidateQueries({ queryKey: queryKeys.platform.planRequestsUnread() })
    // The clinic's plan changes on approval: the directory and its details too.
    void queryClient.invalidateQueries({ queryKey: queryKeys.platform.clinicDirectory() })
    void queryClient.invalidateQueries({ queryKey: queryKeys.platform.clinicDetail(item.clinicId) })
  }

  const approve = useMutation({
    mutationFn: (replaceActive: boolean) => approvePlanRequest(item.requestId, response, replaceActive),
    onSuccess: () => {
      setConfirming(false)
      refresh()
    },
    onError: (error) => {
      // The clinic's plan changed since the inbox was read: ask first.
      if (error instanceof PlanRequestDecisionError && error.hint === 'replace_active_required') setConfirming(true)
    },
  })
  const decline = useMutation({
    mutationFn: () => declinePlanRequest(item.requestId, response),
    onSuccess: refresh,
  })

  const pending = item.status === 'pending'
  const busy = approve.isPending || decline.isPending
  const blocked = item.replacement === 'blocked_paid'
  const requested = planName(item.requestedPlanCode)
  const live = planName(item.livePlanCode)
  const error = (approve.isError && !confirming ? approve.error.message : null) ?? decline.error?.message ?? null

  return (
    <article>
      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-heading">{item.clinicName}</h2>
            <p className="text-sm text-muted">
              Requested {formatDateTime(item.requestedAt)} ·{' '}
              <Link to={`/platform/clinics/${item.clinicId}`} className="underline">
                Clinic details
              </Link>
            </p>
          </div>
          <Badge tone={STATUS_TONE[item.status]}>{PLAN_REQUEST_STATUS_LABEL[item.status]}</Badge>
        </div>

        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">Current plan</dt>
            <dd className="text-body">
              {live}
              {item.livePlanCode !== 'free' ? ` · ${SOURCE_LABEL[item.liveSource]}` : ''}
              {item.livePeriodEnd ? ` · until ${formatDate(item.livePeriodEnd)}` : ''}
            </dd>
            <dt className="text-muted">Requested plan</dt>
            <dd className="font-medium text-heading">{requested}</dd>
          </dl>
          <div>
            <p className="text-sm font-medium text-heading">Active accounts against {requested}'s limits</p>
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <UsageRow label="Clinic Admins" used={item.usage.clinicAdmins} limit={item.requestedLimits.clinicAdmins} />
              <UsageRow label="Active doctors" used={item.usage.activeDoctors} limit={item.requestedLimits.activeDoctors} />
              <UsageRow
                label="Active patients"
                used={item.usage.activePatients}
                limit={item.requestedLimits.activePatients}
              />
            </dl>
          </div>
        </div>

        {item.message ? (
          <div className="mt-3 text-sm">
            <p className="text-muted">Message from the Clinic Admin</p>
            <p className="mt-0.5 whitespace-pre-wrap text-body">{item.message}</p>
          </div>
        ) : null}

        {pending ? (
          <div className="mt-4 space-y-3">
            {blocked ? (
              <Notice tone="warning">
                A paid plan is running for this clinic, so a complimentary month cannot replace it. Decline the request
                with a note instead.
              </Notice>
            ) : null}
            <Field label="Response to the clinic (optional)">
              <Textarea
                rows={2}
                maxLength={PLAN_REQUEST_MESSAGE_MAX}
                value={response}
                onChange={(event) => setResponse(event.target.value)}
              />
            </Field>
            {error ? (
              <Notice tone="danger" live="assertive">
                {error}
              </Notice>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy || blocked}
                onClick={() => (item.replacement === 'confirm' ? setConfirming(true) : approve.mutate(false))}
              >
                Approve
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => decline.mutate()}>
                Decline
              </Button>
            </div>
            <p className="text-sm text-muted">
              Approving gives {requested} at no charge for one month from today. No payment is recorded and it is never
              counted as revenue.
            </p>
          </div>
        ) : (
          <div className="mt-3 text-sm">
            {item.decidedAt ? <p className="text-muted">Decided {formatDateTime(item.decidedAt)}</p> : null}
            {item.response ? (
              <>
                <p className="mt-1 text-muted">Response</p>
                <p className="mt-0.5 whitespace-pre-wrap text-body">{item.response}</p>
              </>
            ) : null}
          </div>
        )}
      </Card>

      {confirming ? (
        <Dialog
          isOpen
          onClose={() => setConfirming(false)}
          title={`Replace ${item.clinicName}'s ${live} plan?`}
          description={`Approving ends the clinic's current ${live} plan now and starts a complimentary month of ${requested}. No payment is recorded.`}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirming(false)} disabled={approve.isPending}>
                Keep the current plan
              </Button>
              <Button onClick={() => approve.mutate(true)} disabled={approve.isPending}>
                Replace and approve
              </Button>
            </>
          }
        >
          {approve.isError && confirming ? (
            <Notice tone="danger" live="assertive">
              {approve.error.message}
            </Notice>
          ) : (
            <p className="text-sm text-body">Every account is kept. The clinic's new limits apply at once.</p>
          )}
        </Dialog>
      ) : null}
    </article>
  )
}
