import { Field, Input, Select } from '@/components/ui/field'
import type { PlanAssignment, PlanCode } from '@/features/platform/subscriptions-api'

/**
 * The plan part of the New Clinic and Change plan dialogs (migration 71).
 * Basic and Premium chosen here are a complimentary month - no payment, never
 * revenue. Enterprise asks for the agreed monthly price and its three limits;
 * nothing is assumed for them.
 */

export type PlanDraft = {
  planCode: PlanCode
  price: string
  admins: string
  doctors: string
  patients: string
}

export type PlanProblems = Partial<Record<'price' | 'admins' | 'doctors' | 'patients', string>>

export const EMPTY_PLAN_DRAFT: PlanDraft = { planCode: 'free', price: '', admins: '', doctors: '', patients: '' }

export const PLAN_OPTIONS: { code: PlanCode; label: string }[] = [
  { code: 'free', label: 'Free – ₱0/forever' },
  { code: 'basic', label: 'Basic – ₱999/month' },
  { code: 'premium', label: 'Premium – ₱2,499/month' },
  { code: 'enterprise', label: 'Enterprise – Custom Pricing' },
]

const PLAN_NOTES: Record<PlanCode, string> = {
  free: '1 Clinic Admin, 1 active doctor, 10 active patients.',
  basic: 'Complimentary for one month (no payment, not revenue), then Free unless the clinic pays. 2 Clinic Admins, 5 active doctors, 50 active patients.',
  premium:
    'Complimentary for one month (no payment, not revenue), then Free unless the clinic pays. 5 Clinic Admins, 15 active doctors, 250 active patients.',
  enterprise: 'An agreement: enter its monthly price and its limits.',
}

function wholeNumber(value: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(value.trim())) return null
  const n = Number(value.trim())
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null
}

/** "1,500" or "1500.50" pesos → centavos; null if not a positive amount. */
function pesosToCentavos(value: string): number | null {
  const cleaned = value.replace(/[,\s₱]/g, '')
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null
  const [whole, fraction = ''] = cleaned.split('.')
  const centavos = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  return Number.isSafeInteger(centavos) && centavos > 0 ? centavos : null
}

export function validatePlanDraft(draft: PlanDraft): { assignment: PlanAssignment | null; problems: PlanProblems } {
  if (draft.planCode !== 'enterprise') return { assignment: { planCode: draft.planCode }, problems: {} }
  const problems: PlanProblems = {}
  const price = pesosToCentavos(draft.price)
  const admins = wholeNumber(draft.admins, 1, 1000)
  const doctors = wholeNumber(draft.doctors, 1, 10000)
  const patients = wholeNumber(draft.patients, 1, 1000000)
  if (price === null) problems.price = 'Enter the agreed monthly price in pesos, such as 15000.'
  if (admins === null) problems.admins = 'Enter a whole number from 1 to 1,000.'
  if (doctors === null) problems.doctors = 'Enter a whole number from 1 to 10,000.'
  if (patients === null) problems.patients = 'Enter a whole number from 1 to 1,000,000.'
  if (Object.keys(problems).length > 0) return { assignment: null, problems }
  return {
    assignment: {
      planCode: 'enterprise',
      agreedPriceCentavos: price,
      maxClinicAdmins: admins,
      maxActiveDoctors: doctors,
      maxActivePatients: patients,
    },
    problems,
  }
}

export function PlanFields({
  draft,
  problems,
  onChange,
}: {
  draft: PlanDraft
  problems: PlanProblems
  onChange: (next: PlanDraft) => void
}) {
  const set = (patch: Partial<PlanDraft>) => onChange({ ...draft, ...patch })
  return (
    <div className="space-y-4">
      <Field label="Subscription plan" required description={PLAN_NOTES[draft.planCode]}>
        <Select value={draft.planCode} onChange={(event) => set({ planCode: event.target.value as PlanCode })}>
          {PLAN_OPTIONS.map((option) => (
            <option key={option.code} value={option.code}>
              {option.label}
            </option>
          ))}
        </Select>
      </Field>

      {draft.planCode === 'enterprise' ? (
        <fieldset className="space-y-4 rounded-[var(--radius-md)] border border-[var(--color-border)] p-4">
          <legend className="px-1 text-sm font-semibold text-heading">Enterprise terms</legend>
          <Field label="Agreed monthly price (₱)" required error={problems.price}>
            <Input inputMode="decimal" value={draft.price} onChange={(event) => set({ price: event.target.value })} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Clinic Admins" required error={problems.admins}>
              <Input inputMode="numeric" value={draft.admins} onChange={(event) => set({ admins: event.target.value })} />
            </Field>
            <Field label="Active doctors" required error={problems.doctors}>
              <Input inputMode="numeric" value={draft.doctors} onChange={(event) => set({ doctors: event.target.value })} />
            </Field>
            <Field label="Active patients" required error={problems.patients}>
              <Input
                inputMode="numeric"
                value={draft.patients}
                onChange={(event) => set({ patients: event.target.value })}
              />
            </Field>
          </div>
        </fieldset>
      ) : null}
    </div>
  )
}
