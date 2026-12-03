import { describe, expect, it } from 'vitest'

import { LABELLED_CLINIC_ID, withoutDemoLabel } from '@/lib/demo-label'

const OTHER_CLINIC = 'e0d42c98-0000-4000-8000-000000000000'
const LABEL = 'SYNTHETIC DEFENSE DEMO — NOT FOR CLINICAL USE.'

describe('withoutDemoLabel', () => {
  it('drops the trailing synthetic-data label for the labelled clinic', () => {
    expect(withoutDemoLabel(`Take with food. ${LABEL}`, LABELLED_CLINIC_ID)).toBe('Take with food.')
  })

  it('handles the hyphen variant and trailing whitespace', () => {
    expect(
      withoutDemoLabel('Walk daily. SYNTHETIC DEFENSE DEMO - NOT FOR CLINICAL USE.  ', LABELLED_CLINIC_ID),
    ).toBe('Walk daily.')
  })

  it('returns an empty string when the text is only the label', () => {
    expect(withoutDemoLabel(LABEL, LABELLED_CLINIC_ID)).toBe('')
  })

  it('leaves every other clinic untouched', () => {
    const text = `Take with food. ${LABEL}`
    expect(withoutDemoLabel(text, OTHER_CLINIC)).toBe(text)
    expect(withoutDemoLabel(text, null)).toBe(text)
    expect(withoutDemoLabel(text, undefined)).toBe(text)
  })

  it('leaves text without the label, and empty values, as they are', () => {
    expect(withoutDemoLabel('Take with food.', LABELLED_CLINIC_ID)).toBe('Take with food.')
    expect(withoutDemoLabel('A demo of the exercise.', LABELLED_CLINIC_ID)).toBe('A demo of the exercise.')
    expect(withoutDemoLabel(null, LABELLED_CLINIC_ID)).toBeNull()
    expect(withoutDemoLabel(undefined, LABELLED_CLINIC_ID)).toBeUndefined()
  })

  it('only strips the label at the end, not mid-text', () => {
    const text = `${LABEL} Then rest.`
    expect(withoutDemoLabel(text, LABELLED_CLINIC_ID)).toBe(text)
  })
})
