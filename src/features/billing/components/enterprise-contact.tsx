import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MessageSquare } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { useQueryKeys } from '@/features/auth/use-query-keys'
import { EnterpriseConversation } from '@/features/billing/components/enterprise-conversation'
import {
  ENTERPRISE_STATUS_LABEL,
  fetchMyEnterpriseThread,
  markMyEnterpriseThreadRead,
  sendEnterpriseMessage,
} from '@/features/billing/enterprise-api'

/**
 * The Enterprise plan card's "Contact us": a pop-up where the Clinic Admin
 * writes to RecoverEase and reads the replies (migration 72). One
 * conversation per clinic, kept; nothing is emailed or pushed, so replies
 * appear here (with an unread count on the button).
 */
export function EnterpriseContact({ isCurrent }: { isCurrent: boolean }) {
  const queryKeys = useQueryKeys()
  const queryClient = useQueryClient()
  const [isOpen, setOpen] = useState(false)

  const thread = useQuery({
    queryKey: queryKeys.admin.enterpriseThread(),
    queryFn: fetchMyEnterpriseThread,
    // Replies arrive only in-app: look again while the pop-up is open.
    refetchInterval: isOpen ? 15_000 : false,
  })

  const send = useMutation({
    mutationFn: (body: string) => sendEnterpriseMessage(body),
    onSuccess: (updated) => queryClient.setQueryData(queryKeys.admin.enterpriseThread(), updated),
  })

  const markRead = useMutation({
    mutationFn: markMyEnterpriseThreadRead,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.admin.enterpriseThread() }),
  })

  const unread = thread.data?.unread ?? 0
  // Opening the pop-up reads RecoverEase's replies.
  useEffect(() => {
    if (isOpen && unread > 0 && !markRead.isPending) markRead.mutate()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, unread])

  const hasThread = Boolean(thread.data)

  return (
    <div className="space-y-2">
      {!isCurrent ? <p className="text-sm text-muted">Priced per agreement.</p> : null}
      <Button size="sm" variant={isCurrent ? 'outline' : 'primary'} onClick={() => setOpen(true)}>
        <MessageSquare aria-hidden="true" />
        {hasThread ? 'Open conversation' : 'Contact us'}
        {unread > 0 ? (
          <span className="ms-1 rounded-full bg-fill-danger-600 px-1.5 text-xs font-semibold text-white">
            {unread}
            <span className="sr-only"> unread {unread === 1 ? 'reply' : 'replies'}</span>
          </span>
        ) : null}
      </Button>

      <Dialog
        isOpen={isOpen}
        onClose={() => setOpen(false)}
        title="Enterprise: talk to RecoverEase"
        description="Tell us about your clinic: branches, doctors and patients you expect, and what you need. RecoverEase replies here; nothing is emailed."
      >
        <div className="space-y-4">
          {thread.data ? (
            <p className="text-sm text-muted">
              Status:{' '}
              <Badge tone={thread.data.status === 'closed' ? 'neutral' : 'info'}>
                {ENTERPRISE_STATUS_LABEL[thread.data.status]}
              </Badge>
            </p>
          ) : null}
          <EnterpriseConversation
            messages={thread.data?.messages ?? []}
            viewer="clinic_admin"
            isSending={send.isPending}
            sendError={send.error?.message ?? null}
            composerLabel={hasThread ? 'Your message' : 'Your Enterprise request'}
            placeholder="For example: 3 branches, about 20 doctors and 400 patients."
            onSend={(body, done) => send.mutate(body, { onSuccess: done })}
          />
        </div>
      </Dialog>
    </div>
  )
}
