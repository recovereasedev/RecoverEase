import { useQuery } from '@tanstack/react-query'

import { useQueryKeys } from '@/features/auth/use-query-keys'
import { supabase } from '@/lib/supabase/client'

/**
 * A clinic's plan limits and its active-account counts (migration 71).
 *
 * The database decides every add: a trigger refuses one more Clinic Admin,
 * active doctor or active patient past the plan's limit, whatever the caller.
 * What is read here only lets a screen disable its Add button and say why
 * before anyone fills in a form. Counts only - never a name.
 */

export type AccountKind = 'clinic_admin' | 'doctor' | 'patient'

export type PlanLimits = {
  clinicAdmins: number | null
  activeDoctors: number | null
  activePatients: number | null
}

export type PlanUsage = {
  planCode: string
  planName: string
  /** Null where an Enterprise agreement's limits are not set yet. */
  limits: PlanLimits
  usage: { clinicAdmins: number; activeDoctors: number; activePatients: number }
  canAdd: Record<AccountKind, boolean>
  /** More active accounts than the plan allows (a downgrade or an expiry). */
  overLimit: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const limit = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
const count = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0

/**
 * The jsonb answer, checked. Anything unexpected reads as "cannot add": a
 * button is never enabled on a guess (the database would refuse anyway).
 */
export function parsePlanUsage(data: unknown): PlanUsage | null {
  if (!isRecord(data)) return null
  const limits = isRecord(data.limits) ? data.limits : {}
  const usage = isRecord(data.usage) ? data.usage : {}
  const canAdd = isRecord(data.can_add) ? data.can_add : {}
  return {
    planCode: typeof data.plan_code === 'string' ? data.plan_code : 'free',
    planName: typeof data.plan_name === 'string' ? data.plan_name : 'Free',
    limits: {
      clinicAdmins: limit(limits.clinic_admins),
      activeDoctors: limit(limits.active_doctors),
      activePatients: limit(limits.active_patients),
    },
    usage: {
      clinicAdmins: count(usage.clinic_admins),
      activeDoctors: count(usage.active_doctors),
      activePatients: count(usage.active_patients),
    },
    canAdd: {
      clinic_admin: canAdd.clinic_admin === true,
      doctor: canAdd.doctor === true,
      patient: canAdd.patient === true,
    },
    overLimit: data.over_limit === true,
  }
}

/** The signed-in Clinic Admin's or doctor's own clinic. Null for anyone else. */
export async function fetchMyPlanUsage(): Promise<PlanUsage | null> {
  const { data, error } = await supabase.rpc('my_clinic_plan_usage')
  // Before migration 71 there are no limits to show: nothing is disabled.
  if (error?.code === 'PGRST202' || error?.code === '42883') return null
  if (error) throw error
  return parsePlanUsage(data)
}

export function useMyPlanUsage() {
  const queryKeys = useQueryKeys()
  return useQuery({ queryKey: queryKeys.planUsage(), queryFn: fetchMyPlanUsage })
}

const NOUNS: Record<AccountKind, [string, string]> = {
  clinic_admin: ['Clinic Admin', 'Clinic Admins'],
  doctor: ['active doctor', 'active doctors'],
  patient: ['active patient', 'active patients'],
}

function limitOf(usage: PlanUsage, kind: AccountKind): number | null {
  return kind === 'clinic_admin'
    ? usage.limits.clinicAdmins
    : kind === 'doctor'
      ? usage.limits.activeDoctors
      : usage.limits.activePatients
}

function usedOf(usage: PlanUsage, kind: AccountKind): number {
  return kind === 'clinic_admin'
    ? usage.usage.clinicAdmins
    : kind === 'doctor'
      ? usage.usage.activeDoctors
      : usage.usage.activePatients
}

/** "3 of 5 active doctors", or "3 active doctors (no limit set)". */
export function usageLabel(usage: PlanUsage, kind: AccountKind): string {
  const max = limitOf(usage, kind)
  const used = usedOf(usage, kind)
  const [one, many] = NOUNS[kind]
  if (max === null) return `${used} ${used === 1 ? one : many} (limit not set)`
  return `${used} of ${max} ${max === 1 ? one : many}`
}

/**
 * Why an Add button is disabled, written for the person who sees it; null
 * when there is room. `upgradeHint` names where to change the plan.
 */
export function limitReachedMessage(
  usage: PlanUsage | null | undefined,
  kind: AccountKind,
  upgradeHint: string,
): string | null {
  if (!usage || usage.canAdd[kind]) return null
  const max = limitOf(usage, kind)
  const [one, many] = NOUNS[kind]
  if (max === null) {
    return `Your ${usage.planName} plan's limits are not set yet, so no ${one} can be added. ${upgradeHint}`
  }
  const used = usedOf(usage, kind)
  const over = used > max ? ` Your clinic has ${used}, more than the plan allows; nobody is removed.` : ''
  return `Your ${usage.planName} plan allows ${max} ${max === 1 ? one : many}.${over} ${upgradeHint}`
}
