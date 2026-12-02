import { useQuery } from '@tanstack/react-query'
import { ArrowRight } from 'lucide-react'
import { Link } from 'react-router-dom'

import { StateView } from '@/components/feedback/state-view'
import { PageHeader } from '@/components/layout/page-header'
import { buttonVariants } from '@/components/ui/button'
import { StatBand } from '@/components/ui/stat-card'
import { useQueryKeys } from '@/features/auth/use-query-keys'
import { fetchPlatformOverview } from '@/features/platform/api'
import { DemoPaymentActivitySection } from '@/features/platform/components/demo-payment-activity'
import { SubscriptionOverviewSection } from '@/features/platform/components/subscription-overview'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'

/**
 * The console's first page: platform totals - how many clinics, Clinic
 * Admins, doctors and patients RecoverEase has, and how many platform
 * announcements.
 *
 * Every figure is a count from one database function,
 * `super_admin_platform_overview()` (migration 46), which refuses anyone but
 * an assured Super Admin and returns totals only: no clinic broken out, no
 * person and nothing clinical - so there is nothing on this page to hide,
 * and nothing derived from it here: no rate, no score, no trend.
 *
 * Below them, subscribers per plan and revenue collected (migration 68),
 * from their own Super Admin function and refreshed on their own.
 */
export function PlatformOverviewPage() {
  const queryKeys = useQueryKeys()
  useDocumentTitle('Platform Overview')

  const overviewQuery = useQuery({
    queryKey: queryKeys.platform.overview(),
    queryFn: fetchPlatformOverview,
    // Counted afresh each time the page opens, rather than kept for the
    // app's usual minute: every console change - a clinic, a Clinic Admin,
    // an announcement - moves a figure here, and one cheap read is simpler
    // and surer than each of them remembering to refresh this.
    staleTime: 0,
  })

  return (
    <>
      <PageHeader
        title="Platform overview"
        description="How many clinics, staff and patients RecoverEase has. Platform totals only - no one’s details."
        actions={
          <Link
            to="/platform/clinics"
            className={buttonVariants({ variant: 'secondary', size: 'sm' })}
          >
            Manage clinics
            <ArrowRight aria-hidden="true" />
          </Link>
        }
      />

      <StateView
        isPending={overviewQuery.isPending}
        error={overviewQuery.error}
        data={overviewQuery.data}
        onRetry={() => void overviewQuery.refetch()}
        loadingLabel="Loading the platform overview…"
      >
        {(overview) => (
          <>
            <StatBand
              label="Platform totals"
              items={[
                {
                  label: 'Clinics',
                  value: overview.clinics.total,
                  detail: `${overview.clinics.active} active · ${overview.clinics.inactive} inactive`,
                },
                { label: 'Clinic Admins', value: overview.clinicAdmins },
                {
                  label: 'Doctors',
                  value: overview.doctors.total,
                  detail: `${overview.doctors.active} active`,
                },
                {
                  label: 'Patients',
                  value: overview.patients.total,
                  detail: `${overview.patients.active} active`,
                },
              ]}
            />

            {/* Announcements in one line rather than a half-width card. */}
            <section
              aria-labelledby="platform-announcements-heading"
              className="mt-section flex flex-wrap items-center gap-x-6 gap-y-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-surface px-4 py-3 sm:px-5 lg:mt-8"
            >
              <h2
                id="platform-announcements-heading"
                className="text-base font-semibold text-heading"
              >
                Platform announcements
              </h2>
              <dl className="flex flex-wrap gap-x-6 gap-y-1">
                {(
                  [
                    ['Published', overview.announcements.published],
                    ['Drafts', overview.announcements.drafts],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="flex items-baseline gap-2">
                    <dt className="text-sm text-muted">{label}</dt>
                    <dd className="text-base font-semibold text-heading" data-numeric>
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
              <Link
                to="/platform/announcements"
                className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'ms-auto')}
              >
                Announcements
                <ArrowRight aria-hidden="true" />
              </Link>
            </section>

            <p className="mt-3 text-sm text-muted">
              Counted at{' '}
              <span data-numeric>{formatDateTime(overview.generatedAt)}</span>.
            </p>
          </>
        )}
      </StateView>

      <h2 className="mt-section-lg mb-4 text-lg font-semibold text-heading">
        Subscriptions and revenue
      </h2>
      <SubscriptionOverviewSection />
      <DemoPaymentActivitySection />
    </>
  )
}
