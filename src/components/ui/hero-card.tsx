import type { HTMLAttributes } from 'react'

import { cn } from '@/lib/utils'

/**
 * The hero card (the CEO design, p1): "the one thing to do now". At most one
 * per screen.
 *
 * - 20px radius, the brand gradient, a faint plus from the logo.
 * - White text on `.brand-gradient`, the text-safe stops (royal blue to teal
 *   text, 5.17:1 or better along its length), never the logo's lighter
 *   teal, and nothing on it smaller than the 15px helper size.
 * - It is a container, not a control: the action inside it is its own
 *   button.
 */
export function HeroCard({ className, children, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    // The light island (index.css): inside it the tokens are the light
    // theme's in both themes, so a white button on the gradient keeps its
    // royal blue text rather than the dark theme's pale blue.
    <div
      data-theme-scope="light"
      className={cn(
        'brand-gradient relative isolate overflow-hidden rounded-[var(--radius-hero)] p-6 text-white sm:p-7',
        className,
      )}
      {...props}
    >
      {/* The faint plus: decoration, behind the content. */}
      <svg
        viewBox="0 0 100 100"
        aria-hidden="true"
        focusable="false"
        className="pointer-events-none absolute -right-6 -top-6 -z-10 size-40 text-white opacity-10"
      >
        <path d="M38 0 H62 V38 H100 V62 H62 V100 H38 V62 H0 V38 H38 Z" fill="currentColor" />
      </svg>
      {children}
    </div>
  )
}
