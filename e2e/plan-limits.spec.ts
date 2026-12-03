import { expect, IDS, test } from './support/fixtures'

/**
 * Plan limits and Enterprise requests in the browser (migrations 71 and 72).
 *
 * The stub answers as the database would after its own checks - the limits,
 * the per-clinic lock and who may read each conversation are tested against
 * the migrations in tests/db/subscription-plan-limits.test.ts. What is proven
 * here is the screen: the Add buttons it disables and why, and the requests
 * the Enterprise pop-up sends.
 */

const PLANS = [
  { plan_code: 'free', plan_name: 'Free', plan_price_centavos: 0, plan_billing_interval: 'forever', plan_sort_order: 1, plan_max_clinic_admins: 1, plan_max_active_doctors: 1, plan_max_active_patients: 10 },
  { plan_code: 'basic', plan_name: 'Basic', plan_price_centavos: 99900, plan_billing_interval: 'month', plan_sort_order: 2, plan_max_clinic_admins: 2, plan_max_active_doctors: 5, plan_max_active_patients: 50 },
  { plan_code: 'premium', plan_name: 'Premium', plan_price_centavos: 249900, plan_billing_interval: 'month', plan_sort_order: 3, plan_max_clinic_admins: 5, plan_max_active_doctors: 15, plan_max_active_patients: 250 },
  { plan_code: 'enterprise', plan_name: 'Enterprise', plan_price_centavos: null, plan_billing_interval: 'custom', plan_sort_order: 4, plan_max_clinic_admins: null, plan_max_active_doctors: null, plan_max_active_patients: null },
]

const BILLING = {
  subscription_plan: PLANS,
  clinic_subscription: [
    {
      subscription_id: 'sub-free',
      clinic_id: IDS.clinic,
      plan_code: 'free',
      subscription_status: 'active',
      subscription_period_start: '2026-10-01T00:00:00Z',
      subscription_period_end: null,
      subscription_agreed_price_centavos: null,
      subscription_complimentary: false,
    },
  ],
  subscription_payment: [],
}

const FULL = {
  plan_code: 'free',
  plan_name: 'Free',
  limits: { clinic_admins: 1, active_doctors: 1, active_patients: 10 },
  usage: { clinic_admins: 1, active_doctors: 2, active_patients: 10 },
  can_add: { clinic_admin: false, doctor: false, patient: false },
  over_limit: true,
}

test.describe('plan limits', () => {
  test('a Clinic Admin at the limit cannot register a doctor, and is told why', async ({ page, signInAs }) => {
    const stub = await signInAs('admin')
    stub.setRpcResult('my_clinic_plan_usage', FULL)
    await page.goto('/admin/doctors')

    await expect(page.getByRole('button', { name: /Register a doctor/ })).toBeDisabled()
    await expect(page.getByText('Plan limit reached')).toBeVisible()
    await expect(page.getByText(/Your Free plan allows 1 active doctor/)).toBeVisible()
    await expect(page.getByText(/nobody is removed/)).toBeVisible()
  })

  test('a doctor at the limit cannot register a patient', async ({ page, signInAs }) => {
    const stub = await signInAs('doctor')
    stub.setRpcResult('my_clinic_plan_usage', FULL)
    await page.goto('/doctor/patients')

    await expect(page.getByRole('button', { name: /Register a patient/ })).toBeDisabled()
    await expect(page.getByText(/Ask your Clinic Admin to upgrade/)).toBeVisible()
  })

  test('with room, the button works and the count is shown', async ({ page, signInAs }) => {
    const stub = await signInAs('admin')
    stub.setRpcResult('my_clinic_plan_usage', {
      ...FULL,
      plan_code: 'basic',
      plan_name: 'Basic',
      limits: { clinic_admins: 2, active_doctors: 5, active_patients: 50 },
      can_add: { clinic_admin: true, doctor: true, patient: true },
      over_limit: false,
    })
    await page.goto('/admin/doctors')

    await expect(page.getByRole('button', { name: /Register a doctor/ })).toBeEnabled()
    await expect(page.getByText('Basic plan: 2 of 5 active doctors.')).toBeVisible()
  })
})

test.describe('Enterprise requests', () => {
  test('a Clinic Admin writes to RecoverEase from the Enterprise plan, sending only the message', async ({
    page,
    signInAs,
  }) => {
    const stub = await signInAs('admin', BILLING)
    const sent: unknown[] = []
    stub.setRpcHandler('clinic_admin_send_enterprise_message', (args) => {
      sent.push(args)
      return {
        result: {
          inquiry_id: 'inq-1',
          clinic_id: 'c-1',
          clinic_name: 'Harborview',
          status: 'new',
          created_at: '2026-11-29T00:00:00Z',
          last_message_at: '2026-11-29T00:00:00Z',
          unread: 0,
          messages: [
            {
              message_id: 'm-1',
              sender_role: 'clinic_admin',
              sender_name: 'Ada Reyes',
              body: String(args.p_body),
              created_at: '2026-11-29T00:00:00Z',
            },
          ],
        },
      }
    })
    await page.goto('/admin/settings')

    // Each plan card lists its limits.
    await expect(page.getByRole('list', { name: 'Basic limits' })).toContainText('5 active doctors')
    await page.getByRole('button', { name: 'Contact us' }).click()
    const dialog = page.getByRole('dialog', { name: 'Enterprise: talk to RecoverEase' })
    await dialog.getByLabel(/Your Enterprise request/).fill('We have 3 branches and about 20 doctors.')
    await dialog.getByRole('button', { name: 'Send' }).click()

    await expect(dialog.getByText('We have 3 branches and about 20 doctors.')).toBeVisible()
    expect(sent).toEqual([{ p_body: 'We have 3 branches and about 20 doctors.' }])
  })
})
