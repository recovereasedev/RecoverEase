import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The platform console's pages, behind the authenticator gate: clinics and
 * their Clinic Admins, platform announcements, and the platform audit log.
 *
 * The data layer is replaced; tests/unit/platform-api.test.ts covers what it
 * sends, and tests/db/super-admin.test.ts what the database allows.
 */

const api = vi.hoisted(() => ({
  fetchPlatformOverview: vi.fn(),
  fetchClinics: vi.fn(),
  createClinic: vi.fn(),
  setClinicStatus: vi.fn(),
  createClinicAdmin: vi.fn(),
  fetchPlatformAnnouncements: vi.fn(),
  createPlatformAnnouncement: vi.fn(),
  updatePlatformAnnouncement: vi.fn(),
  setPlatformAnnouncementPublished: vi.fn(),
  deletePlatformAnnouncement: vi.fn(),
  fetchPlatformAudit: vi.fn(),
}))

vi.mock('@/features/platform/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/platform/api')>()),
  ...api,
}))

// Migration 71: the clinic directory, details and plan changes. The real
// parsers and labels are kept; only the calls are replaced.
const subs = vi.hoisted(() => ({
  fetchClinicDirectory: vi.fn(),
  fetchClinicDetail: vi.fn(),
  createClinicWithPlan: vi.fn(),
  assignClinicPlan: vi.fn(),
  fetchEnterpriseUnreadCount: vi.fn(async () => 0),
}))

vi.mock('@/features/platform/subscriptions-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/platform/subscriptions-api')>()),
  ...subs,
}))

vi.mock('@/features/auth/auth-context', () => ({
  useCurrentUser: () => ({
    userId: 'super-user',
    role: 'super_admin',
    profile: { kind: 'super_admin', superAdmin: { super_admin_id: 'sa-1' } },
  }),
}))

const { PlatformOverviewPage } = await import(
  '@/features/platform/pages/platform-overview-page'
)
const { PlatformClinicsPage } = await import(
  '@/features/platform/pages/platform-clinics-page'
)
const { PlatformClinicDetailPage } = await import(
  '@/features/platform/pages/platform-clinic-detail-page'
)
const { parseClinicDirectory, parseClinicDetail, PlanChangeError } = await import(
  '@/features/platform/subscriptions-api'
)
const { PlatformAnnouncementsPage } = await import(
  '@/features/platform/pages/platform-announcements-page'
)
const { PlatformAuditPage } = await import('@/features/platform/pages/platform-audit-page')
const { AUDIT_PAGE_SIZE } = await import('@/features/platform/api')

function renderPage(page: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{page}</MemoryRouter>
    </QueryClientProvider>,
  )
}

const HARBOR = {
  clinic_id: 'clinic-1',
  clinic_name: 'Harbor Clinic',
  clinic_status: 'active' as const,
  clinic_timezone: 'Asia/Manila',
  clinic_created_at: '2026-10-01T00:00:00Z',
  clinic_updated_at: '2026-10-01T00:00:00Z',
  clinic_admin_count: 1,
}

const USAGE_OVER = {
  plan_code: 'basic',
  plan_name: 'Basic',
  limits: { clinic_admins: 2, active_doctors: 1, active_patients: 10 },
  usage: { clinic_admins: 1, active_doctors: 3, active_patients: 8 },
  can_add: { clinic_admin: true, doctor: false, patient: true },
  over_limit: true,
}

const COMPLIMENTARY = {
  subscription_id: 'sub-1',
  plan_code: 'basic',
  plan_name: 'Basic',
  status: 'active',
  source: 'complimentary',
  complimentary: true,
  billing_interval: 'month',
  price_centavos: 99900,
  period_start: '2026-11-11T00:00:00Z',
  period_end: '2026-12-11T00:00:00Z',
  renewal_date: null,
  remaining_days: 12,
  created_at: '2026-11-11T00:00:00Z',
}

const DIRECTORY = {
  summary: {
    total_clinics: 2,
    active_clinics: 2,
    active_paid_subscribers: 0,
    complimentary: 1,
    over_limit: 1,
    by_plan: [
      { code: 'free', name: 'Free', price_centavos: 0, billing_interval: 'forever', subscribers: 1 },
      { code: 'basic', name: 'Basic', price_centavos: 99900, billing_interval: 'month', subscribers: 1 },
      { code: 'premium', name: 'Premium', price_centavos: 249900, billing_interval: 'month', subscribers: 0 },
      { code: 'enterprise', name: 'Enterprise', price_centavos: null, billing_interval: 'custom', subscribers: 0 },
    ],
    revenue: { currency: 'PHP', lifetime_centavos: 0, this_month_centavos: 0 },
  },
  clinics: [
    { ...HARBOR, subscription: COMPLIMENTARY, plan_usage: USAGE_OVER },
    {
      ...HARBOR,
      clinic_id: 'clinic-2',
      clinic_name: 'Bay Clinic',
      subscription: { ...COMPLIMENTARY, subscription_id: 'sub-2', plan_code: 'free', plan_name: 'Free', source: 'free', complimentary: false, period_end: null, remaining_days: null },
      plan_usage: { ...USAGE_OVER, plan_code: 'free', plan_name: 'Free', over_limit: false, usage: { clinic_admins: 1, active_doctors: 1, active_patients: 2 } },
    },
  ],
}

const DETAIL = {
  clinic: HARBOR,
  clinic_admins: [
    { admin_id: 'admin-1', first_name: 'Ana', last_name: 'Reyes', email: 'ana@harbor.test', created_at: '2026-10-01T00:00:00Z' },
  ],
  subscription: COMPLIMENTARY,
  plan_usage: USAGE_OVER,
  history: [COMPLIMENTARY],
  payments: [
    { payment_id: 'p-1', plan_name: 'Basic', amount_centavos: 99900, status: 'paid', provider: 'paymongo', livemode: false, created_at: '2026-11-01T00:00:00Z', paid_at: '2026-11-01T00:00:00Z' },
    { payment_id: 'p-2', plan_name: 'Basic', amount_centavos: 99900, status: 'paid', provider: 'demo_simulator', livemode: false, created_at: '2026-11-02T00:00:00Z', paid_at: '2026-11-02T00:00:00Z' },
  ],
}

const parseDetail = (raw: unknown) => parseClinicDetail(raw)

function renderDetail() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/platform/clinics/clinic-1']}>
        <Routes>
          <Route path="/platform/clinics/:clinicId" element={<PlatformClinicDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})

beforeEach(() => {
  vi.resetAllMocks()
  api.fetchClinics.mockResolvedValue([HARBOR])
  subs.fetchClinicDirectory.mockResolvedValue(parseClinicDirectory(DIRECTORY))
  subs.fetchClinicDetail.mockResolvedValue(parseDetail(DETAIL))
  subs.fetchEnterpriseUnreadCount.mockResolvedValue(0)
  api.fetchPlatformAnnouncements.mockResolvedValue([])
  api.fetchPlatformAudit.mockResolvedValue([])
})

function openDialog(): HTMLElement {
  const dialog = document.querySelector('dialog[open]')
  if (!(dialog instanceof HTMLElement)) throw new Error('No dialog is open')
  return dialog
}

describe('the platform overview', () => {
  const OVERVIEW = {
    clinics: { total: 2, active: 1, inactive: 1 },
    clinicAdmins: 1,
    doctors: { total: 5, active: 3 },
    patients: { total: 6, active: 5 },
    announcements: { published: 1, drafts: 2 },
    generatedAt: '2026-11-05T02:00:00Z',
  }

  it('shows the platform totals and the announcements, and no clinic on its own', async () => {
    api.fetchPlatformOverview.mockResolvedValue(OVERVIEW)
    renderPage(<PlatformOverviewPage />)

    const totals = await screen.findByLabelText('Platform totals')
    expect(within(totals).getByText('Clinics')).toBeInTheDocument()
    expect(within(totals).getByText('1 active · 1 inactive')).toBeInTheDocument()
    expect(within(totals).getByText('Clinic Admins')).toBeInTheDocument()
    expect(within(totals).getByText('3 active')).toBeInTheDocument()
    expect(within(totals).getByText('5 active')).toBeInTheDocument()
    expect(screen.getByText('Published').nextElementSibling).toHaveTextContent('1')
    expect(screen.getByText('Drafts').nextElementSibling).toHaveTextContent('2')

    // Platform totals only: no per-clinic section, no clinic named.
    expect(screen.queryByRole('heading', { name: 'By clinic' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Harbor Clinic|Alder Clinic/)).not.toBeInTheDocument()

    expect(screen.getByRole('link', { name: /Manage clinics/ })).toHaveAttribute('href', '/platform/clinics')
    expect(screen.getByRole('link', { name: /Announcements/ })).toHaveAttribute('href', '/platform/announcements')
  })

  it('shows a platform with nothing yet as zeros, not as an error', async () => {
    api.fetchPlatformOverview.mockResolvedValue({
      ...OVERVIEW,
      clinics: { total: 0, active: 0, inactive: 0 },
      clinicAdmins: 0,
      doctors: { total: 0, active: 0 },
      patients: { total: 0, active: 0 },
      announcements: { published: 0, drafts: 0 },
    })
    renderPage(<PlatformOverviewPage />)

    const totals = await screen.findByLabelText('Platform totals')
    expect(within(totals).getByText('0 active · 0 inactive')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a refusal or an unreadable answer as an error, with a retry, and no figures', async () => {
    api.fetchPlatformOverview.mockRejectedValueOnce(new Error('The platform overview could not be read.'))
    api.fetchPlatformOverview.mockResolvedValueOnce(OVERVIEW)
    renderPage(<PlatformOverviewPage />)

    const retry = await screen.findByRole('button', { name: /try again|retry/i })
    expect(screen.queryByLabelText('Platform totals')).not.toBeInTheDocument()

    await userEvent.click(retry)
    expect(await screen.findByLabelText('Platform totals')).toBeInTheDocument()
    expect(api.fetchPlatformOverview).toHaveBeenCalledTimes(2)
  })
})

describe('clinics', () => {
  it('shows the subscription figures, and each clinic with its plan, source and usage', async () => {
    renderPage(<PlatformClinicsPage />)

    const harbor = await screen.findByRole('link', { name: /Harbor Clinic/ })
    expect(harbor).toHaveAttribute('href', '/platform/clinics/clinic-1')
    expect(within(harbor).getByText('Over limit')).toBeInTheDocument()
    expect(within(harbor).getByText(/Complimentary, assigned by Super Admin/)).toBeInTheDocument()
    expect(within(harbor).getByText(/3 of 1 active doctor/)).toBeInTheDocument()
    expect(screen.getByText('Verified live revenue')).toBeInTheDocument()
    expect(screen.getByText('Active paid subscribers')).toBeInTheDocument()
    expect(screen.getByText('Showing 2 of 2 clinics.')).toBeInTheDocument()
  })

  it('filters by name, plan and subscription status', async () => {
    const user = userEvent.setup()
    renderPage(<PlatformClinicsPage />)
    await screen.findByRole('link', { name: /Harbor Clinic/ })

    await user.selectOptions(screen.getByLabelText('Plan'), 'free')
    expect(screen.queryByRole('link', { name: /Harbor Clinic/ })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Bay Clinic/ })).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Plan'), 'all')
    await user.selectOptions(screen.getByLabelText('Subscription status'), 'over_limit')
    expect(screen.getByText('Showing 1 of 2 clinics.')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Search clinics'), 'zzz')
    expect(screen.getByText('No clinic matches these filters.')).toBeInTheDocument()
  })

  it('refuses a time zone that is not one before anything is sent', async () => {
    const user = userEvent.setup()
    renderPage(<PlatformClinicsPage />)

    await user.click(await screen.findByRole('button', { name: 'New clinic' }))
    const dialog = openDialog()
    await user.type(within(dialog).getByLabelText(/Clinic name/), 'Second Clinic')
    await user.type(within(dialog).getByLabelText(/Time zone/), 'Mars/Olympus')
    await user.click(within(dialog).getByRole('button', { name: 'Create clinic' }))

    expect(within(dialog).getByLabelText(/Time zone/)).toHaveAttribute('aria-invalid', 'true')
    expect(within(dialog).getByLabelText(/Time zone/)).toHaveFocus()
    expect(subs.createClinicWithPlan).not.toHaveBeenCalled()
  })

  it('creates a clinic with the canonical zone name, on Free unless another plan is chosen', async () => {
    subs.createClinicWithPlan.mockResolvedValue('clinic-3')
    const user = userEvent.setup()
    renderPage(<PlatformClinicsPage />)

    await user.click(await screen.findByRole('button', { name: 'New clinic' }))
    const dialog = openDialog()
    expect(within(dialog).getByLabelText(/Subscription plan/)).toHaveValue('free')
    await user.type(within(dialog).getByLabelText(/Clinic name/), '  Cove Clinic ')
    await user.type(within(dialog).getByLabelText(/Time zone/), 'asia/singapore')
    await user.click(within(dialog).getByRole('button', { name: 'Create clinic' }))

    await waitFor(() =>
      expect(subs.createClinicWithPlan).toHaveBeenCalledWith({
        name: 'Cove Clinic',
        timezone: 'Asia/Singapore',
        planCode: 'free',
      }),
    )
  })

  it('asks Enterprise for its price and every limit before anything is sent, then sends them', async () => {
    subs.createClinicWithPlan.mockResolvedValue('clinic-3')
    const user = userEvent.setup()
    renderPage(<PlatformClinicsPage />)

    await user.click(await screen.findByRole('button', { name: 'New clinic' }))
    const dialog = openDialog()
    await user.type(within(dialog).getByLabelText(/Clinic name/), 'Cove Clinic')
    await user.type(within(dialog).getByLabelText(/Time zone/), 'Asia/Manila')
    await user.selectOptions(within(dialog).getByLabelText(/Subscription plan/), 'enterprise')
    await user.click(within(dialog).getByRole('button', { name: 'Create clinic' }))
    expect(within(dialog).getByText(/Enter the agreed monthly price/)).toBeInTheDocument()
    expect(subs.createClinicWithPlan).not.toHaveBeenCalled()

    await user.type(within(dialog).getByLabelText(/Agreed monthly price/), '15,000')
    await user.type(within(dialog).getByLabelText(/^Clinic Admins/), '3')
    await user.type(within(dialog).getByLabelText(/^Active doctors/), '20')
    await user.type(within(dialog).getByLabelText(/^Active patients/), '400')
    await user.click(within(dialog).getByRole('button', { name: 'Create clinic' }))

    await waitFor(() =>
      expect(subs.createClinicWithPlan).toHaveBeenCalledWith({
        name: 'Cove Clinic',
        timezone: 'Asia/Manila',
        planCode: 'enterprise',
        agreedPriceCentavos: 1500000,
        maxClinicAdmins: 3,
        maxActiveDoctors: 20,
        maxActivePatients: 400,
      }),
    )
  })

  it('shows the database’s refusal in the dialog', async () => {
    subs.createClinicWithPlan.mockRejectedValue(new Error('A clinic with that name already exists'))
    const user = userEvent.setup()
    renderPage(<PlatformClinicsPage />)

    await user.click(await screen.findByRole('button', { name: 'New clinic' }))
    const dialog = openDialog()
    await user.type(within(dialog).getByLabelText(/Clinic name/), 'Bay Clinic')
    await user.type(within(dialog).getByLabelText(/Time zone/), 'Asia/Manila')
    await user.click(within(dialog).getByRole('button', { name: 'Create clinic' }))

    expect(await within(dialog).findByText(/already exists/)).toBeInTheDocument()
  })
})

describe('a clinic’s details', () => {
  it('shows the subscription, its source and dates, usage against limits, admins and payments', async () => {
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'Harbor Clinic', level: 1 })).toBeInTheDocument()
    expect(screen.getAllByText('Complimentary, assigned by Super Admin').length).toBeGreaterThan(0)
    expect(screen.getByText('None: returns to Free unless the clinic pays')).toBeInTheDocument()
    expect(screen.getByText('12 days')).toBeInTheDocument()
    expect(screen.getByText('3 of 1 active doctor')).toBeInTheDocument()
    expect(screen.getByText('ana@harbor.test')).toBeInTheDocument()
    expect(screen.getByText('Test mode')).toBeInTheDocument()
    expect(screen.getByText('Simulated')).toBeInTheDocument()
  })

  it('asks before deactivating, and says nothing is deleted', async () => {
    api.setClinicStatus.mockResolvedValue({ ...HARBOR, clinic_status: 'inactive' })
    const user = userEvent.setup()
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Deactivate' }))
    const dialog = openDialog()
    expect(within(dialog).getByText(/doctors, patients and records stay exactly as they are/)).toBeInTheDocument()
    expect(api.setClinicStatus).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Deactivate' }))
    await waitFor(() => expect(api.setClinicStatus).toHaveBeenCalledWith('clinic-1', 'inactive'))
  })

  it('offers no new Clinic Admin for an inactive clinic', async () => {
    subs.fetchClinicDetail.mockResolvedValue(
      parseDetail({ ...DETAIL, clinic: { ...DETAIL.clinic, clinic_status: 'inactive' } }),
    )
    renderDetail()

    expect(await screen.findByRole('button', { name: 'Reactivate' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Add Clinic Admin/ })).not.toBeInTheDocument()
  })

  it('disables Add Clinic Admin at the plan’s limit and says why', async () => {
    subs.fetchClinicDetail.mockResolvedValue(
      parseDetail({
        ...DETAIL,
        plan_usage: { ...DETAIL.plan_usage, can_add: { ...DETAIL.plan_usage.can_add, clinic_admin: false } },
      }),
    )
    renderDetail()

    expect(await screen.findByRole('button', { name: /Add Clinic Admin/ })).toBeDisabled()
    expect(screen.getByText('Clinic Admin limit reached')).toBeInTheDocument()
  })

  it('asks before a plan change ends a running paid subscription', async () => {
    subs.assignClinicPlan
      .mockRejectedValueOnce(new PlanChangeError('This clinic has a paid Basic subscription running.', true))
      .mockResolvedValueOnce('sub-new')
    const user = userEvent.setup()
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Change plan' }))
    const dialog = openDialog()
    await user.selectOptions(within(dialog).getByLabelText(/Subscription plan/), 'free')
    await user.click(within(dialog).getByRole('button', { name: 'Save plan' }))
    expect(await within(dialog).findByText(/paid Basic subscription running/)).toBeInTheDocument()
    expect(subs.assignClinicPlan).toHaveBeenLastCalledWith('clinic-1', { planCode: 'free' }, false)

    await user.click(within(dialog).getByRole('button', { name: 'End the paid plan and switch' }))
    await waitFor(() => expect(subs.assignClinicPlan).toHaveBeenLastCalledWith('clinic-1', { planCode: 'free' }, true))
  })
})

describe('adding a Clinic Admin', () => {
  async function fillAndSubmit() {
    const user = userEvent.setup()
    renderDetail()
    await user.click(await screen.findByRole('button', { name: 'Add Clinic Admin' }))
    const dialog = openDialog()
    await user.type(within(dialog).getByLabelText(/First name/), 'Ana')
    await user.type(within(dialog).getByLabelText(/Last name/), 'Cruz')
    await user.type(within(dialog).getByLabelText(/Email/), 'Ana@Harbor.test')
    await user.click(within(dialog).getByRole('button', { name: 'Add Clinic Admin' }))
    return dialog
  }

  it('says the setup email went, and shows no password', async () => {
    api.createClinicAdmin.mockResolvedValue({
      userId: 'u-2',
      profileId: 'admin-2',
      clinicId: 'clinic-1',
      setupEmailSent: true,
    })

    const dialog = await fillAndSubmit()

    expect(await within(dialog).findByText('Clinic Admin added')).toBeInTheDocument()
    expect(dialog).toHaveTextContent(
      'Ana Cruz can now administer Harbor Clinic. We have emailed ana@harbor.test a link to choose their password.',
    )
    expect(dialog).not.toHaveTextContent(/temporary password/i)
    expect(within(dialog).queryByRole('button', { name: /copy/i })).not.toBeInTheDocument()
    expect(api.createClinicAdmin).toHaveBeenCalledWith({
      clinicId: 'clinic-1',
      firstName: 'Ana',
      lastName: 'Cruz',
      email: 'ana@harbor.test',
    })
  })

  it('names the way to send the email again when it did not go', async () => {
    api.createClinicAdmin.mockResolvedValue({
      userId: 'u-2',
      profileId: 'admin-2',
      clinicId: 'clinic-1',
      setupEmailSent: false,
    })

    const dialog = await fillAndSubmit()

    expect(
      await within(dialog).findByText('Clinic Admin added, but the email did not go'),
    ).toBeInTheDocument()
    expect(dialog).toHaveTextContent(/Forgot password.*ana@harbor\.test/)
  })

  it('says what is missing, beside its field, before anything is sent', async () => {
    const user = userEvent.setup()
    renderDetail()
    await user.click(await screen.findByRole('button', { name: 'Add Clinic Admin' }))
    const dialog = openDialog()
    await user.type(within(dialog).getByLabelText(/Email/), 'not-an-address')
    await user.click(within(dialog).getByRole('button', { name: 'Add Clinic Admin' }))

    expect(within(dialog).getByText('Enter their first name.')).toBeInTheDocument()
    expect(within(dialog).getByText('Enter their last name.')).toBeInTheDocument()
    expect(
      within(dialog).getByText('Enter an email address, such as name@example.com.'),
    ).toBeInTheDocument()
    expect(within(dialog).getByLabelText(/First name/)).toHaveFocus()
    expect(api.createClinicAdmin).not.toHaveBeenCalled()
  })
})

describe('platform announcements', () => {
  const DRAFT = {
    announcement_id: 'ann-1',
    announcement_title: 'Maintenance',
    announcement_content: 'Sunday night.',
    announcement_published_at: null,
    announcement_created_at: '2026-10-10T00:00:00Z',
  }

  it('edits one in place, by its id', async () => {
    api.fetchPlatformAnnouncements.mockResolvedValue([DRAFT])
    api.updatePlatformAnnouncement.mockResolvedValue(undefined)
    const user = userEvent.setup()
    renderPage(<PlatformAnnouncementsPage />)

    await user.click(await screen.findByRole('button', { name: 'Edit: Maintenance' }))
    const dialog = openDialog()
    const message = within(dialog).getByLabelText(/Message/)
    expect(message).toHaveValue('Sunday night.')
    await user.clear(message)
    await user.type(message, 'Saturday night.')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))

    await waitFor(() =>
      expect(api.updatePlatformAnnouncement).toHaveBeenCalledWith({
        announcementId: 'ann-1',
        title: 'Maintenance',
        content: 'Saturday night.',
      }),
    )
    expect(api.createPlatformAnnouncement).not.toHaveBeenCalled()
  })

  it('publishes a draft, and deletes only after asking', async () => {
    api.fetchPlatformAnnouncements.mockResolvedValue([DRAFT])
    api.setPlatformAnnouncementPublished.mockResolvedValue(undefined)
    api.deletePlatformAnnouncement.mockResolvedValue(undefined)
    const user = userEvent.setup()
    renderPage(<PlatformAnnouncementsPage />)

    await user.click(await screen.findByRole('button', { name: 'Publish now: Maintenance' }))
    await waitFor(() =>
      expect(api.setPlatformAnnouncementPublished).toHaveBeenCalledWith('ann-1', true),
    )

    await user.click(screen.getByRole('button', { name: 'Delete: Maintenance' }))
    expect(api.deletePlatformAnnouncement).not.toHaveBeenCalled()
    await user.click(within(openDialog()).getByRole('button', { name: 'Delete permanently' }))
    await waitFor(() => expect(api.deletePlatformAnnouncement).toHaveBeenCalledWith('ann-1'))
  })
})

describe('the platform audit log', () => {
  function entry(index: number) {
    return {
      audit_log_id: `entry-${String(index).padStart(3, '0')}`,
      audit_log_timestamp: new Date(Date.UTC(2026, 9, 10, 0, 0, 0) - index * 60_000).toISOString(),
      audit_log_action: index === 0 ? 'update' : 'insert',
      audit_log_entity: 'clinic',
      audit_log_entity_id: 'clinic-1',
      clinic_id: 'clinic-1',
      actor_user_id: index === 0 ? 'super-user' : 'a1b2c3d4-0000-4000-8000-000000000000',
      audit_log_details: index === 0 ? { changed_columns: ['clinic_status'] } : null,
    }
  }

  it("shows what changed by field name, the clinic's name, and who", async () => {
    api.fetchPlatformAudit.mockResolvedValue([entry(0), entry(1)])
    renderPage(<PlatformAuditPage />)

    const table = await screen.findByRole('table', {
      name: 'Platform audit entries, most recent first',
    })
    const [, first, second] = within(table).getAllByRole('row')
    expect(first).toHaveTextContent('Changed')
    expect(first).toHaveTextContent('Harbor Clinic')
    expect(first).toHaveTextContent('You')
    expect(first).toHaveTextContent('status')
    expect(second).toHaveTextContent('a1b2c3d4')
    expect(screen.getByText(/That is every entry/)).toBeInTheDocument()
  })

  it('loads older entries after the last one shown', async () => {
    const firstPage = Array.from({ length: AUDIT_PAGE_SIZE }, (_, index) => entry(index))
    api.fetchPlatformAudit
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce([entry(AUDIT_PAGE_SIZE)])
    const user = userEvent.setup()
    renderPage(<PlatformAuditPage />)

    await user.click(await screen.findByRole('button', { name: 'Load older entries' }))

    await waitFor(() => expect(api.fetchPlatformAudit).toHaveBeenCalledTimes(2))
    const last = firstPage[firstPage.length - 1]!
    expect(api.fetchPlatformAudit).toHaveBeenLastCalledWith({
      timestamp: last.audit_log_timestamp,
      id: last.audit_log_id,
    })
    expect(await screen.findByText(`Showing ${AUDIT_PAGE_SIZE + 1} entries. That is every entry.`)).toBeInTheDocument()
  })
})
