import { act, render, renderHook, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Patient Home's Latest Announcement card, the announcement detail page and
 * the realtime subscription that keeps them current.
 */

const state = vi.hoisted(() => ({
  latest: null as unknown,
  one: null as unknown,
  handlers: [] as ((payload: unknown) => void)[],
  filters: [] as unknown[],
  removed: 0,
  subscribed: 0,
}))

vi.mock('@/features/announcements/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/announcements/api')>()),
  fetchLatestAnnouncement: () => Promise.resolve(state.latest),
  fetchAnnouncement: () => Promise.resolve(state.one),
}))

vi.mock('@/lib/supabase/client', () => {
  const channel = {
    on: (_event: string, filter: unknown, handler: (payload: unknown) => void) => {
      state.filters.push(filter)
      state.handlers.push(handler)
      return channel
    },
    subscribe: () => {
      state.subscribed += 1
      return channel
    },
  }
  return {
    supabase: {
      channel: () => channel,
      removeChannel: () => {
        state.removed += 1
        return Promise.resolve('ok')
      },
    },
  }
})

vi.mock('@/features/auth/auth-context', () => ({
  useCurrentUser: () => ({ userId: 'u-1', role: 'patient', profile: { kind: 'patient', patient: { pat_id: 'p-1' } } }),
}))

const { LatestAnnouncementCard } = await import('@/features/announcements/components/latest-announcement-card')
const { AnnouncementDetailPage } = await import('@/features/announcements/pages/announcement-detail-page')
const { useAnnouncementRealtime } = await import('@/features/announcements/realtime')

function announcement(overrides: Record<string, unknown> = {}) {
  return {
    announcement_id: 'ann-1',
    admin_id: 'adm-1',
    doc_id: null,
    super_admin_id: null,
    clinic_id: 'c-1',
    announcement_title: 'Clinic closed Friday',
    announcement_content: 'The clinic is closed this Friday for the holiday. '.repeat(6),
    announcement_published_at: '2026-12-01T02:00:00Z',
    announcement_created_at: '2026-12-01T01:00:00Z',
    doctor: null,
    ...overrides,
  }
}

let client: QueryClient
const wrap = (children: ReactNode, path = '/patient') => (
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
  </QueryClientProvider>
)

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  state.latest = null
  state.one = null
  state.handlers = []
  state.filters = []
  state.removed = 0
  state.subscribed = 0
})

describe('LatestAnnouncementCard', () => {
  it('shows the newest published announcement: title, a short preview and the date, linking to it', async () => {
    state.latest = announcement()
    render(wrap(<LatestAnnouncementCard />))

    const link = await screen.findByRole('link', { name: /clinic closed friday/i })
    expect(link).toHaveAttribute('href', '/patient/announcements/ann-1')
    const preview = screen.getByText(/The clinic is closed this Friday/)
    expect(preview.textContent!.length).toBeLessThanOrEqual(141)
    expect(screen.getByText(/Latest announcement/i)).toBeInTheDocument()
    expect(document.querySelector('time')).toHaveAttribute('dateTime', '2026-12-01T02:00:00Z')
  })

  it('renders nothing at all when there is no announcement', async () => {
    const { container } = render(wrap(<LatestAnnouncementCard />))
    await act(async () => {})
    expect(container).toBeEmptyDOMElement()
  })
})

describe('AnnouncementDetailPage', () => {
  it('shows the whole announcement', async () => {
    state.one = announcement({ announcement_content: 'Full text of the notice.' })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/patient/announcements/ann-1']}>
          <TestRoutes element={<AnnouncementDetailPage />} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('heading', { name: 'Clinic closed Friday' })).toBeInTheDocument()
    expect(screen.getByText('Full text of the notice.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /all announcements/i })).toHaveAttribute('href', '/patient/announcements')
  })

  it('says it is not available when the patient cannot read it', async () => {
    state.one = null
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/patient/announcements/ann-x']}>
          <TestRoutes element={<AnnouncementDetailPage />} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(await screen.findByText(/not available/i)).toBeInTheDocument()
  })
})

describe('useAnnouncementRealtime', () => {
  it('listens for announcement changes, refreshes the announcement queries on one, and unsubscribes on leaving', () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { unmount } = renderHook(() => useAnnouncementRealtime(), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    })

    expect(state.subscribed).toBe(1)
    expect(state.filters).toEqual([
      expect.objectContaining({ schema: 'public', table: 'announcement', event: 'INSERT' }),
      expect.objectContaining({ schema: 'public', table: 'announcement', event: 'UPDATE' }),
    ])

    state.handlers[0]!({ new: { announcement_id: 'ann-2' } })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['u-1', 'announcements'] })

    unmount()
    expect(state.removed).toBe(1)
  })
})

// The detail page reads its id from the route.
function TestRoutes({ element }: { element: ReactNode }) {
  return (
    <Routes>
      <Route path="/patient/announcements/:announcementId" element={element} />
    </Routes>
  )
}
