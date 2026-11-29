import { supabase } from '@/lib/supabase/client'

/**
 * The Enterprise conversation between a clinic's Clinic Admins and
 * RecoverEase's Super Admin (migration 72). One per clinic, kept for good.
 * In-app only: nothing is emailed or pushed.
 *
 * Every call is a database function that takes the clinic and the sender
 * from the signed-in session; nothing here sends a clinic id or a role.
 */

export type EnterpriseStatus = 'new' | 'in_progress' | 'contacted' | 'closed'

export const ENTERPRISE_STATUS_LABEL: Record<EnterpriseStatus, string> = {
  new: 'New',
  in_progress: 'In Progress',
  contacted: 'Contacted',
  closed: 'Closed',
}

export type EnterpriseMessage = {
  messageId: string
  senderRole: 'clinic_admin' | 'super_admin'
  senderName: string
  body: string
  createdAt: string
}

export type EnterpriseThread = {
  inquiryId: string
  clinicId: string
  clinicName: string
  status: EnterpriseStatus
  createdAt: string
  lastMessageAt: string
  /** Messages from the other side since the reader last read the thread. */
  unread: number
  messages: EnterpriseMessage[]
}

export const MESSAGE_MAX_LENGTH = 2000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
const text = (value: unknown): string => (typeof value === 'string' ? value : '')

function statusOf(value: unknown): EnterpriseStatus {
  return value === 'in_progress' || value === 'contacted' || value === 'closed' ? value : 'new'
}

/** The jsonb thread, checked; null when there is none (or it is malformed). */
export function parseEnterpriseThread(data: unknown): EnterpriseThread | null {
  if (!isRecord(data) || typeof data.inquiry_id !== 'string') return null
  const messages = Array.isArray(data.messages) ? data.messages : []
  return {
    inquiryId: data.inquiry_id,
    clinicId: text(data.clinic_id),
    clinicName: text(data.clinic_name),
    status: statusOf(data.status),
    createdAt: text(data.created_at),
    lastMessageAt: text(data.last_message_at),
    unread: typeof data.unread === 'number' ? data.unread : 0,
    messages: messages.filter(isRecord).map((m) => ({
      messageId: text(m.message_id),
      senderRole: m.sender_role === 'super_admin' ? 'super_admin' : 'clinic_admin',
      senderName: text(m.sender_name),
      body: text(m.body),
      createdAt: text(m.created_at),
    })),
  }
}

// --- The Clinic Admin's side --------------------------------------------------

/** This clinic's conversation, or null if it has never written. */
export async function fetchMyEnterpriseThread(): Promise<EnterpriseThread | null> {
  // A stable, read-only function: called with GET, so it is never mistaken
  // for a write (the Settings menu badge reads it on every Clinic Admin page).
  const { data, error } = await supabase.rpc('clinic_admin_enterprise_thread', undefined, { get: true })
  if (error?.code === 'PGRST202' || error?.code === '42883') return null
  if (error) throw error
  return parseEnterpriseThread(data)
}

export async function sendEnterpriseMessage(body: string): Promise<EnterpriseThread> {
  const { data, error } = await supabase.rpc('clinic_admin_send_enterprise_message', { p_body: body })
  if (error) throw new Error(error.message || 'Your message could not be sent.')
  const thread = parseEnterpriseThread(data)
  if (!thread) throw new Error('Your message could not be sent.')
  return thread
}

export async function markMyEnterpriseThreadRead(): Promise<void> {
  const { error } = await supabase.rpc('clinic_admin_mark_enterprise_read')
  if (error) throw error
}
