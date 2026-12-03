# Appointment requests (migration 78)

A booking made by a patient or a doctor is a **request** until the other side
answers it. `appointment_request_status` is a separate field; `appointment_status`
keeps its old meaning (scheduled, attendance confirmed, completed, cancelled, no-show).

| Who books | Request goes to | Who may answer |
|-----------|-----------------|----------------|
| Patient   | Their doctor    | The doctor only |
| Doctor    | The patient     | The patient only |

The database decides the requester and the recipient. Nobody writes those
columns. Only the recipient can answer, through `respond_appointment_request`.
Confirming records who answered and when. Declining cancels the appointment
and frees its slot. Both sides are notified, and each notification opens the
appointment.

Appointments from before migration 78 count as confirmed requests, so nothing
about them changes.

## What a pending request is, and is not

- **No reminders.** Reminders go only to confirmed appointments.
- **No attendance, completion, no-show or rescheduling.** The database refuses
  these with "This appointment request has not been confirmed yet". Either
  side may cancel.
- **Not an upcoming appointment.** The following count agreed appointments
  only:
  - the Clinic Admin's "Upcoming appointments" count (`admin_dashboard_stats`,
    and so the system report snapshot);
  - the patient report's "Upcoming appointments" figure;
  - the Recovery Roadmap's upcoming tasks.
- **Shown as a request.** Wherever a pending request appears (the appointment
  lists, the report's appointment history, the roadmap's follow-up badge and
  the doctor's follow-up picker), it shows its request state: "Awaiting your
  reply", "Awaiting doctor" or "Awaiting patient". It never shows "Scheduled".
- **Withdrawn requests.** A request cancelled before anyone answered reads
  "Cancelled".

## When a pending request's time passes (no expiry policy yet)

There is **no expiry policy**. Today, with nobody answering:

- the request stays `pending` in the database, and `appointment_status` stays
  `scheduled`;
- it can no longer be answered ("This appointment time has passed"), attended,
  completed or marked as a no-show;
- either side can still cancel it;
- it gets no reminder, and it is not counted as an upcoming appointment;
- the appointment history shows it as **"Not answered"**;
- it keeps its time slot, which is in the past and so blocks nothing.

`tests/db/appointment-requests.test.ts` ("a request still pending when its
time has passed") pins this behaviour, so any later policy changes it
knowingly.

**Business decision needed:**

- Should an unanswered request expire, and when: at its start time, or some
  hours before?
- When it expires, should it be cancelled automatically, declined, or left as
  it is?
- Should either side be told, and who? The patient, the doctor, or both?
- Should the request also expire if the patient is discharged or reassigned
  while it is pending?

Until those answers exist, nothing expires automatically.

## Rollback

`supabase/rollbacks/20260902100078_appointment_requests.down.sql` refuses to
run while any request is still live, meaning pending and not cancelled.
Answer or cancel those first. Declined and withdrawn requests are already
cancelled, so they don't block the rollback; after it they read as plain
cancellations.
