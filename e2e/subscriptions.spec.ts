import type { Page } from '@playwright/test'

import { expect, IDS, test } from './support/fixtures'

/**
 * Subscriptions and PayMongo sandbox checkout (migration 68) in a real
 * browser against the production build, with Supabase and PayMongo stubbed.
 *
 * What the database counts and allows is tests/db/clinic-subscriptions.test.ts;
 * the Edge Functions' rules and the webhook signature are
 * tests/unit/paymongo.test.ts. Here: what the Super Admin and the Clinic
 * Admin see, what the browser sends (a plan name, never an amount or a
 * clinic), and that the page's return from PayMongo is only a cue to ask the
 * server.
 */

const PAYMENT_ID = '0b4b4c1e-1111-4222-8333-444455556666'

const PLANS = [
  { plan_code: 'free', plan_name: 'Free', plan_price_centavos: 0, plan_billing_interval: 'forever', plan_sort_order: 1 },
  { plan_code: 'basic', plan_name: 'Basic', plan_price_centavos: 99900, plan_billing_interval: 'month', plan_sort_order: 2 },
  { plan_code: 'premium', plan_name: 'Premium', plan_price_centavos: 249900, plan_billing_interval: 'month', plan_sort_order: 3 },
  { plan_code: 'enterprise', plan_name: 'Enterprise', plan_price_centavos: null, plan_billing_interval: 'custom', plan_sort_order: 4 },
]

const FREE = {
  subscription_id: 'sub-free',
  clinic_id: IDS.clinic,
  plan_code: 'free',
  subscription_status: 'active',
  subscription_period_start: '2026-10-01T00:00:00Z',
  subscription_period_end: null,
  subscription_agreed_price_centavos: null,
}

const PENDING_PAYMENT = {
  payment_id: PAYMENT_ID,
  clinic_id: IDS.clinic,
  plan_name_snapshot: 'Basic',
  payment_amount_centavos: 99900,
  payment_status: 'pending',
  payment_created_at: '2026-11-27T00:00:00Z',
  payment_paid_at: null,
}

const billingTables = (payments: Record<string, unknown>[] = []) => ({
  subscription_plan: PLANS,
  clinic_subscription: [FREE],
  subscription_payment: payments,
})

/** Answers the checkout function; records what the browser sent it. */
async function stubCheckout(page: Page, reply: (body: Record<string, unknown>) => Record<string, unknown>) {
  const sent: Record<string, unknown>[] = []
  await page.route('**/functions/v1/paymongo-checkout', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } })
      return
    }
    const body = route.request().postDataJSON() as Record<string, unknown>
    sent.push(body)
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(reply(body)),
    })
  })
  return sent
}

test.describe('the Super Admin dashboard', () => {
  test('shows the subscriber total, the four plans and revenue, on a phone too', async ({ page, signInAs }) => {
    await signInAs('super_admin', {}, { mfa: { verifiedFactor: true, aal: 'aal2' } })
    await page.goto('/platform')

    // Phase 3: each figure once - the per-plan counts are the plan bars.
    const band = page.getByLabel('Subscriptions and revenue')
    await expect(band).toContainText('Total subscribers4')
    await expect(band).not.toContainText('Free subscribers')
    await expect(band).toContainText('₱20,997.00')
    await expect(band).toContainText('₱3,498.00 this month')

    const plans = page.getByRole('list', { name: 'Clinics per plan' })
    await expect(plans.getByRole('listitem')).toHaveCount(4)
    await expect(plans).toContainText('Basic · ₱999.00 / month')
    await expect(plans).toContainText('Premium · ₱2,499.00 / month')
    await expect(plans).toContainText('Enterprise · Custom pricing')
    await expect(page.getByRole('list', { name: 'Revenue by plan' })).toContainText('₱17,499.00')
    await expect(page.getByRole('list', { name: 'Revenue by month, last 12 months' })).toContainText('Nov 2026')

    await page.setViewportSize({ width: 375, height: 812 })
    await expect(band).toBeVisible()
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(0)
  })

  test('a clinic role never reaches it', async ({ page, signInAs }) => {
    const stub = await signInAs('admin', billingTables())
    await page.goto('/platform')
    await expect(page).not.toHaveURL(/\/platform/)
    expect(stub.requests).not.toContain('POST rpc/super_admin_subscription_overview')
  })
})

test.describe('the Clinic Admin’s subscription', () => {
  test('shows the four plans and starts a Basic checkout sending only the plan', async ({ page, signInAs }) => {
    await signInAs('admin', billingTables())
    const sent = await stubCheckout(page, () => ({
      checkoutUrl: 'https://checkout.paymongo.com/cs_test_client#stub',
      paymentId: PAYMENT_ID,
    }))
    await page.route('https://checkout.paymongo.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>PayMongo test checkout</h1>' }),
    )

    await page.goto('/admin/settings')
    const plans = page.getByRole('list', { name: 'Plans' })
    await expect(plans.getByRole('heading')).toHaveText(['Free', 'Basic', 'Premium', 'Enterprise'])
    await expect(plans).toContainText('Current plan')
    await expect(plans).toContainText('₱999.00 / month')
    await expect(plans).toContainText('Custom pricing')

    await page.getByRole('button', { name: 'Subscribe to Basic' }).click()
    await expect(page.getByRole('heading', { name: 'PayMongo test checkout' })).toBeVisible()
    expect(sent).toEqual([{ action: 'create', plan: 'basic', method: 'card' }])
  })

  test('recent payments show the status and the PayMongo mode apart, on a phone too', async ({ page, signInAs }) => {
    const paid = (id: string, livemode: boolean, status = 'paid') => ({
      ...PENDING_PAYMENT,
      payment_id: `0b4b4c1e-1111-4222-8333-44445555666${id}`,
      payment_status: status,
      payment_paid_at: status === 'paid' ? '2026-11-27T00:00:00Z' : null,
      payment_livemode: livemode,
    })
    await signInAs('admin', billingTables([paid('1', true), paid('2', false), paid('3', false, 'failed')]))
    await page.goto('/admin/settings')
    const list = page.getByRole('list', { name: 'Recent payments' })
    const rows = list.getByRole('listitem')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('Paid')
    await expect(rows.nth(0).getByTestId('payment-mode')).toHaveText('Payment mode: Live')
    await expect(rows.nth(1).getByTestId('payment-mode')).toHaveText('Payment mode: Sandbox')
    await expect(rows.nth(2)).toContainText('Failed')
    await expect(rows.nth(2).getByTestId('payment-mode')).toHaveText('Payment mode: Sandbox')
    // The screen-reader prefix is hidden; people see just "Live" / "Sandbox".
    await expect(rows.nth(0).getByTestId('payment-mode')).toBeVisible()
    await expect(rows.nth(0).getByText('Payment mode:')).toHaveClass(/sr-only/)

    await page.setViewportSize({ width: 375, height: 812 })
    await expect(rows.nth(1).getByTestId('payment-mode')).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })

  test('starts a Premium checkout', async ({ page, signInAs }) => {
    await signInAs('admin', billingTables())
    const sent = await stubCheckout(page, () => ({ error: 'Online payment is not set up yet' }))
    await page.goto('/admin/settings')
    await page.getByRole('button', { name: 'Subscribe to Premium' }).click()
    await expect(page.getByRole('alert')).toContainText('Online payment is not set up yet')
    expect(sent).toEqual([{ action: 'create', plan: 'premium', method: 'card' }])
  })

  for (const [param, action, status, text] of [
    ['success', 'check', 'paid', 'Payment successful'],
    ['success', 'check', 'failed', 'Payment failed'],
    ['cancelled', 'cancel', 'cancelled', 'Payment cancelled'],
  ] as const) {
    test(`back from PayMongo (${param}): the server says ${status}`, async ({ page, signInAs }) => {
      await signInAs('admin', billingTables([PENDING_PAYMENT]))
      const sent = await stubCheckout(page, () => ({ status }))
      await page.goto(`/admin/settings?billing=${param}`)
      await expect(page.getByText(text, { exact: true })).toBeVisible()
      expect(sent).toEqual([{ action, paymentId: PAYMENT_ID }])
      // The cue is consumed: a reload does not ask again.
      await expect(page).toHaveURL(/\/admin\/settings$/)
    })
  }

  for (const role of ['doctor', 'patient'] as const) {
    test(`a ${role} has no subscription page`, async ({ page, signInAs }) => {
      const stub = await signInAs(role, billingTables())
      await page.goto('/admin/settings')
      await expect(page).not.toHaveURL(/\/admin\/settings/)
      expect(stub.requests.filter((r) => r.includes('subscription'))).toEqual([])
    })
  }
})

test.describe('Pay Now', () => {
  // A paid Basic month with most of a year left: Pay Now does not wait for renewal.
  const RUNNING_BASIC = {
    ...FREE,
    subscription_id: 'sub-basic',
    plan_code: 'basic',
    subscription_period_start: '2026-11-01T00:00:00Z',
    subscription_period_end: '2027-09-30T00:00:00Z',
    subscription_complimentary: false,
  }

  for (const [label, method] of [
    ['QR / E-Wallet', 'qr_wallet'],
    ['Credit / Debit Card', 'card'],
  ] as const) {
    test(`pays the next month ahead with ${label}, sending only the plan and the method`, async ({ page, signInAs }) => {
      await signInAs('admin', { ...billingTables(), clinic_subscription: [RUNNING_BASIC] })
      const sent = await stubCheckout(page, () => ({
        checkoutUrl: 'https://checkout.paymongo.com/cs_test_client#stub',
        paymentId: PAYMENT_ID,
      }))
      await page.route('https://checkout.paymongo.com/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>PayMongo test checkout</h1>' }),
      )
      await page.goto('/admin/settings')
      await page.getByRole('button', { name: 'Pay now' }).click()

      const dialog = page.getByRole('dialog', { name: 'Pay for the next month of Basic' })
      await expect(dialog).toContainText('₱999.00')
      await expect(dialog).toContainText('added after your current period ends')
      await dialog.getByText(label).click()
      await dialog.getByRole('button', { name: 'Continue to payment' }).click()

      await expect(page.getByRole('heading', { name: 'PayMongo test checkout' })).toBeVisible()
      expect(sent).toEqual([{ action: 'create', plan: 'basic', method }])
    })
  }

  test('the method dialog fits a phone screen', async ({ page, signInAs }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await signInAs('admin', { ...billingTables(), clinic_subscription: [RUNNING_BASIC] })
    await page.goto('/admin/settings')
    await page.getByRole('button', { name: 'Pay now' }).click()
    const dialog = page.getByRole('dialog', { name: 'Pay for the next month of Basic' })
    await expect(dialog.getByRole('button', { name: 'Continue to payment' })).toBeVisible()
    const box = await dialog.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(375)
  })

  test('is offered during a complimentary month, paying after it ends', async ({ page, signInAs }) => {
    await signInAs('admin', {
      ...billingTables(),
      clinic_subscription: [{ ...RUNNING_BASIC, plan_code: 'premium', subscription_complimentary: true }],
    })
    const sent = await stubCheckout(page, () => ({
      checkoutUrl: 'https://checkout.paymongo.com/cs_test_client#stub',
      paymentId: PAYMENT_ID,
    }))
    await page.route('https://checkout.paymongo.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>PayMongo test checkout</h1>' }),
    )
    await page.goto('/admin/settings')
    await page.getByRole('button', { name: 'Pay now' }).click()
    const dialog = page.getByRole('dialog', { name: 'Pay for the next month of Premium' })
    await expect(dialog).toContainText('added after your complimentary month ends')
    await dialog.getByText('QR / E-Wallet').click()
    await dialog.getByRole('button', { name: 'Continue to payment' }).click()
    await expect(page.getByRole('heading', { name: 'PayMongo test checkout' })).toBeVisible()
    expect(sent).toEqual([{ action: 'create', plan: 'premium', method: 'qr_wallet' }])
  })

  test('is not offered on Free', async ({ page, signInAs }) => {
    await signInAs('admin', billingTables())
    await page.goto('/admin/settings')
    await expect(page.getByRole('list', { name: 'Plans' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Pay now' })).toHaveCount(0)
  })
})
