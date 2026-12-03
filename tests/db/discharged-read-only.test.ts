import { readFile } from 'node:fs/promises'

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { catalog } from './helpers/catalog'
import { createTestDatabase, type TestDatabase } from './helpers/database'
import { seedFixture, type Fixture } from './helpers/fixtures'

/**
 * Migration 75: a discharged patient's account is read-only.
 *
 * Migration 63 already froze the care records (plans, goals, roadmap) and
 * check-ins. This closes the patient's remaining write paths - their own
 * profile, dose marks and the guidance chat - in the database, so a direct
 * API call fails just as the hidden button would. What stays open:
 * appointments, notifications (read flag), announcements (read), consent and
 * the patient's own reminder preference. Reopening restores everything.
 */

const MIGRATION_74 = '20260902100074'
const MIGRATION_75 = '20260902100075'
const ROLLBACK_75 = 'supabase/rollbacks/20260902100075_discharged_patient_read_only.down.sql'

const DISCHARGE = 'select * from public.doctor_discharge_patient_care($1, $2)'
const REOPEN = 'select * from public.doctor_reopen_patient_care($1)'
const READ_ONLY = /Your care has ended\. Your records are read-only/

const script = (path: string) => readFile(path, 'utf8')

let database: TestDatabase
let fx: Fixture
let doseId: string

const asAlice = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  database.asUser<T>(fx.aliceUserId, sql, params)
const asDoctorA = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  database.asUser<T>(fx.doctorAUserId, sql, params)

const care = async () => {
  const [row] = await database.asService<{ care: string }>(
    'select pat_care_status as care from public.patient where pat_id = $1',
    [fx.alicePatId],
  )
  return row!.care
}

const discharge = async () => {
  if ((await care()) !== 'discharged') await asDoctorA(DISCHARGE, [fx.alicePatId, 'completed_recovery'])
}
const reopen = async () => {
  if ((await care()) === 'discharged') await asDoctorA(REOPEN, [fx.alicePatId])
}

beforeAll(async () => {
  database = await createTestDatabase()
  fx = await seedFixture(database)
  const [dose] = await database.asService<{ id: string }>(
    `select medication_log_id as id from public.medication_log
      where medication_schedule_id = $1 order by medication_log_scheduled_at limit 1`,
    [fx.aliceScheduleId],
  )
  doseId = dose!.id
  await database.asService(
    `update public.medication_log set medication_log_status = 'pending', medication_log_taken_at = null where medication_log_id = $1`,
    [doseId],
  )
})

afterAll(async () => {
  await database.close()
})

describe('a discharged patient', () => {
  beforeEach(discharge)

  it('can still sign in to read every record they had', async () => {
    const reads: [string, unknown[]][] = [
      ['select 1 from public.patient where pat_id = $1', [fx.alicePatId]],
      ['select 1 from public.treatment_plan where pat_id = $1', [fx.alicePatId]],
      ['select 1 from public.medication_schedule where medication_schedule_id = $1', [fx.aliceScheduleId]],
      ['select 1 from public.medication_log where medication_log_id = $1', [doseId]],
      ['select 1 from public.recovery_log where recovery_log_id = $1', [fx.aliceRecoveryLogId]],
      ['select 1 from public.appointment where appointment_id = $1', [fx.aliceAppointmentId]],
      ['select 1 from public.chat_message m join public.chat_session s using (chat_session_id) where s.pat_id = $1', [fx.alicePatId]],
      ['select 1 from public.announcement where announcement_id = $1', [fx.publishedAnnouncementId]],
    ]
    for (const [sql, params] of reads) {
      expect(await asAlice(sql, params), sql).not.toHaveLength(0)
    }
  })

  it('keeps the account active: discharge is not deactivation', async () => {
    const [row] = await database.asService<{ s: string }>('select pat_status::text as s from public.patient where pat_id = $1', [
      fx.alicePatId,
    ])
    expect(row!.s).toBe('active')
  })

  it.each([
    ['their profile', `update public.patient set pat_address = 'Makati' where pat_id = $1 returning 1`, () => [fx.alicePatId]],
    ['their name', `update public.patient set pat_first_name = 'Alicia' where pat_id = $1 returning 1`, () => [fx.alicePatId]],
    [
      'a dose',
      `update public.medication_log set medication_log_status = 'taken', medication_log_taken_at = now()
        where medication_log_id = $1 returning 1`,
      () => [doseId],
    ],
    ['a new guidance chat', `insert into public.chat_session (pat_id) values ($1) returning 1`, () => [fx.alicePatId]],
    [
      'an existing guidance chat',
      `update public.chat_session set chat_session_ended_at = now() where chat_session_id = $1 returning 1`,
      () => [fx.aliceChatSessionId],
    ],
    [
      'a chat message',
      `insert into public.chat_message (chat_session_id, chat_message_role, chat_message_content)
       values ($1, 'patient', 'Hello') returning 1`,
      () => [fx.aliceChatSessionId],
    ],
  ])('cannot change %s, even calling the API directly', async (_what, sql, params) => {
    await expect(asAlice(sql, params())).rejects.toThrow(READ_ONLY)
  })

  it('cannot check in (migration 63, unchanged)', async () => {
    await expect(
      asAlice(
        `insert into public.recovery_log (pat_id, recovery_log_date, recovery_log_mood_rating)
         values ($1, current_date - 5, 3) returning 1`,
        [fx.alicePatId],
      ),
    ).rejects.toThrow(/care has ended/)
  })

  it('can still record consent and switch their reminders', async () => {
    expect(await asAlice(`update public.patient set pat_consent_at = now() where pat_id = $1 returning 1`, [fx.alicePatId])).toHaveLength(1)
    expect(
      await asAlice(
        `update public.patient set pat_reminder_is_enabled = false, pat_reminder_preferred_time = '09:00'
          where pat_id = $1 returning 1`,
        [fx.alicePatId],
      ),
    ).toHaveLength(1)
  })

  it('cannot slip a profile change in beside consent', async () => {
    await expect(
      asAlice(`update public.patient set pat_consent_at = now(), pat_address = 'Makati' where pat_id = $1 returning 1`, [fx.alicePatId]),
    ).rejects.toThrow(READ_ONLY)
  })

  it('can still book, ask to reschedule, confirm and cancel appointments', async () => {
    const [booked] = await asAlice<{ id: string }>(
      `insert into public.appointment (pat_id, doc_id, appointment_date)
       values ($1, $2, now() + interval '12 days') returning appointment_id as id`,
      [fx.alicePatId, fx.doctorAId],
    )
    expect(booked).toBeDefined()

    const [confirmed] = await database.asService<{ id: string }>(
      `insert into public.appointment (pat_id, doc_id, appointment_date)
       values ($1, $2, now() + interval '15 days') returning appointment_id as id`,
      [fx.alicePatId, fx.doctorAId],
    )
    expect(
      await asAlice(
        `insert into public.reschedule_request (appointment_id, user_id, reschedule_request_date)
         values ($1, $2, now() + interval '16 days') returning 1`,
        [confirmed!.id, fx.aliceUserId],
      ),
    ).toHaveLength(1)
    expect(
      await asAlice(`update public.appointment set appointment_status = 'confirmed' where appointment_id = $1 returning 1`, [confirmed!.id]),
    ).toHaveLength(1)
    expect(
      await asAlice(`update public.appointment set appointment_status = 'cancelled' where appointment_id = $1 returning 1`, [confirmed!.id]),
    ).toHaveLength(1)
  })

  it('can still read and mark notifications', async () => {
    const [n] = await database.asService<{ id: string }>(
      `insert into public.notification (user_id, notification_type, notification_message)
       values ($1, 'general', 'See you at your follow-up') returning notification_id as id`,
      [fx.aliceUserId],
    )
    expect(await asAlice('select 1 from public.notification where notification_id = $1', [n!.id])).toHaveLength(1)
    expect(
      await asAlice('update public.notification set notification_is_read = true where notification_id = $1 returning 1', [n!.id]),
    ).toHaveLength(1)
  })

  it("leaves the doctor's and the database's own writes alone", async () => {
    expect(
      await asDoctorA(`update public.patient set pat_contact_no = '09170000001' where pat_id = $1 returning 1`, [fx.alicePatId]),
    ).toHaveLength(1)
    expect(
      await database.asService(`update public.medication_log set medication_log_status = 'missed' where medication_log_id = $1 returning 1`, [
        doseId,
      ]),
    ).toHaveLength(1)
    await database.asService(`update public.medication_log set medication_log_status = 'pending' where medication_log_id = $1`, [doseId])
  })

  it("does not reach another patient's writes", async () => {
    expect(
      await database.asUser(fx.bobUserId, `update public.patient set pat_address = 'Pasig' where pat_id = $1 returning 1`, [fx.bobPatId]),
    ).toHaveLength(1)
  })
})

describe('reopening care', () => {
  it('restores every write, keeping the records and the discharge history', async () => {
    await discharge()
    await reopen()

    expect(await asAlice(`update public.patient set pat_address = 'Taguig' where pat_id = $1 returning 1`, [fx.alicePatId])).toHaveLength(1)
    expect(
      await asAlice(
        `update public.medication_log set medication_log_status = 'taken', medication_log_taken_at = now()
          where medication_log_id = $1 returning 1`,
        [doseId],
      ),
    ).toHaveLength(1)
    expect(
      await asAlice(
        `insert into public.chat_message (chat_session_id, chat_message_role, chat_message_content)
         values ($1, 'patient', 'Back again') returning 1`,
        [fx.aliceChatSessionId],
      ),
    ).toHaveLength(1)

    const history = await database.asService<{ next: string }>(
      `select patient_care_new_status as next from public.patient_care_event where pat_id = $1 order by patient_care_changed_at`,
      [fx.alicePatId],
    )
    expect(history.map((h) => h.next)).toEqual(expect.arrayContaining(['discharged', 'in_care']))
  })
})

describe('rolling back 75', () => {
  it('returns the schema to exactly what 74 left', async () => {
    const [through74, with75] = await Promise.all([
      createTestDatabase({ stopAfter: MIGRATION_74 }),
      createTestDatabase({ stopAfter: MIGRATION_75 }),
    ])
    try {
      await with75.db.exec(await script(ROLLBACK_75))
      expect(await catalog(with75)).toEqual(await catalog(through74))
    } finally {
      await Promise.all([through74.close(), with75.close()])
    }
  })
})
