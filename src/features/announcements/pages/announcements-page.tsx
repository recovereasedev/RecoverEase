import { useQuery } from '@tanstack/react-query'
import { Megaphone } from 'lucide-react'
import { Link } from 'react-router-dom'

import { ClinicText } from '@/features/auth/display-text'
import { EmptyState, StateView } from '@/components/feedback/state-view'
import { PageHeader } from '@/components/layout/page-header'
import { Card } from '@/components/ui/card'
import {
  fetchAnnouncements,
  isDoctorAnnouncement,
  isPlatformAnnouncement,
  type ListedAnnouncement,
} from '@/features/announcements/api'
import { useAnnouncementRealtime } from '@/features/announcements/realtime'
import { useQueryKeys } from '@/features/auth/use-query-keys'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { formatDateRelative } from '@/lib/format'

/** Who a notice is from, as the patient knows them. */
export function announcementSource(announcement: ListedAnnouncement): string {
  if (isPlatformAnnouncement(announcement)) return 'From RecoverEase'
  if (isDoctorAnnouncement(announcement)) return 'From your doctor'
  return 'From your clinic'
}

/**
 * Module 7.4 "View System Announcements".
 *
 * Only published announcements reach a non-administrator: the RLS policy
 * filters drafts out, so an unfinished notice cannot be read early by
 * guessing a URL.
 *
 * Three sources reach this page: the clinic's Clinic Admin, for everyone in
 * the clinic; the patient's own doctor, for their patients (migration 36);
 * and RecoverEase itself. Each notice says which it is.
 */
export function AnnouncementsPage() {
  const queryKeys = useQueryKeys()
  useDocumentTitle('Announcements')
  useAnnouncementRealtime()
  const announcementsQuery = useQuery({
    queryKey: queryKeys.announcements.list(),
    queryFn: fetchAnnouncements,
  })

  return (
    <>
      <PageHeader
        title="Announcements"
      />

      <StateView
        isPending={announcementsQuery.isPending}
        error={announcementsQuery.error}
        data={announcementsQuery.data}
        onRetry={() => void announcementsQuery.refetch()}
        empty={
          <Card className="max-w-2xl">
            <EmptyState
              icon={Megaphone}
              title="No announcements"
            />
          </Card>
        }
      >
        {(announcements) => (
          /* One list, divided by hairlines, rather than a card per notice: a
             page of notices is one thing to read, and a stack of separate
             boxes made each one look like a separate task. Set in a reading
             column rather than across the page, because a notice is prose. */
          <Card className="max-w-2xl overflow-hidden">
            <ul className="divide-y divide-[var(--color-border)]">
              {announcements.map((announcement) => {
                const published = announcement.announcement_published_at
                return (
                  <li key={announcement.announcement_id}>
                    {/* Each notice is a small article: a heading, when it was
                        posted, then what it says - read in that order, and
                        announced that way too. */}
                    <article className="px-4 py-5 sm:px-5 sm:py-6">
                      <h2 className="text-balance text-headline-md text-heading">
                        <Link
                          to={announcement.announcement_id}
                          className="hover:underline focus-visible:underline"
                        >
                          {announcement.announcement_title}
                        </Link>
                      </h2>
                      <p className="mt-1 text-sm text-muted">
                        {/* Who it is from, then when: a notice from
                            RecoverEase is about the service itself, not this
                            clinic's care. */}
                        {announcementSource(announcement)}
                        {' · '}
                        {published ? (
                          // "Today", "Yesterday", then the dated day: how
                          // recent it is, which is what makes a notice worth
                          // reading first.
                          <time dateTime={published}>
                            {formatDateRelative(published)}
                          </time>
                        ) : (
                          'Not yet published'
                        )}
                      </p>
                      {/* A measure, not a column width: a notice set across a
                          1000px card is a line nobody reads twice. */}
                      <p className="mt-3 max-w-prose whitespace-pre-wrap text-pretty leading-relaxed text-body">
                        <ClinicText>{announcement.announcement_content}</ClinicText>
                      </p>
                    </article>
                  </li>
                )
              })}
            </ul>
          </Card>
        )}
      </StateView>
    </>
  )
}
