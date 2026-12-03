import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { catalog } from './helpers/catalog'
import { createTestDatabase, type TestDatabase } from './helpers/database'
import { seedFixture, type Fixture } from './helpers/fixtures'
import { assuredSuperAdmin, createSignIn, type Claims } from './helpers/super-admin'
import { rollBackTo73 } from './helpers/rollback-to-73'

/**
 * The down-scripts for migrations 34 and 33 (supabase/rollbacks), after
 * 46's, 45's, 43's, 44's, 41's, 42's, 38's, 37's, 36's and 35's, which go
 * first - newest applied first, as production applied them: 42, 41, 44 and
 * 43 on 2026-10-29, 45 on 2026-11-04, with 46 the next to come.
 *
 * Run against a database that has been used - a Super Admin, a clinic's
 * status changed back and forth, a platform announcement written and
 * deleted, a Clinic Admin provisioned, settings saved - and compared, catalog
 * entry by catalog entry, with a database built only up to migration 32.
 * Migration 32's enum value is not rolled back (PostgreSQL cannot drop one);
 * the comparison includes the enum, so it shows that is all that remains.
 */

const ROLLBACK_73 = 'supabase/rollbacks/20260902100073_plan_requests.down.sql'
const ROLLBACK_72 = 'supabase/rollbacks/20260902100072_enterprise_inquiries.down.sql'
const ROLLBACK_71 = 'supabase/rollbacks/20260902100071_subscription_plan_limits.down.sql'
const ROLLBACK_70 = 'supabase/rollbacks/20260902100070_demo_payment_simulator.down.sql'
const ROLLBACK_69 = 'supabase/rollbacks/20260902100069_subscription_payment_livemode.down.sql'
const ROLLBACK_68 = 'supabase/rollbacks/20260902100068_clinic_subscriptions.down.sql'
const ROLLBACK_67 = 'supabase/rollbacks/20260902100067_medication_schedule_reminder_control.down.sql'
const ROLLBACK_66 = 'supabase/rollbacks/20260902100066_medication_schedule_instructions.down.sql'
const ROLLBACK_65 = 'supabase/rollbacks/20260902100065_automatic_recovery_roadmap.down.sql'
const ROLLBACK_64 = 'supabase/rollbacks/20260902100064_treatment_goal_progress.down.sql'
const ROLLBACK_63 = 'supabase/rollbacks/20260902100063_patient_care_lifecycle.down.sql'
const ROLLBACK_62 = 'supabase/rollbacks/20260902100062_doctor_identity_columns_fixed.down.sql'
const ROLLBACK_61 = 'supabase/rollbacks/20260902100061_discharge_care_plan.down.sql'
const ROLLBACK_53 = 'supabase/rollbacks/20260902100053_web_push_notifications.down.sql'
const ROLLBACK_48 = 'supabase/rollbacks/20260902100048_medication_dose_identity.down.sql'
const ROLLBACK_46 = 'supabase/rollbacks/20260902100046_super_admin_platform_overview.down.sql'
const ROLLBACK_45 = 'supabase/rollbacks/20260902100045_recovery_roadmap.down.sql'
const ROLLBACK_44 = 'supabase/rollbacks/20260902100044_notification_created_at_server_time.down.sql'
const ROLLBACK_43 = 'supabase/rollbacks/20260902100043_system_report_snapshot.down.sql'
const ROLLBACK_42 = 'supabase/rollbacks/20260902100042_doctor_appointment_reminder_setting.down.sql'
const ROLLBACK_41 = 'supabase/rollbacks/20260902100041_doctor_notifications_general_only.down.sql'
const ROLLBACK_38 = 'supabase/rollbacks/20260902100038_guidance_assistant_switch.down.sql'
const ROLLBACK_37 = 'supabase/rollbacks/20260902100037_medication_pre_dose_reminders.down.sql'
const ROLLBACK_36 = 'supabase/rollbacks/20260902100036_doctor_announcements.down.sql'
const ROLLBACK_35 = 'supabase/rollbacks/20260902100035_platform_audit_field_names.down.sql'
const ROLLBACK_34 = 'supabase/rollbacks/20260902100034_lift_single_clinic_gate.down.sql'
const ROLLBACK_33 = 'supabase/rollbacks/20260902100033_super_admin_platform.down.sql'

const script = (path: string) => readFile(join(process.cwd(), path), 'utf8')

const one = async <T>(database: TestDatabase, sql: string, params: unknown[] = []): Promise<T> =>
  Object.values((await database.asService<Record<string, T>>(sql, params))[0]!)[0]!

/** The rows a rollback must leave alone. */
const rows = async (database: TestDatabase) => ({
  accounts: await database.asService('select user_id, user_role::text, user_email from public.user_account order by 1'),
  admins: await database.asService('select admin_id, user_id, clinic_id from public.admin order by 1'),
  clinics: await database.asService('select clinic_id, clinic_name, clinic_status, clinic_timezone from public.clinic order by 1'),
  announcements: await database.asService('select announcement_id, admin_id, clinic_id, announcement_title from public.announcement order by 1'),
  settings: await database.asService('select system_setting_id, clinic_id, system_setting_key, system_setting_value from public.system_setting order by 1'),
  patients: await database.asService('select pat_id, user_id, doc_id from public.patient order by 1'),
  audit: await database.asService(
    `select audit_log_id, user_id, audit_log_action, audit_log_entity, audit_log_entity_id, audit_scope::text, clinic_id
       from public.audit_log order by 1`,
  ),
})

describe('rolling back migrations 68, 67, 66, 65, 64, 63, 62, 61, 53, 48, 46, 45, 43, 44, 41, 42, 38, 37, 36, 35, 34 and 33 with their down-scripts', () => {
  let used: TestDatabase
  let through32: TestDatabase
  let fx: Fixture

  beforeAll(async () => {
    ;[used, through32] = await Promise.all([
      createTestDatabase(),
      createTestDatabase({ stopAfter: '20260902100032' }),
    ])
    fx = await seedFixture(used)
    const harborview = await one<string>(used, 'select clinic_id from public.clinic')
    const superAdmin = await assuredSuperAdmin(used)
    const as = (sql: string, params: unknown[] = []) => used.asClaims(superAdmin.claims, sql, params)

    await as(`select * from public.super_admin_set_clinic_status($1, 'inactive')`, [harborview])
    await as(`select * from public.super_admin_set_clinic_status($1, 'active')`, [harborview])
    const [{ id }] = await used.asClaims<{ id: string }>(
      superAdmin.claims,
      `select public.super_admin_create_announcement('Temporary', 'Withdrawn before the rollback', true) as id`,
    )
    await as('select public.super_admin_delete_announcement($1)', [id])
    const login = await createSignIn(used, 'second.admin@harborview.test', {
      provisioned_as: 'clinic_admin',
      provisioned_clinic: harborview,
    })
    await as(`select public.super_admin_attach_clinic_admin($1, $2, 'Second', 'Admin')`, [login, harborview])
    await used.asUser(
      fx.adminUserId,
      `insert into public.system_setting (system_setting_key, system_setting_value) values ('medication.reminder_grace_hours', '4')
       on conflict (clinic_id, system_setting_key) do update set system_setting_value = excluded.system_setting_value`,
    )

    // What the down-script for 33 asks for first: no Super Admin left.
    await used.asService('select app_private.revoke_super_admin($1)', [superAdmin.userId])
  })

  afterAll(async () => {
    await Promise.all([used?.close(), through32?.close()])
  })

  it('returns the schema to exactly what 32 left, and keeps every row', async () => {
    // 78 down to 74 first: they come after this suite's chain.
    await rollBackTo73(used)
    const before = await rows(used)

    await used.db.exec(await script(ROLLBACK_73))
    await used.db.exec(await script(ROLLBACK_72))
    await used.db.exec(await script(ROLLBACK_71))
    await used.db.exec(await script(ROLLBACK_70))
    await used.db.exec(await script(ROLLBACK_69))
    await used.db.exec(await script(ROLLBACK_68))
    await used.db.exec(await script(ROLLBACK_67))
    await used.db.exec(await script(ROLLBACK_66))
    await used.db.exec(await script(ROLLBACK_65))
    await used.db.exec(await script(ROLLBACK_64))
    await used.db.exec(await script(ROLLBACK_63))
    await used.db.exec(await script(ROLLBACK_62))
    await used.db.exec(await script(ROLLBACK_61))
    await used.db.exec(await script(ROLLBACK_53))
    await used.db.exec(await script(ROLLBACK_48))
    await used.db.exec(await script(ROLLBACK_46))
    await used.db.exec(await script(ROLLBACK_45))
    await used.db.exec(await script(ROLLBACK_43))
    await used.db.exec(await script(ROLLBACK_44))
    await used.db.exec(await script(ROLLBACK_41))
    await used.db.exec(await script(ROLLBACK_42))
    await used.db.exec(await script(ROLLBACK_38))
    await used.db.exec(await script(ROLLBACK_37))
    await used.db.exec(await script(ROLLBACK_36))
    await used.db.exec(await script(ROLLBACK_35))
    await used.db.exec(await script(ROLLBACK_34))
    await used.db.exec(await script(ROLLBACK_33))

    expect(await catalog(used)).toEqual(await catalog(through32))
    expect(await rows(used)).toEqual(before)
    // The provisioned Clinic Admin is an ordinary one, and still works.
    expect(
      await used.asService(`select count(*)::int as n from public.admin a join public.user_account ua using (user_id) where ua.user_role = 'admin'`),
    ).toEqual([{ n: 2 }])
  })
})

describe('the down-scripts refuse, changing nothing, when they cannot be undone safely', () => {
  let database: TestDatabase
  let superAdmin: { userId: string; claims: Claims }

  beforeAll(async () => {
    database = await createTestDatabase()
    await seedFixture(database)
    superAdmin = await assuredSuperAdmin(database)
  })

  afterAll(async () => {
    await database?.close()
  })

  const refusedUnchanged = async (path: string, reason: RegExp) => {
    const before = await catalog(database)
    await expect(database.db.exec(await script(path))).rejects.toThrow(reason)
    expect(await catalog(database)).toEqual(before)
  }

  it('33’s, while 46 is still applied, then while 38 is, then while 48 is, and then while 34 is', async () => {
    // 46's overview starts with the Super Admin check 33's down-script
    // removes; newest first, 46 goes before it.
    await refusedUnchanged(ROLLBACK_33, /Roll back migration 46 first/)
    // Only to let the next refusal show: the test's own database.
    await database.db.exec(await script(ROLLBACK_46))
    // 38's switch is changed only through the Super Admin checks 33's
    // down-script removes; newest first, 38 goes before it.
    await refusedUnchanged(ROLLBACK_33, /Roll back migration 38 first/)
    // Only to let the next refusal show: the test's own database.
    await database.db.exec(await script(ROLLBACK_38))
    // 48's dose conflicts are audited through the function 33's down-script
    // rewrites; newest first, 48 goes before it.
    await refusedUnchanged(ROLLBACK_33, /Roll back migration 48 first/)
    // Only to let the next refusal show: the test's own database.
    await database.db.exec(await script(ROLLBACK_48))
    await refusedUnchanged(ROLLBACK_33, /Roll back migration 34 first/)
  })

  it('34’s, once a second clinic exists', async () => {
    const [created] = await database.asClaims<{ clinic_id: string }>(
      superAdmin.claims,
      `select clinic_id from public.super_admin_create_clinic('Second Clinic', 'UTC')`,
    )
    await refusedUnchanged(ROLLBACK_34, /There are 2 clinics/)
    // Only to let the next test roll 34 back: the test's own database.
    await database.asService('delete from public.system_setting where clinic_id = $1', [created!.clinic_id])
    await database.asService('delete from public.audit_log where clinic_id = $1', [created!.clinic_id])
    await database.asService('delete from public.clinic_subscription where clinic_id = $1', [created!.clinic_id])
    await database.asService('delete from public.clinic where clinic_id = $1', [created!.clinic_id])
    await database.db.exec(await script(ROLLBACK_34))
  })

  it('33’s, while a Super Admin or a platform announcement exists', async () => {
    await refusedUnchanged(ROLLBACK_33, /A Super Admin exists/)

    await database.asClaims(superAdmin.claims, `select public.super_admin_create_announcement('Stays', 'Attributed', true)`)
    // A platform announcement keeps its author, so the account cannot be
    // revoked while it exists, and the rollback still refuses.
    await expect(
      database.asService('select app_private.revoke_super_admin($1)', [superAdmin.userId]),
    ).rejects.toMatchObject({ code: '23503' })
    await refusedUnchanged(ROLLBACK_33, /A Super Admin exists/)
  })
})
