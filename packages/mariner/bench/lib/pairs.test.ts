import { describe, expect, it } from 'vitest'
import { pairLine, pairMeasures, pairResults, pairVerdict } from './pairs'
import type { WindowMeasure } from './scenario'

const window = (scale: number, options: Partial<WindowMeasure> = {}): WindowMeasure => ({
  id: 'backend.go.json.light',
  rate: 400,
  views: 1000,
  cpu: { go: 600 * scale, mariner: 900 },
  main: 'go',
  p50: 1 * scale,
  p95: 2 * scale,
  p99: 6,
  ttfb: { p50: 0.9 * scale, p95: 1.8 * scale, p99: 5 },
  failed: 0,
  kept: true,
  usage: {
    go: { cpuMs: 620 * scale, pCpuMs: 600, instructions: 3e9 * scale, cycles: 1, peakBytes: 18 * 1024 * 1024 * scale },
    mariner: { cpuMs: 950, pCpuMs: 900, instructions: 4.6e9, cycles: 1, peakBytes: 90 * 1024 * 1024 },
  },
  ...options,
})

describe('pairMeasures', () => {
  it('reads each party’s CPU and instructions per view, the stack’s CPU, the latencies and the peak', () => {
    const measures = pairMeasures('go', ['mariner'])
    const values = Object.fromEntries(measures.map((measure) => [measure.key, measure.of(window(1))]))
    expect(values).toEqual({
      'go.cpu': 0.62,
      'go.instructions': 3,
      'mariner.cpu': 0.95,
      'mariner.instructions': 4.6,
      'cpu.total': expect.closeTo(1.57, 6) as number,
      'ttfb.p50': 0.9,
      'ttfb.p95': 1.8,
      p50: 1,
      p95: 2,
      'go.peak': 18,
    })
  })

  it('falls back to ps’s CPU where there are no counters, and has no instructions or peak then', () => {
    const measures = pairMeasures('go', ['mariner'])
    const bare = window(1, { usage: undefined })
    const value = (key: string) => measures.find((measure) => measure.key === key)!.of(bare)
    expect(value('go.cpu')).toBe(0.6)
    expect(value('go.instructions')).toBeUndefined()
    expect(value('go.peak')).toBeUndefined()
  })
})

describe('pairResults', () => {
  it('compares the pairs both of whose windows kept the SLO, per measure', () => {
    const results = pairResults(pairMeasures('go', ['mariner']), [
      [window(1), window(0.8)],
      [window(1.02), window(0.81)],
      [window(0.99), window(0.79)],
      [window(1), window(0.5, { kept: false })],
    ])
    const go = results.find((result) => result.key === 'go.cpu')!
    expect(go.pairs).toHaveLength(3)
    expect(go.stats.change).toBeLessThan(-0.19)
    expect(pairVerdict(go.stats)).toBe('lower')
    const mariner = results.find((result) => result.key === 'mariner.cpu')!
    expect(mariner.stats.change).toBe(0)
    expect(pairVerdict(mariner.stats)).toBe('no clear change')
    expect(pairLine(go, 3)).toMatch(
      /^go CPU {2}0\.620 → 0\.496 ms\/view +−20\.\d% \(95%: −\d+\.\d% … −\d+\.\d%\) {2}lower$/,
    )
  })

  it('leaves out a measure a window lacks', () => {
    const results = pairResults(pairMeasures('go', ['mariner']), [
      [window(1), window(1, { ttfb: undefined })],
      [window(1), window(1)],
    ])
    expect(results.map((result) => result.key)).not.toContain('ttfb.p50')
    expect(results.map((result) => result.key)).toContain('p50')
  })
})
