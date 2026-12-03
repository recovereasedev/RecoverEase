import { describe, expect, it } from 'vitest'

import {
  EMPTY_PATIENT_FILTERS,
  filterPatients,
  hasActiveFilters,
  type PatientFilters,
} from '@/features/patients/patient-filters'

type Row = {
  pat_first_name: string
  pat_last_name: string
  pat_status: 'active' | 'inactive' | 'discharged'
  pat_care_status: string
}

const row = (
  first: string,
  last: string,
  pat_status: Row['pat_status'],
  pat_care_status: string,
): Row => ({ pat_first_name: first, pat_last_name: last, pat_status, pat_care_status })

const ALICE = row('Alice', 'Santos', 'active', 'in_care')
const BOB = row('Bob', 'Reyes', 'inactive', 'in_care')
const CARA = row('Cara', 'Santos', 'active', 'discharged')
const DAN = row('Dan', 'Lim', 'inactive', 'discharged')
const LEGACY = row('Lena', 'Old', 'discharged', 'in_care')
const ALL = [ALICE, BOB, CARA, DAN, LEGACY]

const f = (patch: Partial<PatientFilters>): PatientFilters => ({ ...EMPTY_PATIENT_FILTERS, ...patch })

describe('filterPatients', () => {
  it('returns everyone for the empty filters, including legacy rows', () => {
    expect(filterPatients(ALL, EMPTY_PATIENT_FILTERS)).toEqual(ALL)
  })

  it('filters active accounts', () => {
    expect(filterPatients(ALL, f({ account: 'active' }))).toEqual([ALICE, CARA])
  })

  it('filters inactive accounts', () => {
    expect(filterPatients(ALL, f({ account: 'inactive' }))).toEqual([BOB, DAN])
  })

  it('filters in care', () => {
    expect(filterPatients(ALL, f({ care: 'in_care' }))).toEqual([ALICE, BOB, LEGACY])
  })

  it('filters discharged by care status', () => {
    expect(filterPatients(ALL, f({ care: 'discharged' }))).toEqual([CARA, DAN])
  })

  it('shows the legacy account status "discharged" only under All accounts, never as care', () => {
    expect(filterPatients(ALL, f({ account: 'active' }))).not.toContain(LEGACY)
    expect(filterPatients(ALL, f({ account: 'inactive' }))).not.toContain(LEGACY)
    expect(filterPatients(ALL, f({ care: 'discharged' }))).not.toContain(LEGACY)
    expect(filterPatients(ALL, f({ account: 'all' }))).toContain(LEGACY)
  })

  it('combines account and care with AND', () => {
    expect(filterPatients(ALL, f({ account: 'inactive', care: 'in_care' }))).toEqual([BOB])
    expect(filterPatients(ALL, f({ account: 'active', care: 'discharged' }))).toEqual([CARA])
  })

  it('combines search with the filters', () => {
    expect(filterPatients(ALL, f({ search: 'santos' }))).toEqual([ALICE, CARA])
    expect(filterPatients(ALL, f({ search: '  SANTOS ', care: 'discharged' }))).toEqual([CARA])
    expect(filterPatients(ALL, f({ search: 'alice santos' }))).toEqual([ALICE])
  })

  it('returns an empty list when nothing matches', () => {
    expect(filterPatients(ALL, f({ search: 'zzz' }))).toEqual([])
    expect(filterPatients(ALL, f({ account: 'inactive', care: 'discharged', search: 'alice' }))).toEqual([])
  })

  it('does not mutate its input', () => {
    const copy = [...ALL]
    filterPatients(ALL, f({ account: 'active' }))
    expect(ALL).toEqual(copy)
  })
})

describe('hasActiveFilters', () => {
  it('is false for the empty filters and for whitespace-only search', () => {
    expect(hasActiveFilters(EMPTY_PATIENT_FILTERS)).toBe(false)
    expect(hasActiveFilters(f({ search: '   ' }))).toBe(false)
  })

  it('is true when any filter is set', () => {
    expect(hasActiveFilters(f({ search: 'a' }))).toBe(true)
    expect(hasActiveFilters(f({ account: 'active' }))).toBe(true)
    expect(hasActiveFilters(f({ care: 'discharged' }))).toBe(true)
  })
})
