import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The Super Admin's Plan requests inbox (migration 73). The data layer is
 * replaced; tests/db/plan-requests.test.ts covers what the database assigns,
 * refuses and counts.
 */

const api = vi.hoisted(() => ({
  fetchPlanRequestInbox: vi.fn(),
  fetchPlanRequestUnreadCount: vi.fn(),
  markPlanRequestsSeen: vi.fn(),
  approvePlanRequest: vi.fn(),
  declinePlanRequest: vi.fn(),
}))

vi.mock('@/features/platform/subscriptions-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/platform/subscriptions-api')>()),
  ...api,
}))
vi.mock('@/features/auth/use-query-keys', async () => {
  const { queryKeysFor } = await import('@/lib/query-keys')
  return { useQueryKeys: () => queryKeysFor('user-1') }
})

const { PlatformPlanRequestsPage } = await import('@/features/platform/pages/platform-plan-requests-page')
const { PlanRequestsUnreadBadge } = await import('@/features/platform/components/plan-requests-unread-badge')
const { parsePlanRequestInbox, PlanRequestDecisionError } = await import('@/features/platform/subscriptions-api')

const row = (over: Record<string, unknown> = {}) => ({
  request_id: 'r1',
  clinic_id: 'c1',
  clinic_name: 'Northside Clinic',
  requested_plan_code: 'premium',
  current_plan_code: 'free',
  message: 'We are adding two doctors.',
  status: 'pending',
  requested_at: '2026-12-03T01:00:00Z',
  decided_at: null,
  response: null,
  withdrawn_at: null,
  seen: false,
  live_plan_code: 'free',
  live_source: 'free',
  live_period_end: null,
  replacement: 'none',
  usage: { clinic_admins: 1, active_doctors: 3, active_patients: 12 },
  requested_limits: { clinic_admins: 5, active_doctors: 15, active_patients: 250 },
  ...over,
})
const inbox = (...rows: Array<Record<string, unknown>>) => parsePlanRequestInbox({ requests: rows, unread_total: 1 })

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/platform/plan-requests']}>
        <PlatformPlanRequestsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const requestCard = async (clinic: string) =>
  (await screen.findByRole('heading', { name: clinic })).closest('article') as HTMLElement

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
  api.fetchPlanRequestInbox.mockResolvedValue(inbox(row()))
  api.markPlanRequestsSeen.mockResolvedValue(undefined)
  api.fetchPlanRequestUnreadCount.mockResolvedValue(0)
})

describe('the inbox', () => {
  it('shows the clinic, plans, date, counts against the requested limits, message and status', async () => {
    renderPage()
    const card = await requestCard('Northside Clinic')
    expect(within(card).getByText('Pending review')).toBeInTheDocument()
    expect(within(card).getByText('Current plan')).toBeInTheDocument()
    expect(within(card).getByText(/^Free/)).toBeInTheDocument()
    expect(within(card).getByText('Premium')).toBeInTheDocument()
    expect(within(card).getByText('3 of 15')).toBeInTheDocument()
    expect(within(card).getByText('12 of 250')).toBeInTheDocument()
    expect(within(card).getByText('We are adding two doctors.')).toBeInTheDocument()
    expect(within(card).getByText(/^Requested .+·/)).toBeInTheDocument()
  })

  it('marks the requests seen once when opened', async () => {
    renderPage()
    await requestCard('Northside Clinic')
    await waitFor(() => expect(api.markPlanRequestsSeen).toHaveBeenCalledTimes(1))
  })

  it('carries no doctor or patient field', () => {
    const parsed = inbox(row({ doctor_name: 'Dr X', patient_name: 'Pat Y' })).requests[0]!
    expect(JSON.stringify(parsed)).not.toMatch(/Dr X|Pat Y|doctor_name|patient_name/)
  })
})

describe('deciding', () => {
  it('approves with the optional response, without replacing anything', async () => {
    const user = userEvent.setup()
    api.approvePlanRequest.mockResolvedValue(undefined)
    renderPage()
    const card = await requestCard('Northside Clinic')
    await user.type(within(card).getByLabelText(/Response to the clinic/), 'Enjoy the month.')
    await user.click(within(card).getByRole('button', { name: 'Approve' }))
    expect(api.approvePlanRequest).toHaveBeenCalledWith('r1', 'Enjoy the month.', false)
  })

  it('asks before replacing a complimentary month, then approves with the confirmation', async () => {
    const user = userEvent.setup()
    api.fetchPlanRequestInbox.mockResolvedValue(
      inbox(row({ live_plan_code: 'basic', live_source: 'complimentary', replacement: 'confirm', live_period_end: '2026-12-20T00:00:00Z' })),
    )
    api.approvePlanRequest.mockResolvedValue(undefined)
    renderPage()
    const card = await requestCard('Northside Clinic')
    await user.click(within(card).getByRole('button', { name: 'Approve' }))
    expect(api.approvePlanRequest).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('dialog', { name: "Replace Northside Clinic's Basic plan?" })
    await user.click(within(dialog).getByRole('button', { name: 'Replace and approve' }))
    expect(api.approvePlanRequest).toHaveBeenCalledWith('r1', '', true)
  })

  it('asks for the confirmation when the database says the plan changed meanwhile', async () => {
    const user = userEvent.setup()
    api.approvePlanRequest.mockRejectedValueOnce(
      new PlanRequestDecisionError('This clinic is on Basic. Confirm that approving should replace it.', 'replace_active_required'),
    )
    renderPage()
    const card = await requestCard('Northside Clinic')
    await user.click(within(card).getByRole('button', { name: 'Approve' }))
    expect(await screen.findByRole('dialog', { name: /^Replace Northside Clinic's/ })).toBeInTheDocument()
  })

  it('never offers Approve over a running paid plan, and explains', async () => {
    api.fetchPlanRequestInbox.mockResolvedValue(
      inbox(row({ live_plan_code: 'basic', live_source: 'paid_test_mode', replacement: 'blocked_paid', live_period_end: '2026-12-20T00:00:00Z' })),
    )
    renderPage()
    const card = await requestCard('Northside Clinic')
    expect(within(card).getByRole('button', { name: 'Approve' })).toBeDisabled()
    expect(within(card).getByText(/paid plan is running/)).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Decline' })).toBeEnabled()
  })

  it('declines with the response', async () => {
    const user = userEvent.setup()
    api.declinePlanRequest.mockResolvedValue(undefined)
    renderPage()
    const card = await requestCard('Northside Clinic')
    await user.type(within(card).getByLabelText(/Response to the clinic/), 'Please write to us first.')
    await user.click(within(card).getByRole('button', { name: 'Decline' }))
    expect(api.declinePlanRequest).toHaveBeenCalledWith('r1', 'Please write to us first.')
  })

  it('shows a decided request with its response and no actions', async () => {
    api.fetchPlanRequestInbox.mockResolvedValue(
      inbox(row({ status: 'declined', decided_at: '2026-12-03T02:00:00Z', response: 'Not this month.' })),
    )
    renderPage()
    const card = await requestCard('Northside Clinic')
    expect(within(card).getByText('Declined')).toBeInTheDocument()
    expect(within(card).getByText('Not this month.')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Approve' })).toBeNull()
  })
})

describe('the navigation badge', () => {
  it('shows the unread count, and nothing at zero', async () => {
    api.fetchPlanRequestUnreadCount.mockResolvedValue(3)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { unmount } = render(
      <QueryClientProvider client={client}>
        <PlanRequestsUnreadBadge />
      </QueryClientProvider>,
    )
    expect(await screen.findByText('3')).toBeInTheDocument()
    expect(screen.getByText(', 3 unread plan requests')).toBeInTheDocument()
    unmount()

    api.fetchPlanRequestUnreadCount.mockResolvedValue(0)
    const empty = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={empty}>
        <PlanRequestsUnreadBadge />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(api.fetchPlanRequestUnreadCount).toHaveBeenCalledTimes(2))
    expect(screen.queryByTestId('plan-requests-unread-badge')).toBeNull()
  })
})
