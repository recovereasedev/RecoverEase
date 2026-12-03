import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { addClinic, liftSingleClinicGate } from './helpers/clinics'
import { createTestDatabase, type TestDatabase } from './helpers/database'
import { seedFixture, type Fixture } from './helpers/fixtures'
import { assuredSuperAdmin, type Claims } from './helpers/super-admin'

/**
 * Migration 71: each clinic's plan caps its Clinic Admins, active doctors and
 * patients with an active account; a downgrade never removes anyone; the
 * Super Admin's complimentary month is never revenue and never replaces a
 * running paid subscription; the directory and details name no doctor or
 * patient.
 *
 * Migration 72: one Enterprise conversation per clinic, readable by that
 * clinic's Clinic Admins and the assured Super Admin only.
 *
 * The limit triggers are ON here (they are off in suites that predate them,
 * see helpers/database.ts), switched on after the shared fixture is seeded -
 * so the fixture clinic, with two active doctors on Free, starts over its
 * limit exactly as Harborview does in production.
 */

/** P0001 with the plan-limit hint: PostgREST answers 400, never a 503 outage. */
const LIMIT = { code: 'P0001', hint: expect.stringMatching(/^plan_limit_reached:/) }
const ROLLBACK_71 = 'supabase/rollbacks/20260902100071_subscription_plan_limits.down.sql'
const ROLLBACK_72 = 'supabase/rollbacks/20260902100072_enterprise_inquiries.down.sql'
const script = (path: string) => readFile(join(process.cwd(), path), 'utf8')

type Usage = {
  plan_code: string
  plan_name: string
  limits: { clinic_admins: number | null; active_doctors: number | null; active_patients: number | null }
  usage: { clinic_admins: number; active_doctors: number; active_patients: number }
  can_add: { clinic_admin: boolean; doctor: boolean; patient: boolean }
  over_limit: boolean
}

let database: TestDatabase
let fx: Fixture
let harborview: string
let superAdmin: { userId: string; claims: Claims }
let seq = 0

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const rows = await database.asService<Record<string, unknown>>(sql, params)
  return Object.values(rows[0]!)[0] as T
}

async function account(role: 'admin' | 'doctor' | 'patient'): Promise<string> {
  const email = `${role}.${++seq}@limits.test`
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

async function addDoctor(clinicId: string, active = true): Promise<string> {
  const userId = await account('doctor')
  return one<string>(
    `insert into public.doctor (user_id, doc_first_name, doc_last_name, doc_license_no, clinic_id, doc_is_active)
     values ($1, 'Dan', 'Doctor', $2, $3, $4) returning doc_id`,
    [userId, `LIC-${seq}`, clinicId, active],
  )
}

async function addPatient(docId: string, status: 'active' | 'inactive' = 'active'): Promise<string> {
  const userId = await account('patient')
  return one<string>(
    `insert into public.patient (user_id, doc_id, pat_first_name, pat_last_name, pat_status)
     values ($1, $2, 'Pia', 'Patient', $3) returning pat_id`,
    [userId, docId, status],
  )
}

async function usageOf(userId: string): Promise<Usage> {
  const [row] = await database.asUser<{ u: Usage }>(userId, 'select public.my_clinic_plan_usage() as u')
  return row!.u
}

async function setPlan(clinicId: string, plan: 'free' | 'basic' | 'premium') {
  await database.asService(
    `update public.clinic_subscription
        set plan_code = $2,
            subscription_billing_interval = case when $2 = 'free' then 'forever' else 'month' end,
            subscription_period_end = case when $2 = 'free' then null else now() + interval '1 month' end
      where clinic_id = $1 and subscription_status = 'active'`,
    [clinicId, plan],
  )
}

async function activeSubscription(clinicId: string) {
  const [row] = await database.asService<{
    subscription_id: string
    plan_code: string
    subscription_complimentary: boolean
    subscription_period_end: string | null
    subscription_agreed_price_centavos: number | null
  }>(
    `select subscription_id, plan_code, subscription_complimentary, subscription_period_end,
            subscription_agreed_price_centavos
       from public.clinic_subscription where clinic_id = $1 and subscription_status = 'active'`,
    [clinicId],
  )
  return row!
}

const assign = (
  clinicId: string,
  plan: string,
  terms: { price?: number; admins?: number; doctors?: number; patients?: number; replacePaid?: boolean } = {},
) =>
  database.asClaims<{ id: string }>(
    superAdmin.claims,
    'select public.super_admin_assign_clinic_plan($1, $2, $3, $4, $5, $6, $7) as id',
    [
      clinicId,
      plan,
      terms.price ?? null,
      terms.admins ?? null,
      terms.doctors ?? null,
      terms.patients ?? null,
      terms.replacePaid ?? false,
    ],
  )

/** A Basic month paid through the PayMongo sandbox path (migration 68). */
async function payBasic(adminUserId: string) {
  const checkout = `cs_lim${(++seq).toString().padStart(6, '0')}`
  await database.asService(`select * from public.billing_record_checkout($1, 'basic', $2, $3)`, [
    adminUserId,
    checkout,
    `pi_${checkout.slice(3)}`,
  ])
  const result = await one<string>(
    `select public.billing_handle_webhook_event($1, 'checkout_session.payment.paid', false, $2, null, $3, 99900, 'PHP', null)`,
    [`evt_lim${seq}`, checkout, `pay_lim${seq}`],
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
  harborview = await one<string>('select clinic_id from public.clinic limit 1')
  superAdmin = await assuredSuperAdmin(database)
})

afterAll(async () => {
  await database?.close()
})

describe('the plans and their limits', () => {
  it('stores Free 1/1/10, Basic 2/5/50, Premium 5/15/250 and no list limits for Enterprise', async () => {
    const rows = await database.asService(
      `select plan_code, plan_max_clinic_admins as a, plan_max_active_doctors as d, plan_max_active_patients as p
         from public.subscription_plan order by plan_sort_order`,
    )
    expect(rows).toEqual([
      { plan_code: 'free', a: 1, d: 1, p: 10 },
      { plan_code: 'basic', a: 2, d: 5, p: 50 },
      { plan_code: 'premium', a: 5, d: 15, p: 250 },
      { plan_code: 'enterprise', a: null, d: null, p: null },
    ])
  })

  it('refuses to give a non-Enterprise subscription its own limits', async () => {
    await expect(
      database.asService(
        `update public.clinic_subscription set subscription_max_active_doctors = 99
          where clinic_id = $1 and subscription_status = 'active'`,
        [harborview],
      ),
    ).rejects.toMatchObject({ code: '23514' })
  })
})

describe('a clinic at its limit', () => {
  let clinic: string
  let admin: string
  let doctor: string

  beforeAll(async () => {
    clinic = await addClinic(database, 'Limits Clinic', 'Asia/Manila')
    admin = await addAdmin(clinic)
    doctor = await addDoctor(clinic)
  })

  it('refuses a second Clinic Admin and a second active doctor on Free', async () => {
    await expect(addAdmin(clinic)).rejects.toMatchObject(LIMIT)
    await expect(addDoctor(clinic)).rejects.toMatchObject({
      ...LIMIT,
      message: expect.stringContaining("Free plan allows 1 active doctor, and it has 1"),
    })
  })

  it('lets a re-run insert of an existing account reach its conflict instead of refusing it', async () => {
    // The staging seed's `on conflict do nothing`: not one more account.
    await database.asService(
      `insert into public.admin (user_id, admin_first_name, admin_last_name, clinic_id)
       values ($1, 'Ana', 'Admin', $2) on conflict do nothing`,
      [admin, clinic],
    )
    expect(await one<number>('select count(*)::int from public.admin where clinic_id = $1', [clinic])).toBe(1)
  })

  it('does not count a deactivated doctor, and refuses reactivating one past the limit', async () => {
    // As the Clinic Admin, the way the Doctors page does it (only an
    // administrator may change a doctor's active flag, migration 7).
    const setActive = (docId: string, active: boolean) =>
      database.asUser(admin, 'update public.doctor set doc_is_active = $2 where doc_id = $1 returning doc_id', [
        docId,
        active,
      ])
    const resting = await addDoctor(clinic, false)
    await expect(setActive(resting, true)).rejects.toMatchObject(LIMIT)

    // Deactivate the active one, and the other can come back.
    expect(await setActive(doctor, false)).toHaveLength(1)
    expect(await setActive(resting, true)).toHaveLength(1)
    expect(await setActive(resting, false)).toHaveLength(1)
    expect(await setActive(doctor, true)).toHaveLength(1)
  })

  it('caps active patients at 10, not counting deactivated accounts but counting discharged care', async () => {
    for (let i = 0; i < 9; i++) await addPatient(doctor)
    const discharged = await addPatient(doctor)
    await database.asService(
      `update public.patient set pat_care_status = 'discharged', pat_care_closure_reason = 'completed_recovery',
                                 pat_care_discharged_at = now()
        where pat_id = $1`,
      [discharged],
    )
    // Ten counted: the discharged one still has an active account.
    await expect(addPatient(doctor)).rejects.toMatchObject(LIMIT)

    // A deactivated account is not counted, and cannot be reactivated while full.
    const resting = await addPatient(doctor, 'inactive')
    await expect(
      database.asService(`update public.patient set pat_status = 'active' where pat_id = $1`, [resting]),
    ).rejects.toMatchObject(LIMIT)

    // Deactivating one makes room again.
    await database.asService(`update public.patient set pat_status = 'inactive' where pat_id = $1`, [discharged])
    await database.asService(`update public.patient set pat_status = 'active' where pat_id = $1`, [resting])
  })

  it('tells the Clinic Admin and the doctor where they stand, with counts only', async () => {
    const usage = await usageOf(admin)
    expect(usage).toMatchObject({
      plan_code: 'free',
      limits: { clinic_admins: 1, active_doctors: 1, active_patients: 10 },
      usage: { clinic_admins: 1, active_doctors: 1, active_patients: 10 },
      can_add: { clinic_admin: false, doctor: false, patient: false },
      over_limit: false,
    })
    const doctorUser = await one<string>('select user_id from public.doctor where doc_id = $1', [doctor])
    expect(await usageOf(doctorUser)).toEqual(usage)
    expect(JSON.stringify(usage)).not.toMatch(/Pia|Dan|Ana/)
  })

  it('gives a patient nothing', async () => {
    const [row] = await database.asUser<{ u: unknown }>(fx.aliceUserId, 'select public.my_clinic_plan_usage() as u')
    expect(row!.u).toBeNull()
  })

  it('applies an upgrade at once, and a downgrade removes no one', async () => {
    await setPlan(clinic, 'basic')
    await addDoctor(clinic)
    await addAdmin(clinic)
    expect((await usageOf(admin)).can_add).toMatchObject({ doctor: true, clinic_admin: false })

    await setPlan(clinic, 'free')
    const after = await usageOf(admin)
    expect(after.usage).toMatchObject({ clinic_admins: 2, active_doctors: 2 })
    expect(after.over_limit).toBe(true)
    expect(after.can_add).toMatchObject({ clinic_admin: false, doctor: false })
    await expect(addDoctor(clinic)).rejects.toMatchObject(LIMIT)
    // Every account is still there and still active.
    expect(
      await one<number>('select count(*)::int from public.doctor where clinic_id = $1 and doc_is_active', [clinic]),
    ).toBe(2)
  })

  it('keeps a clinic that was already over its limit exactly as it was', async () => {
    // The fixture clinic: two active doctors on Free, seeded before the limit.
    const usage = await usageOf(fx.adminUserId)
    expect(usage.usage.active_doctors).toBe(2)
    expect(usage.over_limit).toBe(true)
    // Its patients can still be edited; only adding is refused.
    await database.asService(`update public.patient set pat_first_name = 'Alicia' where pat_id = $1`, [fx.alicePatId])
    await expect(addDoctor(harborview)).rejects.toMatchObject(LIMIT)
  })

  it('takes a per-clinic transaction lock before it counts', async () => {
    // PGlite has one connection, so two real concurrent adds cannot be raced
    // here; what can be shown is that the check holds the clinic's lock for
    // the rest of its transaction, which is what makes a second one wait.
    await database.db.exec('begin')
    try {
      await setPlan(clinic, 'premium')
      await database.db.query(`select public.plan_capacity_check('doctor', $1, null)`, [clinic])
      const locks = await database.db.query<{ n: number }>(
        `select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()`,
      )
      expect(locks.rows[0]!.n).toBe(1)
    } finally {
      await database.db.exec('rollback')
    }
  })

  it('lets only the service role ask plan_capacity_check', async () => {
    await expect(
      database.asUser(admin, `select public.plan_capacity_check('doctor', $1, null)`, [clinic]),
    ).rejects.toMatchObject({ code: '42501' })
  })
})

describe('the Super Admin assigns plans', () => {
  let clinic: string
  let admin: string

  beforeAll(async () => {
    clinic = await addClinic(database, 'Assigned Clinic', 'Asia/Manila')
    admin = await addAdmin(clinic)
  })

  const revenue = async () =>
    (
      await database.asClaims<{ o: { revenue: { lifetime_centavos: number } } }>(
        superAdmin.claims,
        'select public.super_admin_subscription_overview() as o',
      )
    )[0]!.o.revenue.lifetime_centavos

  it('gives a complimentary month of Basic: no payment, not revenue, lapses to Free', async () => {
    const before = await revenue()
    await assign(clinic, 'basic')
    const sub = await activeSubscription(clinic)
    expect(sub).toMatchObject({ plan_code: 'basic', subscription_complimentary: true })
    const days = await one<number>(
      `select extract(day from subscription_period_end - subscription_period_start)::int
         from public.clinic_subscription where subscription_id = $1`,
      [sub.subscription_id],
    )
    expect(days).toBeGreaterThanOrEqual(28)
    expect(await one<number>('select count(*)::int from public.subscription_payment where clinic_id = $1', [clinic])).toBe(0)
    expect(await revenue()).toBe(before)
    expect(
      await one<string>('select app_private.subscription_source($1)', [sub.subscription_id]),
    ).toBe('complimentary')
    expect(
      await one<string>(
        `select audit_log_action from public.audit_log where audit_log_entity = 'clinic_subscription'
           and audit_log_entity_id = $1`,
        [sub.subscription_id],
      ),
    ).toBe('assign_plan')

    // Its month ends: back to Free through the existing expiry job.
    await database.asService(
      `update public.clinic_subscription set subscription_period_start = now() - interval '2 months',
              subscription_period_end = now() - interval '1 minute' where subscription_id = $1`,
      [sub.subscription_id],
    )
    await database.asService('select public.expire_lapsed_subscriptions()')
    expect((await activeSubscription(clinic)).plan_code).toBe('free')
  })

  it('ends a complimentary month when the clinic pays for the same plan, extending it as paid', async () => {
    const own = await addClinic(database, 'Comp Then Paid', 'Asia/Manila')
    const ownAdmin = await addAdmin(own)
    await assign(own, 'basic')
    const comp = await activeSubscription(own)
    expect(comp.subscription_complimentary).toBe(true)

    await payBasic(ownAdmin)
    const paid = await activeSubscription(own)
    // The same row, renewed: now a paid subscription with a renewal date.
    expect(paid.subscription_id).toBe(comp.subscription_id)
    expect(paid.subscription_complimentary).toBe(false)
    expect(new Date(paid.subscription_period_end!).getTime()).toBeGreaterThan(
      new Date(comp.subscription_period_end!).getTime(),
    )
    const [json] = await database.asService<{ j: { source: string; renewal_date: string | null } }>(
      'select app_private.subscription_json($1) as j',
      [paid.subscription_id],
    )
    expect(json!.j.source).toBe('paid_test_mode')
    expect(json!.j.renewal_date).not.toBeNull()
  })

  it('never puts a complimentary month over a running paid subscription', async () => {
    await payBasic(admin)
    const paid = await activeSubscription(clinic)
    expect(await one<string>('select app_private.subscription_source($1)', [paid.subscription_id])).toBe(
      'paid_test_mode',
    )

    await expect(assign(clinic, 'premium')).rejects.toMatchObject({ code: '55000' })
    await expect(assign(clinic, 'basic')).rejects.toMatchObject({ code: '55000' })
    // Free or Enterprise only with an explicit confirmation.
    await expect(assign(clinic, 'free')).rejects.toMatchObject({ code: '55000', hint: 'replace_paid_required' })
    expect((await activeSubscription(clinic)).subscription_id).toBe(paid.subscription_id)
  })

  it('needs an agreed price and every limit for Enterprise, and enforces them', async () => {
    await expect(assign(clinic, 'enterprise', { replacePaid: true })).rejects.toMatchObject({ code: '23514' })
    await expect(
      assign(clinic, 'enterprise', { price: 1500000, admins: 3, doctors: 2, replacePaid: true }),
    ).rejects.toMatchObject({ code: '23514' })
    await expect(assign(clinic, 'basic', { price: 100 })).rejects.toMatchObject({ code: '23514' })

    await assign(clinic, 'enterprise', { price: 1500000, admins: 2, doctors: 2, patients: 3, replacePaid: true })
    expect(await activeSubscription(clinic)).toMatchObject({
      plan_code: 'enterprise',
      subscription_agreed_price_centavos: 1500000,
      subscription_complimentary: false,
    })
    await addAdmin(clinic)
    await expect(addAdmin(clinic)).rejects.toMatchObject(LIMIT)
    const usage = await usageOf(admin)
    expect(usage.limits).toEqual({ clinic_admins: 2, active_doctors: 2, active_patients: 3 })
  })

  it('refuses adds under an Enterprise row whose limits were never set', async () => {
    const bare = await addClinic(database, 'Bare Enterprise', 'Asia/Manila')
    await database.asService(
      `update public.clinic_subscription set plan_code = 'enterprise', subscription_billing_interval = 'custom',
              subscription_agreed_price_centavos = 100000
        where clinic_id = $1 and subscription_status = 'active'`,
      [bare],
    )
    await expect(addAdmin(bare)).rejects.toMatchObject({
      ...LIMIT,
      message: expect.stringContaining('no account limits set'),
    })
  })

  it('creates a clinic with its plan in one call, and refuses everyone but the Super Admin', async () => {
    const [row] = await database.asClaims<{ id: string }>(
      superAdmin.claims,
      `select public.super_admin_create_clinic_with_plan('Premium Start', 'Asia/Manila', 'premium') as id`,
    )
    expect(await activeSubscription(row!.id)).toMatchObject({ plan_code: 'premium', subscription_complimentary: true })

    await expect(
      database.asUser(admin, `select public.super_admin_assign_clinic_plan($1, 'premium')`, [clinic]),
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      database.asUser(admin, `select public.super_admin_create_clinic_with_plan('X', 'Asia/Manila', 'free')`),
    ).rejects.toMatchObject({ code: '42501' })
  })
})

describe('the Super Admin directory and clinic details', () => {
  it('lists every clinic with plan, source and usage, and names no doctor or patient', async () => {
    const [row] = await database.asClaims<{ d: Record<string, any> }>(
      superAdmin.claims,
      'select public.super_admin_clinic_directory() as d',
    )
    const directory = row!.d
    expect(directory.summary.total_clinics).toBe(await one<number>('select count(*)::int from public.clinic'))
    // Nothing here is a live PayMongo payment: no paid subscriber, no revenue.
    expect(directory.summary.active_paid_subscribers).toBe(0)
    expect(directory.summary.revenue.lifetime_centavos).toBe(0)
    expect(directory.summary.over_limit).toBeGreaterThanOrEqual(1)
    const fixtureClinic = directory.clinics.find((c: any) => c.clinic_id === harborview)
    expect(fixtureClinic.plan_usage.over_limit).toBe(true)
    expect(fixtureClinic.subscription.source).toBe('free')

    const text = JSON.stringify(directory)
    for (const name of ['Alice', 'Alicia', 'Bob', 'Carol', 'Dave', 'Alan', 'Bea', 'Cay', 'Santos']) {
      expect(text).not.toContain(name)
    }
  })

  it('shows one clinic: admins, subscription with dates, history and payments, still no clinical names', async () => {
    const clinic = await one<string>(`select clinic_id from public.clinic where clinic_name = 'Assigned Clinic'`)
    const [row] = await database.asClaims<{ d: Record<string, any> }>(
      superAdmin.claims,
      'select public.super_admin_clinic_detail($1) as d',
      [clinic],
    )
    const detail = row!.d
    expect(detail.clinic.clinic_name).toBe('Assigned Clinic')
    expect(detail.clinic_admins.length).toBeGreaterThanOrEqual(1)
    expect(detail.clinic_admins[0]).toMatchObject({ first_name: 'Ana', email: expect.stringContaining('@limits.test') })
    expect(detail.subscription).toMatchObject({ plan_code: 'enterprise', source: 'enterprise_agreement', price_centavos: 1500000 })
    expect(detail.history.map((h: any) => h.source)).toEqual(
      expect.arrayContaining(['enterprise_agreement', 'paid_test_mode', 'complimentary', 'free']),
    )
    expect(detail.payments).toHaveLength(1)
    expect(detail.payments[0]).toMatchObject({ status: 'paid', livemode: false, provider: 'paymongo' })
    expect(JSON.stringify(detail)).not.toMatch(/Pia|Dan Doctor|Patient/)
  })

  it('is refused to a Clinic Admin', async () => {
    await expect(database.asUser(fx.adminUserId, 'select public.super_admin_clinic_directory()')).rejects.toMatchObject({
      code: '42501',
    })
    await expect(
      database.asUser(fx.adminUserId, 'select public.super_admin_clinic_detail($1)', [harborview]),
    ).rejects.toMatchObject({ code: '42501' })
  })
})

describe('Enterprise requests (migration 72)', () => {
  let otherClinicAdmin: string
  let inquiry: string

  beforeAll(async () => {
    const other = await addClinic(database, 'Other Enterprise Clinic', 'Asia/Manila')
    otherClinicAdmin = await addAdmin(other)
  })

  it('lets a Clinic Admin start the conversation, and the Super Admin sees it unread', async () => {
    const [sent] = await database.asUser<{ t: Record<string, any> }>(
      fx.adminUserId,
      `select public.clinic_admin_send_enterprise_message('  We would like Enterprise for 3 branches.  ') as t`,
    )
    inquiry = sent!.t.inquiry_id
    expect(sent!.t).toMatchObject({ status: 'new', clinic_id: harborview, unread: 0 })
    expect(sent!.t.messages).toEqual([
      expect.objectContaining({ sender_role: 'clinic_admin', sender_name: 'Ada Reyes', body: 'We would like Enterprise for 3 branches.' }),
    ])

    const [count] = await database.asClaims<{ n: number }>(
      superAdmin.claims,
      'select public.super_admin_enterprise_unread_count() as n',
    )
    expect(count!.n).toBe(1)
    const [inbox] = await database.asClaims<{ i: Record<string, any> }>(
      superAdmin.claims,
      'select public.super_admin_enterprise_inbox() as i',
    )
    expect(inbox!.i.unread_total).toBe(1)
    expect(inbox!.i.inquiries[0]).toMatchObject({ inquiry_id: inquiry, unread: 1, status: 'new' })
  })

  it('lets the Super Admin reply and set the status; the Clinic Admin sees it unread', async () => {
    await database.asClaims(superAdmin.claims, 'select public.super_admin_mark_enterprise_read($1)', [inquiry])
    const [reply] = await database.asClaims<{ t: Record<string, any> }>(
      superAdmin.claims,
      `select public.super_admin_reply_enterprise($1, 'Happy to help. When can we call?') as t`,
      [inquiry],
    )
    expect(reply!.t.status).toBe('in_progress')
    await database.asClaims(superAdmin.claims, `select public.super_admin_set_enterprise_status($1, 'contacted')`, [inquiry])

    const [thread] = await database.asUser<{ t: Record<string, any> }>(
      fx.adminUserId,
      'select public.clinic_admin_enterprise_thread() as t',
    )
    expect(thread!.t).toMatchObject({ status: 'contacted', unread: 1 })
    expect(thread!.t.messages.at(-1)).toMatchObject({ sender_role: 'super_admin', sender_name: 'RecoverEase' })

    await database.asUser(fx.adminUserId, 'select public.clinic_admin_mark_enterprise_read()')
    const [read] = await database.asUser<{ t: Record<string, any> }>(
      fx.adminUserId,
      'select public.clinic_admin_enterprise_thread() as t',
    )
    expect(read!.t.unread).toBe(0)
  })

  it('reopens a Closed conversation as New when the clinic writes again', async () => {
    await database.asClaims(superAdmin.claims, `select public.super_admin_set_enterprise_status($1, 'closed')`, [inquiry])
    const [again] = await database.asUser<{ t: Record<string, any> }>(
      fx.adminUserId,
      `select public.clinic_admin_send_enterprise_message('One more question.') as t`,
    )
    expect(again!.t).toMatchObject({ inquiry_id: inquiry, status: 'new' })
  })

  it('keeps each clinic to its own conversation, and everyone else out', async () => {
    // Another clinic's Clinic Admin: no conversation, and no rows of this one.
    const [none] = await database.asUser<{ t: unknown }>(otherClinicAdmin, 'select public.clinic_admin_enterprise_thread() as t')
    expect(none!.t).toBeNull()
    expect(await database.asUser(otherClinicAdmin, 'select * from public.enterprise_inquiry')).toEqual([])
    expect(await database.asUser(otherClinicAdmin, 'select * from public.enterprise_inquiry_message')).toEqual([])

    // A doctor and a patient: neither function nor rows.
    await expect(
      database.asUser(fx.doctorAUserId, `select public.clinic_admin_send_enterprise_message('hi')`),
    ).rejects.toMatchObject({ code: '42501' })
    expect(await database.asUser(fx.aliceUserId, 'select * from public.enterprise_inquiry_message')).toEqual([])

    // Nobody signed in writes the tables directly, not even the clinic's own admin.
    await expect(
      database.asUser(
        fx.adminUserId,
        `insert into public.enterprise_inquiry_message (inquiry_id, sender_role, message_body) values ($1, 'super_admin', 'spoof')`,
        [inquiry],
      ),
    ).rejects.toMatchObject({ code: '42501' })

    // A Clinic Admin cannot use the Super Admin side.
    await expect(database.asUser(fx.adminUserId, 'select public.super_admin_enterprise_inbox()')).rejects.toMatchObject({
      code: '42501',
    })
  })

  it('refuses an empty or overlong message', async () => {
    await expect(
      database.asUser(fx.adminUserId, `select public.clinic_admin_send_enterprise_message('   ')`),
    ).rejects.toMatchObject({ code: '23514' })
    await expect(
      database.asUser(fx.adminUserId, `select public.clinic_admin_send_enterprise_message(repeat('x', 2001))`),
    ).rejects.toMatchObject({ code: '23514' })
  })
})

describe('rolling back 72 then 71', () => {
  it('refuses while conversations or complimentary/Enterprise terms are active, then removes everything', async () => {
    await expect(database.db.exec(await script(ROLLBACK_72))).rejects.toThrow(/Enterprise conversations exist/)
    await database.asService('delete from public.enterprise_inquiry_message')
    await database.asService('delete from public.enterprise_inquiry')
    await database.db.exec(await script(ROLLBACK_72))

    await expect(database.db.exec(await script(ROLLBACK_71))).rejects.toThrow(/complimentary or Enterprise/)
    await database.asService(
      `update public.clinic_subscription set subscription_status = 'replaced',
              subscription_period_end = greatest(now(), subscription_period_start + interval '1 second')
        where subscription_status = 'active' and (subscription_complimentary or subscription_max_clinic_admins is not null)`,
    )
    await database.db.exec(await script(ROLLBACK_71))

    expect(
      await one<number>(`select count(*)::int from pg_trigger where tgname like 'zz\\_%plan\\_limit'`),
    ).toBe(0)
    expect(await one<string | null>(`select to_regprocedure('public.super_admin_clinic_directory()')::text`)).toBeNull()
    expect(await one<string | null>(`select to_regclass('public.enterprise_inquiry')::text`)).toBeNull()
    // The pre-check is migration 33's again: no plan question.
    await addDoctor(harborview)
  })
})
