import { useId } from 'react'

import { cn } from '@/lib/utils'

/**
 * The pulse line: the logo's heartbeat stroke, royal blue into teal (the CEO
 * design, p1). It sits under a page title, fills a loading moment and draws
 * an empty state. Always decorative - the words beside it carry the meaning.
 */
export function PulseLine({ className }: { className?: string }) {
  const gradientId = useId()
  return (
    <svg
      viewBox="0 0 80 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={cn('h-6 w-20', className)}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="80" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--color-gradient-from)" />
          <stop offset="1" stopColor="var(--color-gradient-to)" />
        </linearGradient>
      </defs>
      <path
        d="M2 14 H22 L28 4 L36 21 L42 11 L47 14 H78"
        stroke={`url(#${gradientId})`}
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
