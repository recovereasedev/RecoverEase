import type { Plan } from '@/features/billing/api'

/** "1 clinic · 1 Clinic Admin · 1 active doctor · 10 active patients". */
export function PlanLimitsList({ plan }: { plan: Plan }) {
  // Limits come from migration 71; without them there is nothing to list.
  if (!plan.limits) return null
  const { clinicAdmins, activeDoctors, activePatients } = plan.limits
  const item = (value: number | null, one: string, many: string) =>
    typeof value !== 'number' ? null : `${value.toLocaleString()} ${value === 1 ? one : many}`
  const items =
    plan.code === 'enterprise'
      ? ['Clinics, Clinic Admins, doctors and patients set in your agreement']
      : [
          '1 clinic',
          item(clinicAdmins, 'Clinic Admin', 'Clinic Admins'),
          item(activeDoctors, 'active doctor', 'active doctors'),
          item(activePatients, 'active patient', 'active patients'),
        ].filter((entry): entry is string => entry !== null)
  return (
    <ul className="mt-2 space-y-0.5 text-sm text-muted" aria-label={`${plan.name} limits`}>
      {items.map((entry) => (
        <li key={entry} data-numeric>
          {entry}
        </li>
      ))}
    </ul>
  )
}
