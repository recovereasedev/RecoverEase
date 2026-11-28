import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Inbox } from 'lucide-react'
import { useEffect } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { EmptyState, StateView } from '@/components/feedback/state-view'
import { PageHeader } from '@/components/layout/page-header'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Field, Select } from '@/components/ui/field'
import { Notice } from '@/components/ui/notice'
import { useQueryKeys } from '@/features/auth/use-query-keys'
import { EnterpriseConversation } from '@/features/billing/components/enterprise-conversation'
import { ENTERPRISE_STATUS_LABEL, type EnterpriseStatus } from '@/features/billing/enterprise-api'
import {
  fetchEnterpriseInbox,
  fetchEnterpriseThread,
  markEnterpriseThreadRead,
  replyToEnterprise,
  setEnterpriseStatus,
} from '@/features/platform/subscriptions-api'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'

/** How often the inbox is read again: messages arrive in-app only. */
export const ENTERPRISE_REFRESH_MS = 30_000

const STATUS_TONE: Record<EnterpriseStatus, 'info' | 'warning' | 'success' | 'neutral'> = {
  new: 'warning',
  in_progress: 'info',
  contacted: 'success',
  closed: 'neutral',
}

/**
 * Enterprise requests (migration 72): every clinic's conversation with
 * RecoverEase, newest first, with what is unread; and the open one, where
 * the Super Admin replies and sets its status. Nothing is emailed or pushed.
 */
export function PlatformEnterprisePage() {
  useDocumentTitle('Enterprise Requests')
  const queryKeys = useQueryKeys()
  const [searchParams, setSearchParams] = useSearchParams()
  const selected = searchParams.get('inquiry')

  const inbox = useQuery({
    queryKey: queryKeys.platform.enterpriseInbox(),
    queryFn: fetchEnterpriseInbox,
    refetchInterval: ENTERPRISE_REFRESH_MS,
  })

  return (
    <>
      <PageHeader
        title="Enterprise requests"
        description="Clinics asking about Enterprise. Reply here; Clinic Admins see replies in their Settings. Nothing is emailed."
      />
      <StateView
        isPending={inbox.isPending}
        error={inbox.error}
        data={inbox.data}
        onRetry={() => void inbox.refetch()}
        loadingLabel="Loading requests…"
      >
        {(data) =>
          data.inquiries.length === 0 ? (
            <Card>
              <EmptyState
                icon={Inbox}
                title="No Enterprise requests yet"
                description="When a Clinic Admin uses Contact us on the Enterprise plan, the request appears here."
              />
            </Card>
          ) : (
            <div className="grid gap-section lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <Card className="overflow-hidden">
                <ul className="divide-y divide-[var(--color-border)]" aria-label="Requests">
                  {data.inquiries.map((item) => (
                    <li key={item.inquiryId}>
                      <button
                        type="button"
                        aria-current={selected === item.inquiryId ? 'true' : undefined}
                        onClick={() => setSearchParams({ inquiry: item.inquiryId })}
                        className={cn(
                          'w-full px-4 py-3 text-left transition-colors hover:bg-neutral-50',
                          selected === item.inquiryId && 'bg-neutral-100',
                        )}
                      >
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-heading">{item.clinicName}</span>
                          <Badge tone={STATUS_TONE[item.status]}>{ENTERPRISE_STATUS_LABEL[item.status]}</Badge>
                          {item.unread > 0 ? (
                            <span className="rounded-full bg-fill-danger-600 px-1.5 text-xs font-semibold text-white">
                              {item.unread}
                              <span className="sr-only"> unread</span>
                            </span>
                          ) : null}
                        </span>
                        <span className="mt-1 block truncate text-sm text-body">{item.lastMessagePreview}</span>
                        <span className="mt-0.5 block text-xs text-muted">{formatDateTime(item.lastMessageAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
              {selected ? (
                <ThreadPanel inquiryId={selected} />
              ) : (
                <Card className="p-5">
                  <p className="text-sm text-muted">Choose a request to read and reply.</p>
                </Card>
              )}
            </div>
          )
        }
      </StateView>
    </>
  )
}

/** One request: its messages, the reply box and its status. */
function ThreadPanel({ inquiryId }: { inquiryId: string }) {
  const queryKeys = useQueryKeys()
  const queryClient = useQueryClient()
  const thread = useQuery({
    queryKey: queryKeys.platform.enterpriseThread(inquiryId),
    queryFn: () => fetchEnterpriseThread(inquiryId),
    refetchInterval: ENTERPRISE_REFRESH_MS,
  })
  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.platform.enterpriseInbox() })
    void queryClient.invalidateQueries({ queryKey: queryKeys.platform.enterpriseUnread() })
  }
  const markRead = useMutation({
    mutationFn: () => markEnterpriseThreadRead(inquiryId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.platform.enterpriseThread(inquiryId) })
      refreshAll()
    },
  })
  const reply = useMutation({
    mutationFn: (body: string) => replyToEnterprise(inquiryId, body),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.platform.enterpriseThread(inquiryId), updated)
      refreshAll()
    },
  })
  const status = useMutation({
    mutationFn: (next: EnterpriseStatus) => setEnterpriseStatus(inquiryId, next),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.platform.enterpriseThread(inquiryId), updated)
      refreshAll()
    },
  })

  const unread = thread.data?.unread ?? 0
  // Opening a request reads it.
  useEffect(() => {
    if (unread > 0 && !markRead.isPending) markRead.mutate()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inquiryId, unread])

  return (
    <Card className="p-4 sm:p-5">
      <StateView
        isPending={thread.isPending}
        error={thread.error}
        data={thread.data}
        onRetry={() => void thread.refetch()}
        loadingLabel="Loading the conversation…"
      >
        {(data) => (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-heading">{data.clinicName}</h2>
                <Link to={`/platform/clinics/${data.clinicId}`} className="text-sm underline">
                  Open the clinic's details
                </Link>
              </div>
              <Field label="Status" className="w-48">
                <Select
                  value={data.status}
                  disabled={status.isPending}
                  onChange={(event) => status.mutate(event.target.value as EnterpriseStatus)}
                >
                  {(Object.keys(ENTERPRISE_STATUS_LABEL) as EnterpriseStatus[]).map((value) => (
                    <option key={value} value={value}>
                      {ENTERPRISE_STATUS_LABEL[value]}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            {status.isError ? (
              <Notice tone="danger" live="assertive">
                {status.error.message}
              </Notice>
            ) : null}
            <EnterpriseConversation
              messages={data.messages}
              viewer="super_admin"
              isSending={reply.isPending}
              sendError={reply.error?.message ?? null}
              composerLabel="Reply"
              onSend={(body, done) => reply.mutate(body, { onSuccess: done })}
            />
          </div>
        )}
      </StateView>
    </Card>
  )
}
