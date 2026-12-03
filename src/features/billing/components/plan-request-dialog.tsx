import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Textarea } from '@/components/ui/field'
import { Notice } from '@/components/ui/notice'
import type { Plan } from '@/features/billing/api'
import { PlanLimitsList } from '@/features/billing/components/plan-limits-list'
import { PLAN_REQUEST_MESSAGE_MAX } from '@/features/billing/plan-requests-api'
import { formatPlanPrice } from '@/lib/money'

/**
 * The compact confirmation for Request Basic / Request Premium (migration
 * 73): what the clinic is on, what it asks for, the advertised price and
 * limits, and an optional note. Nothing is charged; the Super Admin decides.
 */
export function PlanRequestDialog({
  plan,
  currentPlanName,
  isRenewal,
  isSubmitting,
  error,
  onSubmit,
  onClose,
}: {
  plan: Plan
  currentPlanName: string
  /** The clinic is already on this plan (a complimentary month). */
  isRenewal: boolean
  isSubmitting: boolean
  error: string | null
  onSubmit: (message: string) => void
  onClose: () => void
}) {
  const [message, setMessage] = useState('')
  const title = isRenewal ? `Request another month of ${plan.name}` : `Request ${plan.name}`

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button onClick={() => onSubmit(message)} disabled={isSubmitting}>
            {isSubmitting ? 'Submitting…' : 'Submit request'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted">Current plan</dt>
          <dd className="font-medium text-heading">{currentPlanName}</dd>
          <dt className="text-muted">Requested plan</dt>
          <dd className="font-medium text-heading">{plan.name}</dd>
          <dt className="text-muted">Advertised price</dt>
          <dd className="text-body" data-numeric>
            {formatPlanPrice(plan)}
          </dd>
        </dl>
        <PlanLimitsList plan={plan} />
        <Notice tone="info">
          Submitting this request does not charge your clinic. The Super Admin must review and approve it.
        </Notice>
        <p className="text-sm text-muted">
          If approved, your clinic has {plan.name} at no charge for one month from the day of approval, then returns to
          Free unless it has a paid plan. Nobody is removed when a plan ends.
        </p>
        <Field label="Message to the Super Admin (optional)">
          <Textarea
            rows={3}
            maxLength={PLAN_REQUEST_MESSAGE_MAX}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder="For example: we are adding two doctors next month."
          />
        </Field>
        {error ? (
          <Notice tone="danger" live="assertive">
            {error}
          </Notice>
        ) : null}
      </div>
    </Dialog>
  )
}
