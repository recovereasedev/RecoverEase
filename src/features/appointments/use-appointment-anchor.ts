import { useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'

/**
 * The appointment a notification links to (`?appointment=<id>`), brought
 * into view once the list has rendered. Returns its id so the row can be
 * marked; rows carry `id="appointment-<id>"`.
 */
export function useAppointmentAnchor(ready: boolean): string | null {
  const [searchParams] = useSearchParams()
  const target = searchParams.get('appointment')

  useEffect(() => {
    if (!ready || !target) return
    document.getElementById(`appointment-${target}`)?.scrollIntoView?.({ block: 'center' })
  }, [ready, target])

  return target
}
