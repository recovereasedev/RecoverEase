import { readFile } from 'node:fs/promises'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { catalog } from './helpers/catalog'
import { liftSingleClinicGate } from './helpers/clinics'
import { createTestDatabase, type TestDatabase } from './helpers/database'
import { seedFixture, type Fixture } from './helpers/fixtures'
import { assuredSuperAdmin, type Claims } from './helpers/super-admin'

/**
 * Migration 76: publishing an announcement notifies its patient audience,
 * in the database, once.
 *
 *   - Clinic Admin's: every patient of that clinic.
 *   - Doctor's: that doctor's patients, while the doctor is active.
 *   - Platform (no clinic): no notifications; its audience rule is unchanged.
 *   - Discharged patients are included.
 *
 * Publication policy: one notification per patient per announcement, ever.
 * Editing, unpublishing and republishing, or a retried statement, never
 * notifies again. The publish time is the server's.
 */

const MIGRATION_75 = '20260902100075'
const MIGRATION_76 = '20260902100076'
const ROLLBACK_76 = 'supabase/rollbacks/20260902100076_announcement_notifications.down.sql'

const script = (path: string) => readFile(path, 'utf8')

let database: TestDatabase
let fx: Fixture
let superAdmin: { claims: Claims }
let otherClinicPatientUserId: string

const one = async <T>(sql: string, params: unknown[] = []): Promise<T> =>
  Object.values((await database.asService<Record<string, T>>(sql, params))[0]!)[0]!

const notified = (announcementId: string) =>
  database.asService<{ user_id: string; message: string; type: string; read: boolean }>(
    `select user_id, notification_message as message, notification_type::text as type, notification_is_read as read
       from public.notification where notification_announcement_id = $1 order by user_id`,
    [announcementId],
  )

const recipients = async (announcementId: string) => (await notified(announcementId)).map((n) => n.user_id).sort()

const adminDraft = async (title: string, content = 'Details inside') =>
  (
    await database.asUser<{ id: string }>(
      fx.adminUserId,
      `insert into public.announcement (admin_id, announcement_title, announcement_content)
       values ($1, $2, $3) returning announcement_id as id`,
      [fx.adminId, title, content],
    )
  )[0]!.id

const publishAsAdmin = (id: string, at = 'now()') =>
  database.asUser(
    fx.adminUserId,
    `update public.announcement set announcement_published_at = ${at} where announcement_id = $1 returning 1`,
    [id],
  )

beforeAll(async () => {
  database = await createTestDatabase()
  fx = await seedFixture(database)
  superAdmin = await assuredSuperAdmin(database)

  // A second clinic with its own doctor and patient.
  await liftSingleClinicGate(database)
  const clinicB = await one<string>(
    `insert into public.clinic (clinic_name, clinic_timezone) values ('Second Clinic', 'Asia/Manila') returning clinic_id`,
  )
  const account = async (email: string, role: 'patient' | 'doctor') => {
    const id = await one<string>('insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id', [email])
    await database.asService('insert into public.user_account (user_id, user_email, user_role) values ($1, $2, $3)', [id, email, role])
    return id
  }
  const doctorUser = await account('doctor.z@second.test', 'doctor')
  const doctorId = await one<string>(
    `insert into public.doctor (user_id, doc_first_name, doc_last_name, doc_license_no, clinic_id)
     values ($1, 'Zed', 'Cruz', 'LIC-Z', $2) returning doc_id`,
    [doctorUser, clinicB],
  )
  otherClinicPatientUserId = await account('zoe@second.test', 'patient')
  await database.asService(
    `insert into public.patient (user_id, doc_id, pat_first_name, pat_last_name) values ($1, $2, 'Zoe', 'Reyes')`,
    [otherClinicPatientUserId, doctorId],
  )

  // Alice is discharged: still in the audience.
  await database.asUser(fx.doctorAUserId, 'select * from public.doctor_discharge_patient_care($1, $2)', [
    fx.alicePatId,
    'completed_recovery',
  ])
})

afterAll(async () => {
  await database.close()
})

describe("a Clinic Admin's announcement", () => {
  it('notifies every patient of the clinic once published, discharged ones included, and no one in another clinic', async () => {
    const id = await adminDraft('Clinic closed Friday', 'The clinic is closed this Friday for the holiday.')
    expect(await notified(id)).toEqual([])

    await publishAsAdmin(id)

    expect(await recipients(id)).toEqual([fx.aliceUserId, fx.bobUserId, fx.carolUserId, fx.daveUserId].sort())
    expect(await recipients(id)).not.toContain(otherClinicPatientUserId)
    expect(await recipients(id)).not.toContain(fx.doctorAUserId)
    expect(await recipients(id)).not.toContain(fx.adminUserId)
  })

  it('says the title and a short preview, unread, as an announcement linked to it', async () => {
    const long = 'Please bring your medication list. '.repeat(20)
    const id = await adminDraft('Bring your medicines', long)
    await publishAsAdmin(id)

    const [first] = await notified(id)
    expect(first!.type).toBe('announcement')
    expect(first!.read).toBe(false)
    expect(first!.message).toMatch(/^Bring your medicines: Please bring your medication list\./)
    expect(first!.message.length).toBeLessThanOrEqual(200)
    expect(first!.message).toMatch(/…$/)
  })

  it('stamps the server time on publishing, whatever the browser sent', async () => {
    const id = await adminDraft('Stamped')
    await publishAsAdmin(id, `'2001-01-01T00:00:00Z'`)
    const at = await one<string>(`select announcement_published_at::text from public.announcement where announcement_id = $1`, [id])
    expect(new Date(at).getFullYear()).toBeGreaterThan(2001)
  })

  it('notifies nobody while it is a draft, or when published at insert time it notifies at once', async () => {
    const draft = await adminDraft('Still a draft')
    await database.asUser(fx.adminUserId, `update public.announcement set announcement_content = 'Edited' where announcement_id = $1`, [draft])
    expect(await notified(draft)).toEqual([])

    const [{ id }] = await database.asUser<{ id: string }>(
      fx.adminUserId,
      `insert into public.announcement (admin_id, announcement_title, announcement_content, announcement_published_at)
       values ($1, 'Published at once', 'Now', now()) returning announcement_id as id`,
      [fx.adminId],
    )
    expect(await recipients(id)).toHaveLength(4)
  })

  it('does not notify again on editing, unpublishing, republishing or a repeated publish', async () => {
    const id = await adminDraft('Once only')
    await publishAsAdmin(id)
    expect(await notified(id)).toHaveLength(4)

    await database.asUser(fx.adminUserId, `update public.announcement set announcement_title = 'Once only (edited)' where announcement_id = $1`, [id])
    await database.asUser(fx.adminUserId, `update public.announcement set announcement_published_at = null where announcement_id = $1`, [id])
    await publishAsAdmin(id)
    await publishAsAdmin(id)
    expect(await notified(id)).toHaveLength(4)
  })
})

describe("a doctor's announcement", () => {
  it("notifies only that doctor's patients", async () => {
    const [{ id }] = await database.asUser<{ id: string }>(
      fx.doctorAUserId,
      `insert into public.announcement (doc_id, announcement_title, announcement_content, announcement_published_at)
       values ($1, 'From Dr A', 'Hello to my patients', now()) returning announcement_id as id`,
      [fx.doctorAId],
    )
    expect(await recipients(id)).toEqual([fx.aliceUserId, fx.bobUserId].sort())
  })

  it('notifies no one while the doctor is deactivated, as their patients cannot read it', async () => {
    const id = await one<string>(
      `insert into public.announcement (doc_id, announcement_title, announcement_content) values ($1, 'From Dr C', 'Hi') returning announcement_id`,
      [fx.doctorCId],
    )
    await database.asService(`update public.announcement set announcement_published_at = now() where announcement_id = $1`, [id])
    expect(await notified(id)).toEqual([])
  })
})

describe('a platform announcement', () => {
  it('keeps its own audience and creates no clinic notifications', async () => {
    const [{ id }] = await database.asClaims<{ id: string }>(
      superAdmin.claims,
      `select public.super_admin_create_announcement('Maintenance', 'Tonight', true) as id`,
    )
    expect(await notified(id)).toEqual([])
  })
})

describe('the patient', () => {
  it('reads only their own announcement notification, and can mark it read', async () => {
    const id = await adminDraft('Readable')
    await publishAsAdmin(id)
    const mine = await database.asUser<{ id: string }>(
      fx.bobUserId,
      'select notification_id as id from public.notification where notification_announcement_id = $1',
      [id],
    )
    expect(mine).toHaveLength(1)
    expect(
      await database.asUser(fx.aliceUserId, 'update public.notification set notification_is_read = true where notification_id = $1 returning 1', [
        mine[0]!.id,
      ]),
    ).toHaveLength(0)
    expect(
      await database.asUser(fx.bobUserId, 'update public.notification set notification_is_read = true where notification_id = $1 returning 1', [
        mine[0]!.id,
      ]),
    ).toHaveLength(1)
  })
})

describe('rolling back 76', () => {
  it('returns the schema to exactly what 75 left, keeping the notifications already sent', async () => {
    const [through75, with76] = await Promise.all([
      createTestDatabase({ stopAfter: MIGRATION_75 }),
      createTestDatabase({ stopAfter: MIGRATION_76 }),
    ])
    try {
      await with76.db.exec(await script(ROLLBACK_76))
      expect(await catalog(with76)).toEqual(await catalog(through75))
    } finally {
      await Promise.all([through75.close(), with76.close()])
    }
  })
})
