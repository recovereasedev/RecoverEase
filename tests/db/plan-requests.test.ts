import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { addClinic, liftSingleClinicGate } from './helpers/clinics'
import { createTestDatabase, type TestDatabase } from './helpers/database'
import { seedFixture, type Fixture } from './helpers/fixtures'
import { assuredSuperAdmin, type Claims } from './helpers/super-admin'

/**
 * Migration 73: a Clinic Admin requests Basic or Premium; the Super Admin
 * approves (migration 71's complimentary month: no payment, never revenue)
 * or declines (nothing changes). One pending request per clinic, each clinic
 * sees only its own, and every write goes through the functions.
 */

const ROLLBACK_73 = 'supabase/rollbacks/20260902100073_plan_requests.down.sql'
const script = (path: string) => readFile(join(process.cwd(), path), 'utf8')

type Request = {
  request_id: string
  clinic_id: string
  clinic_name: string
  requested_plan_code: string
  current_plan_code: string
  message: string | null
  status: string
  requested_at: string
  decided_at: string | null
  response: string | null
  withdrawn_at: string | null
}

let database: TestDatabase
let fx: Fixture
let superAdmin: { userId: string; claims: Claims }
let seq = 0

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const rows = await database.asService<Record<string, unknown>>(sql, params)
  return Object.values(rows[0]!)[0] as T
}

async function account(role: 'admin' | 'doctor' | 'patient'): Promise<string> {
  const email = `${role}.${++seq}@requests.test`
  const id = await one<string>(`insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id`, [email])
  await database.asService(`insert into public.user_account (user_id, user_email, user_role) values ($1, $2, $3)`, [
    id,
    email,
    role,
  ])
  return id
}

async function addAdmin(clinicId: string): Promise<string> {
  const userId = await account('admin')
  await database.asService(
    `insert into public.admin (user_id, admin_first_name, admin_last_name, clinic_id) values ($1, 'Ana', 'Admin', $2)`,
    [userId, clinicId],
  )
  return userId
}

async function addDoctor(clinicId: string): Promise<string> {
  const userId = await account('doctor')
  return one<string>(
    `insert into public.doctor (user_id, doc_first_name, doc_last_name, doc_license_no, clinic_id, doc_is_active)
     values ($1, 'Dan', 'Doctor', $2, $3, true) returning doc_id`,
    [userId, `LIC-R${seq}`, clinicId],
  )
}

/** A clinic with its own Clinic Admin, on Free. */
async function newClinic(name: string): Promise<{ clinic: string; admin: string }> {
  const clinic = await addClinic(database, `${name} ${++seq}`, 'Asia/Manila')
  return { clinic, admin: await addAdmin(clinic) }
}

async function activeSubscription(clinicId: string) {
  const [row] = await database.asService<{
    subscription_id: string
    plan_code: string
    subscription_complimentary: boolean
    subscription_assigned_by_user_id: string | null
    subscription_period_start: string
    subscription_period_end: string | null
  }>(
    `select subscription_id, plan_code, subscription_complimentary, subscription_assigned_by_user_id,
            subscription_period_start, subscription_period_end
       from public.clinic_subscription where clinic_id = $1 and subscription_status = 'active'`,
    [clinicId],
  )
  return row!
}

async function request(adminUserId: string, plan: string, message: string | null = null): Promise<Request> {
  const [row] = await database.asUser<{ r: Request }>(adminUserId, 'select public.clinic_admin_request_plan($1, $2) as r', [
    plan,
    message,
  ])
  return row!.r
}

const withdraw = async (adminUserId: string, id: string) =>
  (await database.asUser<{ r: Request }>(adminUserId, 'select public.clinic_admin_withdraw_plan_request($1) as r', [id]))[0]!.r

const approve = async (id: string, response: string | null = null, replaceActive = false) =>
  (
    await database.asClaims<{ r: Request }>(
      superAdmin.claims,
      'select public.super_admin_approve_plan_request($1, $2, $3) as r',
      [id, response, replaceActive],
    )
  )[0]!.r

const decline = async (id: string, response: string | null = null) =>
  (
    await database.asClaims<{ r: Request }>(
      superAdmin.claims,
      'select public.super_admin_decline_plan_request($1, $2) as r',
      [id, response],
    )
  )[0]!.r

const unread = async () =>
  (await database.asClaims<{ n: number }>(superAdmin.claims, 'select public.super_admin_plan_request_unread_count() as n'))[0]!.n

const inbox = async () =>
  (
    await database.asClaims<{ i: { requests: Array<Record<string, any>>; unread_total: number } }>(
      superAdmin.claims,
      'select public.super_admin_plan_requests() as i',
    )
  )[0]!.i

const revenue = async () =>
  (
    await database.asClaims<{ o: { revenue: { lifetime_centavos: number } } }>(
      superAdmin.claims,
      'select public.super_admin_subscription_overview() as o',
    )
  )[0]!.o.revenue.lifetime_centavos

/** A Basic month paid through the PayMongo sandbox path (migration 68). */
async function payBasic(adminUserId: string) {
  const checkout = `cs_req${(++seq).toString().padStart(6, '0')}`
  await database.asService(`select * from public.billing_record_checkout($1, 'basic', $2, $3)`, [
    adminUserId,
    checkout,
    `pi_${checkout.slice(3)}`,
  ])
  const result = await one<string>(
    `select public.billing_handle_webhook_event($1, 'checkout_session.payment.paid', false, $2, null, $3, 99900, 'PHP', null)`,
    [`evt_req${seq}`, checkout, `pay_req${seq}`],
  )
  expect(result).toBe('activated')
}

beforeAll(async () => {
  database = await createTestDatabase()
  fx = await seedFixture(database)
  await liftSingleClinicGate(database)
  await database.db.exec(`
    alter table public.admin enable trigger zz_admin_plan_limit;
    alter table public.doctor enable trigger zz_doctor_plan_limit;
    alter table public.patient enable trigger zz_patient_plan_limit;
  `)
  superAdmin = await assuredSuperAdmin(database)
})

afterAll(async () => {
  await database?.close()
})

describe('a Clinic Admin requests a plan', () => {
  it('sends a Basic request: pending, from Free, the message trimmed', async () => {
    const { admin } = await newClinic('Basic Asker')
    const sent = await request(admin, 'basic', '  We are opening a second room.  ')
    expect(sent).toMatchObject({
      requested_plan_code: 'basic',
      current_plan_code: 'free',
      status: 'pending',
      message: 'We are opening a second room.',
      decided_at: null,
      response: null,
    })
    const [mine] = await database.asUser<{ r: Request[] }>(admin, 'select public.clinic_admin_plan_requests() as r')
    expect(mine!.r.map((r) => r.request_id)).toEqual([sent.request_id])
  })

  it('sends a Premium request; a blank message is stored as none', async () => {
    const { admin } = await newClinic('Premium Asker')
    expect(await request(admin, 'premium', '   ')).toMatchObject({ requested_plan_code: 'premium', message: null })
  })

  it('refuses a second pending request, and allows a new one after withdrawing', async () => {
    const { admin } = await newClinic('Twice Asker')
    const first = await request(admin, 'basic')
    await expect(request(admin, 'premium')).rejects.toMatchObject({ code: '23505' })
    expect(await withdraw(admin, first.request_id)).toMatchObject({ status: 'withdrawn' })
    await expect(withdraw(admin, first.request_id)).rejects.toMatchObject({ code: '55000' })
    expect((await request(admin, 'premium')).status).toBe('pending')
  })

  it('refuses Free, Enterprise, unknown plans and an overlong message', async () => {
    const { admin } = await newClinic('Odd Asker')
    for (const plan of ['free', 'enterprise', 'gold', null]) {
      await expect(request(admin, plan as string)).rejects.toMatchObject({ code: '23514' })
    }
    await expect(request(admin, 'basic', 'x'.repeat(1001))).rejects.toMatchObject({ code: '23514' })
  })

  it('refuses a request while a paid plan is running: it could never be approved', async () => {
    const { admin } = await newClinic('Paying Asker')
    await payBasic(admin)
    await expect(request(admin, 'premium')).rejects.toMatchObject({ code: '55000', hint: 'paid_subscription_running' })
    await expect(request(admin, 'basic')).rejects.toMatchObject({ code: '55000', hint: 'paid_subscription_running' })
  })
})

describe('each clinic sees only its own requests', () => {
  it('keeps other clinics, doctors, patients and direct writes out', async () => {
    const a = await newClinic('Isolated A')
    const b = await newClinic('Isolated B')
    const sent = await request(a.admin, 'basic', 'Clinic A only')

    expect(await database.asUser(b.admin, 'select * from public.plan_request')).toEqual([])
    const [theirs] = await database.asUser<{ r: Request[] }>(b.admin, 'select public.clinic_admin_plan_requests() as r')
    expect(theirs!.r).toEqual([])
    await expect(withdraw(b.admin, sent.request_id)).rejects.toMatchObject({ code: 'P0002' })

    const own = await database.asUser<{ request_id: string }>(a.admin, 'select request_id from public.plan_request')
    expect(own.map((r) => r.request_id)).toEqual([sent.request_id])

    await expect(request(fx.doctorAUserId, 'basic')).rejects.toMatchObject({ code: '42501' })
    await expect(request(fx.aliceUserId, 'basic')).rejects.toMatchObject({ code: '42501' })
    expect(await database.asUser(fx.aliceUserId, 'select * from public.plan_request')).toEqual([])

    await expect(
      database.asUser(
        a.admin,
        `insert into public.plan_request (clinic_id, requested_plan_code, current_plan_code) values ($1, 'premium', 'free')`,
        [a.clinic],
      ),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      database.asUser(a.admin, `update public.plan_request set request_status = 'approved'`),
    ).rejects.toMatchObject({ code: '42501' })

    for (const sql of [
      'select public.super_admin_plan_requests()',
      'select public.super_admin_plan_request_unread_count()',
      `select public.super_admin_approve_plan_request('${sent.request_id}', null, false)`,
      `select public.super_admin_decline_plan_request('${sent.request_id}', null)`,
    ]) {
      await expect(database.asUser(a.admin, sql)).rejects.toMatchObject({ code: '42501' })
    }
  })
})

describe('the Super Admin decides', () => {
  it('approves Basic as a complimentary month: assigned by them, no payment, no revenue', async () => {
    const { clinic, admin } = await newClinic('Approved')
    const before = await revenue()
    const sent = await request(admin, 'basic')

    const approved = await approve(sent.request_id, 'Enjoy the month.')
    expect(approved).toMatchObject({ status: 'approved', response: 'Enjoy the month.' })
    expect(approved.decided_at).not.toBeNull()

    const sub = await activeSubscription(clinic)
    expect(sub).toMatchObject({
      plan_code: 'basic',
      subscription_complimentary: true,
      subscription_assigned_by_user_id: superAdmin.userId,
    })
    const days = await one<number>(
      `select extract(day from subscription_period_end - subscription_period_start)::int
         from public.clinic_subscription where subscription_id = $1`,
      [sub.subscription_id],
    )
    expect(days).toBeGreaterThanOrEqual(28)
    expect(await one<string>('select app_private.subscription_source($1)', [sub.subscription_id])).toBe('complimentary')
    expect(await one<number>('select count(*)::int from public.subscription_payment where clinic_id = $1', [clinic])).toBe(0)
    expect(await revenue()).toBe(before)
    expect(
      await one<string>('select resulting_subscription_id from public.plan_request where request_id = $1', [sent.request_id]),
    ).toBe(sub.subscription_id)
    expect(
      await one<number>(
        `select count(*)::int from public.audit_log
          where audit_log_entity = 'plan_request' and audit_log_entity_id = $1 and audit_log_action = 'approve'`,
        [sent.request_id],
      ),
    ).toBe(1)

    // Its month ends: back to Free through the existing expiry job.
    await database.asService(
      `update public.clinic_subscription set subscription_period_start = now() - interval '2 months',
              subscription_period_end = now() - interval '1 minute' where subscription_id = $1`,
      [sub.subscription_id],
    )
    await database.asService('select public.expire_lapsed_subscriptions()')
    expect((await activeSubscription(clinic)).plan_code).toBe('free')
  })

  it('declines without touching the subscription, and the clinic reads the response', async () => {
    const { clinic, admin } = await newClinic('Declined')
    const subBefore = await activeSubscription(clinic)
    const sent = await request(admin, 'premium')
    expect(await decline(sent.request_id, '  Please write to us about your patient numbers.  ')).toMatchObject({
      status: 'declined',
      response: 'Please write to us about your patient numbers.',
    })
    expect((await activeSubscription(clinic)).subscription_id).toBe(subBefore.subscription_id)
    const [mine] = await database.asUser<{ r: Request[] }>(admin, 'select public.clinic_admin_plan_requests() as r')
    expect(mine!.r[0]).toMatchObject({ status: 'declined', response: 'Please write to us about your patient numbers.' })
  })

  it('decides a request once only, and never one that was withdrawn', async () => {
    const { clinic, admin } = await newClinic('Once')
    const sent = await request(admin, 'basic')
    await approve(sent.request_id)
    const sub = await activeSubscription(clinic)
    await expect(approve(sent.request_id)).rejects.toMatchObject({ code: '55000' })
    await expect(decline(sent.request_id)).rejects.toMatchObject({ code: '55000' })
    expect((await activeSubscription(clinic)).subscription_id).toBe(sub.subscription_id)

    const other = await newClinic('Withdrawn')
    const gone = await request(other.admin, 'premium')
    await withdraw(other.admin, gone.request_id)
    const before = await activeSubscription(other.clinic)
    await expect(approve(gone.request_id)).rejects.toMatchObject({ code: '55000' })
    expect((await activeSubscription(other.clinic)).subscription_id).toBe(before.subscription_id)
    await expect(approve('00000000-0000-0000-0000-000000000000')).rejects.toMatchObject({ code: 'P0002' })
  })

  it('asks for confirmation before replacing a running complimentary month', async () => {
    const { clinic, admin } = await newClinic('Replace Comp')
    await approve((await request(admin, 'basic')).request_id)
    const comp = await activeSubscription(clinic)

    const again = await request(admin, 'premium')
    expect(again.current_plan_code).toBe('basic')
    const row = (await inbox()).requests.find((r) => r.request_id === again.request_id)!
    expect(row.replacement).toBe('confirm')

    await expect(approve(again.request_id)).rejects.toMatchObject({ code: '55000', hint: 'replace_active_required' })
    expect((await activeSubscription(clinic)).subscription_id).toBe(comp.subscription_id)
    expect(await approve(again.request_id, null, true)).toMatchObject({ status: 'approved' })
    expect(await activeSubscription(clinic)).toMatchObject({ plan_code: 'premium', subscription_complimentary: true })
  })

  it('never replaces a paid plan that started after the request; it can still be declined', async () => {
    const { clinic, admin } = await newClinic('Paid Meanwhile')
    const sent = await request(admin, 'premium')
    await payBasic(admin)
    const paid = await activeSubscription(clinic)

    const row = (await inbox()).requests.find((r) => r.request_id === sent.request_id)!
    expect(row.replacement).toBe('blocked_paid')
    await expect(approve(sent.request_id, null, true)).rejects.toMatchObject({
      code: '55000',
      hint: 'paid_subscription_running',
    })
    expect((await activeSubscription(clinic)).subscription_id).toBe(paid.subscription_id)
    expect(await one<string>('select request_status from public.plan_request where request_id = $1', [sent.request_id])).toBe(
      'pending',
    )
    expect((await decline(sent.request_id, 'You already pay for Basic.')).status).toBe('declined')
  })
})

describe('the Super Admin inbox', () => {
  it('shows clinic, plans, counts and limits, and no doctor or patient names', async () => {
    const { clinic, admin } = await newClinic('Inbox Row')
    const sent = await request(admin, 'premium', 'Growing fast.')
    const row = (await inbox()).requests.find((r) => r.request_id === sent.request_id)!
    expect(row).toMatchObject({
      clinic_id: clinic,
      requested_plan_code: 'premium',
      current_plan_code: 'free',
      live_plan_code: 'free',
      message: 'Growing fast.',
      status: 'pending',
      replacement: 'none',
      usage: { clinic_admins: 1, active_doctors: 0, active_patients: 0 },
      requested_limits: { clinic_admins: 5, active_doctors: 15, active_patients: 250 },
    })
    expect(row.clinic_name).toMatch(/^Inbox Row/)
    const text = JSON.stringify(await inbox())
    expect(text).not.toMatch(/Dan|Doctor|Pia|Patient|Alice/)
  })

  it('counts unseen pending requests for the badge', async () => {
    await database.asClaims(superAdmin.claims, 'select public.super_admin_mark_plan_requests_seen()')
    expect(await unread()).toBe(0)
    const a = await newClinic('Unread A')
    const b = await newClinic('Unread B')
    await request(a.admin, 'basic')
    const second = await request(b.admin, 'premium')
    expect(await unread()).toBe(2)
    expect((await inbox()).unread_total).toBe(2)

    await database.asClaims(superAdmin.claims, 'select public.super_admin_mark_plan_requests_seen()')
    expect(await unread()).toBe(0)

    const c = await newClinic('Unread C')
    const third = await request(c.admin, 'basic')
    expect(await unread()).toBe(1)
    await withdraw(c.admin, third.request_id)
    expect(await unread()).toBe(0)
    await decline(second.request_id)
    expect(await unread()).toBe(0)
  })
})

describe('accounts over the new limits', () => {
  it('keeps everyone when a month lapses back to Free, and refuses new accounts above its limits', async () => {
    const { clinic, admin } = await newClinic('Shrinks')
    await approve((await request(admin, 'basic')).request_id)
    await addDoctor(clinic)
    await addDoctor(clinic)
    const sub = await activeSubscription(clinic)
    await database.asService(
      `update public.clinic_subscription set subscription_period_start = now() - interval '2 months',
              subscription_period_end = now() - interval '1 minute' where subscription_id = $1`,
      [sub.subscription_id],
    )
    await database.asService('select public.expire_lapsed_subscriptions()')
    expect((await activeSubscription(clinic)).plan_code).toBe('free')
    expect(
      await one<number>('select count(*)::int from public.doctor where clinic_id = $1 and doc_is_active', [clinic]),
    ).toBe(2)
    const [usage] = await database.asUser<{ u: { over_limit: boolean } }>(admin, 'select public.my_clinic_plan_usage() as u')
    expect(usage!.u.over_limit).toBe(true)
    await expect(addDoctor(clinic)).rejects.toMatchObject({
      code: 'P0001',
      hint: expect.stringMatching(/^plan_limit_reached:/),
    })
  })
})

describe('rolling back 73', () => {
  it('refuses while requests exist, then removes the table and functions', async () => {
    await expect(database.db.exec(await script(ROLLBACK_73))).rejects.toThrow(/Plan requests exist/)
    await database.asService('delete from public.plan_request')
    await database.db.exec(await script(ROLLBACK_73))
    expect(await one<string | null>(`select to_regclass('public.plan_request')::text`)).toBeNull()
    expect(
      await one<string | null>(`select to_regprocedure('public.super_admin_approve_plan_request(uuid, text, boolean)')::text`),
    ).toBeNull()
  })
})
