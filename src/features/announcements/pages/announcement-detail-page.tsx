import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Megaphone } from 'lucide-react'
import { Link, useParams } from 'react-router-dom'

import { EmptyState, StateView } from '@/components/feedback/state-view'
import { buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { fetchAnnouncement } from '@/features/announcements/api'
import { announcementSource } from '@/features/announcements/pages/announcements-page'
import { useAnnouncementRealtime } from '@/features/announcements/realtime'
import { ClinicText } from '@/features/auth/display-text'
import { useQueryKeys } from '@/features/auth/use-query-keys'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { formatDateRelative } from '@/lib/format'

/**
 * One announcement, opened from Patient Home's card or its notification
 * (migration 76). The RLS policy decides whether this reader may see it; an
 * announcement they may not, or one since withdrawn, reads as not available.
 */
export function AnnouncementDetailPage() {
  const { announcementId = '' } = useParams()
  const queryKeys = useQueryKeys()
  useAnnouncementRealtime()
  const query = useQuery({
    queryKey: queryKeys.announcements.detail(announcementId),
    queryFn: () => fetchAnnouncement(announcementId),
    enabled: Boolean(announcementId),
  })
  useDocumentTitle('Announcement')

  const back = (
    <Link to="/patient/announcements" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
      <ArrowLeft aria-hidden="true" />
      All announcements
    </Link>
  )

  return (
    <div className="max-w-2xl space-y-4">
      {back}
      {query.data === null ? (
        <Card>
          <EmptyState icon={Megaphone} title="This announcement is not available" />
        </Card>
      ) : null}
      <StateView
        isPending={query.isPending}
        error={query.error}
        data={query.data ?? undefined}
        onRetry={() => void query.refetch()}
      >
        {(announcement) => (
          <Card>
            <article className="px-4 py-5 sm:px-5 sm:py-6">
              <h1 className="text-balance text-headline-md text-heading">{announcement.announcement_title}</h1>
              <p className="mt-1 text-sm text-muted">
                {announcementSource(announcement)}
                {announcement.announcement_published_at ? (
                  <>
                    {' · '}
                    <time dateTime={announcement.announcement_published_at}>
                      {formatDateRelative(announcement.announcement_published_at)}
                    </time>
                  </>
                ) : null}
              </p>
              <p className="mt-3 max-w-prose whitespace-pre-wrap text-pretty leading-relaxed text-body">
                <ClinicText>{announcement.announcement_content}</ClinicText>
              </p>
            </article>
          </Card>
        )}
      </StateView>
    </div>
  )
}
