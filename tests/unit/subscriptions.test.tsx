import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Subscriptions and revenue (migration 68): money formatting, the Super
 * Admin overview's parser and figures, and the Clinic Admin's plan section.
 * The data layer is replaced; tests/db/clinic-subscriptions.test.ts covers
 * what the database counts and allows, tests/unit/paymongo.test.ts the
 * Edge Functions.
 */

const billing = vi.hoisted(() => ({
  fetchClinicBilling: vi.fn(),
  chooseFreePlan: vi.fn(),
  startCheckout: vi.fn(),
  confirmCheckout: vi.fn(),
  fetchDemoCheckoutAvailable: vi.fn(async () => false),
}))
const platform = vi.hoisted(() => ({ fetchSubscriptionOverview: vi.fn() }))

vi.mock('@/features/billing/api', () => billing)
// Online checkout is a build-time switch (VITE_PAYMONGO_CHECKOUT_ENABLED), off in production.
const availability = vi.hoisted(() => ({ enabled: true }))
// The demo simulator (migration 70) is its own switch, off here: tests/unit/demo-checkout.test.tsx covers it.
vi.mock('@/features/billing/availability', () => ({
  isOnlineCheckoutEnabled: () => availability.enabled,
  isDemoPaymentSimulatorEnabled: () => false,
}))
vi.mock('@/features/platform/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/platform/api')>()),
  ...platform,
}))
// Usage against the plan's limits (migration 71); none unless a test sets it.
const usageState = vi.hoisted(() => ({ value: null as unknown }))
vi.mock('@/features/billing/plan-limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/billing/plan-limits')>()),
  useMyPlanUsage: () => ({ data: usageState.value }),
}))
vi.mock('@/features/auth/use-query-keys', async () => {
  const { queryKeysFor } = await import('@/lib/query-keys')
  return { useQueryKeys: () => queryKeysFor('user-1') }
})

const { formatCentavos, formatPlanPrice } = await import('@/lib/money')
const { parseSubscriptionOverview } = await import('@/features/platform/api')
const { SubscriptionOverviewSection, SUBSCRIPTION_REFRESH_MS } = await import(
  '@/features/platform/components/subscription-overview'
)
const { ClinicSubscriptionSection } = await import(
  '@/features/billing/components/clinic-subscription-section'
)
const { parsePlanUsage } = await import('@/features/billing/plan-limits')

function renderWith(node: ReactNode, path = '/admin/settings') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}

const RAW = {
  total_subscribers: 4,
  plans: [
    { code: 'free', name: 'Free', price_centavos: 0, billing_interval: 'forever', subscribers: 1 },
    { code: 'basic', name: 'Basic', price_centavos: 99900, billing_interval: 'month', subscribers: 1 },
    { code: 'premium', name: 'Premium', price_centavos: 249900, billing_interval: 'month', subscribers: 1 },
    { code: 'enterprise', name: 'Enterprise', price_centavos: null, billing_interval: 'custom', subscribers: 1 },
  ],
  revenue: {
    currency: 'PHP',
    lifetime_centavos: 2099700,
    this_month_centavos: 349800,
    monthly: [
      { month: '2026-10', centavos: 1749900 },
      { month: '2026-11', centavos: 349800 },
    ],
    by_plan: [
      { code: 'basic', centavos: 99900 },
      { code: 'premium', centavos: 249900 },
      { code: 'enterprise', centavos: 1749900 },
    ],
  },
  generated_at: '2026-11-27T00:00:00Z',
}

describe('money', () => {
  it('formats centavos as pesos without rounding drift', () => {
    expect(formatCentavos(99900)).toBe('₱999.00')
    expect(formatCentavos(249900)).toBe('₱2,499.00')
    expect(formatCentavos(1)).toBe('₱0.01')
    expect(formatCentavos(0)).toBe('₱0.00')
    expect(() => formatCentavos(1.5)).toThrow()
  })

  it('writes each plan’s price, and never a price for Enterprise', () => {
    expect(formatPlanPrice({ priceCentavos: 0, billingInterval: 'forever' })).toBe('₱0 · free forever')
    expect(formatPlanPrice({ priceCentavos: 99900, billingInterval: 'month' })).toBe('₱999.00 / month')
    expect(formatPlanPrice({ priceCentavos: null, billingInterval: 'custom' })).toBe('Custom pricing')
  })
})

describe('parseSubscriptionOverview', () => {
  it('keeps exactly the figures', () => {
    const parsed = parseSubscriptionOverview({ ...RAW, extra: 'dropped' })
    expect(parsed.totalSubscribers).toBe(4)
    expect(parsed.plans[3]).toEqual({ code: 'enterprise', name: 'Enterprise', priceCentavos: null, billingInterval: 'custom', subscribers: 1 })
    expect(parsed.revenue.lifetimeCentavos).toBe(2099700)
    expect(JSON.stringify(parsed)).not.toContain('dropped')
  })

  it('refuses anything that is not counts', () => {
    expect(() => parseSubscriptionOverview(null)).toThrow()
    expect(() => parseSubscriptionOverview({ ...RAW, total_subscribers: -1 })).toThrow()
    expect(() => parseSubscriptionOverview({ ...RAW, plans: [{ ...RAW.plans[0], code: 'gold' }] })).toThrow()
    expect(() =>
      parseSubscriptionOverview({ ...RAW, revenue: { ...RAW.revenue, lifetime_centavos: 1.5 } }),
    ).toThrow()
    expect(() =>
      parseSubscriptionOverview({ ...RAW, revenue: { ...RAW.revenue, monthly: [{ month: 'Nov', centavos: 1 }] } }),
    ).toThrow()
  })
})

describe('the Super Admin’s subscriptions and revenue', () => {
  beforeEach(() => vi.clearAllMocks())

  it('shows the two totals once, the plans with prices and subscribers, and revenue', async () => {
    platform.fetchSubscriptionOverview.mockResolvedValue(parseSubscriptionOverview(RAW))
    renderWith(<SubscriptionOverviewSection />)

    // Phase 3: each figure once. The per-plan subscriber counts are the
    // plan bars below, not cards of their own.
    const band = await screen.findByLabelText('Subscriptions and revenue')
    for (const [label, value] of [
      ['Total subscribers', '4'],
      ['Total revenue', '₱20,997.00'],
    ]) {
      const term = within(band).getByText(label)
      expect(term.parentElement).toHaveTextContent(value!)
    }
    expect(within(band).getByText('₱3,498.00 this month')).toBeInTheDocument()
    expect(within(band).queryByText('Free subscribers')).toBeNull()
    expect(screen.queryByText('Collected, all time')).toBeNull()

    const plans = screen.getByRole('list', { name: 'Clinics per plan' })
    expect(within(plans).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Free · ₱0 · free forever1 clinic',
      'Basic · ₱999.00 / month1 clinic',
      'Premium · ₱2,499.00 / month1 clinic',
      'Enterprise · Custom pricing1 clinic',
    ])
    const byPlan = screen.getByRole('list', { name: 'Revenue by plan' })
    expect(within(byPlan).getByText('₱17,499.00')).toBeInTheDocument()
    const byMonth = screen.getByRole('list', { name: 'Revenue by month, last 12 months' })
    expect(within(byMonth).getByText('Nov 2026')).toBeInTheDocument()
  })

  it('says so when there is no revenue yet', async () => {
    platform.fetchSubscriptionOverview.mockResolvedValue(
      parseSubscriptionOverview({
        ...RAW,
        revenue: { ...RAW.revenue, lifetime_centavos: 0, this_month_centavos: 0, monthly: [], by_plan: [] },
      }),
    )
    renderWith(<SubscriptionOverviewSection />)
    expect(await screen.findByText(/No live payments yet/)).toBeInTheDocument()
    // Sandbox payments are never revenue (migration 69), and the page says so.
    expect(screen.getByText(/Sandbox \(test-mode\) payments are never counted/)).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Revenue by plan' })).toBeNull()
  })

  it('shows loading, then an error with a retry that works', async () => {
    platform.fetchSubscriptionOverview.mockRejectedValueOnce(new Error('The subscription overview could not be read.'))
    platform.fetchSubscriptionOverview.mockResolvedValueOnce(parseSubscriptionOverview(RAW))
    renderWith(<SubscriptionOverviewSection />)
    expect(screen.getByText('Loading subscriptions and revenue…')).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: /try again/i }))
    expect(await screen.findByLabelText('Subscriptions and revenue')).toBeInTheDocument()
    expect(platform.fetchSubscriptionOverview).toHaveBeenCalledTimes(2)
  })

  it('reads the figures again every minute', async () => {
    expect(SUBSCRIPTION_REFRESH_MS).toBe(60_000)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      platform.fetchSubscriptionOverview.mockResolvedValue(parseSubscriptionOverview(RAW))
      renderWith(<SubscriptionOverviewSection />)
      await screen.findByLabelText('Subscriptions and revenue')
      await vi.advanceTimersByTimeAsync(SUBSCRIPTION_REFRESH_MS + 10)
      await waitFor(() => expect(platform.fetchSubscriptionOverview).toHaveBeenCalledTimes(2))
    } finally {
      vi.useRealTimers()
    }
  })
})

const PLANS = [
  { code: 'free', name: 'Free', priceCentavos: 0, billingInterval: 'forever' },
  { code: 'basic', name: 'Basic', priceCentavos: 99900, billingInterval: 'month' },
  { code: 'premium', name: 'Premium', priceCentavos: 249900, billingInterval: 'month' },
  { code: 'enterprise', name: 'Enterprise', priceCentavos: null, billingInterval: 'custom' },
]
const onFree = {
  plans: PLANS,
  current: { planCode: 'free', status: 'active', periodStart: '2026-10-01T00:00:00Z', periodEnd: null, agreedPriceCentavos: null },
  payments: [],
}
const PENDING = {
  paymentId: '0b4b4c1e-1111-4222-8333-444455556666',
  planName: 'Basic',
  amountCentavos: 99900,
  status: 'pending',
  createdAt: '2026-11-27T00:00:00Z',
  paidAt: null,
  livemode: false,
}

/** One payment of each kind, newest first, as fetchClinicBilling returns them. */
const payment = (id: string, status: string, livemode: boolean, planName = 'Basic', amountCentavos = 99900) => ({
  paymentId: `00000000-0000-4000-8000-00000000000${id}`,
  planName,
  amountCentavos,
  status,
  createdAt: '2026-11-27T00:00:00Z',
  paidAt: status === 'paid' ? '2026-11-27T00:00:00Z' : null,
  livemode,
})

describe('the Clinic Admin’s plan', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    availability.enabled = true
    usageState.value = null
  })

  it('shows the four plans, the current one, and the paid choices', async () => {
    billing.fetchClinicBilling.mockResolvedValue(onFree)
    renderWith(<ClinicSubscriptionSection />)
    const plans = await screen.findByRole('list', { name: 'Plans' })
    expect(within(plans).getAllByRole('heading').map((h) => h.textContent)).toEqual(['Free', 'Basic', 'Premium', 'Enterprise'])
    expect(within(plans).getByText('₱999.00 / month')).toBeInTheDocument()
    expect(within(plans).getByText('₱2,499.00 / month')).toBeInTheDocument()
    expect(within(plans).getByText('Custom pricing')).toBeInTheDocument()
    expect(within(plans).getByText('Current plan')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Subscribe to Basic' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Subscribe to Premium' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /Enterprise/ })).toBeNull()
  })

  it('starts a checkout with the plan name only', async () => {
    billing.fetchClinicBilling.mockResolvedValue(onFree)
    billing.startCheckout.mockRejectedValue(new Error('Online payment is not set up yet'))
    renderWith(<ClinicSubscriptionSection />)
    await userEvent.click(await screen.findByRole('button', { name: 'Subscribe to Premium' }))
    expect(billing.startCheckout).toHaveBeenCalledWith('premium', expect.anything())
    expect(await screen.findByRole('alert')).toHaveTextContent('Online payment is not set up yet')
  })

  it('a pending payment is shown and checked again until PayMongo answers', async () => {
    billing.fetchClinicBilling.mockResolvedValue({ ...onFree, payments: [PENDING] })
    renderWith(<ClinicSubscriptionSection />)
    expect(await screen.findByText(/Waiting for PayMongo to confirm your Basic payment/)).toBeInTheDocument()
    expect(screen.getByText('Pending')).toBeInTheDocument()
  })

  it.each([
    ['success', 'check', 'paid', 'Payment successful'],
    ['success', 'check', 'failed', 'Payment failed'],
    ['cancelled', 'cancel', 'cancelled', 'Payment cancelled'],
    ['success', 'check', 'pending', 'PayMongo has not confirmed the payment yet. This page updates on its own.'],
  ] as const)('back from PayMongo (%s): asks the server, which says %s → %s', async (param, action, status, title) => {
    billing.fetchClinicBilling.mockResolvedValue({ ...onFree, payments: [PENDING] })
    billing.confirmCheckout.mockResolvedValue(status)
    renderWith(<ClinicSubscriptionSection />, `/admin/settings?billing=${param}`)
    expect(await screen.findByText(title)).toBeInTheDocument()
    expect(billing.confirmCheckout).toHaveBeenCalledTimes(1)
    expect(billing.confirmCheckout).toHaveBeenCalledWith(action, PENDING.paymentId)
  })

  it('moving off a paid plan to Free asks first and warns', async () => {
    billing.fetchClinicBilling.mockResolvedValue({
      ...onFree,
      current: { ...onFree.current, planCode: 'premium', periodEnd: '2026-12-27T00:00:00Z' },
    })
    billing.chooseFreePlan.mockResolvedValue(undefined)
    renderWith(<ClinicSubscriptionSection />)
    await userEvent.click(await screen.findByRole('button', { name: 'Switch to Free' }))
    expect(screen.getByText(/given up and not refunded/)).toBeInTheDocument()
    expect(billing.chooseFreePlan).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Yes, switch to Free' }))
    await waitFor(() => expect(billing.chooseFreePlan).toHaveBeenCalledTimes(1))
  })

  describe('recent payments: status and PayMongo mode', () => {
    const STATUS_TEXT = /^(Paid|Pending|Failed|Cancelled)$/
    /** Each row's status badge and mode badge, as written on screen. */
    async function rows() {
      const list = await screen.findByRole('list', { name: 'Recent payments' })
      return within(list)
        .getAllByRole('listitem')
        .map((item) => [
          within(item).getByText(STATUS_TEXT).textContent,
          within(item).getByTestId('payment-mode').textContent,
        ])
    }

    it.each([
      ['paid', false, 'Paid', 'Sandbox'],
      ['paid', true, 'Paid', 'Live'],
      ['pending', false, 'Pending', 'Sandbox'],
      ['failed', false, 'Failed', 'Sandbox'],
      ['cancelled', false, 'Cancelled', 'Sandbox'],
    ] as const)('a %s payment with livemode %s shows %s and %s', async (status, livemode, statusText, modeText) => {
      billing.fetchClinicBilling.mockResolvedValue({ ...onFree, payments: [payment('1', status, livemode)] })
      renderWith(<ClinicSubscriptionSection />)
      expect(await rows()).toEqual([[statusText, `Payment mode: ${modeText}`]])
    })

    it('labels each payment by its own mode when sandbox and live are mixed', async () => {
      billing.fetchClinicBilling.mockResolvedValue({
        ...onFree,
        payments: [
          payment('1', 'paid', true, 'Premium', 249900),
          payment('2', 'paid', false),
          payment('3', 'failed', false),
          payment('4', 'pending', true),
        ],
      })
      renderWith(<ClinicSubscriptionSection />)
      expect(await rows()).toEqual([
        ['Paid', 'Payment mode: Live'],
        ['Paid', 'Payment mode: Sandbox'],
        ['Failed', 'Payment mode: Sandbox'],
        ['Pending', 'Payment mode: Live'],
      ])
      // The two badges are styled apart: a mode badge is outlined, a status badge is not.
      const list = screen.getByRole('list', { name: 'Recent payments' })
      for (const mode of within(list).getAllByTestId('payment-mode')) expect(mode.parentElement!.className).toContain('bg-transparent')
      for (const status of within(list).getAllByText(STATUS_TEXT)) expect(status.className).not.toContain('bg-transparent')
      // Plan and amount are still shown as before.
      expect(within(list).getByText('₱2,499.00')).toBeInTheDocument()
    })

    it('shows no payment list when there are no payments', async () => {
      billing.fetchClinicBilling.mockResolvedValue(onFree)
      renderWith(<ClinicSubscriptionSection />)
      await screen.findByRole('list', { name: 'Plans' })
      expect(screen.queryByRole('list', { name: 'Recent payments' })).toBeNull()
    })
  })

  describe('when online checkout is switched off (production until PayMongo is set up)', () => {
    beforeEach(() => {
      availability.enabled = false
    })

    it('offers no Subscribe, Renew or Request button over a running paid plan; the plans, prices and Free stay', async () => {
      billing.fetchClinicBilling.mockResolvedValue({
        ...onFree,
        current: { ...onFree.current, planCode: 'basic', periodEnd: '2026-12-27T00:00:00Z' },
      })
      renderWith(<ClinicSubscriptionSection />)
      const plans = await screen.findByRole('list', { name: 'Plans' })
      expect(within(plans).getAllByRole('heading').map((h) => h.textContent)).toEqual(['Free', 'Basic', 'Premium', 'Enterprise'])
      expect(within(plans).getByText('₱999.00 / month')).toBeInTheDocument()
      expect(within(plans).getByText('₱2,499.00 / month')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Subscribe to/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /Renew/ })).toBeNull()
      // Migration 73: the misleading sentence is gone. A paid Basic is still
      // running, so no request is offered either (approval could not replace it).
      expect(screen.queryByText(/Online payment is not available yet/)).toBeNull()
      expect(screen.queryByRole('button', { name: /^Request / })).toBeNull()
      expect(screen.getByRole('button', { name: 'Switch to Free' })).toBeEnabled()
      expect(screen.queryByText(/PayMongo test-mode only/)).toBeNull()
      expect(billing.startCheckout).not.toHaveBeenCalled()
    })

    it('a return link from PayMongo asks nothing of the payment service', async () => {
      billing.fetchClinicBilling.mockResolvedValue({ ...onFree, payments: [PENDING] })
      renderWith(<ClinicSubscriptionSection />, '/admin/settings?billing=success')
      await screen.findByRole('list', { name: 'Plans' })
      await waitFor(() => expect(billing.fetchClinicBilling).toHaveBeenCalled())
      expect(billing.confirmCheckout).not.toHaveBeenCalled()
      expect(screen.queryByText('Checking your payment with PayMongo…')).toBeNull()
    })

    it('still shows the payment history with its status and mode', async () => {
      billing.fetchClinicBilling.mockResolvedValue({ ...onFree, payments: [payment('1', 'paid', false)] })
      renderWith(<ClinicSubscriptionSection />)
      const list = await screen.findByRole('list', { name: 'Recent payments' })
      expect(within(list).getByText('Paid')).toBeInTheDocument()
      expect(within(list).getByTestId('payment-mode')).toHaveTextContent('Payment mode: Sandbox')
    })
  })

  it('shows the error state with a retry', async () => {
    billing.fetchClinicBilling.mockRejectedValueOnce(new Error('boom'))
    billing.fetchClinicBilling.mockResolvedValueOnce(onFree)
    renderWith(<ClinicSubscriptionSection />)
    await userEvent.click(await screen.findByRole('button', { name: /try again/i }))
    expect(await screen.findByRole('list', { name: 'Plans' })).toBeInTheDocument()
  })
})

/**
 * Settings → Subscription with migration 71 applied, and without it (finding
 * I2): fetchClinicBilling then returns `limits: null` for every plan, and
 * my_clinic_plan_usage does not exist, so there is no usage either.
 */
describe('the Clinic Admin’s plan, with and without migration 71', () => {
  const withLimits = (limits: [number | null, number | null, number | null]) => ({
    clinicAdmins: limits[0],
    activeDoctors: limits[1],
    activePatients: limits[2],
  })
  const MIGRATED_PLANS = [
    { ...PLANS[0], limits: withLimits([1, 1, 10]) },
    { ...PLANS[1], limits: withLimits([2, 5, 50]) },
    { ...PLANS[2], limits: withLimits([5, 15, 250]) },
    { ...PLANS[3], limits: withLimits([null, null, null]) },
  ]
  const UNMIGRATED_PLANS = PLANS.map((plan) => ({ ...plan, limits: null }))
  const current = { ...onFree.current, complimentary: false }

  beforeEach(() => {
    vi.clearAllMocks()
    availability.enabled = true
    usageState.value = null
  })

  it('migrated: lists each plan’s limits and warns when the clinic is over them', async () => {
    usageState.value = parsePlanUsage({
      plan_code: 'free',
      plan_name: 'Free',
      limits: { clinic_admins: 1, active_doctors: 1, active_patients: 10 },
      usage: { clinic_admins: 1, active_doctors: 10, active_patients: 11 },
      can_add: { clinic_admin: false, doctor: false, patient: false },
      over_limit: true,
    })
    billing.fetchClinicBilling.mockResolvedValue({ ...onFree, plans: MIGRATED_PLANS, current })
    renderWith(<ClinicSubscriptionSection />)

    const free = await screen.findByRole('list', { name: 'Free limits' })
    expect(within(free).getByText('10 active patients')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Enterprise limits' })).toHaveTextContent(/set in your agreement/)
    expect(screen.getByText("Over your plan's limits")).toBeInTheDocument()
  })

  it('not migrated: shows the plans, with no limits, no "per agreement" and no warning', async () => {
    billing.fetchClinicBilling.mockResolvedValue({ ...onFree, plans: UNMIGRATED_PLANS, current })
    renderWith(<ClinicSubscriptionSection />)

    const plans = await screen.findByRole('list', { name: 'Plans' })
    expect(within(plans).getAllByRole('heading').map((h) => h.textContent)).toEqual(['Free', 'Basic', 'Premium', 'Enterprise'])
    expect(within(plans).getByText('Current plan')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Subscribe to Basic' })).toBeEnabled()
    expect(screen.queryByRole('list', { name: /limits$/ })).toBeNull()
    expect(screen.queryByText(/set in your agreement/)).toBeNull()
    expect(screen.queryByText(/Over your plan/)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
