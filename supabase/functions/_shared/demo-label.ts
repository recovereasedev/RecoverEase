/**
 * RecoverEase Clinic's defense-demo records end with a synthetic-data label
 * ("SYNTHETIC DEFENSE DEMO — NOT FOR CLINICAL USE."). The stored text is left
 * as it is; the guidance chat reads it without the label, and only for this
 * clinic. Kept in step with src/lib/demo-label.ts (tests/unit/demo-label.test.ts).
 */
export const LABELLED_CLINIC_ID = '783eee14-faf2-4fd4-bf7a-37dfb04841d5'

const DEMO_LABEL = /\s*SYNTHETIC DEFENSE DEMO\b[^\n]*?NOT FOR CLINICAL USE\.?\s*$/

export function withoutDemoLabel<T extends string | null | undefined>(
  text: T,
  clinicId: string | null | undefined,
): T {
  if (typeof text !== 'string' || clinicId !== LABELLED_CLINIC_ID) return text
  return text.replace(DEMO_LABEL, '') as T
}

/**
 * The label's meaning, said once for the whole record block rather than on
 * every field: these records are demonstration data. Null for any other clinic.
 */
export function demoRecordsNote(clinicId: string | null | undefined): string | null {
  if (clinicId !== LABELLED_CLINIC_ID) return null
  return 'Note: these records belong to a demonstration clinic. Do not present them as verified clinical information.'
}

/**
 * The patient's clinic for reading their records, from the doctor on the
 * conversation proved theirs (never from the request). Null - which keeps
 * the label in the text - when there is no doctor or the lookup fails or
 * times out, so demo records are never shown to the model unmarked.
 */
export async function clinicForRecords(
  store: { clinicOfDoctor(docId: string): Promise<string | null> },
  docId: string | null | undefined,
): Promise<string | null> {
  if (!docId) return null
  try {
    return (await store.clinicOfDoctor(docId)) ?? null
  } catch {
    return null
  }
}

/** The rendered records, after the demo note when the clinic has one. */
export function recordsForInstruction(clinicId: string | null | undefined, rendered: string): string {
  return [demoRecordsNote(clinicId), rendered].filter(Boolean).join('\n')
}
