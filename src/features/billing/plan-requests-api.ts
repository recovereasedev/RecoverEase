import { supabase } from '@/lib/supabase/client'

/**
 * A Clinic Admin's requests for Basic or Premium (migration 73).
 *
 * Every call is a database function that takes the clinic and the sender
 * from the signed-in session. The browser sends only the plan's code and an
 * optional message: the database decides whether the request is allowed,
 * and the Super Admin decides whether it is approved.
 */

export type PlanRequestStatus = 'pending' | 'approved' | 'declined' | 'withdrawn'

export type PlanRequest = {
  requestId: string
  clinicId: string
  clinicName: string
  requestedPlanCode: 'basic' | 'premium'
  currentPlanCode: string
  message: string | null
  status: PlanRequestStatus
  requestedAt: string
  decidedAt: string | null
  response: string | null
  withdrawnAt: string | null
}

export const PLAN_REQUEST_STATUS_LABEL: Record<PlanRequestStatus, string> = {
  pending: 'Pending review',
  approved: 'Approved',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
}

export const PLAN_REQUEST_MESSAGE_MAX = 1000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** The jsonb request, checked; null when it is malformed. */
export function parsePlanRequest(data: unknown): PlanRequest | null {
  if (!isRecord(data) || typeof data.request_id !== 'string') return null
  if (data.requested_plan_code !== 'basic' && data.requested_plan_code !== 'premium') return null
  const status = data.status
  if (status !== 'pending' && status !== 'approved' && status !== 'declined' && status !== 'withdrawn') return null
  return {
    requestId: data.request_id,
    clinicId: text(data.clinic_id),
    clinicName: text(data.clinic_name),
    requestedPlanCode: data.requested_plan_code,
    currentPlanCode: text(data.current_plan_code),
    message: textOrNull(data.message),
    status,
    requestedAt: text(data.requested_at),
    decidedAt: textOrNull(data.decided_at),
    response: textOrNull(data.response),
    withdrawnAt: textOrNull(data.withdrawn_at),
  }
}

function isMissingFunction(error: { code?: string } | null): boolean {
  return error?.code === 'PGRST202' || error?.code === '42883'
}

/** The clinic's latest requests, newest first. Empty before migration 73. */
export async function fetchMyPlanRequests(): Promise<PlanRequest[]> {
  const { data, error } = await supabase.rpc('clinic_admin_plan_requests')
  if (isMissingFunction(error)) return []
  if (error) throw error
  return (Array.isArray(data) ? data : []).map(parsePlanRequest).filter((r): r is PlanRequest => r !== null)
}

export async function requestPlan(plan: 'basic' | 'premium', message: string): Promise<PlanRequest> {
  const { data, error } = await supabase.rpc('clinic_admin_request_plan', {
    p_plan_code: plan,
    p_message: message.trim() === '' ? null : message,
  })
  if (isMissingFunction(error)) throw new Error('Plan requests are not set up yet. Nothing was sent.')
  if (error) throw new Error(error.message || 'The request could not be sent.')
  const parsed = parsePlanRequest(data)
  if (!parsed) throw new Error('The request could not be sent.')
  return parsed
}

export async function withdrawPlanRequest(requestId: string): Promise<PlanRequest> {
  const { data, error } = await supabase.rpc('clinic_admin_withdraw_plan_request', { p_request_id: requestId })
  if (error) throw new Error(error.message || 'The request could not be withdrawn.')
  const parsed = parsePlanRequest(data)
  if (!parsed) throw new Error('The request could not be withdrawn.')
  return parsed
}
