import { expect, test } from './support/fixtures'
import { LONG_NOTE, RECOVERY_JOURNAL } from './support/recovery-journal'

/**
 * My recovery's journal and streak, compact: the latest five entries, each
 * opening to its full note, the rest on request; the streak beside today's
 * entry with the last seven days.
 */

test.describe('the patient’s journal on My recovery', () => {
  test('shows the latest five, opens an entry to its full note, and the rest on request', async ({
    page,
    signInAs,
  }) => {
    await signInAs('patient', RECOVERY_JOURNAL)
    await page.goto('/patient/recovery')

    const journal = page.getByRole('region', { name: 'Your journal' })
    const entries = journal.getByRole('listitem')
    await expect(entries).toHaveCount(5)

    // Twelve in all: four this week, eight older.
    const showAll = journal.getByRole('button', { name: 'Show all 12 entries' })
    await expect(showAll).toHaveAttribute('aria-expanded', 'false')
    await showAll.click()
    await expect(entries).toHaveCount(12)
    await expect(journal.getByRole('button', { name: 'Show fewer' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )

    // The long note is one line until its entry is opened, then in full.
    const entry = journal.locator('details').filter({ hasText: 'Walked to the end of the road' })
    const note = entry.getByText(LONG_NOTE, { exact: true })
    await expect(note).toBeVisible()
    const closed = (await note.boundingBox())!.height
    await expect(note).toHaveCSS('white-space', 'nowrap')
    await entry.locator('summary').click()
    await expect(entry).toHaveAttribute('open', '')
    await expect(note).toHaveCSS('white-space', 'pre-wrap')
    expect((await note.boundingBox())!.height).toBeGreaterThan(closed * 2)
  })

  test('puts the streak beside today’s entry, with the last seven days', async ({
    page,
    signInAs,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await signInAs('patient', RECOVERY_JOURNAL)
    await page.goto('/patient/recovery')

    const streak = page.getByRole('region', { name: 'Recovery streak' })
    await expect(streak.getByText(/in a row$/)).toHaveText('1 day in a row')
    const week = streak.getByRole('list', { name: 'Entries in the last 7 days' })
    await expect(week.getByRole('listitem')).toHaveCount(7)
    await expect(week.getByText('Yesterday: entry recorded')).toBeAttached()
    await expect(week.getByText('Today: no entry')).toBeAttached()

    // Side by side on a desktop: the same row as the entry form.
    const form = await page.getByRole('heading', { name: 'Log today' }).boundingBox()
    const heading = await streak.getByRole('heading', { name: 'Recovery streak' }).boundingBox()
    expect(Math.abs(heading!.y - form!.y)).toBeLessThan(4)
    expect(heading!.x).toBeGreaterThan(form!.x)
  })
})
