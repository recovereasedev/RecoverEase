import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Notice } from '@/components/ui/notice'
import { PLAN_REQUEST_STATUS_LABEL, type PlanRequest } from '@/features/billing/plan-requests-api'
import { formatDate } from '@/lib/format'
import type { StatusTone } from '@/lib/status'

const TONE: Record<PlanRequest['status'], StatusTone> = {
  pending: 'info',
  approved: 'success',
  declined: 'warning',
  withdrawn: 'neutral',
}

const planName = (code: PlanRequest['requestedPlanCode']) => (code === 'basic' ? 'Basic' : 'Premium')

/**
 * The clinic's latest plan request (migration 73): pending, with Withdraw;
 * or the Super Admin's decision and response. A withdrawn one is not shown.
 */
export function PlanRequestStatus({
  request,
  isWithdrawing,
  withdrawError,
  onWithdraw,
}: {
  request: PlanRequest | undefined
  isWithdrawing: boolean
  withdrawError: string | null
  onWithdraw: (requestId: string) => void
}) {
  if (!request || request.status === 'withdrawn') return null
  const name = planName(request.requestedPlanCode)
  return (
    <section aria-label="Plan request">
      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-heading">
            {name} requested on {formatDate(request.requestedAt)}
          </p>
          <Badge tone={TONE[request.status]}>{PLAN_REQUEST_STATUS_LABEL[request.status]}</Badge>
        </div>
        {request.message ? (
          <p className="mt-2 text-sm text-body">
            <span className="text-muted">Your message: </span>
            {request.message}
          </p>
        ) : null}
        {request.status === 'pending' ? (
          <>
            <p className="mt-2 text-sm text-muted">
              The Super Admin reviews your request. Nothing is charged, and your plan does not change until it is
              approved.
            </p>
            <Button
              className="mt-3"
              size="sm"
              variant="outline"
              disabled={isWithdrawing}
              onClick={() => onWithdraw(request.requestId)}
            >
              Withdraw request
            </Button>
          </>
        ) : null}
        {request.status === 'approved' ? (
          <p className="mt-2 text-sm text-body">
            Approved{request.decidedAt ? ` on ${formatDate(request.decidedAt)}` : ''}: {name} at no charge for one
            month.
          </p>
        ) : null}
        {request.status === 'declined' ? (
          <p className="mt-2 text-sm text-body">Your plan has not changed. You can send a new request.</p>
        ) : null}
        {request.response && request.status !== 'pending' ? (
          <div className="mt-2 text-sm">
            <p className="text-muted">Response from the Super Admin</p>
            <p className="mt-0.5 whitespace-pre-wrap text-body">{request.response}</p>
          </div>
        ) : null}
        {withdrawError ? (
          <Notice tone="danger" live="assertive" className="mt-3">
            {withdrawError}
          </Notice>
        ) : null}
      </Card>
    </section>
  )
}
