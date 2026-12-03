import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Pay Now (Clinic Admin -> System Settings -> Subscription): pay for the next
 * month of the current paid plan at any time, by QR / e-wallet or by card.
 * Where the money goes and what it buys is the server's (tests/unit/paymongo
 * and tests/db/advance-renewal); this is the button and the method dialog.
 */

const billing = vi.hoisted(() => ({
  fetchClinicBilling: vi.fn(),
  chooseFreePlan: vi.fn(),
  startCheckout: vi.fn(),
  confirmCheckout: vi.fn(),
  fetchDemoCheckoutAvailable: vi.fn(async () => false),
}))
vi.mock('@/features/billing/api', () => billing)
const availability = vi.hoisted(() => ({ checkout: true, demo: false }))
vi.mock('@/features/billing/availability', () => ({
  isOnlineCheckoutEnabled: () => availability.checkout,
  isDemoPaymentSimulatorEnabled: () => availability.demo,
}))
vi.mock('@/features/billing/plan-limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/billing/plan-limits')>()),
  useMyPlanUsage: () => ({ data: null }),
}))
vi.mock('@/features/billing/plan-requests-api', () => ({
  fetchMyPlanRequests: async () => [],
  requestPlan: vi.fn(),
  withdrawPlanRequest: vi.fn(),
}))
vi.mock('@/features/auth/use-query-keys', async () => {
  const { queryKeysFor } = await import('@/lib/query-keys')
  return { useQueryKeys: () => queryKeysFor('user-1') }
})

const { ClinicSubscriptionSection } = await import('@/features/billing/components/clinic-subscription-section')
const { payNowRoute } = await import('@/features/billing/pay-now')

const PLANS = [
  { code: 'free', name: 'Free', priceCentavos: 0, billingInterval: 'forever' },
  { code: 'basic', name: 'Basic', priceCentavos: 99900, billingInterval: 'month' },
  { code: 'premium', name: 'Premium', priceCentavos: 249900, billingInterval: 'month' },
  { code: 'enterprise', name: 'Enterprise', priceCentavos: null, billingInterval: 'custom' },
]
// Plenty of time left: Pay Now does not wait for the renewal to come near.
const FAR_END = new Date(Date.now() + 300 * 86_400_000).toISOString()
const current = (over: Record<string, unknown> = {}) => ({
  planCode: 'basic',
  status: 'active',
  periodStart: '2026-11-01T00:00:00Z',
  periodEnd: FAR_END,
  agreedPriceCentavos: null,
  complimentary: false,
  ...over,
})
const billingWith = (over: Record<string, unknown> = {}) => ({ plans: PLANS, current: current(over), payments: [] })

function Where() {
  const location = useLocation()
  return <p data-testid="location">{location.pathname + location.search}</p>
}

function renderAt(path = '/admin/settings') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/admin/settings" element={<ClinicSubscriptionSection />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

// jsdom has no <dialog> methods.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  availability.checkout = true
  availability.demo = false
})

describe('payNowRoute', () => {
  const on = { demoAvailable: false, checkoutEnabled: true }
  it('offers PayMongo for a running paid Basic or Premium, however far its end is', () => {
    expect(payNowRoute(current() as never, on)).toBe('paymongo')
    expect(payNowRoute(current({ planCode: 'premium' }) as never, on)).toBe('paymongo')
  })
  it('prefers the demo simulator where the database allows it, as Subscribe does', () => {
    expect(payNowRoute(current() as never, { demoAvailable: true, checkoutEnabled: true })).toBe('demo')
  })
  it('offers nothing without a way to pay', () => {
    expect(payNowRoute(current() as never, { demoAvailable: false, checkoutEnabled: false })).toBeNull()
  })
  it.each([
    ['Free', { planCode: 'free', periodEnd: null }],
    ['Enterprise', { planCode: 'enterprise', periodEnd: null }],
    ['a plan with no end date', { periodEnd: null }],
    ['an ended subscription', { status: 'expired' }],
  ])('offers nothing for %s', (_, over) => {
    expect(payNowRoute(current(over) as never, on)).toBeNull()
  })
  it('offers a complimentary Basic or Premium month too, so the clinic can pay ahead', () => {
    expect(payNowRoute(current({ complimentary: true }) as never, on)).toBe('paymongo')
    expect(payNowRoute(current({ planCode: 'premium', complimentary: true }) as never, on)).toBe('paymongo')
  })
  it('offers nothing with no current plan', () => {
    expect(payNowRoute(null, on)).toBeNull()
  })
})

describe('the Pay Now button', () => {
  it('opens a method choice and starts a PayMongo checkout with QR / e-wallet', async () => {
    billing.fetchClinicBilling.mockResolvedValue(billingWith())
    billing.startCheckout.mockReturnValue(new Promise(() => {}))
    renderAt()
    await userEvent.click(await screen.findByRole('button', { name: 'Pay now' }))

    const dialog = screen.getByRole('dialog', { name: /pay for the next month of basic/i })
    expect(within(dialog).getByText('₱999.00')).toBeInTheDocument()
    const qr = within(dialog).getByRole('radio', { name: /QR \/ E-Wallet/ })
    const card = within(dialog).getByRole('radio', { name: /Credit \/ Debit Card/ })
    expect(qr).not.toBeChecked()
    expect(card).not.toBeChecked()
    // Nothing starts until a method is chosen.
    expect(within(dialog).getByRole('button', { name: 'Continue to payment' })).toBeDisabled()

    await userEvent.click(qr)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Continue to payment' }))
    expect(billing.startCheckout).toHaveBeenCalledWith('basic', 'qr_wallet')
  })

  it('starts a card checkout for Premium', async () => {
    billing.fetchClinicBilling.mockResolvedValue(billingWith({ planCode: 'premium' }))
    billing.startCheckout.mockReturnValue(new Promise(() => {}))
    renderAt()
    await userEvent.click(await screen.findByRole('button', { name: 'Pay now' }))
    await userEvent.click(screen.getByRole('radio', { name: /Credit \/ Debit Card/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Continue to payment' }))
    expect(billing.startCheckout).toHaveBeenCalledWith('premium', 'card')
  })

  it('says the new month starts when the current one ends', async () => {
    billing.fetchClinicBilling.mockResolvedValue(billingWith())
    renderAt()
    await userEvent.click(await screen.findByRole('button', { name: 'Pay now' }))
    expect(screen.getByRole('dialog')).toHaveTextContent(/added after your current period ends/i)
  })

  it('is offered during a complimentary month and says the free days are kept', async () => {
    billing.fetchClinicBilling.mockResolvedValue(billingWith({ planCode: 'premium', complimentary: true }))
    billing.startCheckout.mockReturnValue(new Promise(() => {}))
    renderAt()
    await userEvent.click(await screen.findByRole('button', { name: 'Pay now' }))
    const dialog = screen.getByRole('dialog', { name: /pay for the next month of premium/i })
    expect(dialog).toHaveTextContent(/added after your complimentary month ends/i)
    expect(dialog).toHaveTextContent(/Complimentary until/)
    expect(screen.queryByRole('button', { name: /Renew for one more month/ })).toBeNull()
    await userEvent.click(within(dialog).getByRole('radio', { name: /QR \/ E-Wallet/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Continue to payment' }))
    expect(billing.startCheckout).toHaveBeenCalledWith('premium', 'qr_wallet')
  })

  it('shows the server’s refusal, such as a payment already in progress', async () => {
    billing.fetchClinicBilling.mockResolvedValue(billingWith())
    billing.startCheckout.mockRejectedValue(new Error('A payment is already in progress.'))
    renderAt()
    await userEvent.click(await screen.findByRole('button', { name: 'Pay now' }))
    await userEvent.click(screen.getByRole('radio', { name: /QR \/ E-Wallet/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Continue to payment' }))
    expect(await screen.findByText('A payment is already in progress.')).toBeInTheDocument()
  })

  it('goes to the demo checkout with the chosen method when the simulator is on', async () => {
    availability.demo = true
    billing.fetchDemoCheckoutAvailable.mockResolvedValue(true)
    billing.fetchClinicBilling.mockResolvedValue(billingWith())
    renderAt()
    await userEvent.click(await screen.findByRole('button', { name: 'Pay now' }))
    await userEvent.click(screen.getByRole('radio', { name: /Credit \/ Debit Card/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Continue to payment' }))
    expect(await screen.findByTestId('location')).toHaveTextContent('/admin/settings/checkout?plan=basic&method=card')
    expect(billing.startCheckout).not.toHaveBeenCalled()
  })

  it('replaces the plan card’s "Renew for one more month"', async () => {
    billing.fetchClinicBilling.mockResolvedValue(billingWith())
    renderAt()
    await screen.findByRole('button', { name: 'Pay now' })
    expect(screen.queryByRole('button', { name: /Renew for one more month/ })).toBeNull()
  })

  it.each([
    ['Free', { planCode: 'free', periodEnd: null }],
    ['Enterprise', { planCode: 'enterprise', periodEnd: null }],
  ])('is not offered on %s', async (_, over) => {
    billing.fetchClinicBilling.mockResolvedValue(billingWith(over))
    renderAt()
    await screen.findByRole('list', { name: 'Plans' })
    expect(screen.queryByRole('button', { name: 'Pay now' })).toBeNull()
  })

  it('is not offered when no way to pay is switched on', async () => {
    availability.checkout = false
    billing.fetchClinicBilling.mockResolvedValue(billingWith())
    renderAt()
    await screen.findByRole('list', { name: 'Plans' })
    expect(screen.queryByRole('button', { name: 'Pay now' })).toBeNull()
  })
})

describe('after paying', () => {
  it('shows the confirmed payment, the new renewal date and the payment record', async () => {
    const pending = {
      paymentId: 'p-1',
      planName: 'Basic',
      amountCentavos: 99900,
      status: 'pending',
      createdAt: '2026-12-03T00:00:00Z',
      paidAt: null,
      livemode: false,
      source: 'paymongo',
    }
    billing.fetchClinicBilling.mockResolvedValueOnce({ ...billingWith(), payments: [pending] })
    billing.fetchClinicBilling.mockResolvedValue({
      ...billingWith({ periodEnd: '2027-10-29T00:00:00Z' }),
      payments: [{ ...pending, status: 'paid', paidAt: '2026-12-03T00:05:00Z' }],
    })
    billing.confirmCheckout.mockResolvedValue('paid')
    renderAt('/admin/settings?billing=success')

    expect(await screen.findByText(/Payment successful/)).toBeInTheDocument()
    expect(billing.confirmCheckout).toHaveBeenCalledWith('check', 'p-1')
    expect(await screen.findByText(/Next renewal: 29 October 2027/)).toBeInTheDocument()
    const payments = screen.getByRole('list', { name: 'Recent payments' })
    expect(within(payments).getByText('Paid')).toBeInTheDocument()
  })
})
