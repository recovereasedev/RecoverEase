import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { useQueryKeys } from '@/features/auth/use-query-keys'
import { supabase } from '@/lib/supabase/client'

/** How often announcements are read again should a realtime event be missed. */
export const ANNOUNCEMENT_POLL_MS = 60_000

/**
 * Follows announcements as they are published (migration 76 adds the table
 * to Supabase Realtime). Each event re-reads this account's announcement
 * queries - the latest card, the list, a detail - so what is shown is always
 * what the database returns under RLS, never the event's own payload. The
 * channel is removed when the screen goes. Delete events are not listened
 * to: Realtime does not filter them by RLS.
 */
export function useAnnouncementRealtime(): void {
  const queryKeys = useQueryKeys()
  const queryClient = useQueryClient()
  const accountKey = queryKeys.announcements.all[0]

  useEffect(() => {
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: [accountKey, 'announcements'] })
    }
    const channel = supabase
      .channel(`announcements:${accountKey}`)
      .on('postgres_changes', { schema: 'public', table: 'announcement', event: 'INSERT' }, refresh)
      .on('postgres_changes', { schema: 'public', table: 'announcement', event: 'UPDATE' }, refresh)
      .subscribe()

    return () => {
      void supabase.removeChannel(channel)
    }
  }, [accountKey, queryClient])
}
