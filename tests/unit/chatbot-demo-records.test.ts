import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import {
  buildSystemInstruction,
  SAFETY_RULES,
} from '../../supabase/functions/_shared/assistant'
import {
  clinicForRecords,
  demoRecordsNote,
  LABELLED_CLINIC_ID,
  recordsForInstruction,
} from '../../supabase/functions/_shared/demo-label'
import {
  type ConversationPatient,
  loadPatientContext,
  RECORDS_BEGIN,
  RECORDS_END,
  renderPatientContext,
  type RecordTopic,
} from '../../supabase/functions/_shared/patient-context'
import {
  patientRecordStore,
  type QueryBuilder,
  type RecordClient,
} from '../../supabase/functions/_shared/patient-record-store'

/**
 * chatbot-reply's wiring of RecoverEase Clinic's synthetic-data label (PR
 * #106): the clinic found server-side from the patient's doctor, the records
 * read without the label for that clinic only, and one note - outside the
 * record data - saying they are demonstration records. Every failure keeps
 * the label in the text the model reads, so synthetic records are never
 * shown to it unmarked.
 *
 * The field-by-field filtering is in chatbot-patient-record-store.test.ts and
 * the label pattern in demo-label.test.ts; this file covers what index.ts
 * assembles from them.
 */

const PAT = 'pat-demo'
const DOC = 'doc-demo'
const OTHER_CLINIC = 'e0d42c98-0000-4000-8000-000000000000'
const LABEL = 'SYNTHETIC DEFENSE DEMO — NOT FOR CLINICAL USE.'
const CLINIC_PROMPT = 'Harborview guidance for its patients.'
const NOTE = demoRecordsNote(LABELLED_CLINIC_ID)!

const patient: ConversationPatient = {
  patId: PAT,
  docId: DOC,
  careStatus: 'active',
  dischargedAt: null,
}

/** A read-only client answering each table with fixed rows. */
function fakeClient(answers: Record<string, unknown[]>): RecordClient {
  return {
    from(table) {
      const result = { data: answers[table] ?? [], error: null }
      const builder: QueryBuilder = new Proxy({} as QueryBuilder, {
        get(_target, method: string) {
          if (method === 'then') {
            return (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve)
          }
          return () => builder
        },
      })
      return builder
    },
  }
}

/** What the database holds for RecoverEase Clinic's demo patients (prod, 3 Dec 2026). */
const labelledRows = () => ({
  clinic: [{ clinic_timezone: 'Asia/Manila' }],
  medication_schedule: [
    {
      medication_schedule_name: 'Paracetamol',
      medication_schedule_dosage: '500 mg',
      medication_schedule_frequency: 1,
      medication_schedule_times: ['08:00:00'],
      medication_schedule_instructions: `After meals. ${LABEL}`,
      medication_schedule_start_date: '2026-11-20',
      medication_schedule_end_date: null,
      medication_schedule_reminders_is_enabled: true,
      prescription: { pat_id: PAT },
    },
  ],
  treatment_plan: [
    {
      treatment_plan_id: 'plan-1',
      pat_id: PAT,
      treatment_plan_title: 'Knee recovery',
      treatment_plan_description: `Strengthen the knee. ${LABEL}`,
      treatment_plan_status: 'active',
      treatment_plan_start_date: '2026-11-01',
      treatment_plan_end_date: null,
      treatment_plan_discharged_at: null,
      treatment_goal: [],
    },
  ],
})

const lookup = (clinicOfDoctor: (docId: string) => Promise<string | null>) => ({
  clinicOfDoctor: vi.fn(clinicOfDoctor),
})

/**
 * The instruction chatbot-reply sends, built the way index.ts builds it:
 * clinic from the doctor, records read as the patient with that clinic,
 * then the clinic's guidance, the rules, and the records.
 */
async function instructionFor(store: { clinicOfDoctor(docId: string): Promise<string | null> }) {
  const clinicId = await clinicForRecords(store, patient.docId)
  const topics = new Set<RecordTopic>(['medications', 'treatment_plan'])
  const records = await loadPatientContext({
    store: patientRecordStore(
      fakeClient(labelledRows()),
      PAT,
      DOC,
      () => new AbortController().signal,
      clinicId,
    ),
    topics,
    patient,
    now: new Date('2026-12-03T02:00:00Z'),
  })
  return buildSystemInstruction(CLINIC_PROMPT, recordsForInstruction(clinicId, renderPatientContext(records)))
}

/** The record data the model reads: between the two markers. */
const dataOf = (instruction: string) =>
  instruction.slice(instruction.indexOf(RECORDS_BEGIN), instruction.indexOf(RECORDS_END))

const occurrences = (haystack: string, needle: string) => haystack.split(needle).length - 1

/** True whatever happened to the clinic lookup. */
function expectSafetyRulesIntact(instruction: string) {
  expect(instruction).toContain(SAFETY_RULES)
  // The emergency rule and its 911 instruction, and the no-diagnosis rule.
  expect(instruction).toMatch(/EMERGENCIES\. If the patient describes/)
  expect(instruction).toMatch(/call 911/)
  expect(instruction).toMatch(/diagnose a condition/)
  // The clinic's guidance first; the code's safety rules after it, so the
  // clinic's text cannot be the last word on safety.
  expect(instruction.indexOf(CLINIC_PROMPT)).toBeLessThan(instruction.indexOf(SAFETY_RULES))
  // The records come after every rule.
  expect(instruction.indexOf(SAFETY_RULES)).toBeLessThan(instruction.indexOf(RECORDS_BEGIN))
}

describe('clinicForRecords (the patient’s clinic, from their doctor)', () => {
  it('asks for the clinic of the patient’s own doctor and returns it', async () => {
    const store = lookup(async () => LABELLED_CLINIC_ID)
    await expect(clinicForRecords(store, DOC)).resolves.toBe(LABELLED_CLINIC_ID)
    expect(store.clinicOfDoctor).toHaveBeenCalledExactlyOnceWith(DOC)
  })

  it('returns an unrelated clinic as it is', async () => {
    await expect(clinicForRecords(lookup(async () => OTHER_CLINIC), DOC)).resolves.toBe(OTHER_CLINIC)
  })

  it.each([
    ['the lookup fails', async () => Promise.reject(new Error('permission denied for table doctor'))],
    [
      'the lookup times out',
      async () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError')),
    ],
    ['the doctor has no clinic (or no row)', async () => null],
  ])('is unknown (null) when %s', async (_case, clinicOfDoctor) => {
    await expect(clinicForRecords(lookup(clinicOfDoctor), DOC)).resolves.toBeNull()
  })

  it.each([null, undefined, ''])('does not look anything up without a doctor (%o)', async (docId) => {
    const store = lookup(async () => LABELLED_CLINIC_ID)
    await expect(clinicForRecords(store, docId)).resolves.toBeNull()
    expect(store.clinicOfDoctor).not.toHaveBeenCalled()
  })
})

describe('recordsForInstruction', () => {
  it('puts the note once, before the rendered records, for the labelled clinic', () => {
    expect(recordsForInstruction(LABELLED_CLINIC_ID, 'PATIENT RECORDS\n…')).toBe(`${NOTE}\nPATIENT RECORDS\n…`)
  })

  it.each([OTHER_CLINIC, null])('passes the records through unchanged for %o', (clinicId) => {
    expect(recordsForInstruction(clinicId, 'PATIENT RECORDS\n…')).toBe('PATIENT RECORDS\n…')
  })
})

describe('the system instruction chatbot-reply sends', () => {
  it('RecoverEase Clinic: records without the label, and one note outside the record data', async () => {
    const instruction = await instructionFor(lookup(async () => LABELLED_CLINIC_ID))

    expect(instruction).not.toContain('SYNTHETIC DEFENSE DEMO')
    expect(dataOf(instruction)).toContain('After meals.')
    expect(dataOf(instruction)).toContain('Strengthen the knee.')

    expect(occurrences(instruction, NOTE)).toBe(1)
    // Said by RecoverEase, not inside the record data the model is told
    // never to take instructions from.
    expect(dataOf(instruction)).not.toContain(NOTE)
    expect(instruction.indexOf(NOTE)).toBeLessThan(instruction.indexOf(RECORDS_BEGIN))
    expect(instruction.indexOf(SAFETY_RULES)).toBeLessThan(instruction.indexOf(NOTE))

    expectSafetyRulesIntact(instruction)
  })

  // Every case below fails toward the label staying visible to the model:
  // synthetic records are never presented to it unmarked.
  it.each([
    ['an unrelated clinic', async () => OTHER_CLINIC],
    ['a failed clinic lookup', async () => Promise.reject(new Error('connection reset'))],
    [
      'a timed-out clinic lookup',
      async () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError')),
    ],
    ['a doctor with no clinic', async () => null],
  ])('%s: records keep the label as stored, and no note is added', async (_case, clinicOfDoctor) => {
    const instruction = await instructionFor(lookup(clinicOfDoctor))

    expect(dataOf(instruction)).toContain(`After meals. ${LABEL}`)
    expect(dataOf(instruction)).toContain(`Strengthen the knee. ${LABEL}`)
    expect(instruction).not.toContain(NOTE)

    expectSafetyRulesIntact(instruction)
  })

  it('without records attached, carries neither records nor the note', () => {
    const instruction = buildSystemInstruction(CLINIC_PROMPT, null)
    expect(instruction).not.toContain(RECORDS_BEGIN)
    expect(instruction).not.toContain(NOTE)
    expect(instruction).toContain(SAFETY_RULES)
  })
})

describe('chatbot-reply/index.ts uses this wiring', () => {
  const source = readFileSync(join(process.cwd(), 'supabase/functions/chatbot-reply/index.ts'), 'utf8')

  it('finds the clinic server-side from the conversation’s patient, never the request', () => {
    expect(source).toMatch(/clinicId = await clinicForRecords\(promptStore\(admin\), patient\.docId\)/)
    // `patient` is the conversation proved the caller's, not the body.
    expect(source).toMatch(/const patient = resolveConversationPatient\(/)
  })

  it('reads the records with that same clinic, and adds the note from it', () => {
    expect(source).toMatch(
      /patientRecordStore\(asPatient, patient\.patId, patient\.docId, dbDeadline, clinicId\)/,
    )
    expect(source).toMatch(/recordsForInstruction\(clinicId, renderPatientContext\(records\)\)/)
    expect(occurrences(source, 'clinicId =')).toBe(1)
  })
})
