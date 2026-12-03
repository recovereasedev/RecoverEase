import { CreditCard, QrCode, type LucideIcon } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Notice } from '@/components/ui/notice'
import type { DemoMethod, Plan } from '@/features/billing/api'
import { formatDate } from '@/lib/format'
import { formatCentavos } from '@/lib/money'
import { cn } from '@/lib/utils'

const METHODS: { value: DemoMethod; label: string; hint: string; icon: LucideIcon }[] = [
  { value: 'qr_wallet', label: 'QR / E-Wallet', hint: 'QR Ph, GCash, Maya or GrabPay', icon: QrCode },
  { value: 'card', label: 'Credit / Debit Card', hint: 'Card details are entered on PayMongo’s page', icon: CreditCard },
]

/**
 * Pay Now's method choice: QR / e-wallet or card, then on to the checkout.
 * Nothing about the card or wallet is asked here - PayMongo's hosted page
 * collects it. The amount shown is the plan's listed price; the server
 * charges the price it reads from the database.
 */
export function PayNowDialog({
  plan,
  periodEnd,
  complimentary,
  isStarting,
  error,
  onContinue,
  onClose,
}: {
  plan: Plan
  periodEnd: string
  /** The current month is complimentary: the paid month comes after it. */
  complimentary: boolean
  isStarting: boolean
  error: string | null
  onContinue: (method: DemoMethod) => void
  onClose: () => void
}) {
  const [method, setMethod] = useState<DemoMethod | null>(null)

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={`Pay for the next month of ${plan.name}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={isStarting}>
            Cancel
          </Button>
          <Button onClick={() => method && onContinue(method)} disabled={!method || isStarting}>
            {isStarting ? 'Opening checkout…' : 'Continue to payment'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted">Amount</dt>
          <dd className="font-medium text-heading" data-numeric>
            {plan.priceCentavos === null ? '—' : formatCentavos(plan.priceCentavos)}
          </dd>
          <dt className="text-muted">{complimentary ? 'Complimentary until' : 'Current period ends'}</dt>
          <dd className="font-medium text-heading">{formatDate(periodEnd)}</dd>
        </dl>
        <p className="text-sm text-body">
          {complimentary
            ? 'One paid month is added after your complimentary month ends, so none of it is lost. From then on the plan is paid, not complimentary.'
            : 'One month is added after your current period ends, so no paid time is lost.'}
        </p>
        <fieldset>
          <legend className="text-sm font-medium text-heading">Payment method</legend>
          <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
            {METHODS.map(({ value, label, hint, icon: Icon }) => {
              const selected = method === value
              return (
                <label
                  key={value}
                  className={cn(
                    'flex min-h-16 cursor-pointer items-center gap-3 rounded-[var(--radius-lg)] border bg-surface px-3 py-2.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-600',
                    selected
                      ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600'
                      : 'border-[var(--color-border-strong)] hover:border-neutral-400',
                  )}
                >
                  <input
                    type="radio"
                    name="pay-now-method"
                    value={value}
                    checked={selected}
                    disabled={isStarting}
                    onChange={() => setMethod(value)}
                    className="sr-only"
                  />
                  <span
                    className={cn(
                      'grid size-9 shrink-0 place-items-center rounded-[var(--radius-md)]',
                      selected ? 'bg-brand-600 text-white' : 'bg-[var(--color-surface-raised)] text-brand-700',
                    )}
                    aria-hidden="true"
                  >
                    <Icon className="size-5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-heading">{label}</span>
                    <span className="block text-xs text-muted">{hint}</span>
                  </span>
                </label>
              )
            })}
          </div>
        </fieldset>
        {error ? (
          <Notice tone="danger" live="assertive">
            {error}
          </Notice>
        ) : null}
      </div>
    </Dialog>
  )
}
