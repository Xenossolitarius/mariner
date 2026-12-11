import { describe, expect, it } from 'vitest'
import { fixedRate, k6Rate, kneeOf, ramp, readSummary, type Bucket, type K6Plan } from './k6'
import { duration, idMatcher } from './scenario'

const bucket = (views: number, slow = 0, failed = 0, p50 = 2, p99 = 10): Bucket => ({ views, slow, failed, p50, p99 })

describe('k6Rate', () => {
  it('keeps a slow rate’s decimal by counting per 10 s', () => {
    expect(k6Rate(400)).toEqual({ rate: 400, timeUnit: '1s' })
    expect(k6Rate(15)).toEqual({ rate: 15, timeUnit: '1s' })
    expect(k6Rate(15.6)).toEqual({ rate: 156, timeUnit: '10s' })
    expect(k6Rate(1234.6)).toEqual({ rate: 1235, timeUnit: '1s' })
  })

  it('gives a fixed rate and a ramp enough VUs, and starts a scenario when told', () => {
    const fixed = fixedRate(400, 15_000, 10_000)
    expect(fixed).toMatchObject({ executor: 'constant-arrival-rate', duration: '15000ms', startTime: '10000ms' })
    expect(fixed.maxVUs).toBe(200)
    const up = ramp(5, 50, 60_000)
    // a slow ramp counts per 10 s too
    expect(up).toMatchObject({ startRate: 50, timeUnit: '10s', stages: [{ duration: '60000ms', target: 500 }] })
  })
})

describe('kneeOf', () => {
  const rateAt = (index: number) => 100 + index * 100

  it('finds the first window past 1% slow, at the rate offered when it began, with the window before it', () => {
    const buckets = [
      bucket(100),
      bucket(200),
      bucket(300),
      bucket(400, 2),
      bucket(500, 20, 0, 40, 180),
      bucket(600, 300, 0, 120, 400),
    ]
    const knee = kneeOf(buckets, rateAt, 600)
    // window [3, 4]: 22 of 900 slow (2.4%)
    expect(knee).toMatchObject({ rate: 400, bound: false, why: 'p99' })
    expect(knee.before).toEqual({ p50: 2, p99: 10, views: 500 })
    expect(knee.at?.views).toBe(900)
  })

  it('counts failures past 0.1% (a 502 is a failure, however fast)', () => {
    const buckets = [bucket(1000), bucket(1000), bucket(1000, 0, 3), bucket(1000)]
    expect(kneeOf(buckets, rateAt, 400)).toMatchObject({ rate: 200, why: 'errors' })
  })

  it('is a lower bound when no window broke the SLO', () => {
    const knee = kneeOf([bucket(500), bucket(600), bucket(700)], rateAt, 300)
    expect(knee).toMatchObject({ rate: 300, bound: true })
    expect(knee.before?.views).toBe(1300)
  })

  it('is an upper bound when the ramp’s first window broke it', () => {
    const knee = kneeOf([bucket(600, 20), bucket(700), bucket(800)], rateAt, 300)
    expect(knee).toMatchObject({ rate: 100, bound: false, below: true, why: 'p99' })
    expect(kneeOf([bucket(1000), bucket(1000), bucket(1000, 0, 3)], rateAt, 300).below).toBeUndefined()
  })

  it('judges a slow ramp in longer windows, past a start too thin for one', () => {
    // 5 to 43 views a second: ten buckets of the start hold fewer than 100 views
    const counts = Array.from({ length: 40 }, (_, index) => 5 + index)
    const buckets = counts.map((views) => bucket(views))
    buckets.push(bucket(45, 40, 0, 120, 190), bucket(40, 40, 0, 130, 200))
    const knee = kneeOf(buckets, (index) => counts[index] ?? 45, 50)
    expect(knee.bound).toBe(false)
    expect(knee.why).toBe('p99')
    // the window from 43 views a second: 43 + 44 + the slow bucket
    expect(knee.rate).toBe(43)
  })
})

describe('readSummary', () => {
  const plan: K6Plan = {
    base: 'http://localhost:4978',
    views: { page: { parts: [{ path: '/three' }], ttfb: true } },
    scenarios: { window: fixedRate(400, 10_000), ramp: ramp(40, 400, 10_000) },
    viewOf: { window: 'page', ramp: 'page' },
    buckets: { scenario: 'ramp', ms: 1000, count: 4 },
  }

  it('reads each scenario’s views and the ramp’s buckets, the empty end trimmed', () => {
    const summary = {
      state: { testRunDurationMs: 21_000 },
      metrics: {
        'view_ms{scenario:window}': { values: { count: 4000, med: 1.2, 'p(95)': 3.1, 'p(99)': 4.5, max: 20 } },
        'view_failed{scenario:window}': { values: { passes: 2, fails: 3998 } },
        'view_slow{scenario:window}': { values: { passes: 1, fails: 3999 } },
        'view_ttfb{scenario:window}': { values: { med: 0.6, 'p(95)': 1.4, 'p(99)': 2 } },
        'dropped_iterations{scenario:window}': { values: { count: 5 } },
        'view_failed{b:0}': { values: { passes: 0, fails: 40 } },
        'view_slow{b:0}': { values: { passes: 0, fails: 40 } },
        'view_ms{b:0}': { values: { med: 1, 'p(99)': 3 } },
        'view_failed{b:1}': { values: { passes: 1, fails: 99 } },
        'view_slow{b:1}': { values: { passes: 50, fails: 50 } },
        'view_ms{b:1}': { values: { med: 90, 'p(99)': 300 } },
        vus_max: { values: { value: 64 } },
      },
    }
    const result = readSummary(summary, plan)
    expect(result.scenarios.window).toEqual({
      views: 4000,
      p50: 1.2,
      p95: 3.1,
      p99: 4.5,
      max: 20,
      failed: 2,
      slow: 1,
      ttfb: { p50: 0.6, p95: 1.4, p99: 2 },
      dropped: 5,
    })
    expect(result.buckets).toEqual([
      { views: 40, failed: 0, slow: 0, p50: 1, p99: 3 },
      { views: 100, failed: 1, slow: 50, p50: 90, p99: 300 },
    ])
    expect(result.ms).toBe(21_000)
  })
})

describe('scenario ids', () => {
  it('matches an id, its prefix, or a glob', () => {
    const ids = [
      'mariner.render.light.w1',
      'mariner.render.light.w10',
      'mariner.render.heavy.w1',
      'laravel.alone.light',
    ]
    const match = (pattern: string) => ids.filter(idMatcher(pattern))
    expect(match('mariner.render.light.w1')).toEqual(['mariner.render.light.w1'])
    expect(match('mariner.render')).toEqual(ids.slice(0, 3))
    expect(match('mariner.*.w1')).toEqual(['mariner.render.light.w1', 'mariner.render.heavy.w1'])
    expect(match('laravel')).toEqual(['laravel.alone.light'])
  })

  it('says how long in seconds, minutes or hours', () => {
    expect(duration(95)).toBe('95 s')
    expect(duration(240)).toBe('4 min')
    expect(duration(6720)).toBe('1 h 52 min')
  })
})
