import { readFile } from 'node:fs/promises'

import type { TestDatabase } from './database'

/**
 * Takes a database at the tip back to what migration 73 left, with each
 * down-script newest first, for the suites that then roll back further.
 *
 * Migration 74's down-script refuses while notifications use its sources or
 * links (by design: they are clinical messages, removed only deliberately),
 * so those are deleted first - here, that is the fixture's announcement
 * notifications and any appointment-request notices.
 */
export async function rollBackTo73(database: TestDatabase): Promise<void> {
  const run = async (file: string) => database.db.exec(await readFile(`supabase/rollbacks/${file}`, 'utf8'))
  await run('20260902100078_appointment_requests.down.sql')
  await run('20260902100077_single_open_checkout.down.sql')
  await run('20260902100076_announcement_notifications.down.sql')
  await run('20260902100075_discharged_patient_read_only.down.sql')
  await database.asService(
    `delete from public.notification
      where notification_announcement_id is not null
         or notification_source in ('announcement_published', 'appointment_request', 'appointment_request_decision')`,
  )
  await run('20260902100074_notification_links.down.sql')
}
