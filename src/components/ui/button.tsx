import { cva, type VariantProps } from 'class-variance-authority'
import { Loader2 } from 'lucide-react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'

import { cn } from '@/lib/utils'

/**
 * Sizes are set in pixels that clear a 44px touch target at `md` and above,
 * which is the minimum comfortable tap area on a phone. `sm` is for controls
 * inside a list row: 44px on a phone, where there is no pointer and the row
 * offers no extra hit area, dropping to 40px from `sm` up where a mouse is
 * precise and density starts to pay.
 *
 * The focus ring is inherited from the global `:focus-visible` rule rather
 * than redefined per variant, so it cannot be accidentally removed here.
 *
 * Variants follow the design system's action hierarchy directly: "primary
 * actions are solid Blue with White text; secondary actions use a Teal
 * outline". `outline` is the third rung - a neutral bordered control for
 * genuinely tertiary actions (Cancel, Retry, Close) where teal would imply
 * an endorsement the action does not have.
 */
const buttonVariants = cva(
  [
    'inline-flex items-center justify-center gap-2 whitespace-nowrap',
    'rounded-[var(--radius-control)] font-semibold',
    'transition-colors duration-[var(--duration-fast)]',
    'disabled:pointer-events-none disabled:opacity-50',
    '[&_svg]:shrink-0',
  ].join(' '),
  {
    variants: {
      variant: {
        // The one filled button on a screen (the CEO design, p1). Its fill
        // and text are the action tokens: royal blue under white, or the
        // design's light blue under dark text in the dark theme.
        primary:
          'bg-[var(--color-action)] text-[var(--color-on-action)] hover:bg-[var(--color-action-hover)] active:bg-[var(--color-action-active)]',
        // The quieter action: the design's blue outline.
        secondary:
          'bg-surface text-brand-700 border border-brand-600 hover:bg-brand-50 active:bg-brand-100',
        accent:
          'bg-fill-accent-700 text-white hover:bg-fill-accent-800 active:bg-fill-accent-900',
        outline:
          'bg-surface text-heading border border-[var(--color-border-strong)] hover:bg-neutral-100 active:bg-neutral-200',
        ghost: 'text-body hover:bg-neutral-100 active:bg-neutral-200',
        danger:
          'bg-fill-danger-600 text-white hover:bg-fill-danger-700 active:bg-fill-danger-800',
        link: 'text-brand-700 underline underline-offset-4 hover:text-brand-800',
      },
      size: {
        sm: 'h-11 px-3 text-sm sm:h-10 [&_svg]:size-4',
        md: 'h-11 px-4 text-sm [&_svg]:size-4',
        lg: 'h-12 px-6 text-base [&_svg]:size-5',
        icon: 'size-11 [&_svg]:size-5',
      },
      block: {
        true: 'w-full',
        false: '',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'md',
      block: false,
    },
  },
)

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & {
    /**
     * Shows a spinner and blocks interaction while an action is in flight.
     * Not the same as `disabled`: the button stays focusable (see below).
     */
    isLoading?: boolean
    /**
     * Announced to screen readers while loading. Without it, a spinner is a
     * purely visual signal and non-sighted users get no feedback that
     * anything happened.
     */
    loadingLabel?: string
    children?: ReactNode
  }

export function Button({
  className,
  variant,
  size,
  block,
  isLoading = false,
  loadingLabel = 'Working…',
  disabled,
  children,
  type = 'button',
  onClick,
  ...props
}: ButtonProps) {
  // Saving is not the same as unavailable. A native `disabled` on the button
  // someone just pressed takes keyboard focus away from it - the browser
  // drops focus to the page - so a keyboard user was sent back to the top
  // mid-save. While loading, the button stays focusable and says it is busy
  // and unavailable; a second press is swallowed here instead, which also
  // stops a form submitting again, since Enter in a field submits by
  // clicking this button. `disabled` keeps its native meaning.
  const isBusy = isLoading && !disabled

  return (
    <button
      type={type}
      className={cn(
        buttonVariants({ variant, size, block }),
        // The look `disabled` gave a loading button, except while it has
        // keyboard focus: opacity would fade the focus ring with it.
        isBusy && 'pointer-events-none opacity-50 focus-visible:opacity-100',
        className,
      )}
      disabled={disabled}
      aria-disabled={isBusy || undefined}
      aria-busy={isLoading || undefined}
      onClick={(event) => {
        if (isLoading) {
          event.preventDefault()
          return
        }
        onClick?.(event)
      }}
      {...props}
    >
      {isLoading ? (
        <>
          <Loader2 className="animate-spin" aria-hidden="true" />
          <span className="sr-only">{loadingLabel}</span>
        </>
      ) : null}
      {/* The visible label stays put while loading so the button does not
          change width mid-click. An icon button has no label to keep. */}
      {isLoading && size === 'icon' ? null : children}
    </button>
  )
}

export { buttonVariants }
