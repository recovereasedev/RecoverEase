import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Migration 74's structured links: a notification about an announcement or
 * an appointment opens it, from its stored id - never from its text.
 */

const state = vi.hoisted(() => ({ notifications: [] as unknown[], markRead: vi.fn() }))

vi.mock('@/features/notifications/hooks', () => ({
  useNotifications: () => ({ data: state.notifications, isPending: false, error: null, refetch: vi.fn() }),
  useMarkNotificationRead: () => ({ mutateAsync: state.markRead, isPending: false }),
  useMarkAllNotificationsRead: () => ({ mutate: vi.fn(), isPending: false }),
}))

// The doctor's send-a-notification form is not what this is about.
vi.mock('@/features/notifications/components/send-patient-notification', () => ({
  SendPatientNotification: () => null,
}))

const { NotificationsPage } = await import('@/features/notifications/pages/notifications-page')
const { notificationDestination } = await import('@/features/notifications/destination')

function notification(overrides: Record<string, unknown>) {
  return {
    notification_id: 'n-1',
    user_id: 'u-1',
    chat_session_id: null,
    notification_type: 'general',
    notification_message: 'Hello',
    notification_is_read: false,
    notification_created_at: '2026-12-03T01:00:00Z',
    notification_source: null,
    notification_announcement_id: null,
    notification_appointment_id: null,
    chat_session: null,
    ...overrides,
  }
}

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <NotificationsPage />
    </MemoryRouter>,
  )

const row = (text: string) => within(screen.getByText(text).closest('li') as HTMLElement)

beforeEach(() => {
  state.markRead.mockReset()
  state.markRead.mockResolvedValue(undefined)
})

describe('notificationDestination', () => {
  it('opens an announcement for a patient', () => {
    expect(
      notificationDestination(notification({ notification_announcement_id: 'ann-1' }) as never, 'patient'),
    ).toEqual({ path: '/patient/announcements/ann-1', label: 'View announcement' })
  })

  it('opens the appointment, in the reader’s own portal', () => {
    const n = notification({ notification_type: 'appointment', notification_appointment_id: 'ap-1' }) as never
    expect(notificationDestination(n, 'patient')).toEqual({
      path: '/patient/appointments?appointment=ap-1',
      label: 'View appointment',
    })
    expect(notificationDestination(n, 'doctor')).toEqual({
      path: '/doctor/appointments?appointment=ap-1',
      label: 'View appointment',
    })
  })

  it('has no destination for a plain message, or for an administrator', () => {
    expect(notificationDestination(notification({}) as never, 'patient')).toBeNull()
    expect(
      notificationDestination(notification({ notification_appointment_id: 'ap-1' }) as never, 'admin'),
    ).toBeNull()
  })
})

describe('the notifications page', () => {
  it('links an announcement notification to the announcement, and marks it read on opening', () => {
    state.notifications = [
      notification({
        notification_type: 'announcement',
        notification_message: 'Clinic closed Friday: The clinic is closed.',
        notification_announcement_id: 'ann-1',
      }),
    ]
    renderAt('/patient/notifications')

    const link = row('Clinic closed Friday: The clinic is closed.').getByRole('link', { name: /view announcement/i })
    expect(link).toHaveAttribute('href', '/patient/announcements/ann-1')
    fireEvent.click(link)
    expect(state.markRead).toHaveBeenCalled()
  })

  it('links an appointment request to the appointment', () => {
    state.notifications = [
      notification({
        notification_type: 'appointment',
        notification_message: 'Alice Santos asked for an appointment.',
        notification_appointment_id: 'ap-9',
      }),
    ]
    renderAt('/doctor/notifications')
    expect(row('Alice Santos asked for an appointment.').getByRole('link', { name: /view appointment/i })).toHaveAttribute(
      'href',
      '/doctor/appointments?appointment=ap-9',
    )
  })
})
