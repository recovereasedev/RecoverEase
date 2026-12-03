import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const patientsApi = vi.hoisted(() => ({ fetchMyPatients: vi.fn() }))

vi.mock('@/features/billing/plan-limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/billing/plan-limits')>()),
  useMyPlanUsage: () => ({ data: null }),
}))
vi.mock('@/features/patients/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/patients/api')>()),
  ...patientsApi,
}))
vi.mock('@/features/auth/auth-context', () => ({
  useCurrentUser: () => ({ userId: 'u-1', role: 'doctor' }),
}))

const { DoctorPatientsPage } = await import('@/features/patients/pages/doctor-patients-page')

function patient(id: string, first: string, last: string, status: string, care: string) {
  return {
    pat_id: id,
    user_id: `u-${id}`,
    clinic_id: 'c-1',
    pat_first_name: first,
    pat_last_name: last,
    pat_birth_date: '1990-01-01',
    pat_contact_no: null,
    pat_status: status,
    pat_care_status: care,
    pat_created_at: '2026-01-01T00:00:00Z',
  }
}

const ROWS = [
  patient('1', 'Alice', 'Santos', 'active', 'in_care'),
  patient('2', 'Bob', 'Reyes', 'inactive', 'in_care'),
  patient('3', 'Cara', 'Santos', 'active', 'discharged'),
  patient('4', 'Lena', 'Old', 'discharged', 'in_care'),
]

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DoctorPatientsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** Names in the visible table (jsdom renders both table and cards). */
function tableNames() {
  const table = screen.getByRole('table', { name: 'Patients assigned to you' })
  return within(table)
    .getAllByRole('rowheader')
    .map((cell) => cell.textContent)
}

describe('doctor patient list filters', () => {
  beforeEach(() => {
    patientsApi.fetchMyPatients.mockResolvedValue(ROWS)
  })

  it('shows everyone with no filter UI noise by default', async () => {
    renderPage()
    await screen.findByRole('table', { name: 'Patients assigned to you' })
    expect(tableNames()).toHaveLength(4)
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('group', { name: 'Filter patients' })).toBeInTheDocument()
  })

  it('narrows the rows by account status and by care status', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('table', { name: 'Patients assigned to you' })

    await user.selectOptions(screen.getByLabelText('Account status'), 'active')
    expect(tableNames()).toEqual(['Alice Santos', 'Cara Santos'])
    expect(screen.getByRole('status')).toHaveTextContent('Showing 2 of 4 patients')

    await user.selectOptions(screen.getByLabelText('Care status'), 'discharged')
    expect(tableNames()).toEqual(['Cara Santos'])
    expect(screen.getByRole('status')).toHaveTextContent('Showing 1 of 4 patients')
  })

  it('combines the search box with the selects', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('table', { name: 'Patients assigned to you' })

    await user.type(screen.getByLabelText('Search patients by name'), 'santos')
    await user.selectOptions(screen.getByLabelText('Care status'), 'in_care')
    expect(tableNames()).toEqual(['Alice Santos'])
  })

  it('shows the empty message with Clear filters, and clearing resets everything', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('table', { name: 'Patients assigned to you' })

    await user.selectOptions(screen.getByLabelText('Account status'), 'inactive')
    await user.selectOptions(screen.getByLabelText('Care status'), 'discharged')
    expect(await screen.findByText('No patients match these filters.')).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()

    const clear = screen.getAllByRole('button', { name: 'Clear filters' })
    await user.click(clear[0]!)
    expect(await screen.findByRole('table', { name: 'Patients assigned to you' })).toBeInTheDocument()
    expect(tableNames()).toHaveLength(4)
    expect(screen.getByLabelText('Account status')).toHaveValue('all')
    expect(screen.getByLabelText('Care status')).toHaveValue('all')
    expect(screen.getByLabelText('Search patients by name')).toHaveValue('')
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
  })

  it('keeps the original empty state when the doctor has no patients', async () => {
    patientsApi.fetchMyPatients.mockResolvedValue([])
    renderPage()
    expect(await screen.findByText('No patients yet')).toBeInTheDocument()
  })
})
