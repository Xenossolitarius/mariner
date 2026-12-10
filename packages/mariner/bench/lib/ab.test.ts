import { describe, expect, it } from 'vitest'
import { abOrder, abStats, historyLines, median, percent, slugOf, t95, type AbResult } from './ab'

describe('abOrder', () => {
  it('alternates which build goes first, so a drift over the run cancels out', () => {
    expect(abOrder(3).map(({ pair, variant }) => `${pair}${variant[0]}`)).toEqual(['0b', '0a', '1a', '1b', '2b', '2a'])
  })
})

describe('abStats', () => {
  it('is faster when every pair is below its before by more than the spread', () => {
    const stats = abStats([
      { before: 1, after: 0.95 },
      { before: 1.02, after: 0.96 },
      { before: 0.99, after: 0.95 },
      { before: 1.01, after: 0.96 },
    ])
    expect(stats.verdict).toBe('faster')
    expect(stats.change).toBeCloseTo(-0.0497, 3)
    expect(stats.high!).toBeLessThan(0)
    expect(stats.before).toBeCloseTo(1.005, 6)
    expect(stats.after).toBeCloseTo(0.955, 6)
  })

  it('is slower when the whole interval is above 0', () => {
    expect(
      abStats([
        { before: 1, after: 1.1 },
        { before: 1, after: 1.12 },
        { before: 1, after: 1.09 },
      ]).verdict,
    ).toBe('slower')
  })

  it('says no clear change when the pairs disagree', () => {
    const stats = abStats([
      { before: 1, after: 0.97 },
      { before: 1, after: 1.03 },
      { before: 1, after: 0.99 },
    ])
    expect(stats.verdict).toBe('no clear change')
    expect(stats.low!).toBeLessThan(0)
    expect(stats.high!).toBeGreaterThan(0)
  })

  it('gives no interval for one pair', () => {
    const stats = abStats([{ before: 2, after: 1 }])
    expect(stats).toMatchObject({ pairs: 1, change: -0.5, verdict: 'too few pairs' })
    expect(stats.low).toBeUndefined()
  })

  it('widens the interval with few pairs (Student’s t)', () => {
    expect(t95(1)).toBeCloseTo(12.706)
    expect(t95(3)).toBeCloseTo(3.182)
    expect(t95(100)).toBe(1.96)
  })
})

describe('helpers', () => {
  it('takes medians of odd and even lists', () => {
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 3, 2])).toBe(2.5)
    expect(median([])).toBe(0)
  })

  it('writes changes with their sign', () => {
    expect(percent(-0.045)).toBe('−4.5%')
    expect(percent(0.1)).toBe('+10.0%')
    expect(percent(0)).toBe('±0.0%')
  })

  it('makes a label a file name', () => {
    expect(slugOf('SHA-256 via Web Crypto!')).toBe('sha-256-via-web-crypto')
    expect(slugOf('***')).toBe('ab')
  })

  it('lists the history oldest first', () => {
    const result = (date: string, label: string): AbResult => ({
      version: 1,
      label,
      date,
      machine: { cpu: 'M5', cores: 10, node: '26.14.0' },
      before: { commit: 'aaa', date, hash: 'x' },
      after: { commit: 'aaa+dirty', hash: 'y' },
      sameBuild: false,
      durations: { warmup: 4000, window: 6000 },
      scenarios: {
        'mariner.render.light.w1': {
          rate: 400,
          cpu: {
            pairs: [],
            stats: { pairs: 4, before: 1, after: 0.9, change: -0.1, low: -0.12, high: -0.08, verdict: 'faster' },
          },
          p50: { before: 1, after: 1 },
        },
        'mariner.client-warm.light.w1': {
          rate: 400,
          cpu: { pairs: [], stats: { pairs: 4, before: 1, after: 1, change: 0, verdict: 'too few pairs' } },
          instructions: {
            pairs: [],
            stats: { pairs: 4, before: 3.4, after: 3.3, change: -0.03, low: -0.04, high: -0.02, verdict: 'faster' },
          },
          p50: { before: 1, after: 1 },
        },
      },
    })
    const lines = historyLines([result('2026-12-11T10:00:00Z', 'second'), result('2026-12-10T10:00:00Z', 'first')])
    expect(lines[0]).toContain('first')
    expect(lines[3]).toContain('second')
    expect(lines[1]).toContain('1.000 → 0.900 ms/view   −10.0% (95%: −12.0% … −8.0%)  faster')
    // The instructions are the measure where they were counted
    expect(lines[2]).toContain('3.40 → 3.30 M instructions/view    −3.0% (95%: −4.0% … −2.0%)  faster')
  })
})
