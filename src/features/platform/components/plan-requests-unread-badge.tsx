import { useQuery } from '@tanstack/react-query'

import { useQueryKeys } from '@/features/auth/use-query-keys'
import { fetchPlanRequestUnreadCount } from '@/features/platform/subscriptions-api'

/**
 * The count beside "Plan requests" in the Super Admin's menu (migration 73):
 * pending Basic and Premium requests not yet seen. Nothing when zero, before
 * migration 73, or outside a verified session - never an error.
 */
export function PlanRequestsUnreadBadge() {
  const queryKeys = useQueryKeys()
  const { data: unread = 0 } = useQuery({
    queryKey: queryKeys.platform.planRequestsUnread(),
    queryFn: fetchPlanRequestUnreadCount,
    // Requests arrive in-app only: look again now and then.
    refetchInterval: 60_000,
  })
  if (unread <= 0) return null
  return (
    <span className="ml-auto inline-flex items-center" data-testid="plan-requests-unread-badge">
      <span
        aria-hidden="true"
        className="flex h-5 min-w-5 items-center justify-center rounded-full bg-fill-danger-600 px-1 text-xs font-semibold leading-5 text-white"
      >
        {unread > 9 ? '9+' : unread}
      </span>
      {/* Announced with the link's name, not only shown. */}
      <span className="sr-only">{unread === 1 ? ', 1 unread plan request' : `, ${unread} unread plan requests`}</span>
    </span>
  )
}
