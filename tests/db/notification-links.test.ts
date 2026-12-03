import { readFile } from 'node:fs/promises'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { catalog } from './helpers/catalog'
import { createTestDatabase, expectDenied, type TestDatabase } from './helpers/database'
import { seedFixture, type Fixture } from './helpers/fixtures'

/**
 * Migration 74: the structured links a notification carries, shared by the
 * announcement and appointment-request notifications (migrations 76, 77).
 *
 *   - `notification_announcement_id`, a real foreign key (an announcement is
 *     deleted on purpose, and its notifications go with it);
 *   - three new sources, each held to its own shape;
 *   - the addressee may change only `notification_is_read`, so nobody can
 *     re-point a notification's link or rewrite its message.
 */

const MIGRATION_73 = '20260902100073'
const MIGRATION_74 = '20260902100074'
const ROLLBACK_74 = 'supabase/rollbacks/20260902100074_notification_links.down.sql'

const script = (path: string) => readFile(path, 'utf8')

let database: TestDatabase
let fx: Fixture

const insertAsService = (columns: Record<string, unknown>) => {
  const names = Object.keys(columns)
  return database.asService(
    `insert into public.notification (${names.join(', ')})
     values (${names.map((_, i) => `$${i + 1}`).join(', ')})
     returning notification_id`,
    Object.values(columns),
  )
}

beforeAll(async () => {
  database = await createTestDatabase()
  fx = await seedFixture(database)
})

afterAll(async () => {
  await database.close()
})

describe('notification_announcement_id', () => {
  it('links an announcement notification to its announcement', async () => {
    // A draft: publishing would notify the patients itself (migration 76).
    const [row] = await insertAsService({
      user_id: fx.bobUserId,
      notification_type: 'announcement',
      notification_message: 'Clinic update: closed on Friday',
      notification_source: 'announcement_published',
      notification_announcement_id: fx.draftAnnouncementId,
    })
    expect(row).toBeDefined()
  })

  it('refuses an announcement source without its announcement', async () => {
    await expect(
      insertAsService({
        user_id: fx.aliceUserId,
        notification_type: 'announcement',
        notification_message: 'x',
        notification_source: 'announcement_published',
      }),
    ).rejects.toThrow(/notification_source_shape/)
  })

  it('refuses an announcement link on any other source', async () => {
    await expect(
      insertAsService({
        user_id: fx.aliceUserId,
        notification_type: 'general',
        notification_message: 'x',
        notification_announcement_id: fx.publishedAnnouncementId,
      }),
    ).rejects.toThrow(/notification_source_shape/)
  })

  it('refuses a sourceless notification carrying an appointment link', async () => {
    await expect(
      insertAsService({
        user_id: fx.aliceUserId,
        notification_type: 'general',
        notification_message: 'x',
        notification_appointment_id: fx.aliceAppointmentId,
      }),
    ).rejects.toThrow(/notification_source_shape/)
  })

  it('refuses a link to an announcement that does not exist', async () => {
    await expect(
      insertAsService({
        user_id: fx.aliceUserId,
        notification_type: 'announcement',
        notification_message: 'x',
        notification_source: 'announcement_published',
        notification_announcement_id: '00000000-0000-4000-8000-000000000000',
      }),
    ).rejects.toThrow(/foreign key/)
  })

  it('goes with its announcement when the announcement is deleted', async () => {
    const [ann] = await database.asService<{ announcement_id: string }>(
      `insert into public.announcement (admin_id, announcement_title, announcement_content)
       values ($1, 'Temporary', 'Gone soon') returning announcement_id`,
      [fx.adminId],
    )
    await insertAsService({
      user_id: fx.aliceUserId,
      notification_type: 'announcement',
      notification_message: 'Temporary',
      notification_source: 'announcement_published',
      notification_announcement_id: ann!.announcement_id,
    })
    await database.asService('delete from public.announcement where announcement_id = $1', [ann!.announcement_id])
    const left = await database.asService(
      'select 1 from public.notification where notification_announcement_id = $1',
      [ann!.announcement_id],
    )
    expect(left).toHaveLength(0)
  })
})

describe('appointment request sources', () => {
  it.each(['appointment_request', 'appointment_request_decision'])(
    '%s carries its appointment and no purpose',
    async (source) => {
      const [row] = await insertAsService({
        user_id: fx.aliceUserId,
        notification_type: 'appointment',
        notification_message: 'Appointment request',
        notification_source: source,
        notification_appointment_id: fx.aliceAppointmentId,
      })
      expect(row).toBeDefined()

      await expect(
        insertAsService({
          user_id: fx.aliceUserId,
          notification_type: 'appointment',
          notification_message: 'x',
          notification_source: source,
        }),
      ).rejects.toThrow(/notification_source_shape/)

      await expect(
        insertAsService({
          user_id: fx.aliceUserId,
          notification_type: 'appointment',
          notification_message: 'x',
          notification_source: source,
          notification_purpose: 'reminder',
          notification_appointment_id: fx.aliceAppointmentId,
        }),
      ).rejects.toThrow(/notification_source_shape/)
    },
  )

  it('still accepts the four sources migration 53 defined', async () => {
    const [row] = await insertAsService({
      user_id: fx.aliceUserId,
      notification_type: 'appointment',
      notification_message: 'Reminder',
      notification_source: 'appointment_reminder',
      notification_purpose: 'reminder',
      notification_appointment_id: fx.aliceAppointmentId,
    })
    expect(row).toBeDefined()
  })
})

describe('what the addressee may change', () => {
  let notificationId: string

  beforeAll(async () => {
    const [row] = await insertAsService({
      user_id: fx.aliceUserId,
      notification_type: 'announcement',
      notification_message: 'Original message',
      notification_source: 'announcement_published',
      notification_announcement_id: fx.draftAnnouncementId,
    })
    notificationId = (row as { notification_id: string }).notification_id
  })

  it('marks their own notification read', async () => {
    const rows = await database.asUser(
      fx.aliceUserId,
      `update public.notification set notification_is_read = true
        where notification_id = $1 returning notification_id`,
      [notificationId],
    )
    expect(rows).toHaveLength(1)
  })

  it.each([
    ['notification_message', `'Rewritten'`],
    ['notification_announcement_id', 'null'],
    ['notification_appointment_id', `'${'00000000-0000-4000-8000-000000000001'}'`],
    ['notification_source', 'null'],
    ['notification_type', `'general'`],
  ])('cannot change %s', async (column, value) => {
    await expect(
      database.asUser(
        fx.aliceUserId,
        `update public.notification set ${column} = ${value}
          where notification_id = $1 returning notification_id`,
        [notificationId],
      ),
    ).rejects.toThrow(/permission denied/)
  })

  it("cannot read or mark another user's notification", async () => {
    await expectDenied(() =>
      database.asUser(fx.bobUserId, 'select * from public.notification where notification_id = $1', [notificationId]),
    )
    await expectDenied(() =>
      database.asUser(
        fx.bobUserId,
        `update public.notification set notification_is_read = false
          where notification_id = $1 returning notification_id`,
        [notificationId],
      ),
    )
  })

  it('a doctor still cannot attach a link to the message they send', async () => {
    await expectDenied(() =>
      database.asUser(
        fx.doctorAUserId,
        `insert into public.notification
           (user_id, notification_type, notification_message, notification_source, notification_announcement_id)
         values ($1, 'general', 'Hello', 'announcement_published', $2) returning notification_id`,
        [fx.aliceUserId, fx.publishedAnnouncementId],
      ),
    )
  })
})

describe('rolling back 74', () => {
  it('returns the schema to what 73 left, refusing while linked rows exist', async () => {
    const [through73, with74] = await Promise.all([
      createTestDatabase({ stopAfter: MIGRATION_73 }),
      createTestDatabase({ stopAfter: MIGRATION_74 }),
    ])
    try {
      const f = await seedFixture(with74)
      await with74.asService(
        `insert into public.notification
           (user_id, notification_type, notification_message, notification_source, notification_announcement_id)
         values ($1, 'announcement', 'x', 'announcement_published', $2)`,
        [f.aliceUserId, f.publishedAnnouncementId],
      )
      await expect(with74.db.exec(await script(ROLLBACK_74))).rejects.toThrow(/migration 74/i)

      await with74.asService(`delete from public.notification where notification_source is not null`)
      await with74.db.exec(await script(ROLLBACK_74))
      expect(await catalog(with74)).toEqual(await catalog(through73))

      // The table-wide UPDATE grant is back, as 73 had it.
      const [grant] = await with74.asService<{ ok: boolean }>(
        `select has_table_privilege('authenticated', 'public.notification', 'UPDATE') as ok`,
      )
      expect(grant!.ok).toBe(true)
    } finally {
      await Promise.all([through73.close(), with74.close()])
    }
  })
  // Production grants anon and authenticated table-wide UPDATE on
  // notification. 74 revokes it from both, so its rollback must give it back
  // to both, and leave no column grant behind.
  it('gives anon and authenticated back exactly the table grants 73 had', async () => {
    const [through73, with74] = await Promise.all([
      createTestDatabase({ stopAfter: MIGRATION_73, anonTablePrivileges: true }),
      createTestDatabase({ stopAfter: MIGRATION_74, anonTablePrivileges: true }),
    ])
    const grants = (database: typeof through73) =>
      database.asService<{ relacl: string; columns: string }>(
        `select c.relacl::text as relacl,
                coalesce((select string_agg(a.attname || '=' || a.attacl::text, ';' order by a.attname)
                            from pg_attribute a
                           where a.attrelid = c.oid and a.attacl is not null), '') as columns
           from pg_class c where c.oid = 'public.notification'::regclass`,
      )
    const update = (database: typeof through73, role: string) =>
      database.asService<{ ok: boolean }>(
        `select has_table_privilege($1, 'public.notification', 'UPDATE') as ok`,
        [role],
      )
    try {
      const [before] = await update(through73, 'anon')
      expect(before!.ok).toBe(true)

      await with74.db.exec(await script(ROLLBACK_74))

      expect(await grants(with74)).toEqual(await grants(through73))
      for (const role of ['anon', 'authenticated']) {
        const [after] = await update(with74, role)
        expect(after!.ok).toBe(true)
      }
    } finally {
      await Promise.all([through73.close(), with74.close()])
    }
  })
})
