import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestDatabase, expectDenied, type TestDatabase } from './helpers/database'
import { seedFixture, type Fixture } from './helpers/fixtures'

/**
 * Authorization tests.
 *
 * These do not check that policies exist — schema.test.ts does that. They
 * check what the policies actually DO, by issuing real queries as real
 * principals against a real PostgreSQL with RLS engaged.
 *
 * Every test is written so that a policy which denies everything would fail
 * it just as loudly as a policy which permits everything.
 */
describe('row level security', () => {
  let database: TestDatabase
  let fx: Fixture

  beforeAll(async () => {
    database = await createTestDatabase()
    fx = await seedFixture(database)
  })

  afterAll(async () => {
    await database?.close()
  })

  // =========================================================================
  describe('unauthenticated access', () => {
    it('exposes no patient data to an anonymous caller', async () => {
      for (const table of [
        'patient',
        'treatment_plan',
        'prescription',
        'recovery_log',
        'doctor_note',
        'appointment',
        'chat_message',
        'notification',
        'audit_log',
      ]) {
        await expectDenied(() => database.asAnon(`select * from public.${table}`))
      }
    })

    it('exposes no announcements to an anonymous caller', async () => {
      await expectDenied(() =>
        database.asAnon('select * from public.announcement'),
      )
    })
  })

  // =========================================================================
  describe('patient isolation', () => {
    it('lets a patient read their own record', async () => {
      const rows = await database.asUser(
        fx.aliceUserId,
        'select pat_id from public.patient',
      )
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ pat_id: fx.alicePatId })
    })

    it('hides a patient sharing the same doctor', async () => {
      // Alice and Bob are both doctorA's patients. A policy scoped by doctor
      // rather than by patient would leak Bob's record to Alice here.
      const rows = await database.asUser(
        fx.aliceUserId,
        'select pat_id from public.patient where pat_id = $1',
        [fx.bobPatId],
      )
      expect(rows).toEqual([])
    })

    it('hides a patient under a different doctor', async () => {
      const rows = await database.asUser(
        fx.aliceUserId,
        'select pat_id from public.patient where pat_id = $1',
        [fx.carolPatId],
      )
      expect(rows).toEqual([])
    })

    it.each([
      ['treatment_plan', 'treatment_plan_id'],
      ['prescription', 'prescription_id'],
      ['recovery_log', 'recovery_log_id'],
      ['appointment', 'appointment_id'],
      ['chat_session', 'chat_session_id'],
    ])('scopes %s to the owning patient', async (table, idColumn) => {
      const mine = await database.asUser(
        fx.aliceUserId,
        `select ${idColumn} from public.${table}`,
      )
      expect(mine.length).toBeGreaterThan(0)

      const theirs = await database.asUser(
        fx.carolUserId,
        `select ${idColumn} from public.${table}`,
      )

      const mineIds = mine.map((row) => (row as Record<string, string>)[idColumn])
      const theirsIds = theirs.map(
        (row) => (row as Record<string, string>)[idColumn],
      )
      expect(mineIds.some((id) => theirsIds.includes(id))).toBe(false)
    })

    it('never shows doctor notes to any patient', async () => {
      // Modules 5.4 and 5.5 are doctor-only. The patient this note is about
      // still cannot read it.
      const rows = await database.asUser(
        fx.aliceUserId,
        'select doctor_note_id from public.doctor_note',
      )
      expect(rows).toEqual([])
    })

    it('hides unpublished announcements from patients', async () => {
      const rows = await database.asUser<{ announcement_id: string }>(
        fx.aliceUserId,
        'select announcement_id from public.announcement',
      )
      expect(rows.map((r) => r.announcement_id)).toEqual([
        fx.publishedAnnouncementId,
      ])
    })
  })

  // =========================================================================
  describe('doctor authorization', () => {
    it('shows a doctor exactly their own patients', async () => {
      const rows = await database.asUser<{ pat_id: string }>(
        fx.doctorAUserId,
        'select pat_id from public.patient order by pat_first_name',
      )
      expect(rows.map((r) => r.pat_id).sort()).toEqual(
        [fx.alicePatId, fx.bobPatId].sort(),
      )
    })

    it('hides another doctor’s patient', async () => {
      const rows = await database.asUser(
        fx.doctorAUserId,
        'select pat_id from public.patient where pat_id = $1',
        [fx.carolPatId],
      )
      expect(rows).toEqual([])
    })

    it('hides another doctor’s clinical records', async () => {
      const rows = await database.asUser(
        fx.doctorBUserId,
        'select treatment_plan_id from public.treatment_plan where pat_id = $1',
        [fx.alicePatId],
      )
      expect(rows).toEqual([])
    })

    it('refuses to let a doctor write to a patient who is not theirs', async () => {
      await expectDenied(() =>
        database.asUser(
          fx.doctorBUserId,
          `insert into public.doctor_note (pat_id, doc_id, doctor_note_text)
           values ($1, $2, 'Unauthorised note') returning doctor_note_id`,
          [fx.alicePatId, fx.doctorBId],
        ),
      )
    })

    it('refuses to let a doctor attribute a record to another doctor', async () => {
      // Even for their own patient, doctorA cannot write a plan signed by
      // doctorB: the WITH CHECK pins doc_id to the caller.
      await expectDenied(() =>
        database.asUser(
          fx.doctorAUserId,
          `insert into public.treatment_plan
             (pat_id, doc_id, treatment_plan_title)
           values ($1, $2, 'Forged plan') returning treatment_plan_id`,
          [fx.alicePatId, fx.doctorBId],
        ),
      )
    })

    it('revokes all patient access when a doctor is deactivated', async () => {
      // doctorC still has an account and can authenticate, but module 11.3
      // deactivation must remove data access at the database.
      const rows = await database.asUser(
        fx.doctorCUserId,
        'select pat_id from public.patient',
      )
      expect(rows).toEqual([])
    })
  })

  // =========================================================================
  describe('administrator boundaries', () => {
    it('does not let an administrator read patient records', async () => {
      // The module list gives admin no patient-management module. The
      // dashboard gets counts from an aggregate function instead.
      const rows = await database.asUser(
        fx.adminUserId,
        'select pat_id from public.patient',
      )
      expect(rows).toEqual([])
    })

    it.each([
      'treatment_plan',
      'prescription',
      'recovery_log',
      'doctor_note',
      'chat_message',
      'medication_log',
    ])('does not let an administrator read %s', async (table) => {
      const rows = await database.asUser(
        fx.adminUserId,
        `select * from public.${table}`,
      )
      expect(rows).toEqual([])
    })

    it('lets an administrator list doctors', async () => {
      const rows = await database.asUser(
        fx.adminUserId,
        'select doc_id from public.doctor',
      )
      expect(rows).toHaveLength(3)
    })

    it('lets an administrator read the audit log', async () => {
      const rows = await database.asUser(
        fx.adminUserId,
        'select audit_log_id from public.audit_log',
      )
      expect(rows.length).toBeGreaterThan(0)
    })

    it('hides the audit log from doctors and patients', async () => {
      for (const userId of [fx.doctorAUserId, fx.aliceUserId]) {
        const rows = await database.asUser(
          userId,
          'select audit_log_id from public.audit_log',
        )
        expect(rows).toEqual([])
      }
    })

    it('returns aggregate counts without exposing rows', async () => {
      const rows = await database.asUser<{ admin_dashboard_stats: unknown }>(
        fx.adminUserId,
        'select public.admin_dashboard_stats()',
      )
      const stats = rows[0]?.admin_dashboard_stats as {
        patients: { total: number }
        doctors: { total: number }
      }
      expect(stats.patients.total).toBe(4)
      expect(stats.doctors.total).toBe(3)
    })

    it('refuses the aggregate function to non-administrators', async () => {
      for (const userId of [fx.doctorAUserId, fx.aliceUserId]) {
        await expect(
          database.asUser(userId, 'select public.admin_dashboard_stats()'),
        ).rejects.toThrow(/Administrator privileges/)
      }
    })

    it('reveals no patient content through audit log details', async () => {
      // Administrators can read audit_log but not patient records. If audit
      // details carried row values, the audit trail would become a bypass.
      const rows = await database.asUser<{ audit_log_details: unknown }>(
        fx.adminUserId,
        `select audit_log_details from public.audit_log
          where audit_log_entity in ('patient', 'prescription', 'treatment_plan')`,
      )

      expect(rows.length).toBeGreaterThan(0)
      const serialised = JSON.stringify(rows)
      expect(serialised).not.toContain('Alice')
      expect(serialised).not.toContain('Take with food')
      expect(serialised).not.toContain('Post-operative knee recovery')
    })

    it('puts no personal identifier anywhere in the audit trail', async () => {
      // The test above names the three tables already known to be safe, which
      // is why it did not catch `user_account`. That table was classified as
      // administrative and given `values` disclosure alongside `doctor` and
      // `announcement` — but unlike those it holds a row for every patient,
      // so its entries recorded each patient's email address. An
      // administrator has SELECT on audit_log, so that was readable straight
      // from the API. Found in production, not here.
      //
      // This assertion is deliberately not scoped to a list of tables: it
      // reads the entire audit trail as an administrator and looks for
      // identifiers. A future table added with the wrong disclosure mode
      // fails here without anyone remembering to extend a whitelist.
      const rows = await database.asUser<{ audit_log_details: unknown }>(
        fx.adminUserId,
        'select audit_log_details from public.audit_log',
      )

      expect(rows.length).toBeGreaterThan(0)
      const serialised = JSON.stringify(rows)

      // An email address identifies a person, and "this person is a patient
      // here" is health information even without a diagnosis attached.
      expect(serialised).not.toMatch(
        /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
      )

      // Names of real people, from every role.
      for (const name of ['Alice', 'Santos', 'Bob', 'Carol', 'Dave']) {
        expect(serialised).not.toContain(name)
      }
    })
  })

  // =========================================================================
  describe('privilege escalation', () => {
    it('stops a patient reassigning themselves to another doctor', async () => {
      await expect(
        database.asUser(
          fx.aliceUserId,
          'update public.patient set doc_id = $1 where pat_id = $2',
          [fx.doctorBId, fx.alicePatId],
        ),
      ).rejects.toThrow(/cannot change your assigned doctor/i)
    })

    it('stops a patient changing their own status', async () => {
      await expect(
        database.asUser(
          fx.aliceUserId,
          `update public.patient set pat_status = 'discharged' where pat_id = $1`,
          [fx.alicePatId],
        ),
      ).rejects.toThrow(/cannot change your own patient status/i)
    })

    it('still lets a patient edit their own profile fields', async () => {
      // The guard must not be so broad that module 2.7 stops working.
      await database.asUser(
        fx.aliceUserId,
        `update public.patient set pat_contact_no = '0917-000-0000'
          where pat_id = $1`,
        [fx.alicePatId],
      )

      const [row] = await database.asUser<{ pat_contact_no: string }>(
        fx.aliceUserId,
        'select pat_contact_no from public.patient where pat_id = $1',
        [fx.alicePatId],
      )
      expect(row?.pat_contact_no).toBe('0917-000-0000')
    })

    it('stops a deactivated doctor reactivating themselves', async () => {
      await expect(
        database.asUser(
          fx.doctorCUserId,
          'update public.doctor set doc_is_active = true where doc_id = $1',
          [fx.doctorCId],
        ),
      ).rejects.toThrow(/administrator/i)
    })

    it('stops a patient promoting their own account role', async () => {
      await expectDenied(() =>
        database.asUser(
          fx.aliceUserId,
          `update public.user_account set user_role = 'admin'
            where user_id = $1 returning user_id`,
          [fx.aliceUserId],
        ),
      )

      const [row] = await database.asService<{ user_role: string }>(
        'select user_role from public.user_account where user_id = $1',
        [fx.aliceUserId],
      )
      expect(row?.user_role).toBe('patient')
    })

    it('stops a patient creating a patient record for themselves', async () => {
      await expectDenied(() =>
        database.asUser(
          fx.aliceUserId,
          `insert into public.patient
             (user_id, doc_id, pat_first_name, pat_last_name)
           values ($1, $2, 'Fake', 'Patient') returning pat_id`,
          [fx.aliceUserId, fx.doctorAId],
        ),
      )
    })

    it('stops anyone forging or erasing audit history', async () => {
      for (const userId of [fx.adminUserId, fx.doctorAUserId, fx.aliceUserId]) {
        await expectDenied(() =>
          database.asUser(
            userId,
            `insert into public.audit_log
               (audit_log_action, audit_log_entity)
             values ('forged', 'patient') returning audit_log_id`,
          ),
        )
        await expectDenied(() =>
          database.asUser(
            userId,
            'delete from public.audit_log returning audit_log_id',
          ),
        )
      }
    })
  })

  // =========================================================================
  describe('workflow integrity', () => {
    it('stops a patient approving their own reschedule request', async () => {
      const [request] = await database.asUser<{ reschedule_request_id: string }>(
        fx.aliceUserId,
        `insert into public.reschedule_request
           (appointment_id, user_id, reschedule_request_date,
            reschedule_request_reason)
         values ($1, $2, now() + interval '10 days', 'Work conflict')
         returning reschedule_request_id`,
        [fx.aliceAppointmentId, fx.aliceUserId],
      )

      expect(request).toBeDefined()

      // Module 6.4 assigns approval to the doctor. The patient submitting the
      // request must not be able to grant it.
      await expectDenied(() =>
        database.asUser(
          fx.aliceUserId,
          `update public.reschedule_request
              set reschedule_request_status = 'approved',
                  reschedule_request_responded_at = now()
            where reschedule_request_id = $1
            returning reschedule_request_id`,
          [request!.reschedule_request_id],
        ),
      )
    })

    it('moves the appointment when the doctor approves a reschedule', async () => {
      const [request] = await database.asUser<{ reschedule_request_id: string }>(
        fx.carolUserId,
        `insert into public.reschedule_request
           (appointment_id, user_id, reschedule_request_date)
         values ($1, $2, now() + interval '21 days')
         returning reschedule_request_id`,
        [fx.carolAppointmentId, fx.carolUserId],
      )

      await database.asUser(
        fx.doctorBUserId,
        `update public.reschedule_request
            set reschedule_request_status = 'approved'
          where reschedule_request_id = $1`,
        [request!.reschedule_request_id],
      )

      const [appointment] = await database.asService<{
        appointment_date: string
        appointment_status: string
      }>(
        `select appointment_date, appointment_status
           from public.appointment where appointment_id = $1`,
        [fx.carolAppointmentId],
      )

      // Approval is only meaningful if the appointment actually moves.
      const movedTo = new Date(appointment!.appointment_date).getTime()
      const inTwoWeeks = Date.now() + 14 * 24 * 60 * 60 * 1000
      expect(movedTo).toBeGreaterThan(inTwoWeeks)
      expect(appointment!.appointment_status).toBe('scheduled')
    })

    it('does not bring a cancelled appointment back when a reschedule is approved', async () => {
      // The appointment was cancelled; approving a reschedule against it used
      // to set it straight back to 'scheduled' at a new time, erasing the
      // cancellation from the record entirely. A cancellation is a clinical
      // fact and must survive.
      const [appointment] = await database.asService<{ appointment_id: string }>(
        `insert into public.appointment (pat_id, doc_id, appointment_date)
         values ($1, $2, now() + interval '40 days')
         returning appointment_id`,
        [fx.alicePatId, fx.doctorAId],
      )
      const appointmentId = appointment!.appointment_id

      const [request] = await database.asUser<{ reschedule_request_id: string }>(
        fx.aliceUserId,
        `insert into public.reschedule_request
           (appointment_id, user_id, reschedule_request_date)
         values ($1, $2, now() + interval '50 days')
         returning reschedule_request_id`,
        [appointmentId, fx.aliceUserId],
      )

      // Cancelled after the request was raised — the exact ordering that made
      // this reachable.
      await database.asUser(
        fx.aliceUserId,
        `update public.appointment set appointment_status = 'cancelled'
          where appointment_id = $1`,
        [appointmentId],
      )

      const [before] = await database.asService<{ appointment_date: string }>(
        `select appointment_date from public.appointment
          where appointment_id = $1`,
        [appointmentId],
      )

      await expectDenied(() =>
        database.asUser(
          fx.doctorAUserId,
          `update public.reschedule_request
              set reschedule_request_status = 'approved'
            where reschedule_request_id = $1
            returning reschedule_request_id`,
          [request!.reschedule_request_id],
        ),
      )

      const [after] = await database.asService<{
        appointment_date: string
        appointment_status: string
      }>(
        `select appointment_date, appointment_status from public.appointment
          where appointment_id = $1`,
        [appointmentId],
      )

      expect(after!.appointment_status).toBe('cancelled')
      // Not merely still cancelled — not moved either.
      expect(new Date(after!.appointment_date).getTime()).toBe(
        new Date(before!.appointment_date).getTime(),
      )
    })

    it('does not re-date a completed appointment when a reschedule is approved', async () => {
      // 'completed' and 'no_show' are history. Moving one would rewrite what
      // happened, which is worse than refusing the approval.
      const [appointment] = await database.asService<{ appointment_id: string }>(
        `insert into public.appointment
           (pat_id, doc_id, appointment_date, appointment_status)
         values ($1, $2, now() + interval '60 days', 'scheduled')
         returning appointment_id`,
        [fx.alicePatId, fx.doctorAId],
      )
      const appointmentId = appointment!.appointment_id

      const [request] = await database.asUser<{ reschedule_request_id: string }>(
        fx.aliceUserId,
        `insert into public.reschedule_request
           (appointment_id, user_id, reschedule_request_date)
         values ($1, $2, now() + interval '70 days')
         returning reschedule_request_id`,
        [appointmentId, fx.aliceUserId],
      )

      await database.asService(
        `update public.appointment set appointment_status = 'completed'
          where appointment_id = $1`,
        [appointmentId],
      )

      await expectDenied(() =>
        database.asUser(
          fx.doctorAUserId,
          `update public.reschedule_request
              set reschedule_request_status = 'approved'
            where reschedule_request_id = $1
            returning reschedule_request_id`,
          [request!.reschedule_request_id],
        ),
      )

      const [after] = await database.asService<{ appointment_status: string }>(
        `select appointment_status from public.appointment
          where appointment_id = $1`,
        [appointmentId],
      )
      expect(after!.appointment_status).toBe('completed')
    })

    it('still lets a doctor decline a request against a cancelled appointment', async () => {
      // Refusing the approval must not strand the request. Declining is the
      // way out, and it never touches the appointment, so it stays available.
      const [appointment] = await database.asService<{ appointment_id: string }>(
        `insert into public.appointment
           (pat_id, doc_id, appointment_date, appointment_status)
         values ($1, $2, now() + interval '80 days', 'cancelled')
         returning appointment_id`,
        [fx.alicePatId, fx.doctorAId],
      )

      const [request] = await database.asUser<{ reschedule_request_id: string }>(
        fx.aliceUserId,
        `insert into public.reschedule_request
           (appointment_id, user_id, reschedule_request_date)
         values ($1, $2, now() + interval '90 days')
         returning reschedule_request_id`,
        [appointment!.appointment_id, fx.aliceUserId],
      )

      const declined = await database.asUser<{ reschedule_request_status: string }>(
        fx.doctorAUserId,
        `update public.reschedule_request
            set reschedule_request_status = 'declined'
          where reschedule_request_id = $1
          returning reschedule_request_status`,
        [request!.reschedule_request_id],
      )

      expect(declined[0]?.reschedule_request_status).toBe('declined')

      const [after] = await database.asService<{ appointment_status: string }>(
        `select appointment_status from public.appointment
          where appointment_id = $1`,
        [appointment!.appointment_id],
      )
      expect(after!.appointment_status).toBe('cancelled')
    })

    it('stops a doctor editing medication adherence', async () => {
      // Module 4.6 gives marking-as-taken to the patient only. An adherence
      // record the treating clinician can edit proves nothing.
      const [dose] = await database.asService<{ medication_log_id: string }>(
        `select medication_log_id from public.medication_log
          where medication_schedule_id = $1 limit 1`,
        [fx.aliceScheduleId],
      )

      expect(dose).toBeDefined()

      await expectDenied(() =>
        database.asUser(
          fx.doctorAUserId,
          `update public.medication_log set medication_log_status = 'taken'
            where medication_log_id = $1 returning medication_log_id`,
          [dose!.medication_log_id],
        ),
      )
    })

    it('lets the patient mark a dose taken and stamps the time', async () => {
      const [dose] = await database.asService<{ medication_log_id: string }>(
        `select medication_log_id from public.medication_log
          where medication_schedule_id = $1 limit 1`,
        [fx.aliceScheduleId],
      )

      await database.asUser(
        fx.aliceUserId,
        `update public.medication_log set medication_log_status = 'taken'
          where medication_log_id = $1`,
        [dose!.medication_log_id],
      )

      const [row] = await database.asService<{
        medication_log_status: string
        medication_log_taken_at: string | null
      }>(
        `select medication_log_status, medication_log_taken_at
           from public.medication_log where medication_log_id = $1`,
        [dose!.medication_log_id],
      )

      expect(row?.medication_log_status).toBe('taken')
      expect(row?.medication_log_taken_at).not.toBeNull()
    })

    it('stops a patient rescheduling by editing the appointment directly', async () => {
      await expect(
        database.asUser(
          fx.aliceUserId,
          `update public.appointment
              set appointment_date = now() + interval '60 days'
            where appointment_id = $1`,
          [fx.aliceAppointmentId],
        ),
      ).rejects.toThrow(/reschedule request/i)
    })

    it('stops a patient marking their own appointment completed', async () => {
      await expect(
        database.asUser(
          fx.aliceUserId,
          `update public.appointment set appointment_status = 'completed'
            where appointment_id = $1`,
          [fx.aliceAppointmentId],
        ),
      ).rejects.toThrow(/confirm or cancel/i)
    })

    it('lets a patient confirm attendance', async () => {
      await database.asUser(
        fx.aliceUserId,
        `update public.appointment set appointment_status = 'confirmed'
          where appointment_id = $1`,
        [fx.aliceAppointmentId],
      )

      const [row] = await database.asUser<{ appointment_status: string }>(
        fx.aliceUserId,
        'select appointment_status from public.appointment where appointment_id = $1',
        [fx.aliceAppointmentId],
      )
      expect(row?.appointment_status).toBe('confirmed')
    })

    it('stops a patient booking with a doctor who is not theirs', async () => {
      await expect(
        database.asUser(
          fx.aliceUserId,
          `insert into public.appointment (pat_id, doc_id, appointment_date)
           values ($1, $2, now() + interval '5 days')`,
          [fx.alicePatId, fx.doctorBId],
        ),
      ).rejects.toThrow(/assigned doctor/i)
    })

    it('stops a patient booking on behalf of another patient', async () => {
      await expectDenied(() =>
        database.asUser(
          fx.aliceUserId,
          `insert into public.appointment (pat_id, doc_id, appointment_date)
           values ($1, $2, now() + interval '5 days') returning appointment_id`,
          [fx.bobPatId, fx.doctorAId],
        ),
      )
    })

    // Module 6.1 from the clinician's side. The interface only offers a
    // doctor their own caseload, but the interface is not the boundary.
    it('lets a doctor book for their own patient', async () => {
      const [row] = await database.asUser<{ appointment_id: string }>(
        fx.doctorAUserId,
        `insert into public.appointment (pat_id, doc_id, appointment_date)
         values ($1, $2, now() + interval '5 days') returning appointment_id`,
        [fx.alicePatId, fx.doctorAId],
      )
      expect(row?.appointment_id).toBeTruthy()
    })

    it('stops a doctor booking for a patient who is not theirs', async () => {
      await expectDenied(() =>
        database.asUser(
          fx.doctorBUserId,
          `insert into public.appointment (pat_id, doc_id, appointment_date)
           values ($1, $2, now() + interval '5 days') returning appointment_id`,
          [fx.alicePatId, fx.doctorBId],
        ),
      )
    })

    // ---------------------------------------------------------------------
    // One action, one appointment. The interface refuses a second submission
    // synchronously, but that guard lives in one browser tab; these are the
    // rules that hold when two requests arrive concurrently from anywhere.
    it('refuses a second live appointment in the same slot', async () => {
      const insert = () =>
        database.asUser(
          fx.doctorAUserId,
          `insert into public.appointment (pat_id, doc_id, appointment_date)
           values ($1, $2, timestamptz '2030-06-01 09:30+00')
           returning appointment_id`,
          [fx.alicePatId, fx.doctorAId],
        )

      await insert()
      await expect(insert()).rejects.toThrow(/duplicate key|unique/i)
    })

    it('still allows a second appointment at a different time', async () => {
      const [row] = await database.asUser<{ appointment_id: string }>(
        fx.doctorAUserId,
        `insert into public.appointment (pat_id, doc_id, appointment_date)
         values ($1, $2, timestamptz '2030-06-02 11:00+00')
         returning appointment_id`,
        [fx.alicePatId, fx.doctorAId],
      )
      expect(row?.appointment_id).toBeTruthy()
    })

    it('lets a cancelled slot be booked again', async () => {
      await database.asUser(
        fx.doctorAUserId,
        `insert into public.appointment (pat_id, doc_id, appointment_date)
         values ($1, $2, timestamptz '2030-07-01 09:00+00')`,
        [fx.alicePatId, fx.doctorAId],
      )
      await database.asService(
        `update public.appointment set appointment_status = 'cancelled'
          where pat_id = $1 and appointment_date = timestamptz '2030-07-01 09:00+00'`,
        [fx.alicePatId],
      )

      // Cancelling frees the slot; the rule only covers live appointments.
      const [row] = await database.asUser<{ appointment_id: string }>(
        fx.doctorAUserId,
        `insert into public.appointment (pat_id, doc_id, appointment_date)
         values ($1, $2, timestamptz '2030-07-01 09:00+00')
         returning appointment_id`,
        [fx.alicePatId, fx.doctorAId],
      )
      expect(row?.appointment_id).toBeTruthy()
    })

    it('does not let history block a new booking', async () => {
      const [first] = await database.asUser<{ appointment_id: string }>(
        fx.doctorAUserId,
        `insert into public.appointment (pat_id, doc_id, appointment_date)
         values ($1, $2, timestamptz '2030-08-01 09:00+00')
         returning appointment_id`,
        [fx.alicePatId, fx.doctorAId],
      )
      // Migration 78: only an accepted request can be completed.
      await database.asUser(fx.aliceUserId, `select public.respond_appointment_request($1, 'confirmed')`, [
        first!.appointment_id,
      ])
      await database.asService(
        `update public.appointment set appointment_status = 'completed'
          where pat_id = $1 and appointment_date = timestamptz '2030-08-01 09:00+00'`,
        [fx.alicePatId],
      )

      const [row] = await database.asUser<{ appointment_id: string }>(
        fx.doctorAUserId,
        `insert into public.appointment (pat_id, doc_id, appointment_date)
         values ($1, $2, timestamptz '2030-08-01 09:00+00')
         returning appointment_id`,
        [fx.alicePatId, fx.doctorAId],
      )
      expect(row?.appointment_id).toBeTruthy()
    })

    it('keeps the rule per patient and per clinician', async () => {
      // Same instant, different patient: legitimate, and a clinic that could
      // not do this could not run two rooms.
      await database.asUser(
        fx.doctorAUserId,
        `insert into public.appointment (pat_id, doc_id, appointment_date)
         values ($1, $2, timestamptz '2030-09-01 09:00+00')`,
        [fx.alicePatId, fx.doctorAId],
      )
      const [row] = await database.asUser<{ appointment_id: string }>(
        fx.doctorAUserId,
        `insert into public.appointment (pat_id, doc_id, appointment_date)
         values ($1, $2, timestamptz '2030-09-01 09:00+00')
         returning appointment_id`,
        [fx.bobPatId, fx.doctorAId],
      )
      expect(row?.appointment_id).toBeTruthy()
    })

    it('stops a doctor booking someone else’s patient onto their own list', async () => {
      // The pairing is what the trigger checks, so naming the correct
      // assigned doctor does not make the caller entitled to create it.
      await expectDenied(() =>
        database.asUser(
          fx.doctorBUserId,
          `insert into public.appointment (pat_id, doc_id, appointment_date)
           values ($1, $2, now() + interval '5 days') returning appointment_id`,
          [fx.alicePatId, fx.doctorAId],
        ),
      )
    })
  })

  // =========================================================================
  describe('notifications', () => {
    it('shows a user only their own notifications', async () => {
      const [inserted] = await database.asService<{ notification_id: string }>(
        `insert into public.notification
           (user_id, notification_type, notification_message)
         values ($1, 'general', 'For Alice only')
         returning notification_id`,
        [fx.aliceUserId],
      )

      // Since migration 76 the fixture's published clinic announcement has
      // notified Bob too, so his view is checked for whose rows it holds.
      const bobsView = await database.asUser<{ notification_id: string; user_id: string }>(
        fx.bobUserId,
        'select notification_id, user_id from public.notification',
      )
      expect(bobsView.map((row) => row.notification_id)).not.toContain(inserted!.notification_id)
      expect(bobsView.every((row) => row.user_id === fx.bobUserId)).toBe(true)

      // Earlier tests in this file cancel Alice's appointments, and since
      // F-02 each cancellation writes her a notice too. So this checks what
      // she sees against what is addressed to her, not against a fixed count.
      const alicesView = await database.asUser<{
        notification_id: string
        user_id: string
      }>(
        fx.aliceUserId,
        'select notification_id, user_id from public.notification',
      )
      const [addressed] = await database.asService<{ count: number }>(
        'select count(*)::int as count from public.notification where user_id = $1',
        [fx.aliceUserId],
      )
      expect(alicesView.map((row) => row.notification_id)).toContain(
        inserted!.notification_id,
      )
      expect(alicesView.every((row) => row.user_id === fx.aliceUserId)).toBe(true)
      expect(alicesView).toHaveLength(addressed!.count)
    })

    it('lets a doctor notify their own patient but nobody else’s', async () => {
      // A general message: from migration 41 that is the only kind a doctor
      // writes (tests/db/doctor-notifications.test.ts).
      await database.asUser(
        fx.doctorAUserId,
        `insert into public.notification
           (user_id, notification_type, notification_message)
         values ($1, 'general', 'Please review your plan')`,
        [fx.aliceUserId],
      )

      await expectDenied(() =>
        database.asUser(
          fx.doctorAUserId,
          `insert into public.notification
             (user_id, notification_type, notification_message)
           values ($1, 'general', 'Not your patient') returning notification_id`,
          [fx.carolUserId],
        ),
      )
    })
  })
})
