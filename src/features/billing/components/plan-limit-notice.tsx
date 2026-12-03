import { Notice } from '@/components/ui/notice'
import {
  limitReachedMessage,
  usageLabel,
  type AccountKind,
  type PlanUsage,
} from '@/features/billing/plan-limits'

/**
 * Where a clinic stands against its plan for one kind of account, and - when
 * it cannot add another - why, with where to change the plan. Standing
 * guidance, so it is not announced; the Add button beside it is disabled.
 */
export function PlanLimitNotice({
  usage,
  kind,
  upgradeHint,
  className,
}: {
  usage: PlanUsage | null | undefined
  kind: AccountKind
  upgradeHint: string
  className?: string
}) {
  if (!usage) return null
  const message = limitReachedMessage(usage, kind, upgradeHint)
  if (!message) {
    return (
      <p className={className ?? 'mb-4 text-sm text-muted'}>
        {usage.planName} plan: {usageLabel(usage, kind)}.
      </p>
    )
  }
  return (
    <Notice tone="warning" title="Plan limit reached" className={className ?? 'mb-4'}>
      {message}
    </Notice>
  )
}
