import { expect, IDS, test } from './support/fixtures'

/**
 * Migration 76 in the browser: Patient Home shows the newest published
 * announcement, it opens in full, and its notification opens it too. Which
 * announcements a patient may read, and who is notified, is the database's
 * (tests/db/announcement-notifications.test.ts); this stub returns what RLS
 * would.
 */

const OLDER = {
  announcement_id: 'ann-old',
  admin_id: IDS.admin,
  doc_id: null,
  super_admin_id: null,
  clinic_id: IDS.clinic,
  announcement_title: 'Clinic hours',
  announcement_content: 'Open 8am to 5pm on weekdays.',
  announcement_published_at: '2026-02-01T00:00:00Z',
  announcement_created_at: '2026-02-01T00:00:00Z',
  doctor: null,
}

const NEWEST = {
  ...OLDER,
  announcement_id: 'ann-new',
  announcement_title: 'Closed on Friday',
  announcement_content: 'The clinic is closed this Friday for the holiday. Appointments move to Monday.',
  announcement_published_at: '2026-02-05T00:00:00Z',
  announcement_created_at: '2026-02-05T00:00:00Z',
}

test('Patient Home shows the newest announcement, and opens it in full', async ({ page, signInAs }) => {
  await signInAs('patient', { announcement: [OLDER, NEWEST] })
  await page.goto('/patient')

  const card = page.getByRole('link', { name: /latest announcement.*closed on friday/i })
  await expect(card).toBeVisible()
  await expect(card).toContainText('The clinic is closed this Friday')
  await expect(page.getByText('Clinic hours')).toHaveCount(0)

  await card.click()
  await expect(page).toHaveURL(/\/patient\/announcements\/ann-new$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Closed on Friday' })).toBeVisible()
  await expect(page.getByText('Appointments move to Monday.')).toBeVisible()
})

test('Patient Home shows no announcement card while there is none', async ({ page, signInAs }) => {
  await signInAs('patient', { announcement: [] })
  await page.goto('/patient')
  await expect(page.getByRole('heading', { name: /today’s progress/i })).toBeVisible()
  await expect(page.getByText(/latest announcement/i)).toHaveCount(0)
})

test('an announcement notification opens that announcement', async ({ page, signInAs }) => {
  await signInAs('patient', {
    announcement: [OLDER, NEWEST],
    notification: [
      {
        notification_id: 'n-ann',
        user_id: IDS.aliceUser,
        chat_session_id: null,
        notification_type: 'announcement',
        notification_message: 'Clinic hours: Open 8am to 5pm on weekdays.',
        notification_is_read: false,
        notification_created_at: '2026-02-01T00:00:00Z',
        notification_source: 'announcement_published',
        notification_announcement_id: 'ann-old',
        notification_appointment_id: null,
        chat_session: null,
      },
    ],
  })
  await page.goto('/patient/notifications')

  await page.getByRole('link', { name: /view announcement/i }).click()
  await expect(page).toHaveURL(/\/patient\/announcements\/ann-old$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Clinic hours' })).toBeVisible()
})

test('the announcement card fits a phone screen', async ({ page, signInAs }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await signInAs('patient', { announcement: [NEWEST] })
  await page.goto('/patient')
  await expect(page.getByRole('link', { name: /latest announcement/i })).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
})
