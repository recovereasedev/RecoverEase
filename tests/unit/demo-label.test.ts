import { describe, expect, it } from 'vitest'

import {
  demoLabelLength,
  LABELLED_CLINIC_ID,
  withDemoLabelRestored,
  withoutDemoLabel,
} from '@/lib/demo-label'

import * as chat from '../../supabase/functions/_shared/demo-label'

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

describe('the guidance chat copy (supabase/functions/_shared/demo-label.ts)', () => {
  const CASES: [string, string | null][] = [
    [`Take with food. ${LABEL}`, LABELLED_CLINIC_ID],
    ['Walk daily. SYNTHETIC DEFENSE DEMO - NOT FOR CLINICAL USE.  ', LABELLED_CLINIC_ID],
    [LABEL, LABELLED_CLINIC_ID],
    [`Take with food. ${LABEL}`, OTHER_CLINIC],
    [`${LABEL} Then rest.`, LABELLED_CLINIC_ID],
    ['A demo of the exercise.', LABELLED_CLINIC_ID],
  ]

  it('behaves exactly like the app copy', () => {
    expect(chat.LABELLED_CLINIC_ID).toBe(LABELLED_CLINIC_ID)
    for (const [text, clinic] of CASES) {
      expect(chat.withoutDemoLabel(text, clinic)).toBe(withoutDemoLabel(text, clinic))
    }
  })

  it('adds one note, once, to the labelled clinic’s records only', () => {
    expect(chat.demoRecordsNote(LABELLED_CLINIC_ID)).toMatch(/demonstration/i)
    expect(chat.demoRecordsNote(LABELLED_CLINIC_ID)).toMatch(/not .*verified clinical information/i)
    expect(chat.demoRecordsNote(OTHER_CLINIC)).toBeNull()
    expect(chat.demoRecordsNote(null)).toBeNull()
  })
})

describe('withDemoLabelRestored (edit boxes)', () => {
  const STORED = `Take with food. ${LABEL}`

  it('saves an unchanged box as the exact stored text', () => {
    expect(withDemoLabelRestored('Take with food.', STORED, LABELLED_CLINIC_ID)).toBe(STORED)
  })

  it('keeps the stored label, byte for byte, after an edit', () => {
    expect(withDemoLabelRestored('Take with water.  ', STORED, LABELLED_CLINIC_ID)).toBe(
      `Take with water. ${LABEL}`,
    )
    const hyphen = 'Rest. SYNTHETIC DEFENSE DEMO - NOT FOR CLINICAL USE.'
    expect(withDemoLabelRestored('Rest more.', hyphen, LABELLED_CLINIC_ID)).toBe(
      'Rest more. SYNTHETIC DEFENSE DEMO - NOT FOR CLINICAL USE.',
    )
  })

  it('never adds the label twice when the box still shows it', () => {
    expect(withDemoLabelRestored(`Take with water. ${LABEL}`, STORED, LABELLED_CLINIC_ID)).toBe(
      `Take with water. ${LABEL}`,
    )
  })

  it('saves a cleared box as cleared', () => {
    expect(withDemoLabelRestored('', STORED, LABELLED_CLINIC_ID)).toBe('')
    expect(withDemoLabelRestored('   ', STORED, LABELLED_CLINIC_ID)).toBe('   ')
  })

  it('changes nothing for other clinics or unlabelled text', () => {
    expect(withDemoLabelRestored('Edited', STORED, OTHER_CLINIC)).toBe('Edited')
    expect(withDemoLabelRestored('Edited', 'Take with food.', LABELLED_CLINIC_ID)).toBe('Edited')
    expect(withDemoLabelRestored('New', null, LABELLED_CLINIC_ID)).toBe('New')
  })

  it('says how much room the restored label takes', () => {
    expect(demoLabelLength(STORED, LABELLED_CLINIC_ID)).toBe(` ${LABEL}`.length)
    expect(demoLabelLength(STORED, OTHER_CLINIC)).toBe(0)
    expect(demoLabelLength(null, LABELLED_CLINIC_ID)).toBe(0)
  })
})
