import type { ClinicRole } from '@/features/auth/types'
import type { Tables } from '@/types/database.types'

/** Where a notification opens, from the ids it stores (migration 74). */
export type NotificationDestination = { path: string; label: string }

/**
 * The announcement or appointment a notification is about, in the reader's
 * own portal. Read from the structured ids only - never from the message
 * text. An administrator's inbox has no appointment or announcement screens
 * to open, so nothing links there.
 */
export function notificationDestination(
  notification: Pick<Tables<'notification'>, 'notification_announcement_id' | 'notification_appointment_id'>,
  role: ClinicRole,
): NotificationDestination | null {
  if (notification.notification_announcement_id && role === 'patient') {
    return {
      path: `/patient/announcements/${notification.notification_announcement_id}`,
      label: 'View announcement',
    }
  }
  if (notification.notification_appointment_id && (role === 'patient' || role === 'doctor')) {
    return {
      path: `/${role}/appointments?appointment=${notification.notification_appointment_id}`,
      label: 'View appointment',
    }
  }
  return null
}
