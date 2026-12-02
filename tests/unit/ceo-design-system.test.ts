import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { patientDoseStatus } from '@/lib/status'

/**
 * Phase 4, the CEO's design system (RecoverEase-Dashboard-Redesign.pdf, p1):
 * the rules this phase adds to the tokens and the patient's words, read from
 * the source itself.
 */

const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8')

function block(selector: string): string {
  const start = css.indexOf(selector)
  if (start < 0) throw new Error(`no ${selector} in index.css`)
  const open = css.indexOf('{', start)
  return css.slice(open + 1, css.indexOf('}', open))
}

function token(source: string, name: string): string | undefined {
  return source.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1]?.trim()
}

const themeStart = css.indexOf('@theme {')
const LIGHT = css.slice(themeStart, css.indexOf('\n}\n', themeStart))
const DARK = block(":root[data-theme='dark'] {")
const PAPER = block(":root[data-theme='dark'] [data-theme-scope='light'] {")

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

describe('the primary action (p1: one filled button; dark primary #6B9BFF)', () => {
  it('is royal blue under white in the light theme, and the light island inside dark', () => {
    for (const [where, source] of [['light', LIGHT], ['light island', PAPER]] as const) {
      expect(token(source, 'color-action')?.toLowerCase(), where).toBe('#2563eb')
      expect(token(source, 'color-on-action')?.toLowerCase(), where).toBe('#ffffff')
    }
  })

  it('is the design’s light blue with dark text in the dark theme', () => {
    expect(token(DARK, 'color-action')?.toLowerCase()).toBe('#6b9bff')
    expect(token(DARK, 'color-on-action')?.toLowerCase()).toBe('#0b1220')
  })

  it('keeps its text at 4.5:1 or better at rest, hovered and pressed, in every theme', () => {
    for (const [where, source] of [['light', LIGHT], ['dark', DARK], ['light island', PAPER]] as const) {
      const on = token(source, 'color-on-action')!
      for (const state of ['color-action', 'color-action-hover', 'color-action-active']) {
        const fill = token(source, state)!
        expect(contrast(on, fill), `${where}: text on ${state}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})

describe('radius (p1: buttons 14, hero cards 20, cards 16)', () => {
  it('has the control and hero radii', () => {
    expect(token(LIGHT, 'radius-control')).toBe('0.875rem')
    expect(token(LIGHT, 'radius-hero')).toBe('1.25rem')
    expect(token(LIGHT, 'radius-lg')).toBe('1rem')
  })
})

describe('the 14px floor (p1: "never below 14")', () => {
  it('raises the two small type steps to 14px', () => {
    expect(token(LIGHT, 'text-xs')).toBe('0.875rem')
    expect(token(LIGHT, 'text-label-sm')).toBe('0.875rem')
  })
})

describe('the patient’s dose words (p1: "Not taken", never "Missed"; amber for late)', () => {
  it('says Running late, in amber, once the time has passed', () => {
    expect(patientDoseStatus.overdue.label).toBe('Running late')
    expect(patientDoseStatus.overdue.tone).toBe('warning')
  })

  it('says Not taken, in amber not red, for a missed dose', () => {
    expect(patientDoseStatus.missed.label).toBe('Not taken')
    expect(patientDoseStatus.missed.tone).toBe('warning')
  })
})
