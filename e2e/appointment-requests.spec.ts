import { expect, IDS, test } from './support/fixtures'

/**
 * Migration 78 in the browser: an appointment is a request until the other
 * side answers it. The stub returns what the database would; who may answer,
 * and what an answer changes, is tests/db/appointment-requests.test.ts.
 */

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

const base = {
  appointment_id: 'ap-req',
  pat_id: IDS.alicePat,
  doc_id: IDS.doctorA,
  appointment_date: inDays(4),
  appointment_status: 'scheduled',
  appointment_created_at: inDays(-1),
  appointment_reminder_sent_at: null,
  appointment_request_responded_by: null,
  appointment_request_responded_at: null,
  patient: { pat_id: IDS.alicePat, pat_first_name: 'Alice', pat_last_name: 'Santos' },
}
const FROM_PATIENT = {
  ...base,
  appointment_request_status: 'pending',
  appointment_requested_by: IDS.aliceUser,
  appointment_request_recipient: 'doctor',
}
const FROM_DOCTOR = {
  ...base,
  appointment_request_status: 'pending',
  appointment_requested_by: IDS.doctorAUser,
  appointment_request_recipient: 'patient',
}

test('a patient’s booking waits for the doctor, who confirms it', async ({ page, signInAs }) => {
  const stub = await signInAs('doctor', { appointment: [FROM_PATIENT] })
  const sent: unknown[] = []
  stub.setRpcHandler('respond_appointment_request', (args) => {
    sent.push(args)
    const row = stub.rowsIn('appointment').find((a) => a['appointment_id'] === args['p_appointment_id'])!
    Object.assign(row, {
      appointment_request_status: 'confirmed',
      appointment_request_responded_by: IDS.doctorAUser,
      appointment_request_responded_at: new Date().toISOString(),
    })
    return { result: row }
  })

  await page.goto('/doctor/appointments')
  const row = page.locator('#appointment-ap-req')
  await expect(row).toContainText('Awaiting your reply')
  await row.getByRole('button', { name: 'Confirm appointment' }).click()

  await expect(row).not.toContainText('Awaiting your reply')
  await expect(row).toContainText('Scheduled')
  expect(sent).toEqual([{ p_appointment_id: 'ap-req', p_decision: 'confirmed' }])
})

test('the patient who asked sees it pending, with nothing to answer', async ({ page, signInAs }) => {
  await signInAs('patient', { appointment: [FROM_PATIENT] })
  await page.goto('/patient/appointments')
  await expect(page.getByText('Awaiting doctor').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Confirm appointment' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Request new time' })).toHaveCount(0)
})

test('a doctor’s booking asks the patient, who can decline it', async ({ page, signInAs }) => {
  const stub = await signInAs('patient', { appointment: [FROM_DOCTOR] })
  const sent: unknown[] = []
  stub.setRpcHandler('respond_appointment_request', (args) => {
    sent.push(args)
    const row = stub.rowsIn('appointment').find((a) => a['appointment_id'] === args['p_appointment_id'])!
    Object.assign(row, { appointment_request_status: 'declined', appointment_status: 'cancelled' })
    return { result: row }
  })

  await page.goto('/patient/appointments')
  await expect(page.getByText('Awaiting your reply').first()).toBeVisible()
  await page.getByRole('button', { name: 'Decline' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Decline this appointment?' })
  await dialog.getByRole('button', { name: 'Decline appointment' }).click()

  await expect(page.getByText('Declined').first()).toBeVisible()
  expect(sent).toEqual([{ p_appointment_id: 'ap-req', p_decision: 'declined' }])
})

test('the doctor’s booking is sent as a request: the doctor sees it awaiting the patient', async ({ page, signInAs }) => {
  await signInAs('doctor', { appointment: [FROM_DOCTOR] })
  await page.goto('/doctor/appointments')
  const row = page.locator('#appointment-ap-req')
  await expect(row).toContainText('Awaiting patient')
  await expect(row.getByRole('button', { name: 'Confirm appointment' })).toHaveCount(0)
})

test('the request notification opens the appointment, marked', async ({ page, signInAs }) => {
  await signInAs('doctor', {
    appointment: [FROM_PATIENT],
    notification: [
      {
        notification_id: 'n-req',
        user_id: IDS.doctorAUser,
        chat_session_id: null,
        notification_type: 'appointment',
        notification_message: 'Alice Santos asked for an appointment.',
        notification_is_read: false,
        notification_created_at: inDays(-1),
        notification_source: 'appointment_request',
        notification_announcement_id: null,
        notification_appointment_id: 'ap-req',
        chat_session: null,
      },
    ],
  })
  await page.goto('/doctor/notifications')
  await page.getByRole('link', { name: /view appointment/i }).click()
  await expect(page).toHaveURL(/\/doctor\/appointments\?appointment=ap-req$/)
  await expect(page.locator('#appointment-ap-req')).toHaveAttribute('data-highlighted', 'true')
})

test('the answer buttons fit a phone screen', async ({ page, signInAs }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await signInAs('patient', { appointment: [FROM_DOCTOR] })
  await page.goto('/patient/appointments')
  await expect(page.getByRole('button', { name: 'Confirm appointment' }).first()).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
})
