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
