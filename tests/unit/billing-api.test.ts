import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The Clinic Admin's billing read (fetchClinicBilling): which columns it asks
 * for, and how each payment's PayMongo mode (migration 69,
 * `payment_livemode`) reaches the page.
 */

const client = vi.hoisted(() => {
  const state = {
    selects: {} as Record<string, string>,
    selectLog: [] as { table: string; columns: string }[],
    payments: [] as Record<string, unknown>[],
    plans: [] as Record<string, unknown>[],
    current: null as Record<string, unknown> | null,
    // Migration 71 not applied: a read of its columns fails like Postgres does.
    without71: false,
    otherError: null as { code: string; message: string } | null,
  }
  const MIGRATION_71_COLUMNS = /plan_max_|subscription_complimentary/
  const result = (table: string, columns: string) => {
    if (state.otherError && table === 'subscription_plan') return { data: null, error: state.otherError }
    if (state.without71 && MIGRATION_71_COLUMNS.test(columns)) {
      return { data: null, error: { code: '42703', message: `column ${table}.x does not exist` } }
    }
    if (table === 'subscription_plan') return { data: state.plans, error: null }
    if (table === 'clinic_subscription') return { data: state.current, error: null }
    return { data: state.payments, error: null }
  }
  // Every builder step returns the builder; awaiting it gives the table's rows.
  const builder = (table: string, columns: string) => {
    const b: Record<string, unknown> = {}
    for (const step of ['order', 'limit', 'eq', 'returns']) b[step] = () => b
    b['maybeSingle'] = async () => result(table, columns)
    b['then'] = (resolve: (value: unknown) => unknown) => resolve(result(table, columns))
    return b
  }
  const supabase = {
    functions: {
      invoke: vi.fn(async () => ({
        data: { checkoutUrl: 'https://checkout.paymongo.com/cs_test', paymentId: 'p-1' },
        error: null,
      })),
    },
    rpc: vi.fn(async () => ({ data: null, error: null })),
    from: vi.fn((table: string) => ({
      select: (columns: string) => {
        state.selects[table] = columns
        state.selectLog.push({ table, columns })
        return builder(table, columns)
      },
    })),
  }
  return { state, supabase }
})

vi.mock('@/lib/supabase/client', () => ({ supabase: client.supabase }))

import { fetchClinicBilling, isMissingColumnError, startCheckout } from '@/features/billing/api'
import { fetchMyEnterpriseThread } from '@/features/billing/enterprise-api'

const row = (over: Record<string, unknown>) => ({
  payment_id: 'p',
  plan_name_snapshot: 'Basic',
  payment_amount_centavos: 99900,
  payment_status: 'paid',
  payment_created_at: '2026-11-27T00:00:00Z',
  payment_paid_at: '2026-11-27T00:00:00Z',
  ...over,
})

describe('fetchClinicBilling', () => {
  beforeEach(() => {
    client.state.selects = {}
    client.state.selectLog = []
    client.state.payments = []
    client.state.plans = []
    client.state.current = null
    client.state.without71 = false
    client.state.otherError = null
  })

  it('asks for each payment’s PayMongo mode', async () => {
    await fetchClinicBilling()
    expect(client.state.selects['subscription_payment']!.split(',').map((c) => c.trim())).toContain('payment_livemode')
  })

  it('maps payment_livemode to livemode: false is sandbox, true is live', async () => {
    client.state.payments = [
      row({ payment_id: 'sandbox', payment_livemode: false }),
      row({ payment_id: 'live', payment_livemode: true }),
    ]
    const { payments } = await fetchClinicBilling()
    expect(payments.map((p) => [p.paymentId, p.livemode])).toEqual([
      ['sandbox', false],
      ['live', true],
    ])
  })

  it('treats a missing value as sandbox, never as live', async () => {
    client.state.payments = [row({ payment_id: 'unknown' })]
    const { payments } = await fetchClinicBilling()
    expect(payments[0]!.livemode).toBe(false)
  })
})

const planRow = (over: Record<string, unknown>) => ({
  plan_code: 'free',
  plan_name: 'Free',
  plan_price_centavos: 0,
  plan_billing_interval: 'forever',
  ...over,
})

const subscriptionRow = (over: Record<string, unknown>) => ({
  plan_code: 'free',
  subscription_status: 'active',
  subscription_period_start: '2026-11-01T00:00:00Z',
  subscription_period_end: null,
  subscription_agreed_price_centavos: null,
  ...over,
})

describe('fetchClinicBilling with and without migration 71', () => {
  beforeEach(() => {
    client.state.selects = {}
    client.state.selectLog = []
    client.state.payments = []
    client.state.plans = []
    client.state.current = null
    client.state.without71 = false
    client.state.otherError = null
  })

  it('migrated: reads the limits and the complimentary flag in one read per table', async () => {
    client.state.plans = [
      planRow({ plan_max_clinic_admins: 1, plan_max_active_doctors: 1, plan_max_active_patients: 10 }),
      planRow({ plan_code: 'enterprise', plan_name: 'Enterprise', plan_max_clinic_admins: null }),
    ]
    client.state.current = subscriptionRow({ plan_code: 'basic', subscription_complimentary: true })

    const billing = await fetchClinicBilling()

    expect(billing.plans[0]!.limits).toEqual({ clinicAdmins: 1, activeDoctors: 1, activePatients: 10 })
    expect(billing.plans[1]!.limits).toEqual({ clinicAdmins: null, activeDoctors: null, activePatients: null })
    expect(billing.current!.complimentary).toBe(true)
    expect(client.state.selectLog.filter((s) => s.table === 'subscription_plan')).toHaveLength(1)
    expect(client.state.selectLog.filter((s) => s.table === 'clinic_subscription')).toHaveLength(1)
  })

  it('not migrated: reads again without the new columns and shows no limits instead of an error', async () => {
    client.state.without71 = true
    client.state.plans = [planRow({}), planRow({ plan_code: 'basic', plan_name: 'Basic', plan_price_centavos: 99900 })]
    client.state.current = subscriptionRow({ plan_code: 'basic' })

    const billing = await fetchClinicBilling()

    expect(billing.plans.map((p) => p.code)).toEqual(['free', 'basic'])
    // Unknown, not all-null: all-null would read as Enterprise's "per agreement".
    expect(billing.plans.map((p) => p.limits)).toEqual([null, null])
    expect(billing.current).toMatchObject({ planCode: 'basic', complimentary: false })
    const retried = client.state.selectLog.filter((s) => s.table === 'subscription_plan')
    expect(retried).toHaveLength(2)
    expect(retried[1]!.columns).not.toMatch(/plan_max_/)
    expect(client.state.selects['clinic_subscription']).not.toMatch(/subscription_complimentary/)
  })

  it('any other error still reaches the page', async () => {
    client.state.otherError = { code: '42501', message: 'permission denied' }
    await expect(fetchClinicBilling()).rejects.toMatchObject({ code: '42501' })
    expect(client.state.selectLog.filter((s) => s.table === 'subscription_plan')).toHaveLength(1)
  })

  it('recognises only missing-column errors', () => {
    expect(isMissingColumnError({ code: '42703' })).toBe(true)
    expect(isMissingColumnError({ code: 'PGRST204' })).toBe(true)
    expect(isMissingColumnError({ code: '42501' })).toBe(false)
    expect(isMissingColumnError(null)).toBe(false)
  })
})

describe('fetchMyEnterpriseThread', () => {
  it('reads the conversation with GET: a read, never counted as a write', async () => {
    await fetchMyEnterpriseThread()
    expect(client.supabase.rpc).toHaveBeenCalledWith('clinic_admin_enterprise_thread', undefined, { get: true })
  })
})

describe('startCheckout', () => {
  it.each(['qr_wallet', 'card'] as const)('sends the plan and the chosen method (%s), never a price', async (method) => {
    await startCheckout('basic', method)
    expect(client.supabase.functions.invoke).toHaveBeenLastCalledWith('paymongo-checkout', {
      body: { action: 'create', plan: 'basic', method },
    })
  })
})
