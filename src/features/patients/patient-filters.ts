import type { Patient } from '@/features/patients/api'
import { fullName } from '@/lib/utils'

export type AccountFilter = 'all' | 'active' | 'inactive'
export type CareFilter = 'all' | 'in_care' | 'discharged'
export type PatientFilters = {
  search: string
  account: AccountFilter
  care: CareFilter
}

export const EMPTY_PATIENT_FILTERS: PatientFilters = {
  search: '',
  account: 'all',
  care: 'all',
}

export function hasActiveFilters(filters: PatientFilters): boolean {
  return (
    filters.search.trim() !== '' ||
    filters.account !== 'all' ||
    filters.care !== 'all'
  )
}

/**
 * Narrows an already-fetched patient list, all filters combined with AND.
 * Account status is `pat_status`; its legacy value 'discharged' appears only
 * under "All". Care status is `pat_care_status`, read the way the badge reads
 * it, so a patient with no recorded care status is In Care.
 */
export function filterPatients<
  T extends Pick<
    Patient,
    'pat_first_name' | 'pat_last_name' | 'pat_status' | 'pat_care_status'
  >,
>(patients: T[], filters: PatientFilters): T[] {
  const query = filters.search.trim().toLowerCase()

  return patients.filter((patient) => {
    if (
      query &&
      !fullName(patient.pat_first_name, patient.pat_last_name)
        .toLowerCase()
        .includes(query)
    ) {
      return false
    }
    if (filters.account !== 'all' && patient.pat_status !== filters.account) {
      return false
    }
    if (filters.care !== 'all') {
      const care =
        patient.pat_care_status === 'discharged' ? 'discharged' : 'in_care'
      if (care !== filters.care) return false
    }
    return true
  })
}
