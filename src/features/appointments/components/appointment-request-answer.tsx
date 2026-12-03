import { useState } from 'react'

import { FormError } from '@/components/feedback/form-error'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { useRespondAppointmentRequest } from '@/features/appointments/hooks'
import { cn } from '@/lib/utils'

/**
 * The recipient's answer to an appointment request (migration 78): confirm,
 * or decline after a confirmation - declining cancels the appointment and
 * tells the other side. Shared by the patient's and the doctor's pages; the
 * database checks the caller really is the recipient.
 */
export function AppointmentRequestAnswer({
  appointmentId,
  description,
  size = 'sm',
  className,
}: {
  appointmentId: string
  /** Who and when, for the decline confirmation. */
  description: string
  size?: 'sm' | 'md'
  className?: string
}) {
  const respond = useRespondAppointmentRequest()
  const [declining, setDeclining] = useState(false)
  const answering = respond.isPending ? respond.variables?.decision : undefined

  return (
    <>
      <div className={cn('grid grid-cols-2 gap-2 sm:flex sm:flex-wrap', className)}>
        <Button
          size={size}
          isLoading={answering === 'confirmed'}
          disabled={respond.isPending}
          onClick={() => respond.mutate({ appointmentId, decision: 'confirmed' })}
        >
          Confirm appointment
        </Button>
        <Button
          size={size}
          variant="secondary"
          disabled={respond.isPending}
          onClick={() => {
            respond.reset()
            setDeclining(true)
          }}
        >
          Decline
        </Button>
      </div>

      {respond.isError && !declining ? (
        <div className="mt-3">
          <FormError error={respond.error} title="Your answer was not saved" />
        </div>
      ) : null}

      {declining ? (
        <Dialog
          isOpen
          onClose={() => setDeclining(false)}
          title="Decline this appointment?"
          description={`${description}. The appointment is cancelled and the other side is told.`}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeclining(false)}>
                Keep request
              </Button>
              <Button
                variant="danger"
                isLoading={answering === 'declined'}
                loadingLabel="Declining…"
                onClick={() =>
                  respond.mutate(
                    { appointmentId, decision: 'declined' },
                    { onSuccess: () => setDeclining(false) },
                  )
                }
              >
                Decline appointment
              </Button>
            </>
          }
        >
          {respond.isError ? (
            <FormError error={respond.error} title="The request was not declined" />
          ) : (
            <p className="text-body">This cannot be undone. A new time can be booked instead.</p>
          )}
        </Dialog>
      ) : null}
    </>
  )
}
