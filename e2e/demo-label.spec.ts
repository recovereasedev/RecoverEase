import type { Page } from '@playwright/test'

import { datasetFor, expect, IDS, test } from './support/fixtures'

/**
 * RecoverEase Clinic's defense-demo records end with a synthetic-data label.
 * Every role of that clinic reads them without it; any other clinic reads
 * them as stored. The label is in the stored text, as in production; only
 * the clinic each account belongs to differs between the two runs.
 */

const LABELLED = '783eee14-faf2-4fd4-bf7a-37dfb04841d5'
const OTHER = 'e0d42c98-0000-4000-8000-000000000000'
const L = ' SYNTHETIC DEFENSE DEMO — NOT FOR CLINICAL USE.'
const TEXT_FIELDS = [
  'treatment_plan_description',
  'medication_schedule_instructions',
  'recovery_log_notes',
  'announcement_content',
  'doctor_note_text',
  'reschedule_request_reason',
]

function dataset(role: 'patient' | 'doctor' | 'admin', clinicId: string) {
  const data = datasetFor(role)
  for (const [table, rows] of Object.entries(data)) {
    data[table] = rows.map((row) => {
      const next: Record<string, unknown> = { ...row }
      if (table === 'doctor' || table === 'admin') next['clinic_id'] = clinicId
      for (const field of TEXT_FIELDS) {
        if (field in next) next[field] = `${String(next[field] ?? 'Note.')}${L}`
      }
      if (table === 'medication_schedule') next['medication_schedule_instructions'] = `After meals.${L}`
      return next
    })
  }
  return data
}

async function shot(page: Page, name: string) {
  const dir = process.env['DEMO_SHOTS']
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true })
}

const PAGES = {
  patient: ['/patient', '/patient/treatment', '/patient/medications', '/patient/roadmap', '/patient/recovery', '/patient/announcements', '/patient/profile'],
  doctor: [
    '/doctor',
    `/doctor/patients/${IDS.alicePat}?tab=treatment`,
    `/doctor/patients/${IDS.alicePat}?tab=medication`,
    `/doctor/patients/${IDS.alicePat}?tab=notes`,
    '/doctor/appointments',
    '/doctor/announcements',
  ],
  admin: ['/admin', '/admin/announcements', '/admin/settings', '/admin/doctors'],
} as const

for (const role of ['patient', 'doctor', 'admin'] as const) {
  test.describe(`the ${role}`, () => {
    test('reads RecoverEase Clinic’s records without the label', async ({ page, signInAs }) => {
      await signInAs(role, dataset(role, LABELLED))
      for (const path of PAGES[role]) {
        await page.goto(path)
        await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
        await page.waitForLoadState('networkidle')
        await expect(page.getByText(/SYNTHETIC DEFENSE DEMO/), path).toHaveCount(0)
        await shot(page, `${role}${path.replace(/[/?=]/g, '_')}`)
      }
    })

    test('reads another clinic’s records as stored', async ({ page, signInAs }) => {
      await signInAs(role, dataset(role, OTHER))
      const path = { patient: '/patient/treatment', doctor: `/doctor/patients/${IDS.alicePat}?tab=treatment`, admin: '/admin/announcements' }[role]
      await page.goto(path)
      await expect(page.getByText(/SYNTHETIC DEFENSE DEMO/).first()).toBeVisible()
    })
  })
}

test('the doctor’s plan description box opens without the label', async ({ page, signInAs }) => {
  await signInAs('doctor', dataset('doctor', LABELLED))
  await page.goto(`/doctor/patients/${IDS.alicePat}?tab=treatment`)
  await page.getByRole('button', { name: 'Edit plan' }).click()
  await expect(page.getByRole('textbox', { name: 'Description' })).toHaveValue('Twelve week programme.')
  await shot(page, 'doctor_edit-plan')
})

// The stub Super Admin has no second sign-in step yet, so this reaches the
// authenticator setup page; the console itself is covered by
// super-admin-console.spec.ts.
test('the Super Admin still reaches the platform sign-in step', async ({ page, signInAs }) => {
  await signInAs('super_admin')
  await page.goto('/platform')
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  await shot(page, 'super-admin_platform')
})
