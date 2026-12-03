/**
 * RecoverEase Clinic's defense-demo records end with a synthetic-data label
 * ("SYNTHETIC DEFENSE DEMO — NOT FOR CLINICAL USE."). The stored text is
 * left as it is; only its display drops the label, and only for this clinic.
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

/** The label exactly as stored (with its leading space), or '' when there is none. */
function storedLabel(text: string | null | undefined, clinicId: string | null | undefined): string {
  if (typeof text !== 'string') return ''
  return text.slice(withoutDemoLabel(text, clinicId).length)
}

/** Characters the stored label takes, to keep a saved edit within the field's limit. */
export function demoLabelLength(text: string | null | undefined, clinicId: string | null | undefined): number {
  return storedLabel(text, clinicId).length
}

/**
 * What to save from an edit box that showed `withoutDemoLabel(stored)`: the
 * stored text itself when nothing changed, the edit with the stored label
 * put back when it did, and a cleared box as cleared.
 */
export function withDemoLabelRestored(
  edited: string,
  stored: string | null | undefined,
  clinicId: string | null | undefined,
): string {
  const label = storedLabel(stored, clinicId)
  if (!label) return edited
  if (edited === withoutDemoLabel(stored, clinicId)) return stored as string
  if (edited.trim() === '') return edited
  // The box was filled before the clinic was known, so it still carries a label.
  if (storedLabel(edited, clinicId)) return edited
  return `${edited.trimEnd()}${label}`
}
