import {
  parseEnterpriseThread,
  type EnterpriseStatus,
  type EnterpriseThread,
} from '@/features/billing/enterprise-api'
import { parsePlanUsage, type PlanUsage } from '@/features/billing/plan-limits'
import { supabase } from '@/lib/supabase/client'

/**
 * The Super Admin's clinics, plans and Enterprise requests (migrations 71
 * and 72). Each is a Super Admin function that checks its caller - a session
 * verified with their authenticator app - before anything else.
 *
 * What comes back about a clinic is its plan, its dates, its payments, its
 * Clinic Admins' names and emails, and COUNTS of its active accounts. Never a
 * doctor's or patient's name, and nothing clinical: the functions return no
 * such field.
 */

export type PlanCode = 'free' | 'basic' | 'premium' | 'enterprise'

/** Where the current plan came from. Only `paid` is backed by live money. */
export type SubscriptionSource =
  | 'free'
  | 'paid'
  | 'paid_test_mode'
  | 'demo_simulated'
  | 'complimentary'
  | 'enterprise_agreement'
  | 'unknown'

export const SOURCE_LABEL: Record<SubscriptionSource, string> = {
  free: 'Free plan',
  paid: 'Paid (verified live payment)',
  paid_test_mode: 'Paid in PayMongo test mode (not revenue)',
  demo_simulated: 'Demo payment (simulated, not revenue)',
  complimentary: 'Complimentary, assigned by Super Admin',
  enterprise_agreement: 'Enterprise agreement',
  unknown: 'Unknown source',
}

export type ClinicSubscription = {
  subscriptionId: string
  planCode: PlanCode
  planName: string
  status: string
  source: SubscriptionSource
  complimentary: boolean
  priceCentavos: number | null
  billingInterval: string
  periodStart: string
  periodEnd: string | null
  renewalDate: string | null
  remainingDays: number | null
  createdAt: string
}

export type DirectoryClinic = {
  clinicId: string
  clinicName: string
  clinicStatus: 'active' | 'inactive'
  clinicTimezone: string
  clinicCreatedAt: string
  subscription: ClinicSubscription | null
  planUsage: PlanUsage | null
}

export type ClinicDirectory = {
  summary: {
    totalClinics: number
    activeClinics: number
    activePaidSubscribers: number
    complimentary: number
    overLimit: number
    byPlan: { code: PlanCode; name: string; priceCentavos: number | null; billingInterval: string; subscribers: number }[]
    revenue: { lifetimeCentavos: number; thisMonthCentavos: number }
  }
  clinics: DirectoryClinic[]
}

export type ClinicPaymentRow = {
  paymentId: string
  planName: string
  amountCentavos: number
  status: string
  provider: 'paymongo' | 'demo_simulator'
  livemode: boolean
  createdAt: string
  paidAt: string | null
}

export type ClinicDetail = {
  clinic: Omit<DirectoryClinic, 'subscription' | 'planUsage'>
  clinicAdmins: { adminId: string; firstName: string; lastName: string; email: string; createdAt: string }[]
  subscription: ClinicSubscription | null
  planUsage: PlanUsage | null
  history: ClinicSubscription[]
  payments: ClinicPaymentRow[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null)
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const numOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : [])

const PLAN_CODES: PlanCode[] = ['free', 'basic', 'premium', 'enterprise']
const planCode = (value: unknown): PlanCode => (PLAN_CODES.includes(value as PlanCode) ? (value as PlanCode) : 'free')
const SOURCES = Object.keys(SOURCE_LABEL) as SubscriptionSource[]
const source = (value: unknown): SubscriptionSource =>
  SOURCES.includes(value as SubscriptionSource) ? (value as SubscriptionSource) : 'unknown'

export function parseSubscription(data: unknown): ClinicSubscription | null {
  if (!isRecord(data) || typeof data.subscription_id !== 'string') return null
  return {
    subscriptionId: data.subscription_id,
    planCode: planCode(data.plan_code),
    planName: text(data.plan_name),
    status: text(data.status),
    source: source(data.source),
    complimentary: data.complimentary === true,
    priceCentavos: numOrNull(data.price_centavos),
    billingInterval: text(data.billing_interval),
    periodStart: text(data.period_start),
    periodEnd: textOrNull(data.period_end),
    renewalDate: textOrNull(data.renewal_date),
    remainingDays: numOrNull(data.remaining_days),
    createdAt: text(data.created_at),
  }
}

function parseClinicBase(data: Record<string, unknown>) {
  return {
    clinicId: text(data.clinic_id),
    clinicName: text(data.clinic_name),
    clinicStatus: data.clinic_status === 'inactive' ? ('inactive' as const) : ('active' as const),
    clinicTimezone: text(data.clinic_timezone),
    clinicCreatedAt: text(data.clinic_created_at),
  }
}

export function parseClinicDirectory(data: unknown): ClinicDirectory {
  if (!isRecord(data) || !isRecord(data.summary)) throw new Error('The clinic list could not be read.')
  const s = data.summary
  const revenue = isRecord(s.revenue) ? s.revenue : {}
  return {
    summary: {
      totalClinics: num(s.total_clinics),
      activeClinics: num(s.active_clinics),
      activePaidSubscribers: num(s.active_paid_subscribers),
      complimentary: num(s.complimentary),
      overLimit: num(s.over_limit),
      byPlan: list(s.by_plan).map((p) => ({
        code: planCode(p.code),
        name: text(p.name),
        priceCentavos: numOrNull(p.price_centavos),
        billingInterval: text(p.billing_interval),
        subscribers: num(p.subscribers),
      })),
      revenue: { lifetimeCentavos: num(revenue.lifetime_centavos), thisMonthCentavos: num(revenue.this_month_centavos) },
    },
    clinics: list(data.clinics).map((c) => ({
      ...parseClinicBase(c),
      subscription: parseSubscription(c.subscription),
      planUsage: parsePlanUsage(c.plan_usage),
    })),
  }
}

export function parseClinicDetail(data: unknown): ClinicDetail {
  if (!isRecord(data) || !isRecord(data.clinic)) throw new Error('The clinic could not be read.')
  return {
    clinic: parseClinicBase(data.clinic),
    clinicAdmins: list(data.clinic_admins).map((a) => ({
      adminId: text(a.admin_id),
      firstName: text(a.first_name),
      lastName: text(a.last_name),
      email: text(a.email),
      createdAt: text(a.created_at),
    })),
    subscription: parseSubscription(data.subscription),
    planUsage: parsePlanUsage(data.plan_usage),
    history: list(data.history)
      .map(parseSubscription)
      .filter((h): h is ClinicSubscription => h !== null),
    payments: list(data.payments).map((p) => ({
      paymentId: text(p.payment_id),
      planName: text(p.plan_name),
      amountCentavos: num(p.amount_centavos),
      status: text(p.status),
      provider: p.provider === 'demo_simulator' ? 'demo_simulator' : 'paymongo',
      livemode: p.livemode === true,
      createdAt: text(p.created_at),
      paidAt: textOrNull(p.paid_at),
    })),
  }
}

export async function fetchClinicDirectory(): Promise<ClinicDirectory> {
  const { data, error } = await supabase.rpc('super_admin_clinic_directory')
  if (error) throw error
  return parseClinicDirectory(data)
}

export async function fetchClinicDetail(clinicId: string): Promise<ClinicDetail> {
  const { data, error } = await supabase.rpc('super_admin_clinic_detail', { p_clinic_id: clinicId })
  if (error) throw error
  return parseClinicDetail(data)
}

export type PlanAssignment = {
  planCode: PlanCode
  /** Enterprise only. */
  agreedPriceCentavos?: number | null
  maxClinicAdmins?: number | null
  maxActiveDoctors?: number | null
  maxActivePatients?: number | null
}

/** The database's hint when a running paid subscription needs confirming first. */
export const REPLACE_PAID_REQUIRED = 'replace_paid_required'

export class PlanChangeError extends Error {
  readonly needsReplaceConfirmation: boolean
  constructor(message: string, needsReplaceConfirmation: boolean) {
    super(message)
    this.needsReplaceConfirmation = needsReplaceConfirmation
  }
}

function enterpriseArgs(input: PlanAssignment) {
  const enterprise = input.planCode === 'enterprise'
  return {
    p_agreed_price_centavos: enterprise ? (input.agreedPriceCentavos ?? null) : null,
    p_max_clinic_admins: enterprise ? (input.maxClinicAdmins ?? null) : null,
    p_max_active_doctors: enterprise ? (input.maxActiveDoctors ?? null) : null,
    p_max_active_patients: enterprise ? (input.maxActivePatients ?? null) : null,
  }
}

/** Free, a complimentary month of Basic/Premium, or Enterprise with its terms. Never revenue. */
export async function assignClinicPlan(clinicId: string, input: PlanAssignment, replacePaid = false): Promise<string> {
  const { data, error } = await supabase.rpc('super_admin_assign_clinic_plan', {
    p_clinic_id: clinicId,
    p_plan_code: input.planCode,
    ...enterpriseArgs(input),
    p_replace_paid: replacePaid,
  })
  if (error) {
    throw new PlanChangeError(
      error.message || 'The plan could not be changed.',
      (error as { hint?: string }).hint === REPLACE_PAID_REQUIRED,
    )
  }
  return data
}

/** A new clinic on its plan, in one transaction. */
export async function createClinicWithPlan(
  input: { name: string; timezone: string } & PlanAssignment,
): Promise<string> {
  const { data, error } = await supabase.rpc('super_admin_create_clinic_with_plan', {
    p_clinic_name: input.name,
    p_clinic_timezone: input.timezone,
    p_plan_code: input.planCode,
    ...enterpriseArgs(input),
  })
  if (error) throw new Error(error.message || 'The clinic could not be created.')
  return data
}

// --- Enterprise requests -------------------------------------------------------

export type EnterpriseInboxItem = {
  inquiryId: string
  clinicId: string
  clinicName: string
  status: EnterpriseStatus
  createdAt: string
  lastMessageAt: string
  lastMessagePreview: string
  unread: number
}

export async function fetchEnterpriseInbox(): Promise<{ inquiries: EnterpriseInboxItem[]; unreadTotal: number }> {
  const { data, error } = await supabase.rpc('super_admin_enterprise_inbox')
  if (error) throw error
  const root = isRecord(data) ? data : {}
  return {
    unreadTotal: num(root.unread_total),
    inquiries: list(root.inquiries).map((i) => ({
      inquiryId: text(i.inquiry_id),
      clinicId: text(i.clinic_id),
      clinicName: text(i.clinic_name),
      status: (['new', 'in_progress', 'contacted', 'closed'].includes(i.status as string)
        ? i.status
        : 'new') as EnterpriseStatus,
      createdAt: text(i.created_at),
      lastMessageAt: text(i.last_message_at),
      lastMessagePreview: text(i.last_message_preview),
      unread: num(i.unread),
    })),
  }
}

/** For the console's badge. Zero (never an error) before migration 72 or outside a verified session. */
export async function fetchEnterpriseUnreadCount(): Promise<number> {
  const { data, error } = await supabase.rpc('super_admin_enterprise_unread_count')
  if (error) return 0
  return typeof data === 'number' ? data : 0
}

export async function fetchEnterpriseThread(inquiryId: string): Promise<EnterpriseThread> {
  const { data, error } = await supabase.rpc('super_admin_enterprise_thread', { p_inquiry_id: inquiryId })
  if (error) throw error
  const thread = parseEnterpriseThread(data)
  if (!thread) throw new Error('The conversation could not be read.')
  return thread
}

export async function markEnterpriseThreadRead(inquiryId: string): Promise<void> {
  const { error } = await supabase.rpc('super_admin_mark_enterprise_read', { p_inquiry_id: inquiryId })
  if (error) throw error
}

export async function replyToEnterprise(inquiryId: string, body: string): Promise<EnterpriseThread> {
  const { data, error } = await supabase.rpc('super_admin_reply_enterprise', { p_inquiry_id: inquiryId, p_body: body })
  if (error) throw new Error(error.message || 'The reply could not be sent.')
  const thread = parseEnterpriseThread(data)
  if (!thread) throw new Error('The reply could not be sent.')
  return thread
}

export async function setEnterpriseStatus(inquiryId: string, status: EnterpriseStatus): Promise<EnterpriseThread> {
  const { data, error } = await supabase.rpc('super_admin_set_enterprise_status', {
    p_inquiry_id: inquiryId,
    p_status: status,
  })
  if (error) throw new Error(error.message || 'The status could not be changed.')
  const thread = parseEnterpriseThread(data)
  if (!thread) throw new Error('The status could not be changed.')
  return thread
}

// --- Basic and Premium plan requests (migration 73) ----------------------------

export type PlanRequestReplacement = 'none' | 'confirm' | 'blocked_paid'

export type AccountCounts = { clinicAdmins: number; activeDoctors: number; activePatients: number }

/**
 * One request in the Super Admin's inbox: the clinic, its live plan, counts
 * of its active accounts and the requested plan's limits. No doctor or
 * patient field exists here: only the fields below are read.
 */
export type PlanRequestInboxItem = {
  requestId: string
  clinicId: string
  clinicName: string
  requestedPlanCode: 'basic' | 'premium'
  currentPlanCode: string
  message: string | null
  status: 'pending' | 'approved' | 'declined' | 'withdrawn'
  requestedAt: string
  decidedAt: string | null
  response: string | null
  seen: boolean
  livePlanCode: PlanCode
  liveSource: SubscriptionSource
  livePeriodEnd: string | null
  /** What approving would do to the live plan; the database decides it again on approval. */
  replacement: PlanRequestReplacement
  usage: AccountCounts
  requestedLimits: AccountCounts
}

const REQUEST_STATUSES = ['pending', 'approved', 'declined', 'withdrawn'] as const

function counts(value: unknown): AccountCounts {
  const record = isRecord(value) ? value : {}
  return {
    clinicAdmins: num(record.clinic_admins),
    activeDoctors: num(record.active_doctors),
    activePatients: num(record.active_patients),
  }
}

export function parsePlanRequestInbox(data: unknown): { requests: PlanRequestInboxItem[]; unreadTotal: number } {
  const root = isRecord(data) ? data : {}
  const requests = list(root.requests).flatMap((r): PlanRequestInboxItem[] => {
    if (typeof r.request_id !== 'string') return []
    if (r.requested_plan_code !== 'basic' && r.requested_plan_code !== 'premium') return []
    const status = REQUEST_STATUSES.find((s) => s === r.status)
    if (!status) return []
    return [
      {
        requestId: r.request_id,
        clinicId: text(r.clinic_id),
        clinicName: text(r.clinic_name),
        requestedPlanCode: r.requested_plan_code,
        currentPlanCode: text(r.current_plan_code),
        message: textOrNull(r.message),
        status,
        requestedAt: text(r.requested_at),
        decidedAt: textOrNull(r.decided_at),
        response: textOrNull(r.response),
        seen: r.seen === true,
        livePlanCode: planCode(r.live_plan_code),
        liveSource: source(r.live_source),
        livePeriodEnd: textOrNull(r.live_period_end),
        replacement:
          r.replacement === 'confirm' || r.replacement === 'blocked_paid' ? r.replacement : 'none',
        usage: counts(r.usage),
        requestedLimits: counts(r.requested_limits),
      },
    ]
  })
  return { requests, unreadTotal: num(root.unread_total) }
}

/** A refusal from approve or decline, with the database's hint (e.g. replace_active_required). */
export class PlanRequestDecisionError extends Error {
  readonly hint: string | null
  constructor(message: string, hint: string | null) {
    super(message)
    this.name = 'PlanRequestDecisionError'
    this.hint = hint
  }
}

export async function fetchPlanRequestInbox(): Promise<{ requests: PlanRequestInboxItem[]; unreadTotal: number }> {
  const { data, error } = await supabase.rpc('super_admin_plan_requests')
  if (error) throw error
  return parsePlanRequestInbox(data)
}

/** For the navigation badge. Zero (never an error) before migration 73 or outside a verified session. */
export async function fetchPlanRequestUnreadCount(): Promise<number> {
  const { data, error } = await supabase.rpc('super_admin_plan_request_unread_count')
  if (error) return 0
  return typeof data === 'number' ? data : 0
}

export async function markPlanRequestsSeen(): Promise<void> {
  const { error } = await supabase.rpc('super_admin_mark_plan_requests_seen')
  if (error) throw error
}

export async function approvePlanRequest(requestId: string, response: string, replaceActive: boolean): Promise<void> {
  const { error } = await supabase.rpc('super_admin_approve_plan_request', {
    p_request_id: requestId,
    p_response: response.trim() === '' ? null : response,
    p_replace_active: replaceActive,
  })
  if (error) throw new PlanRequestDecisionError(error.message || 'The request could not be approved.', error.hint || null)
}

export async function declinePlanRequest(requestId: string, response: string): Promise<void> {
  const { error } = await supabase.rpc('super_admin_decline_plan_request', {
    p_request_id: requestId,
    p_response: response.trim() === '' ? null : response,
  })
  if (error) throw new PlanRequestDecisionError(error.message || 'The request could not be declined.', error.hint || null)
}
