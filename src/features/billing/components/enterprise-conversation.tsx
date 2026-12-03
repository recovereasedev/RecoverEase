import { Send } from 'lucide-react'
import { useState, type FormEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Field, Textarea } from '@/components/ui/field'
import { Notice } from '@/components/ui/notice'
import {
  MESSAGE_MAX_LENGTH,
  type EnterpriseMessage,
} from '@/features/billing/enterprise-api'
import { formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'

/**
 * One Enterprise conversation: the messages, oldest first, and a box to
 * write the next one. Used by the Clinic Admin (Settings → Subscription) and
 * the Super Admin (Enterprise requests). In-app only - nothing is emailed.
 */
export function EnterpriseConversation({
  messages,
  viewer,
  onSend,
  isSending,
  sendError,
  composerLabel,
  placeholder,
}: {
  messages: EnterpriseMessage[]
  /** Whose messages sit on the right. */
  viewer: 'clinic_admin' | 'super_admin'
  onSend: (body: string, done: () => void) => void
  isSending: boolean
  sendError: string | null
  composerLabel: string
  placeholder?: string
}) {
  const [draft, setDraft] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (isSending) return
    const body = draft.trim()
    if (!body) {
      setProblem('Write a message first.')
      return
    }
    if (body.length > MESSAGE_MAX_LENGTH) {
      setProblem(`A message can be at most ${MESSAGE_MAX_LENGTH.toLocaleString()} characters.`)
      return
    }
    setProblem(null)
    onSend(body, () => setDraft(''))
  }

  return (
    <div className="space-y-4">
      {messages.length > 0 ? (
        <ol className="max-h-96 space-y-3 overflow-y-auto pr-1" aria-label="Messages">
          {messages.map((message) => {
            const mine = message.senderRole === viewer
            return (
              <li key={message.messageId} className={cn('flex', mine ? 'justify-end' : 'justify-start')}>
                <div
                  className={cn(
                    'max-w-[85%] rounded-[var(--radius-md)] border px-3 py-2',
                    mine
                      ? 'border-[var(--color-border)] bg-neutral-100'
                      : 'border-[var(--color-border-strong)] bg-surface',
                  )}
                >
                  <p className="text-xs font-semibold text-heading">
                    {message.senderName}
                    <span className="font-normal text-muted"> · {formatDateTime(message.createdAt)}</span>
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-body">{message.body}</p>
                </div>
              </li>
            )
          })}
        </ol>
      ) : null}

      <form onSubmit={submit} className="space-y-3" noValidate>
        <Field label={composerLabel} error={problem ?? undefined}>
          <Textarea
            value={draft}
            rows={3}
            maxLength={MESSAGE_MAX_LENGTH}
            placeholder={placeholder}
            onChange={(event) => setDraft(event.target.value)}
          />
        </Field>
        {sendError ? (
          <Notice tone="danger" live="assertive">
            {sendError}
          </Notice>
        ) : null}
        <div className="flex justify-end">
          <Button type="submit" isLoading={isSending} className="max-sm:w-full">
            <Send aria-hidden="true" />
            Send
          </Button>
        </div>
      </form>
    </div>
  )
}
