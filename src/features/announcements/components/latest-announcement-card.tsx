import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Megaphone } from 'lucide-react'
import { Link } from 'react-router-dom'

import { Card } from '@/components/ui/card'
import { fetchLatestAnnouncement } from '@/features/announcements/api'
import { ANNOUNCEMENT_POLL_MS } from '@/features/announcements/realtime'
import { useDisplayText } from '@/features/auth/display-text'
import { useQueryKeys } from '@/features/auth/use-query-keys'
import { formatDateRelative } from '@/lib/format'

/** The preview's length: a glance, not the notice. */
const PREVIEW_LENGTH = 140

export function announcementPreview(content: string): string {
  const text = content.replace(/\s+/g, ' ').trim()
  return text.length > PREVIEW_LENGTH ? `${text.slice(0, PREVIEW_LENGTH - 1).trimEnd()}…` : text
}

/**
 * Patient Home's newest published announcement (migration 76). The whole
 * card opens it. Kept current by `useAnnouncementRealtime` on the page, with
 * a bounded poll behind it. Nothing at all is drawn while there is none, or
 * while it cannot be read: an empty card would be a placeholder.
 */
export function LatestAnnouncementCard() {
  const queryKeys = useQueryKeys()
  const display = useDisplayText()
  const latest = useQuery({
    queryKey: queryKeys.announcements.latest(),
    queryFn: fetchLatestAnnouncement,
    refetchInterval: ANNOUNCEMENT_POLL_MS,
  })
  const announcement = latest.data
  if (!announcement?.announcement_published_at) return null

  return (
    <Card className="transition-colors hover:bg-surface-sunken/60">
      <Link
        to={`/patient/announcements/${announcement.announcement_id}`}
        className="flex items-start gap-3 rounded-[inherit] p-4 focus-visible:outline-2 sm:p-5"
      >
        <Megaphone className="mt-0.5 size-5 shrink-0 text-neutral-500" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm text-muted">
            Latest announcement ·{' '}
            <time dateTime={announcement.announcement_published_at}>
              {formatDateRelative(announcement.announcement_published_at)}
            </time>
          </span>
          <span className="mt-1 block font-semibold text-heading">{announcement.announcement_title}</span>
          <span className="mt-1 block text-sm text-body">{announcementPreview(display(announcement.announcement_content))}</span>
        </span>
        <ChevronRight className="mt-0.5 size-5 shrink-0 text-neutral-400" aria-hidden="true" />
      </Link>
    </Card>
  )
}
