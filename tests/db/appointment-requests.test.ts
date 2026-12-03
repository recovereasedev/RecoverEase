import { readFile } from 'node:fs/promises'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { catalog } from './helpers/catalog'
import { createTestDatabase, type TestDatabase } from './helpers/database'
import { seedFixture, type Fixture } from './helpers/fixtures'

/**
 * Migration 78: an appointment booked by a patient or a doctor is a request
 * until the other side answers it.
 *
 *   - `appointment_request_status` (pending / confirmed / declined) is a field
 *     of its own; `appointment_status` keeps its meaning (scheduled, the
 *     patient confirmed attendance, completed, cancelled, no_show).
 *   - The database sets who asked and who must answer; nobody writes those.
 *   - Only the recipient answers, through respond_appointment_request.
 *   - Rows from before 78 are confirmed requests: their meaning and their
 *     reminders do not change.
 */

const MIGRATION_77 = '20260902100077'
const MIGRATION_78 = '20260902100078'
const ROLLBACK_78 = 'supabase/rollbacks/20260902100078_appointment_requests.down.sql'

const RESPOND = 'select * from public.respond_appointment_request($1, $2)'

let database: TestDatabase
let fx: Fixture
let day = 20

type Appointment = {
  appointment_id: string
  appointment_status: string
  appointment_request_status: string
  appointment_requested_by: string | null
  appointment_request_recipient: string | null
  appointment_request_responded_by: string | null
  appointment_request_responded_at: string | null
}

const asAlice = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  database.asUser<T>(fx.aliceUserId, sql, params)
const asDoctorA = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  database.asUser<T>(fx.doctorAUserId, sql, params)

const read = async (id: string) =>
  (await database.asService<Appointment>('select * from public.appointment where appointment_id = $1', [id]))[0]!

/** A new request, each in its own slot. */
const book = async (as: 'alice' | 'doctor', extra = '') => {
  const run = as === 'alice' ? asAlice : asDoctorA
  const [row] = await run<{ appointment_id: string }>(
    `insert into public.appointment (pat_id, doc_id, appointment_date${extra ? ', ' + extra.split('=')[0] : ''})
     values ($1, $2, now() + make_interval(days => $3)${extra ? ', ' + extra.split('=')[1] : ''})
     returning appointment_id`,
    [fx.alicePatId, fx.doctorAId, day++],
  )
  return row!.appointment_id
}

const notificationsFor = (userId: string, appointmentId: string) =>
  database.asService<{ source: string; message: string }>(
    `select notification_source as source, notification_message as message
       from public.notification
      where user_id = $1 and notification_appointment_id = $2
      order by notification_created_at`,
    [userId, appointmentId],
  )

beforeAll(async () => {
  database = await createTestDatabase()
  fx = await seedFixture(database)
})

afterAll(async () => {
  await database.close()
})

describe('a new booking always starts as scheduled', () => {
  it('whatever status the patient or doctor sends, so the request can be answered', async () => {
    for (const status of ['confirmed', 'completed', 'cancelled', 'no_show']) {
      const asked = await book('alice', `appointment_status='${status}'`)
      expect(await read(asked)).toMatchObject({
        appointment_status: 'scheduled',
        appointment_request_status: 'pending',
        appointment_request_recipient: 'doctor',
      })
      await asDoctorA(RESPOND, [asked, 'confirmed'])
      expect((await read(asked)).appointment_request_status).toBe('confirmed')

      const offered = await book('doctor', `appointment_status='${status}'`)
      expect(await read(offered)).toMatchObject({
        appointment_status: 'scheduled',
        appointment_request_status: 'pending',
        appointment_request_recipient: 'patient',
      })
      await asAlice(RESPOND, [offered, 'declined'])
      expect(await read(offered)).toMatchObject({ appointment_request_status: 'declined', appointment_status: 'cancelled' })
    }
  })

  it('a server-side write (no signed-in user) keeps the status it was given', async () => {
    const [row] = await database.asService<{ appointment_id: string }>(
      `insert into public.appointment (pat_id, doc_id, appointment_date, appointment_status)
       values ($1, $2, now() - interval '40 days', 'completed') returning appointment_id`,
      [fx.alicePatId, fx.doctorAId],
    )
    expect(await read(row!.appointment_id)).toMatchObject({
      appointment_status: 'completed',
      appointment_request_status: 'confirmed',
    })
  })
})

describe('a patient asks for an appointment', () => {
  it('is pending, from the patient, for the doctor to answer', async () => {
    const id = await book('alice')
    const a = await read(id)
    expect(a.appointment_request_status).toBe('pending')
    expect(a.appointment_status).toBe('scheduled')
    expect(a.appointment_requested_by).toBe(fx.aliceUserId)
    expect(a.appointment_request_recipient).toBe('doctor')
    expect(a.appointment_request_responded_by).toBeNull()
  })

  it('tells the doctor, with a link to the appointment', async () => {
    const id = await book('alice')
    const [n] = await notificationsFor(fx.doctorAUserId, id)
    expect(n!.source).toBe('appointment_request')
    expect(n!.message).toMatch(/Alice Santos asked for an appointment on .+ at \d\d:\d\d/)
    expect(await notificationsFor(fx.aliceUserId, id)).toEqual([])
  })

  it('cannot be written as already confirmed, or as from someone else', async () => {
    const id = await book('alice', `appointment_request_status='confirmed'`).catch((e: Error) => e)
    expect(id).toBeInstanceOf(Error)
    expect(String(id)).toMatch(/permission denied/)
  })

  it('cannot be answered by the patient who asked', async () => {
    const id = await book('alice')
    await expect(asAlice(RESPOND, [id, 'confirmed'])).rejects.toThrow(/only the person this request was sent to/i)
    await expect(asAlice(RESPOND, [id, 'declined'])).rejects.toThrow(/only the person this request was sent to/i)
    expect((await read(id)).appointment_request_status).toBe('pending')
  })

  it('cannot be confirmed around the function, by a direct update', async () => {
    const id = await book('alice')
    await expect(
      asAlice(`update public.appointment set appointment_request_status = 'confirmed' where appointment_id = $1`, [id]),
    ).rejects.toThrow(/permission denied/)
    await expect(
      asDoctorA(`update public.appointment set appointment_request_status = 'confirmed' where appointment_id = $1`, [id]),
    ).rejects.toThrow(/permission denied/)
    await expect(
      asDoctorA(`update public.appointment set appointment_request_responded_by = $2 where appointment_id = $1`, [
        id,
        fx.doctorAUserId,
      ]),
    ).rejects.toThrow(/permission denied/)
  })

  it('the doctor confirms: saved with who and when, and both are told', async () => {
    const id = await book('alice')
    const [answer] = await asDoctorA<Appointment>(RESPOND, [id, 'confirmed'])
    expect(answer!.appointment_request_status).toBe('confirmed')
    const a = await read(id)
    expect(a.appointment_request_status).toBe('confirmed')
    expect(a.appointment_status).toBe('scheduled')
    expect(a.appointment_request_responded_by).toBe(fx.doctorAUserId)
    expect(a.appointment_request_responded_at).not.toBeNull()

    const patient = await notificationsFor(fx.aliceUserId, id)
    expect(patient.map((n) => n.source)).toEqual(['appointment_request_decision'])
    expect(patient[0]!.message).toMatch(/Dr\. .+ confirmed your appointment on/)
    const doctor = await notificationsFor(fx.doctorAUserId, id)
    expect(doctor.map((n) => n.source)).toEqual(['appointment_request', 'appointment_request_decision'])
    expect(doctor[1]!.message).toMatch(/You confirmed the appointment with Alice Santos on/)
  })

  it('the doctor declines: the appointment is cancelled, the slot freed, and both are told - without a cancellation notice', async () => {
    const id = await book('alice')
    await asDoctorA(RESPOND, [id, 'declined'])
    const a = await read(id)
    expect(a.appointment_request_status).toBe('declined')
    expect(a.appointment_status).toBe('cancelled')
    const patient = await notificationsFor(fx.aliceUserId, id)
    expect(patient.map((n) => n.source)).toEqual(['appointment_request_decision'])
    expect(patient[0]!.message).toMatch(/declined your appointment request/)
    expect((await notificationsFor(fx.doctorAUserId, id)).map((n) => n.source)).toEqual([
      'appointment_request',
      'appointment_request_decision',
    ])
  })

  it('is answered once', async () => {
    const id = await book('alice')
    await asDoctorA(RESPOND, [id, 'confirmed'])
    await expect(asDoctorA(RESPOND, [id, 'declined'])).rejects.toThrow(/already been answered/i)
  })

  it('is not answered by another doctor, another patient, or an administrator', async () => {
    const id = await book('alice')
    for (const userId of [fx.doctorBUserId, fx.bobUserId, fx.adminUserId]) {
      await expect(database.asUser(userId, RESPOND, [id, 'confirmed'])).rejects.toThrow(
        /not found|only the person this request was sent to/i,
      )
    }
    expect((await read(id)).appointment_request_status).toBe('pending')
  })

  it('refuses a decision that is not confirm or decline', async () => {
    const id = await book('alice')
    await expect(asDoctorA(RESPOND, [id, 'pending'])).rejects.toThrow(/confirm or decline/i)
  })
})

describe('a doctor schedules an appointment', () => {
  it('is pending, from the doctor, for the patient to answer, and the patient is told', async () => {
    const id = await book('doctor')
    const a = await read(id)
    expect(a.appointment_request_status).toBe('pending')
    expect(a.appointment_requested_by).toBe(fx.doctorAUserId)
    expect(a.appointment_request_recipient).toBe('patient')
    const [n] = await notificationsFor(fx.aliceUserId, id)
    expect(n!.source).toBe('appointment_request')
    expect(n!.message).toMatch(/scheduled an appointment for you on .+ Please confirm or decline/)
  })

  it('cannot be answered by the doctor who scheduled it', async () => {
    const id = await book('doctor')
    await expect(asDoctorA(RESPOND, [id, 'confirmed'])).rejects.toThrow(/only the person this request was sent to/i)
  })

  it('the patient confirms: their attendance is confirmed too', async () => {
    const id = await book('doctor')
    await asAlice(RESPOND, [id, 'confirmed'])
    const a = await read(id)
    expect(a.appointment_request_status).toBe('confirmed')
    expect(a.appointment_status).toBe('confirmed')
    expect(a.appointment_request_responded_by).toBe(fx.aliceUserId)
    expect((await notificationsFor(fx.doctorAUserId, id))[0]!.message).toMatch(/Alice Santos confirmed the appointment on/)
  })

  it('the patient declines', async () => {
    const id = await book('doctor')
    await asAlice(RESPOND, [id, 'declined'])
    expect((await read(id)).appointment_status).toBe('cancelled')
  })
})

describe('while a request is pending', () => {
  it('cannot be marked attended, completed, no-show or moved', async () => {
    const id = await book('alice')
    await expect(
      asAlice(`update public.appointment set appointment_status = 'confirmed' where appointment_id = $1`, [id]),
    ).rejects.toThrow(/not been confirmed yet/i)
    for (const status of ['completed', 'no_show']) {
      await expect(
        asDoctorA(`update public.appointment set appointment_status = $2 where appointment_id = $1`, [id, status]),
      ).rejects.toThrow(/not been confirmed yet/i)
    }
    await expect(
      asDoctorA(`update public.appointment set appointment_date = appointment_date + interval '1 hour' where appointment_id = $1`, [id]),
    ).rejects.toThrow(/not been confirmed yet/i)
    await expect(
      asAlice(
        `insert into public.reschedule_request (appointment_id, user_id, reschedule_request_date)
         values ($1, $2, now() + interval '40 days')`,
        [id, fx.aliceUserId],
      ),
    ).rejects.toThrow(/not been confirmed yet/i)
  })

  it('can be cancelled by either side', async () => {
    const mine = await book('alice')
    await asAlice(`update public.appointment set appointment_status = 'cancelled' where appointment_id = $1`, [mine])
    expect((await read(mine)).appointment_status).toBe('cancelled')
    const theirs = await book('alice')
    await asDoctorA(`update public.appointment set appointment_status = 'cancelled' where appointment_id = $1`, [theirs])
    expect((await read(theirs)).appointment_status).toBe('cancelled')
    await expect(asDoctorA(RESPOND, [theirs, 'confirmed'])).rejects.toThrow(/no longer active/i)
  })

  it('once confirmed, everything works as before: attendance, reschedule, completion', async () => {
    const id = await book('alice')
    await asDoctorA(RESPOND, [id, 'confirmed'])
    await asAlice(`update public.appointment set appointment_status = 'confirmed' where appointment_id = $1`, [id])
    await asAlice(
      `insert into public.reschedule_request (appointment_id, user_id, reschedule_request_date)
       values ($1, $2, now() + interval '41 days')`,
      [id, fx.aliceUserId],
    )
    expect((await read(id)).appointment_status).toBe('confirmed')
  })
})

describe('reminders', () => {
  // Booked two hours ahead, each in its own slot: inside the 24-hour lead.
  const dueSoon = async (as: 'alice' | 'doctor') => {
    const run = as === 'alice' ? asAlice : asDoctorA
    const [row] = await run<{ appointment_id: string }>(
      `insert into public.appointment (pat_id, doc_id, appointment_date)
       values ($1, $2, now() + make_interval(hours => 2, mins => $3)) returning appointment_id`,
      [fx.alicePatId, fx.doctorAId, day++],
    )
    return row!.appointment_id
  }
  const reminded = async (id: string) =>
    (
      await database.asService(
        `select 1 from public.notification where notification_appointment_id = $1 and notification_source = 'appointment_reminder'`,
        [id],
      )
    ).length > 0

  it('go to confirmed requests and legacy appointments, never to pending or declined ones', async () => {
    const pending = await dueSoon('alice')
    const declined = await dueSoon('alice')
    await asDoctorA(RESPOND, [declined, 'declined'])
    const confirmed = await dueSoon('doctor')
    await asAlice(RESPOND, [confirmed, 'confirmed'])
    // A row from before 78, as the service writes it: confirmed by default.
    const [legacy] = await database.asService<{ id: string }>(
      `insert into public.appointment (pat_id, doc_id, appointment_date)
       values ($1, $2, now() + interval '3 hours') returning appointment_id as id`,
      [fx.alicePatId, fx.doctorAId],
    )

    await database.asService('select public.dispatch_appointment_reminders(24)')

    expect(await reminded(pending)).toBe(false)
    expect(await reminded(declined)).toBe(false)
    expect(await reminded(confirmed)).toBe(true)
    expect(await reminded(legacy!.id)).toBe(true)
  })
})

/*
 * No expiry policy exists (a business decision not yet made). This pins what
 * happens today when a request's time passes with no answer, so a policy
 * added later changes it knowingly.
 */
describe('a request still pending when its time has passed', () => {
  const pastRequest = async () => {
    const [row] = await database.asService<{ appointment_id: string }>(
      `insert into public.appointment (pat_id, doc_id, appointment_date)
       values ($1, $2, now() - interval '2 hours') returning appointment_id`,
      [fx.alicePatId, fx.doctorAId],
    )
    await database.asService(
      `update public.appointment
          set appointment_request_status = 'pending', appointment_requested_by = $2,
              appointment_request_recipient = 'doctor'
        where appointment_id = $1`,
      [row!.appointment_id, fx.aliceUserId],
    )
    return row!.appointment_id
  }

  it('can no longer be answered, attended or closed out, and stays pending', async () => {
    const id = await pastRequest()
    await expect(asDoctorA(RESPOND, [id, 'confirmed'])).rejects.toThrow(/time has passed/)
    for (const status of ['completed', 'no_show', 'confirmed']) {
      await expect(
        asDoctorA(`update public.appointment set appointment_status = $2 where appointment_id = $1`, [id, status]),
      ).rejects.toThrow(/not been confirmed/)
    }
    expect((await read(id)).appointment_request_status).toBe('pending')
    expect((await read(id)).appointment_status).toBe('scheduled')
  })

  it('can still be cancelled by either side', async () => {
    const id = await pastRequest()
    await asDoctorA(`update public.appointment set appointment_status = 'cancelled' where appointment_id = $1`, [id])
    expect((await read(id)).appointment_status).toBe('cancelled')
    expect((await read(id)).appointment_request_status).toBe('pending')
  })
})

describe('the Clinic Admin’s upcoming-appointment count', () => {
  it('counts agreed appointments only, never a request nobody has accepted', async () => {
    const upcoming = async () =>
      (
        await database.asUser<{ n: number }>(
          fx.adminUserId,
          `select (public.admin_dashboard_stats() -> 'appointments' ->> 'upcoming')::int as n`,
        )
      )[0]!.n
    const before = await upcoming()
    const pending = await book('alice')
    expect(await upcoming()).toBe(before)
    await asDoctorA(RESPOND, [pending, 'confirmed'])
    expect(await upcoming()).toBe(before + 1)
    const declined = await book('doctor')
    await asAlice(RESPOND, [declined, 'declined'])
    expect(await upcoming()).toBe(before + 1)
  })
})

describe('appointments from before migration 78', () => {
  it('are confirmed requests with no requester, and keep their status', async () => {
    const a = await read(fx.aliceAppointmentId)
    expect(a.appointment_request_status).toBe('confirmed')
    expect(a.appointment_requested_by).toBeNull()
    expect(a.appointment_request_recipient).toBeNull()
    expect(a.appointment_status).toBe('scheduled')
  })

  it('cannot be "answered"', async () => {
    await expect(asDoctorA(RESPOND, [fx.aliceAppointmentId, 'confirmed'])).rejects.toThrow(
      /already been answered|only the person this request was sent to/i,
    )
  })
})

describe('a discharged patient', () => {
  it('can still ask for an appointment and answer one', async () => {
    await asDoctorA('select * from public.doctor_discharge_patient_care($1, $2)', [fx.alicePatId, 'completed_recovery'])
    try {
      const asked = await book('alice')
      expect((await read(asked)).appointment_request_status).toBe('pending')
      const offered = await book('doctor')
      await asAlice(RESPOND, [offered, 'confirmed'])
      expect((await read(offered)).appointment_request_status).toBe('confirmed')
    } finally {
      await asDoctorA('select * from public.doctor_reopen_patient_care($1)', [fx.alicePatId])
    }
  })
})

describe('rolling back 78', () => {
  it('is not blocked forever by answered or withdrawn requests: only a live pending one refuses, and cancelling it clears the way', async () => {
    const [through77, with78] = await Promise.all([
      createTestDatabase({ stopAfter: MIGRATION_77 }),
      createTestDatabase({ stopAfter: MIGRATION_78 }),
    ])
    try {
      const f = await seedFixture(with78)
      const ask = async (days: number) =>
        (
          await with78.asUser<{ appointment_id: string }>(
            f.aliceUserId,
            `insert into public.appointment (pat_id, doc_id, appointment_date)
             values ($1, $2, now() + make_interval(days => $3)) returning appointment_id`,
            [f.alicePatId, f.doctorAId, days],
          )
        )[0]!.appointment_id
      const cancel = (id: string) =>
        with78.asUser(f.aliceUserId, `update public.appointment set appointment_status = 'cancelled' where appointment_id = $1`, [id])

      const declined = await ask(9)
      await with78.asUser(f.doctorAUserId, RESPOND, [declined, 'declined'])
      await cancel(await ask(10))
      const live = await ask(11)

      const down = await readFile(ROLLBACK_78, 'utf8')
      await expect(with78.db.exec(down)).rejects.toThrow(/1 appointment request\(s\) still pending/)
      await cancel(live)
      await with78.db.exec(down)
      expect(await catalog(with78)).toEqual(await catalog(through77))
    } finally {
      await Promise.all([through77.close(), with78.close()])
    }
  })

  it('returns the schema to what 77 left, refusing while requests are not confirmed', async () => {
    const [through77, with78] = await Promise.all([
      createTestDatabase({ stopAfter: MIGRATION_77 }),
      createTestDatabase({ stopAfter: MIGRATION_78 }),
    ])
    try {
      const f = await seedFixture(with78)
      await with78.asUser(
        f.aliceUserId,
        `insert into public.appointment (pat_id, doc_id, appointment_date) values ($1, $2, now() + interval '9 days')`,
        [f.alicePatId, f.doctorAId],
      )
      const down = await readFile(ROLLBACK_78, 'utf8')
      await expect(with78.db.exec(down)).rejects.toThrow(/migration 78/i)

      await with78.asService(`delete from public.notification where notification_source like 'appointment_request%'`)
      await with78.asService(`delete from public.appointment where appointment_request_status <> 'confirmed'`)
      await with78.db.exec(down)
      expect(await catalog(with78)).toEqual(await catalog(through77))
    } finally {
      await Promise.all([through77.close(), with78.close()])
    }
  })
})
