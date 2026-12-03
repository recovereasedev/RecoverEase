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

    const journal = page.getByRole('region', { name: 'Recent entries' })
    // The entries' own list; the 7-day strip above it is a list of its own.
    const entries = journal.locator('ul > li')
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

  // Phase 4 (the CEO design, p4): the streak is a pill beside the title,
  // and the last seven days sit at the top of Recent entries.
  test('shows the streak beside the title and the last seven days in Recent entries', async ({
    page,
    signInAs,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await signInAs('patient', RECOVERY_JOURNAL)
    await page.goto('/patient/recovery')

    const pill = page.getByText(/in a row$/)
    await expect(pill).toHaveText('1 day in a row')
    const title = await page.getByRole('heading', { level: 1, name: 'My recovery' }).boundingBox()
    const pillBox = await pill.boundingBox()
    expect(pillBox!.x).toBeGreaterThan(title!.x + title!.width)

    const recent = page.getByRole('region', { name: 'Recent entries' })
    const week = recent.getByRole('list', { name: 'Entries in the last 7 days' })
    await expect(week.getByRole('listitem')).toHaveCount(7)
    await expect(week.getByText('Yesterday: entry recorded')).toBeAttached()
    await expect(week.getByText('Today: no entry')).toBeAttached()
  })
})
