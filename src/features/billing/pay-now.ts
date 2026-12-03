import type { CurrentSubscription } from '@/features/billing/api'

/**
 * Where Pay Now goes, or null when it is not offered.
 *
 * Offered for a running, paid Basic or Premium subscription - however far its
 * end is: the payment buys the month after the current period ends
 * (billing_apply_paid_checkout, migration 68), so paying early loses nothing.
 *
 * Not offered for Free (nothing to pay), Enterprise (its price is agreed with
 * the Super Admin), or a complimentary month: a same-plan payment there would
 * end the complimentary period (migration 71), which the clinic should ask
 * for, not stumble into.
 *
 * The demo simulator wins where the database allows it, as for Subscribe.
 */
export function payNowRoute(
  current: CurrentSubscription | null,
  ways: { demoAvailable: boolean; checkoutEnabled: boolean },
): 'demo' | 'paymongo' | null {
  if (!current || current.status !== 'active') return null
  if (current.planCode !== 'basic' && current.planCode !== 'premium') return null
  if (current.complimentary || current.periodEnd === null) return null
  if (ways.demoAvailable) return 'demo'
  if (ways.checkoutEnabled) return 'paymongo'
  return null
}
