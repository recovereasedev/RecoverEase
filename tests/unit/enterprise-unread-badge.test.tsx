import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The unread badge beside "Settings" in the Clinic Admin's menu (finding I3).
 *
 * It reads the same Enterprise conversation as the Contact us pop-up, through
 * the same database function, which takes the clinic from the signed-in
 * Clinic Admin. Who may read which conversation is covered against the
 * database in tests/db/subscription-plan-limits.test.ts; here the data layer is
 * replaced.
 */

const auth = vi.hoisted(() => ({ role: 'admin' as 'admin' | 'doctor' | 'patient' | 'super_admin' }))
const enterprise = vi.hoisted(() => ({
  fetchMyEnterpriseThread: vi.fn(),
  sendEnterpriseMessage: vi.fn(),
  markMyEnterpriseThreadRead: vi.fn(async () => undefined),
}))

vi.mock('@/features/billing/enterprise-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/billing/enterprise-api')>()),
  ...enterprise,
}))
vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({ user: { userId: 'u-1', role: auth.role, displayName: 'Ada Reyes' } }),
  useCurrentUser: () => ({ userId: 'u-1', role: auth.role }),
}))

const { parseEnterpriseThread } = await import('@/features/billing/enterprise-api')
const { SidebarNav } = await import('@/components/layout/app-shell')
const { EnterpriseContact } = await import('@/features/billing/components/enterprise-contact')

function renderWith(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/admin']}>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}

const thread = (unread: number) =>
  parseEnterpriseThread({
    inquiry_id: 'inq-1',
    clinic_id: 'c-1',
    clinic_name: 'Harbor Clinic',
    status: 'in_progress',
    created_at: '2026-11-28T00:00:00Z',
    last_message_at: '2026-11-28T01:00:00Z',
    unread,
    messages: [
      { message_id: 'm-1', sender_role: 'clinic_admin', sender_name: 'Ada Reyes', body: 'We need 3 branches.', created_at: '2026-11-28T00:00:00Z' },
      { message_id: 'm-2', sender_role: 'super_admin', sender_name: 'RecoverEase', body: 'Happy to help.', created_at: '2026-11-28T01:00:00Z' },
    ],
  })

const settingsLink = () => screen.getByRole('link', { name: /^Settings/ })

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})

beforeEach(() => {
  auth.role = 'admin'
  enterprise.fetchMyEnterpriseThread.mockReset()
  enterprise.markMyEnterpriseThreadRead.mockClear()
})

describe('the Settings unread badge', () => {
  it('shows the unread count on Settings, and announces it', async () => {
    enterprise.fetchMyEnterpriseThread.mockResolvedValue(thread(2))
    renderWith(<SidebarNav />)

    expect(await screen.findByTestId('enterprise-unread-badge')).toHaveTextContent('2')
    expect(settingsLink()).toHaveAccessibleName('Settings, 2 unread Enterprise replies')
    // Only on Settings.
    expect(screen.getAllByTestId('enterprise-unread-badge')).toHaveLength(1)
  })

  it('says "reply" for one, and caps the visible count at 9+', async () => {
    enterprise.fetchMyEnterpriseThread.mockResolvedValue(thread(1))
    const { unmount } = renderWith(<SidebarNav />)
    await waitFor(() => expect(settingsLink()).toHaveAccessibleName('Settings, 1 unread Enterprise reply'))
    unmount()

    enterprise.fetchMyEnterpriseThread.mockResolvedValue(thread(12))
    renderWith(<SidebarNav />)
    expect(await screen.findByTestId('enterprise-unread-badge')).toHaveTextContent('9+')
    expect(settingsLink()).toHaveAccessibleName('Settings, 12 unread Enterprise replies')
  })

  it('shows nothing with no unread replies, no conversation, or an error', async () => {
    for (const result of [thread(0), null]) {
      enterprise.fetchMyEnterpriseThread.mockResolvedValue(result)
      const { unmount } = renderWith(<SidebarNav />)
      await waitFor(() => expect(enterprise.fetchMyEnterpriseThread).toHaveBeenCalled())
      expect(screen.queryByTestId('enterprise-unread-badge')).not.toBeInTheDocument()
      expect(settingsLink()).toHaveAccessibleName('Settings')
      unmount()
      enterprise.fetchMyEnterpriseThread.mockClear()
    }

    enterprise.fetchMyEnterpriseThread.mockRejectedValue(new Error('permission denied'))
    renderWith(<SidebarNav />)
    await waitFor(() => expect(enterprise.fetchMyEnterpriseThread).toHaveBeenCalled())
    expect(screen.queryByTestId('enterprise-unread-badge')).not.toBeInTheDocument()
  })

  it('is not asked for in any other role', async () => {
    for (const role of ['doctor', 'patient', 'super_admin'] as const) {
      auth.role = role
      const { unmount } = renderWith(<SidebarNav />)
      expect(screen.getAllByRole('link').length).toBeGreaterThan(0)
      unmount()
    }
    expect(enterprise.fetchMyEnterpriseThread).not.toHaveBeenCalled()
  })

  it('clears once the replies are read in the Contact us pop-up', async () => {
    enterprise.fetchMyEnterpriseThread.mockResolvedValue(thread(1))
    const user = userEvent.setup()
    renderWith(
      <>
        <SidebarNav />
        <EnterpriseContact isCurrent={false} />
      </>,
    )

    expect(await screen.findByTestId('enterprise-unread-badge')).toHaveTextContent('1')
    // Reading marks them read; the next read of the conversation has none.
    enterprise.fetchMyEnterpriseThread.mockResolvedValue(thread(0))
    await user.click(await screen.findByRole('button', { name: /Open conversation/ }))

    await waitFor(() => expect(enterprise.markMyEnterpriseThreadRead).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByTestId('enterprise-unread-badge')).not.toBeInTheDocument())
    expect(settingsLink()).toHaveAccessibleName('Settings')
  })
})
