import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Settings -> Subscription: Request Basic / Request Premium (migration 73).
 * The data layer is replaced; tests/db/plan-requests.test.ts covers what the
 * database allows, assigns and refuses.
 */

const billing = vi.hoisted(() => ({
  fetchClinicBilling: vi.fn(),
  chooseFreePlan: vi.fn(),
  startCheckout: vi.fn(),
  confirmCheckout: vi.fn(),
  fetchDemoCheckoutAvailable: vi.fn(),
}))
const requests = vi.hoisted(() => ({
  fetchMyPlanRequests: vi.fn(),
  requestPlan: vi.fn(),
  withdrawPlanRequest: vi.fn(),
}))
const switches = vi.hoisted(() => ({ demo: false, paymongo: false }))

vi.mock('@/features/billing/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/billing/api')>()),
  ...billing,
}))
vi.mock('@/features/billing/plan-requests-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/billing/plan-requests-api')>()),
  ...requests,
}))
vi.mock('@/features/billing/availability', () => ({
  isOnlineCheckoutEnabled: () => switches.paymongo,
  isDemoPaymentSimulatorEnabled: () => switches.demo,
}))
vi.mock('@/features/auth/use-query-keys', async () => {
  const { queryKeysFor } = await import('@/lib/query-keys')
  return { useQueryKeys: () => queryKeysFor('user-1') }
})

const { ClinicSubscriptionSection } = await import('@/features/billing/components/clinic-subscription-section')
const { parsePlanRequest } = await import('@/features/billing/plan-requests-api')

const PLANS = [
  { code: 'free', name: 'Free', priceCentavos: 0, billingInterval: 'forever', limits: { clinicAdmins: 1, activeDoctors: 1, activePatients: 10 } },
  { code: 'basic', name: 'Basic', priceCentavos: 99900, billingInterval: 'month', limits: { clinicAdmins: 2, activeDoctors: 5, activePatients: 50 } },
  { code: 'premium', name: 'Premium', priceCentavos: 249900, billingInterval: 'month', limits: { clinicAdmins: 5, activeDoctors: 15, activePatients: 250 } },
  { code: 'enterprise', name: 'Enterprise', priceCentavos: null, billingInterval: 'custom', limits: { clinicAdmins: null, activeDoctors: null, activePatients: null } },
]
const current = (planCode: string, extra: Record<string, unknown> = {}) => ({
  plans: PLANS,
  current: {
    planCode,
    status: 'active',
    periodStart: '2026-12-01T00:00:00Z',
    periodEnd: planCode === 'free' ? null : '2099-01-01T00:00:00Z',
    agreedPriceCentavos: null,
    complimentary: false,
    ...extra,
  },
  payments: [],
})
const request = (over: Record<string, unknown> = {}) =>
  parsePlanRequest({
    request_id: 'r1',
    clinic_id: 'c1',
    clinic_name: 'Clinic',
    requested_plan_code: 'basic',
    current_plan_code: 'free',
    message: null,
    status: 'pending',
    requested_at: '2026-12-03T01:00:00Z',
    decided_at: null,
    response: null,
    withdrawn_at: null,
    ...over,
  })!

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/admin/settings']}>
        <ClinicSubscriptionSection />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const card = async (name: string) =>
  (await screen.findByRole('heading', { name, level: 3 })).closest('li') as HTMLElement

beforeAll(() => {
  // jsdom has no <dialog> modal API.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  switches.demo = false
  switches.paymongo = false
  billing.fetchClinicBilling.mockResolvedValue(current('free'))
  billing.fetchDemoCheckoutAvailable.mockResolvedValue(false)
  requests.fetchMyPlanRequests.mockResolvedValue([])
})

describe('the plan cards', () => {
  it('offers Request Basic and Request Premium instead of the "not available" sentence', async () => {
    renderPage()
    expect(await within(await card('Basic')).findByRole('button', { name: 'Request Basic' })).toBeInTheDocument()
    expect(within(await card('Premium')).getByRole('button', { name: 'Request Premium' })).toBeInTheDocument()
    expect(screen.queryByText(/Online payment is not available yet/)).toBeNull()
    // Enterprise keeps Contact us; Free keeps its current-plan indicator.
    expect(within(await card('Enterprise')).getByRole('button', { name: /Contact us/ })).toBeInTheDocument()
    expect(within(await card('Free')).getByText('Current plan')).toBeInTheDocument()
    // Each card shows its price and limits.
    const basic = await card('Basic')
    expect(within(basic).getByText('₱999.00 / month')).toBeInTheDocument()
    expect(within(basic).getByText('5 active doctors')).toBeInTheDocument()
  })

  it('keeps Subscribe and adds Request beside it where the simulator is on', async () => {
    switches.demo = true
    billing.fetchDemoCheckoutAvailable.mockResolvedValue(true)
    renderPage()
    const basic = await card('Basic')
    expect(await within(basic).findByRole('link', { name: 'Subscribe to Basic' })).toBeInTheDocument()
    expect(within(basic).getByRole('button', { name: 'Request Basic' })).toBeInTheDocument()
  })

  it('offers another free month of a complimentary plan the clinic is on', async () => {
    billing.fetchClinicBilling.mockResolvedValue(current('basic', { complimentary: true }))
    renderPage()
    expect(await within(await card('Basic')).findByRole('button', { name: 'Request a free month' })).toBeInTheDocument()
  })

  it('puts Pay now beside the free-month request on a complimentary plan, so the clinic can choose', async () => {
    switches.demo = true
    billing.fetchDemoCheckoutAvailable.mockResolvedValue(true)
    billing.fetchClinicBilling.mockResolvedValue(current('premium', { complimentary: true }))
    renderPage()
    const premium = await card('Premium')
    const pay = await within(premium).findByRole('button', { name: 'Pay now' })
    expect(within(premium).getByRole('button', { name: 'Request a free month' })).toBeInTheDocument()
    expect(premium).toHaveTextContent(/Pay to keep Premium as a paid plan, or ask the Super Admin for another free month/)
    await userEvent.click(pay)
    expect(screen.getByRole('dialog', { name: 'Pay for the next month of Premium' })).toBeInTheDocument()
  })

  it('offers only the free-month request on a complimentary plan when no way to pay is on', async () => {
    billing.fetchClinicBilling.mockResolvedValue(current('premium', { complimentary: true }))
    renderPage()
    const premium = await card('Premium')
    expect(await within(premium).findByRole('button', { name: 'Request a free month' })).toBeInTheDocument()
    expect(within(premium).queryByRole('button', { name: 'Pay now' })).toBeNull()
  })

  it('offers no request while a paid plan is running', async () => {
    billing.fetchClinicBilling.mockResolvedValue(current('basic'))
    renderPage()
    await card('Basic')
    await waitFor(() => expect(requests.fetchMyPlanRequests).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: /^Request / })).toBeNull()
  })
})

describe('the request dialog', () => {
  it('shows the plans, price, limits and the no-charge sentence, then sends the request', async () => {
    const user = userEvent.setup()
    requests.requestPlan.mockResolvedValue(request({ message: 'Second room opening.' }))
    renderPage()
    await user.click(await within(await card('Basic')).findByRole('button', { name: 'Request Basic' }))

    const dialog = await screen.findByRole('dialog', { name: 'Request Basic' })
    expect(within(dialog).getByText('Free')).toBeInTheDocument()
    expect(within(dialog).getByText('Basic')).toBeInTheDocument()
    expect(within(dialog).getByText('₱999.00 / month')).toBeInTheDocument()
    expect(within(dialog).getByText('2 Clinic Admins')).toBeInTheDocument()
    expect(within(dialog).getByText('5 active doctors')).toBeInTheDocument()
    expect(within(dialog).getByText('50 active patients')).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Submitting this request does not charge your clinic. The Super Admin must review and approve it.',
      ),
    ).toBeInTheDocument()

    await user.type(within(dialog).getByLabelText(/Message to the Super Admin/), 'Second room opening.')
    requests.fetchMyPlanRequests.mockResolvedValue([request({ message: 'Second room opening.' })])
    await user.click(within(dialog).getByRole('button', { name: 'Submit request' }))

    expect(requests.requestPlan).toHaveBeenCalledWith('basic', 'Second room opening.')
    expect(await screen.findByText('Pending review')).toBeInTheDocument()
  })

  it('shows the database refusal and keeps the dialog open', async () => {
    const user = userEvent.setup()
    requests.requestPlan.mockRejectedValue(new Error('Your clinic already has a plan request waiting for review'))
    renderPage()
    await user.click(await within(await card('Premium')).findByRole('button', { name: 'Request Premium' }))
    const dialog = await screen.findByRole('dialog', { name: 'Request Premium' })
    await user.click(within(dialog).getByRole('button', { name: 'Submit request' }))
    expect(await within(dialog).findByText('Your clinic already has a plan request waiting for review')).toBeInTheDocument()
  })
})

describe('the request status', () => {
  it('shows a pending request, hides the Request buttons and lets it be withdrawn', async () => {
    const user = userEvent.setup()
    requests.fetchMyPlanRequests.mockResolvedValue([request({ requested_plan_code: 'premium' })])
    requests.withdrawPlanRequest.mockResolvedValue(request({ status: 'withdrawn', withdrawn_at: '2026-12-03T02:00:00Z' }))
    renderPage()

    const status = await screen.findByRole('region', { name: 'Plan request' })
    expect(within(status).getByText('Pending review')).toBeInTheDocument()
    expect(within(status).getByText(/Premium/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Request / })).toBeNull()
    expect(within(await card('Basic')).getByText('A plan request is waiting for review.')).toBeInTheDocument()

    requests.fetchMyPlanRequests.mockResolvedValue([])
    await user.click(within(status).getByRole('button', { name: 'Withdraw request' }))
    expect(requests.withdrawPlanRequest).toHaveBeenCalledWith('r1')
    expect(await within(await card('Basic')).findByRole('button', { name: 'Request Basic' })).toBeInTheDocument()
  })

  it("shows a declined request with the Super Admin's response", async () => {
    requests.fetchMyPlanRequests.mockResolvedValue([
      request({ status: 'declined', decided_at: '2026-12-03T03:00:00Z', response: 'Please contact us about patient numbers.' }),
    ])
    renderPage()
    const status = await screen.findByRole('region', { name: 'Plan request' })
    expect(within(status).getByText('Declined')).toBeInTheDocument()
    expect(within(status).getByText('Please contact us about patient numbers.')).toBeInTheDocument()
    // A decided request does not block a new one.
    expect(within(await card('Basic')).getByRole('button', { name: 'Request Basic' })).toBeInTheDocument()
  })

  it('says nothing about a withdrawn request', async () => {
    requests.fetchMyPlanRequests.mockResolvedValue([request({ status: 'withdrawn', withdrawn_at: '2026-12-03T02:00:00Z' })])
    renderPage()
    await card('Basic')
    await waitFor(() => expect(requests.fetchMyPlanRequests).toHaveBeenCalled())
    expect(screen.queryByRole('region', { name: 'Plan request' })).toBeNull()
  })
})

describe('parsePlanRequest', () => {
  it('reads the database row and refuses anything malformed', () => {
    expect(request({ response: 'ok' })).toMatchObject({ requestId: 'r1', requestedPlanCode: 'basic', status: 'pending', response: 'ok' })
    expect(parsePlanRequest(null)).toBeNull()
    expect(parsePlanRequest({ request_id: 'x', requested_plan_code: 'enterprise' })).toBeNull()
  })
})
