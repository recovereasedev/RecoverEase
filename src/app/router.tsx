import { Suspense, type ReactNode } from 'react'
import { createBrowserRouter, Navigate, Outlet, type RouteObject } from 'react-router-dom'

import {
  NotFoundScreen,
  RedirectIfSignedIn,
  RequireAuth,
  RequireRole,
  roleHome,
} from '@/app/routes/guards'
import * as Page from '@/app/routes/lazy-pages'
import { RouteErrorBoundary } from '@/components/feedback/route-error-boundary'
import { LoadingState } from '@/components/feedback/state-view'
import { AppShell } from '@/components/layout/app-shell'
import { InstallAppPrompt } from '@/components/layout/install-app-prompt'
import { ConsentGate } from '@/features/auth/components/consent-gate'
import { PasswordSetupGate } from '@/features/auth/components/password-setup-gate'
import type { UserRole } from '@/features/auth/types'
import { SuperAdminAssuranceGate } from '@/features/platform/components/assurance-gate'

function LazyBoundary({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<LoadingState label="Loading page…" />}>
      {children}
    </Suspense>
  )
}

/**
 * The pages someone reaches before they are anywhere: the landing page and
 * the three auth pages.
 *
 * RecoverEase's offer to install itself as an app belongs here and nowhere
 * else. A modal popup over a dose checklist, a treatment plan or a patient's
 * record interrupts care to ask a question about the browser; on the way in
 * it interrupts nothing. Being a layout route, it also survives navigation
 * between these pages, so the offer is made once rather than on each of them.
 */
function PublicEntry() {
  return (
    <>
      <Outlet />
      <InstallAppPrompt />
    </>
  )
}

/**
 * Wraps a role's routes in the shell, the auth guard and the role guard.
 *
 * Patients additionally pass through the consent gate (module 1.5). It sits
 * inside the auth guard and outside the shell, so a patient who has not yet
 * accepted the privacy notice cannot reach any clinical screen — including by
 * typing a deep link, since the gate wraps every child route rather than
 * being a redirect from the dashboard.
 *
 * The Super Admin's console sits behind the authenticator gate the same way:
 * no console screen, the navigation included, renders until this session
 * has entered a code. The database asks for it again on every call.
 */
function protectedSection(
  role: UserRole,
  children: RouteObject[],
): RouteObject {
  const shell =
    role === 'patient' ? (
      <ConsentGate>
        <AppShell />
      </ConsentGate>
    ) : role === 'super_admin' ? (
      <SuperAdminAssuranceGate>
        <AppShell />
      </SuperAdminAssuranceGate>
    ) : (
      <AppShell />
    )

  // The password gate sits outside the consent gate on purpose. An account
  // still holding its temporary credential has not proved it is in the hands
  // of the person it belongs to, so it must not be shown the privacy notice
  // to accept on that person's behalf.
  return {
    path: roleHome(role),
    element: (
      <RequireAuth>
        <RequireRole allow={[role]}>
          <PasswordSetupGate>{shell}</PasswordSetupGate>
        </RequireRole>
      </RequireAuth>
    ),
    errorElement: <RouteErrorBoundary />,
    children: children.map((route) => ({
      ...route,
      element: <LazyBoundary>{route.element}</LazyBoundary>,
    })),
  }
}

export const router = createBrowserRouter([
  {
    // Pathless: it adds no segment to any URL, it only wraps the pages below.
    element: <PublicEntry />,
    errorElement: <RouteErrorBoundary />,
    children: [
      {
        path: '/',
        errorElement: <RouteErrorBoundary />,
        element: (
          <RedirectIfSignedIn>
            <LazyBoundary>
              <Page.LandingPage />
            </LazyBoundary>
          </RedirectIfSignedIn>
        ),
      },
      {
        path: '/sign-in',
        errorElement: <RouteErrorBoundary />,
        element: (
          <RedirectIfSignedIn>
            <LazyBoundary>
              <Page.SignInPage />
            </LazyBoundary>
          </RedirectIfSignedIn>
        ),
      },
      {
        path: '/forgot-password',
        errorElement: <RouteErrorBoundary />,
        element: (
          <LazyBoundary>
            <Page.ForgotPasswordPage />
          </LazyBoundary>
        ),
      },
      {
        // Not wrapped in RedirectIfSignedIn: arriving here always carries a
        // recovery session, so redirecting "signed-in" users away would make
        // the reset link impossible to use.
        path: '/reset-password',
        errorElement: <RouteErrorBoundary />,
        element: (
          <LazyBoundary>
            <Page.ResetPasswordPage />
          </LazyBoundary>
        ),
      },
    ],
  },

  protectedSection('patient', [
    { index: true, element: <Page.PatientDashboard /> },
    { path: 'recovery', element: <Page.RecoveryPage /> },
    { path: 'treatment', element: <Page.PatientTreatmentPage /> },
    { path: 'medications', element: <Page.PatientMedicationsPage /> },
    { path: 'appointments', element: <Page.PatientAppointmentsPage /> },
    { path: 'calendar', element: <Page.PatientCalendarPage /> },
    { path: 'roadmap', element: <Page.PatientRoadmapPage /> },
    { path: 'chat', element: <Page.PatientChatPage /> },
    { path: 'notifications', element: <Page.NotificationsPage /> },
    { path: 'announcements', element: <Page.AnnouncementsPage /> },
    { path: 'announcements/:announcementId', element: <Page.AnnouncementDetailPage /> },
    { path: 'profile', element: <Page.PatientProfilePage /> },
  ]),

  protectedSection('doctor', [
    { index: true, element: <Page.DoctorDashboard /> },
    { path: 'patients', element: <Page.DoctorPatientsPage /> },
    { path: 'patients/:patientId', element: <Page.DoctorPatientDetailPage /> },
    { path: 'appointments', element: <Page.DoctorAppointmentsPage /> },
    { path: 'calendar', element: <Page.DoctorCalendarPage /> },
    { path: 'reports', element: <Page.DoctorReportsPage /> },
    { path: 'announcements', element: <Page.DoctorAnnouncementsPage /> },
    { path: 'notifications', element: <Page.NotificationsPage /> },
    { path: 'profile', element: <Page.DoctorProfilePage /> },
  ]),

  protectedSection('admin', [
    { index: true, element: <Page.AdminDashboard /> },
    { path: 'doctors', element: <Page.AdminDoctorsPage /> },
    { path: 'announcements', element: <Page.AdminAnnouncementsPage /> },
    { path: 'audit', element: <Page.AuditLogPage /> },
    { path: 'reports', element: <Page.AdminReportsPage /> },
    { path: 'notifications', element: <Page.NotificationsPage /> },
    { path: 'settings', element: <Page.SystemSettingsPage /> },
    // The internal demo payment simulator (migration 70); simulation only.
    { path: 'settings/checkout', element: <Page.DemoCheckoutPage /> },
    { path: 'profile', element: <Page.AdminProfilePage /> },
  ]),

  protectedSection('super_admin', [
    { index: true, element: <Page.PlatformOverviewPage /> },
    { path: 'clinics', element: <Page.PlatformClinicsPage /> },
    { path: 'clinics/:clinicId', element: <Page.PlatformClinicDetailPage /> },
    { path: 'enterprise', element: <Page.PlatformEnterprisePage /> },
    { path: 'plan-requests', element: <Page.PlatformPlanRequestsPage /> },
    { path: 'announcements', element: <Page.PlatformAnnouncementsPage /> },
    { path: 'audit', element: <Page.PlatformAuditPage /> },
  ]),

  // Ambiguous entry point: send people to the root, which routes them on.
  { path: '/app', element: <Navigate to="/" replace /> },
  {
    path: '*',
    element: <NotFoundScreen />,
    errorElement: <RouteErrorBoundary />,
  },
])
