import { expect, IDS, test } from './support/fixtures'
import { RECOVERY_JOURNAL } from './support/recovery-journal'

/**
 * Every signed-in route, for every role, at the widths the layout is
 * designed for (1440, 1366, 768 and 390px, plus 1280 and 1024px where the
 * sidebar meets a two-column split): nothing on any of them may be wider
 * than the screen, and no page may throw.
 *
 * It takes about five minutes, so the regular suite skips it. Run it with
 * RUN_LAYOUT_AUDIT=1 (docs/testing.md, "Layout audit"):
 *
 *   RUN_LAYOUT_AUDIT=1 npx playwright test e2e/layout-audit.spec.ts --project=desktop
 *
 * Set LAYOUT_SHOTS to a folder to also save a full-page screenshot of each,
 * for comparing a layout change before and after. The data is the browser
 * tests' stub (e2e/support), so nothing here reaches a real database.
 */

test.skip(
  process.env['RUN_LAYOUT_AUDIT'] !== '1',
  'The layout audit runs only with RUN_LAYOUT_AUDIT=1.',
)

const WIDTHS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'laptop', width: 1366, height: 768 },
  // Where a sidebar and a two-column split meet: small laptops, tablets in landscape.
  { name: 'small-laptop', width: 1280, height: 800 },
  { name: 'landscape-tablet', width: 1024, height: 768 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 },
] as const

type Role = 'patient' | 'doctor' | 'admin' | 'super_admin'

const ROUTES: Record<Role, readonly string[]> = {
  patient: [
    '/patient',
    '/patient/recovery',
    '/patient/treatment',
    '/patient/medications',
    '/patient/appointments',
    '/patient/calendar',
    '/patient/roadmap',
    '/patient/chat',
    '/patient/notifications',
    '/patient/announcements',
    '/patient/profile',
  ],
  doctor: [
    '/doctor',
    '/doctor/patients',
    `/doctor/patients/${IDS.alicePat}`,
    `/doctor/patients/${IDS.alicePat}?tab=recovery`,
    '/doctor/appointments',
    '/doctor/calendar',
    '/doctor/reports',
    '/doctor/announcements',
    '/doctor/notifications',
    '/doctor/profile',
  ],
  admin: [
    '/admin',
    '/admin/doctors',
    '/admin/announcements',
    '/admin/audit',
    '/admin/reports',
    '/admin/notifications',
    '/admin/settings',
    '/admin/profile',
  ],
  super_admin: ['/platform', '/platform/clinics', '/platform/plan-requests', '/platform/announcements', '/platform/audit'],
}

const shots = process.env['LAYOUT_SHOTS']
// LAYOUT_THEME=dark runs the same audit in the dark theme.
const theme = process.env['LAYOUT_THEME'] === 'dark' ? 'dark' : 'light'

for (const [role, routes] of Object.entries(ROUTES) as [Role, readonly string[]][]) {
  for (const route of routes) {
    test(`${role} ${route} fits every width`, async ({ page, signInAs }) => {
      // Six widths, each a fresh load.
      test.setTimeout(120_000)
      await signInAs(
        role,
        role === 'patient' ? RECOVERY_JOURNAL : {},
        role === 'super_admin' ? { mfa: { verifiedFactor: true, aal: 'aal2' } } : {},
      )
      // An uncaught script error fails the route. A read the stub leaves
      // unanswered (an admin dashboard's totals, checkout activity) is not
      // one: the page shows its own error state for that.
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.addInitScript((value) => {
        try {
          window.localStorage.setItem('recoverease.theme', value)
        } catch {
          // about:blank has no storage; the app's own pages do.
        }
      }, theme)
      for (const size of WIDTHS) {
        await page.setViewportSize({ width: size.width, height: size.height })
        await page.goto(route)
        // The first visit loads the route's chunk from a cold server.
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 })
        await page.waitForLoadState('networkidle')
        await expect(page.getByText(/^Loading/)).toHaveCount(0)

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        )
        expect(overflow, `${route} at ${size.width}px`).toBeLessThanOrEqual(0)

        if (shots) {
          const slug = route.replace(/^\//, '').replace(/[/:?=]/g, '_').replace(/[0-9a-f-]{36}/, 'id')
          await page.screenshot({
            path: `${shots}/${slug}--${size.width}${theme === 'dark' ? '-dark' : ''}.png`,
            fullPage: true,
          })
        }
      }
      // An uncaught script error is a real fault whatever the data.
      expect(errors, `uncaught errors on ${route}`).toEqual([])
    })
  }
}
