import { datasetFor, expect, test } from './support/fixtures'

/**
 * Filters on the doctor's patient list. They narrow the caseload the
 * database already returned (scope is the RLS policy's); nothing is
 * re-queried. Account status (can sign in) and Care status (in care or
 * discharged) are separate, and combine with the name search.
 */

function caseload() {
  const [alice, bob] = datasetFor('doctor')['patient']!
  return [
    alice!, // Alice Santos: active, in care
    { ...bob!, pat_status: 'inactive' }, // Bob Reyes: inactive, in care
    {
      ...alice!,
      pat_id: 'pat-cara',
      user_id: 'user-cara',
      pat_first_name: 'Cara',
      pat_last_name: 'Santos',
      pat_care_status: 'discharged',
      pat_care_closure_reason: 'completed_recovery',
      pat_care_discharged_at: '2026-03-10T03:00:00Z',
    }, // Cara Santos: active, discharged
    {
      ...bob!,
      pat_id: 'pat-dan',
      user_id: 'user-dan',
      pat_first_name: 'Dan',
      pat_last_name: 'Lim',
      pat_status: 'inactive',
      pat_care_status: 'discharged',
      pat_care_closure_reason: 'transferred',
      pat_care_discharged_at: '2026-03-11T03:00:00Z',
    }, // Dan Lim: inactive, discharged
  ]
}

test.describe('the doctor’s patient list filters', () => {
  test('combine Inactive and In Care, then discharged, search and clearing', async ({ page, signInAs }) => {
    await signInAs('doctor', { patient: caseload() })
    await page.goto('/doctor/patients')

    const table = page.getByRole('table', { name: 'Patients assigned to you' })
    const names = table.locator('tbody tr th')
    await expect(names).toHaveCount(4)
    await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0)

    await page.getByLabel('Account status').selectOption('inactive')
    await page.getByLabel('Care status').selectOption('in_care')
    await expect(names).toHaveText(['Bob Reyes'])
    await expect(page.getByRole('status')).toHaveText('Showing 1 of 4 patients')

    await page.getByLabel('Account status').selectOption('all')
    await page.getByLabel('Care status').selectOption('discharged')
    await expect(names).toHaveText(['Dan Lim', 'Cara Santos'])

    await page.getByLabel('Search patients by name').fill('santos')
    await expect(names).toHaveText(['Cara Santos'])

    await page.getByRole('button', { name: 'Clear filters' }).click()
    await expect(names).toHaveCount(4)
    await expect(page.getByLabel('Account status')).toHaveValue('all')
    await expect(page.getByLabel('Care status')).toHaveValue('all')
    await expect(page.getByLabel('Search patients by name')).toHaveValue('')
    await expect(page.getByRole('status')).toHaveCount(0)
  })

  test('say so when nothing matches, and Clear filters brings the list back', async ({ page, signInAs }) => {
    await signInAs('doctor', { patient: caseload() })
    await page.goto('/doctor/patients')

    await page.getByLabel('Search patients by name').fill('Alice')
    await page.getByLabel('Care status').selectOption('discharged')
    await expect(page.getByText('No patients match these filters.')).toBeVisible()
    await expect(page.getByRole('table')).toHaveCount(0)

    await page.getByRole('main').getByRole('button', { name: 'Clear filters' }).last().click()
    await expect(page.getByRole('table', { name: 'Patients assigned to you' }).locator('tbody tr')).toHaveCount(4)
  })

  test('stack on a 375px phone without sideways scrolling', async ({ page, signInAs }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await signInAs('doctor', { patient: caseload() })
    await page.goto('/doctor/patients')

    const group = page.getByRole('group', { name: 'Filter patients' })
    await expect(group).toBeVisible()
    const account = await page.getByLabel('Account status').boundingBox()
    const care = await page.getByLabel('Care status').boundingBox()
    expect(care!.y).toBeGreaterThan(account!.y + account!.height - 1)

    await page.getByLabel('Care status').selectOption('discharged')
    await expect(page.getByRole('status')).toHaveText('Showing 2 of 4 patients')

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)
  })
})

