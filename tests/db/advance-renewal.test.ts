import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestDatabase, type TestDatabase } from './helpers/database'
import { seedFixture, type Fixture } from './helpers/fixtures'

/**
 * Pay Now (Clinic Admin -> System Settings -> Subscription) renews the
 * clinic's current paid plan in advance. It is the existing same-plan branch
 * of billing_apply_paid_checkout (migration 68), pinned here because Pay Now
 * relies on every part of it:
 *
 *   - the running subscription is kept: same row, same period start;
 *   - the payment buys the NEXT month, from the current period end, however
 *     early it is paid - no paid time is lost;
 *   - one active subscription, always;
 *   - a repeated confirmation changes nothing; a failed or cancelled checkout
 *     changes nothing;
 *   - two checkouts opened side by side and both paid buy two months, each
 *     payment applied exactly once.
 */

let database: TestDatabase
let fx: Fixture
let clinicId: string
let seq = 0
const next = (prefix: string) => `${prefix}adv${(++seq).toString().padStart(6, '0')}`

type Sub = { subscription_id: string; plan_code: string; start: string; end: string; complimentary: boolean }

const active = async (): Promise<Sub[]> =>
  database.asService<Sub>(
    `select subscription_id, plan_code, subscription_period_start::text as start,
            subscription_period_end::text as "end", subscription_complimentary as complimentary
       from public.clinic_subscription where clinic_id = $1 and subscription_status = 'active'`,
    [clinicId],
  )

const checkout = async (plan = 'basic') => {
  const checkoutId = next('cs_test')
  const [row] = await database.asService<{ amount: string }>(
    `select payment_amount_centavos as amount from public.billing_record_checkout($1, $2, $3, null)`,
    [fx.adminUserId, plan, checkoutId],
  )
  return { checkoutId, amount: Number(row!.amount) }
}

const pay = async (c: { checkoutId: string; amount: number }, paymentId = next('pay_test')) => {
  const [row] = await database.asService<{ r: string }>(
    `select public.billing_apply_paid_checkout($1, $2, $3, 'PHP', now()) as r`,
    [c.checkoutId, paymentId, c.amount],
  )
  return row!.r
}

beforeAll(async () => {
  database = await createTestDatabase()
  fx = await seedFixture(database)
  clinicId = (
    await database.asService<{ clinic_id: string }>('select clinic_id from public.admin where user_id = $1', [fx.adminUserId])
  )[0]!.clinic_id
})

afterAll(async () => {
  await database.close()
})

/** A Basic subscription paid a while ago, with 20 days still to run. */
beforeEach(async () => {
  await database.asService(`delete from public.subscription_payment`)
  await database.asService(`delete from public.clinic_subscription where clinic_id = $1`, [clinicId])
  await database.asService(
    `insert into public.clinic_subscription
       (clinic_id, plan_code, subscription_status, subscription_billing_interval,
        subscription_period_start, subscription_period_end)
     values ($1, 'basic', 'active', 'month', now() - interval '10 days', now() + interval '20 days')`,
    [clinicId],
  )
})

describe('paying early for the current plan', () => {
  it('keeps the running subscription and adds the next month after its end', async () => {
    const [before] = await active()
    expect(await pay(await checkout())).toBe('activated')

    const after = await active()
    expect(after).toHaveLength(1)
    expect(after[0]!.subscription_id).toBe(before!.subscription_id)
    expect(after[0]!.start).toBe(before!.start)
    const [{ months }] = await database.asService<{ months: number }>(
      `select extract(month from age($1::timestamptz, $2::timestamptz))::int as months`,
      [after[0]!.end, before!.end],
    )
    expect(months).toBe(1)
  })

  it('takes the price from the database, not the browser', async () => {
    const [before] = await active()
    const c = await checkout()
    expect(c.amount).toBe(99900)
    expect(await pay({ ...c, amount: 100 })).toBe('amount_mismatch')
    expect(await active()).toEqual([before])
  })

  it('applies a repeated confirmation of the same payment once', async () => {
    const c = await checkout()
    const paymentId = next('pay_test')
    expect(await pay(c, paymentId)).toBe('activated')
    const [once] = await active()
    expect(await pay(c, paymentId)).toBe('duplicate')
    expect(await active()).toEqual([once])
  })

  it('changes nothing when the checkout fails or is cancelled', async () => {
    const [before] = await active()
    const failed = await checkout()
    const cancelled = await checkout()
    await database.asService(`select public.billing_mark_unpaid($1, null, 'failed')`, [failed.checkoutId])
    await database.asService(`select public.billing_mark_unpaid($1, null, 'cancelled')`, [cancelled.checkoutId])
    expect(await active()).toEqual([before])
  })

  it('applies two checkouts opened side by side once each: two months, one subscription', async () => {
    const [before] = await active()
    const first = await checkout()
    const second = await checkout()
    expect(await pay(first)).toBe('activated')
    expect(await pay(second)).toBe('activated')
    expect(await pay(second)).toBe('duplicate')

    const after = await active()
    expect(after).toHaveLength(1)
    const [{ months }] = await database.asService<{ months: number }>(
      `select extract(month from age($1::timestamptz, $2::timestamptz))::int as months`,
      [after[0]!.end, before!.end],
    )
    expect(months).toBe(2)
  })

  it('never marks the paid period complimentary', async () => {
    expect(await pay(await checkout())).toBe('activated')
    expect((await active())[0]!.complimentary).toBe(false)
  })
})
