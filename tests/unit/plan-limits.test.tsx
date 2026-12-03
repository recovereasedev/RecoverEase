import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Doctor } from '@/features/patients/api'

/**
 * Plan limits and Enterprise requests on screen (migrations 71 and 72): the
 * parser and messages, the disabled Add buttons, the Clinic Admin's
 * Enterprise pop-up and the Super Admin's inbox.
 *
 * The data layer is replaced. What the database counts, refuses and lets
 * each role read is covered against it in
 * tests/db/subscription-plan-limits.test.ts.
 */

const usageState = vi.hoisted(() => ({ value: null as unknown }))
const patientsApi = vi.hoisted(() => ({
  fetchAllDoctors: vi.fn(),
  setDoctorActive: vi.fn(),
  fetchMyPatients: vi.fn(async () => []),
}))
const enterprise = vi.hoisted(() => ({
  fetchMyEnterpriseThread: vi.fn(),
  sendEnterpriseMessage: vi.fn(),
  markMyEnterpriseThreadRead: vi.fn(async () => undefined),
}))
const subs = vi.hoisted(() => ({
  fetchEnterpriseInbox: vi.fn(),
  fetchEnterpriseThread: vi.fn(),
  markEnterpriseThreadRead: vi.fn(async () => undefined),
  replyToEnterprise: vi.fn(),
  setEnterpriseStatus: vi.fn(),
}))

vi.mock('@/features/billing/plan-limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/billing/plan-limits')>()),
  useMyPlanUsage: () => ({ data: usageState.value }),
}))
vi.mock('@/features/patients/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/patients/api')>()),
  ...patientsApi,
}))
vi.mock('@/features/billing/enterprise-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/billing/enterprise-api')>()),
  ...enterprise,
}))
vi.mock('@/features/platform/subscriptions-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/platform/subscriptions-api')>()),
  ...subs,
}))
vi.mock('@/features/auth/auth-context', () => ({
  useCurrentUser: () => ({ userId: 'u-1', role: 'admin' }),
}))

const { parsePlanUsage, limitReachedMessage, usageLabel } = await import('@/features/billing/plan-limits')
const { parseEnterpriseThread } = await import('@/features/billing/enterprise-api')
const { AdminDoctorsPage } = await import('@/features/patients/pages/admin-doctors-page')
const { DoctorPatientsPage } = await import('@/features/patients/pages/doctor-patients-page')
const { EnterpriseContact } = await import('@/features/billing/components/enterprise-contact')
const { PlatformEnterprisePage } = await import('@/features/platform/pages/platform-enterprise-page')

function renderWith(node: ReactNode, path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}

const RAW_FULL = {
  plan_code: 'free',
  plan_name: 'Free',
  limits: { clinic_admins: 1, active_doctors: 1, active_patients: 10 },
  usage: { clinic_admins: 1, active_doctors: 3, active_patients: 10 },
  can_add: { clinic_admin: false, doctor: false, patient: false },
  over_limit: true,
}
const RAW_ROOM = {
  ...RAW_FULL,
  plan_code: 'basic',
  plan_name: 'Basic',
  limits: { clinic_admins: 2, active_doctors: 5, active_patients: 50 },
  can_add: { clinic_admin: true, doctor: true, patient: true },
  over_limit: false,
}

const ALAN: Doctor = {
  doc_id: 'd-alan',
  user_id: 'u-alan',
  clinic_id: 'c-1',
  doc_first_name: 'Alan',
  doc_last_name: 'Cruz',
  doc_specialization: null,
  doc_license_no: 'LIC-A-001',
  doc_contact_no: null,
  doc_is_active: true,
  doc_created_at: '2026-01-01T00:00:00Z',
  doc_appointment_reminder_is_enabled: true,
}
const BEA: Doctor = { ...ALAN, doc_id: 'd-bea', user_id: 'u-bea', doc_first_name: 'Bea', doc_is_active: false }

const THREAD = {
  inquiry_id: 'inq-1',
  clinic_id: 'c-1',
  clinic_name: 'Harbor Clinic',
  status: 'in_progress',
  created_at: '2026-11-28T00:00:00Z',
  last_message_at: '2026-11-28T01:00:00Z',
  unread: 1,
  messages: [
    { message_id: 'm-1', sender_role: 'clinic_admin', sender_name: 'Ada Reyes', body: 'We need 3 branches.', created_at: '2026-11-28T00:00:00Z' },
    { message_id: 'm-2', sender_role: 'super_admin', sender_name: 'RecoverEase', body: 'Happy to help.', created_at: '2026-11-28T01:00:00Z' },
  ],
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
  vi.clearAllMocks()
  usageState.value = null
  patientsApi.fetchAllDoctors.mockResolvedValue([ALAN, BEA])
  patientsApi.fetchMyPatients.mockResolvedValue([])
})

describe('the plan usage answer', () => {
  it('keeps the limits, counts and what can be added', () => {
    expect(parsePlanUsage(RAW_FULL)).toEqual({
      planCode: 'free',
      planName: 'Free',
      limits: { clinicAdmins: 1, activeDoctors: 1, activePatients: 10 },
      usage: { clinicAdmins: 1, activeDoctors: 3, activePatients: 10 },
      canAdd: { clinic_admin: false, doctor: false, patient: false },
      overLimit: true,
    })
  })

  it('never reads a malformed answer as room to add', () => {
    expect(parsePlanUsage(null)).toBeNull()
    expect(parsePlanUsage({ can_add: { doctor: 'yes' } })!.canAdd.doctor).toBe(false)
  })

  it('says how many of the limit are used, and why nothing more can be added', () => {
    const usage = parsePlanUsage(RAW_FULL)!
    expect(usageLabel(usage, 'doctor')).toBe('3 of 1 active doctor')
    expect(usageLabel(usage, 'patient')).toBe('10 of 10 active patients')
    expect(limitReachedMessage(usage, 'doctor', 'Upgrade.')).toBe(
      'Your Free plan allows 1 active doctor. Your clinic has 3, more than the plan allows; nobody is removed. Upgrade.',
    )
    expect(limitReachedMessage(parsePlanUsage(RAW_ROOM), 'doctor', 'Upgrade.')).toBeNull()
    // Before migration 71 (no answer), nothing is blocked on screen.
    expect(limitReachedMessage(null, 'doctor', 'Upgrade.')).toBeNull()
  })

  it('names an Enterprise agreement whose limits are not set', () => {
    const usage = parsePlanUsage({
      ...RAW_FULL,
      plan_name: 'Enterprise',
      limits: { clinic_admins: null, active_doctors: null, active_patients: null },
    })!
    expect(usageLabel(usage, 'doctor')).toBe('3 active doctors (limit not set)')
    expect(limitReachedMessage(usage, 'doctor', '')).toMatch(/limits are not set yet/)
  })
})

describe('the Add buttons at the limit', () => {
  it('disables registering and reactivating a doctor, and says why', async () => {
    usageState.value = parsePlanUsage(RAW_FULL)
    renderWith(<AdminDoctorsPage />)

    expect(await screen.findByRole('button', { name: /Register a doctor/ })).toBeDisabled()
    expect(screen.getByText('Plan limit reached')).toBeInTheDocument()
    expect(screen.getByText(/Your Free plan allows 1 active doctor/)).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Reactivate/ })).toBeDisabled()
    // Deactivating is never blocked.
    expect(screen.getByRole('button', { name: /Deactivate/ })).toBeEnabled()
  })

  it('leaves them enabled, showing the count, while there is room', async () => {
    usageState.value = parsePlanUsage(RAW_ROOM)
    renderWith(<AdminDoctorsPage />)

    expect(await screen.findByRole('button', { name: /Register a doctor/ })).toBeEnabled()
    expect(screen.getByText('Basic plan: 3 of 5 active doctors.')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Reactivate/ })).toBeEnabled()
  })

  it('disables registering a patient for the doctor, and points to the Clinic Admin', async () => {
    usageState.value = parsePlanUsage(RAW_FULL)
    renderWith(<DoctorPatientsPage />)

    expect(await screen.findByRole('button', { name: /Register a patient/ })).toBeDisabled()
    expect(screen.getByText(/allows 10 active patients.*Ask your Clinic Admin/)).toBeInTheDocument()
  })
})

describe('the Clinic Admin’s Enterprise pop-up', () => {
  it('starts a request, sending only the message', async () => {
    enterprise.fetchMyEnterpriseThread.mockResolvedValue(null)
    enterprise.sendEnterpriseMessage.mockResolvedValue(parseEnterpriseThread({ ...THREAD, unread: 0, messages: [THREAD.messages[0]] }))
    const user = userEvent.setup()
    renderWith(<EnterpriseContact isCurrent={false} />)

    await user.click(await screen.findByRole('button', { name: 'Contact us' }))
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Send' }))
    expect(within(dialog).getByText('Write a message first.')).toBeInTheDocument()
    expect(enterprise.sendEnterpriseMessage).not.toHaveBeenCalled()

    await user.type(within(dialog).getByLabelText(/Your Enterprise request/), 'We need 3 branches.')
    await user.click(within(dialog).getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(enterprise.sendEnterpriseMessage).toHaveBeenCalledWith('We need 3 branches.'))
    expect(await within(dialog).findByText('We need 3 branches.')).toBeInTheDocument()
  })

  it('shows unread replies on the button, and reads them when opened', async () => {
    enterprise.fetchMyEnterpriseThread.mockResolvedValue(parseEnterpriseThread(THREAD))
    const user = userEvent.setup()
    renderWith(<EnterpriseContact isCurrent={false} />)

    const button = await screen.findByRole('button', { name: /Open conversation/ })
    expect(button).toHaveTextContent(/1\s*unread\s*reply/)
    await user.click(button)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Happy to help.')).toBeInTheDocument()
    expect(within(dialog).getByText('In Progress')).toBeInTheDocument()
    await waitFor(() => expect(enterprise.markMyEnterpriseThreadRead).toHaveBeenCalled())
  })
})

describe('the Super Admin’s Enterprise requests', () => {
  beforeEach(() => {
    subs.fetchEnterpriseInbox.mockResolvedValue({
      unreadTotal: 1,
      inquiries: [
        {
          inquiryId: 'inq-1',
          clinicId: 'c-1',
          clinicName: 'Harbor Clinic',
          status: 'new',
          createdAt: THREAD.created_at,
          lastMessageAt: THREAD.last_message_at,
          lastMessagePreview: 'We need 3 branches.',
          unread: 1,
        },
      ],
    })
    subs.fetchEnterpriseThread.mockResolvedValue(parseEnterpriseThread({ ...THREAD, status: 'new' }))
  })

  it('lists requests with what is unread, opens one and reads it, replies and sets its status', async () => {
    subs.replyToEnterprise.mockResolvedValue(parseEnterpriseThread(THREAD))
    subs.setEnterpriseStatus.mockResolvedValue(parseEnterpriseThread({ ...THREAD, status: 'contacted' }))
    const user = userEvent.setup()
    renderWith(<PlatformEnterprisePage />, '/platform/enterprise')

    const request = await screen.findByRole('button', { name: /Harbor Clinic/ })
    expect(request).toHaveTextContent(/1\s*unread/)
    await user.click(request)
    expect(await screen.findByText('We need 3 branches.', { selector: 'p' })).toBeInTheDocument()
    await waitFor(() => expect(subs.markEnterpriseThreadRead).toHaveBeenCalledWith('inq-1'))

    await user.type(screen.getByLabelText('Reply'), 'When can we call?')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(subs.replyToEnterprise).toHaveBeenCalledWith('inq-1', 'When can we call?'))

    await user.selectOptions(screen.getByLabelText('Status'), 'contacted')
    await waitFor(() => expect(subs.setEnterpriseStatus).toHaveBeenCalledWith('inq-1', 'contacted'))
  })

  it('says when there are no requests yet', async () => {
    subs.fetchEnterpriseInbox.mockResolvedValue({ unreadTotal: 0, inquiries: [] })
    renderWith(<PlatformEnterprisePage />, '/platform/enterprise')
    expect(await screen.findByText('No Enterprise requests yet')).toBeInTheDocument()
  })
})
