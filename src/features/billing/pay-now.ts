import type { CurrentSubscription } from '@/features/billing/api'

/**
 * Where Pay Now goes, or null when it is not offered.
 *
 * Offered for a running, paid Basic or Premium subscription - however far its
 * end is: the payment buys the month after the current period ends
 * (billing_apply_paid_checkout, migration 68), so paying early loses nothing.
 *
 * Also offered during a complimentary month, so a clinic can pay ahead: the
 * paid month is added after the complimentary period ends, and from then on
 * the subscription is paid, not complimentary (migration 71's trigger).
 *
 * Not offered for Free (nothing to pay) or Enterprise (its price is agreed
 * with the Super Admin).
 *
 * The demo simulator wins where the database allows it, as for Subscribe.
 */
export function payNowRoute(
  current: CurrentSubscription | null,
  ways: { demoAvailable: boolean; checkoutEnabled: boolean },
): 'demo' | 'paymongo' | null {
  if (!current || current.status !== 'active') return null
  if (current.planCode !== 'basic' && current.planCode !== 'premium') return null
  if (current.periodEnd === null) return null
  if (ways.demoAvailable) return 'demo'
  if (ways.checkoutEnabled) return 'paymongo'
  return null
}
