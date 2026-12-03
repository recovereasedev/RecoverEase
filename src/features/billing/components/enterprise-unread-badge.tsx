import { useQuery } from '@tanstack/react-query'

import { useQueryKeys } from '@/features/auth/use-query-keys'
import { fetchMyEnterpriseThread } from '@/features/billing/enterprise-api'

/**
 * Unread replies in this clinic's Enterprise conversation (migration 72).
 *
 * The same query, and so the same cached thread, as the Contact us pop-up
 * under Settings → Subscription: reading the replies there marks them read
 * and clears this count. The database function takes the clinic from the
 * signed-in Clinic Admin; nothing here sends a clinic id. Zero when there is
 * no conversation, before migration 72, or on any error - never an error.
 */
export function useMyEnterpriseUnread(): number {
  const queryKeys = useQueryKeys()
  const { data } = useQuery({
    queryKey: queryKeys.admin.enterpriseThread(),
    queryFn: fetchMyEnterpriseThread,
    select: (thread) => thread?.unread ?? 0,
    // Replies arrive only in-app: look again now and then.
    refetchInterval: 60_000,
  })
  return data ?? 0
}

/** The count beside "Settings" in the Clinic Admin's menu; nothing when zero. */
export function EnterpriseUnreadBadge() {
  const unread = useMyEnterpriseUnread()
  if (unread <= 0) return null
  return (
    <span className="ml-auto inline-flex items-center" data-testid="enterprise-unread-badge">
      <span
        aria-hidden="true"
        // 12px, the smallest text anywhere in the application.
        className="flex h-5 min-w-5 items-center justify-center rounded-full bg-fill-danger-600 px-1 text-xs font-semibold leading-5 text-white"
      >
        {unread > 9 ? '9+' : unread}
      </span>
      {/* Announced with the link's name, not only shown. */}
      <span className="sr-only">
        {unread === 1 ? ', 1 unread Enterprise reply' : `, ${unread} unread Enterprise replies`}
      </span>
    </span>
  )
}
