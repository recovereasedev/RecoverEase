import { IDS } from './fixtures'
import { RECOVERY_WEEK } from './recovery-week'

/**
 * RECOVERY_WEEK plus eight older journal entries with notes, some long:
 * enough for My recovery's journal to show its first five and offer the
 * rest, and for an entry to open to its full note. The older entries are
 * 8 to 15 days ago, outside the 7-day progress period, so the week's
 * figures (70% over 5 of 7 days) are unchanged.
 */

function dayKey(daysAgo: number): string {
  const date = new Date()
  date.setDate(date.getDate() - daysAgo)
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

export const LONG_NOTE =
  'Walked to the end of the road and back without stopping. The knee was stiff for the first ten minutes, then eased. Slept about seven hours; woke once with some aching around the joint, which settled after the evening dose. Did the stretches twice.'

function noted(daysAgo: number, rating: number, notes: string) {
  return {
    recovery_log_id: `journal-log-${daysAgo}`,
    pat_id: IDS.alicePat,
    recovery_log_date: dayKey(daysAgo),
    recovery_log_notes: notes,
    recovery_log_mood_rating: rating,
    recovery_log_created_at: new Date().toISOString(),
  }
}

export const RECOVERY_JOURNAL = {
  ...RECOVERY_WEEK,
  recovery_log: [
    ...RECOVERY_WEEK.recovery_log,
    noted(8, 4, LONG_NOTE),
    noted(9, 3, 'Tired today. Pain about 4 out of 10 in the afternoon.'),
    noted(10, 4, 'Managed the stairs twice.'),
    noted(11, 2, 'Bad night, the knee kept me up. Took the dose with food.'),
    noted(12, 3, 'Physio session went fine.'),
    noted(13, 4, 'Short walk in the morning.'),
    noted(14, 5, 'Best day so far.'),
    noted(15, 3, 'Swelling down a little.'),
  ],
}
