import { describe, expect, it } from 'vitest'
import { compare, contaminatedCell, mergeBaseline, type BenchFile, type Machine, type Metric } from './compare'

const machine: Machine = {
  cpu: 'Apple M5',
  cores: 10,
  platform: 'darwin',
  os: 'darwin 27.2.0',
  arch: 'arm64',
  node: 'v26.14.0',
  php: '8.6.0',
}

const metric = (value: number, overrides: Partial<Metric> = {}): Metric => ({
  value,
  unit: 'ms',
  better: 'lower',
  kind: 'http',
  gate: true,
  ...overrides,
})

const file = (metrics: Record<string, Metric>, overrides: Partial<BenchFile> = {}): BenchFile => ({
  version: 1,
  machine,
  date: '2026-12-09T00:00:00.000Z',
  commit: 'abc1234',
  metrics,
  ...overrides,
})

const statusOf = (base: BenchFile | undefined, current: BenchFile) =>
  Object.fromEntries(compare(base, current).rows.map((row) => [row.id, row.status]))

describe('compare', () => {
  it('passes what moved within its kind’s tolerance, either way', () => {
    const base = file({ 'http.a.p50': metric(10), 'http.b.p50': metric(10) })
    const current = file({ 'http.a.p50': metric(12.4), 'http.b.p50': metric(7.6) })
    expect(statusOf(base, current)).toEqual({ 'http.a.p50': 'ok', 'http.b.p50': 'ok' })
    expect(compare(base, current).regressions).toEqual([])
  })

  it('flags a gated time past the tolerance as a regression, a better one as faster', () => {
    const base = file({ 'http.a.p50': metric(10), 'http.b.p50': metric(10) })
    const current = file({ 'http.a.p50': metric(13), 'http.b.p50': metric(7) })
    const comparison = compare(base, current)
    expect(statusOf(base, current)).toEqual({ 'http.a.p50': 'regressed', 'http.b.p50': 'faster' })
    expect(comparison.regressions.map((row) => row.id)).toEqual(['http.a.p50'])
    expect(comparison.regressions[0].delta).toBeCloseTo(0.3)
  })

  it('reads the direction: less throughput is worse, a bigger file is worse', () => {
    const base = file({
      'http.a.rps': metric(1000, { unit: 'req/s', better: 'higher' }),
      'sizes.island.gzip': metric(4000, { unit: 'B', kind: 'size' }),
    })
    const current = file({
      'http.a.rps': metric(700, { unit: 'req/s', better: 'higher' }),
      'sizes.island.gzip': metric(4100, { unit: 'B', kind: 'size' }),
    })
    expect(statusOf(base, current)).toEqual({ 'http.a.rps': 'regressed', 'sizes.island.gzip': 'regressed' })
  })

  it('shows an ungated metric past its tolerance as slower, without failing', () => {
    const base = file({ 'http.a.p99': metric(10, { gate: false }) })
    const current = file({ 'http.a.p99': metric(20, { gate: false }) })
    expect(statusOf(base, current)).toEqual({ 'http.a.p99': 'slower' })
    expect(compare(base, current).regressions).toEqual([])
  })

  it('uses each kind’s tolerance', () => {
    const base = file({
      'dev.a.p50': metric(10, { kind: 'dev' }),
      'in-process.a.p50': metric(10, { kind: 'in-process' }),
    })
    const current = file({
      'dev.a.p50': metric(14, { kind: 'dev' }),
      'in-process.a.p50': metric(14, { kind: 'in-process' }),
    })
    expect(statusOf(base, current)).toEqual({ 'dev.a.p50': 'ok', 'in-process.a.p50': 'regressed' })
  })

  it('leaves a change under the unit’s floor alone, whatever its share', () => {
    const cpu = (value: number) => metric(value, { kind: 'cpu' })
    const base = file({ 'mariner.render.light.w1.cpu.mariner': cpu(0.08) })
    const current = file({ 'mariner.render.light.w1.cpu.mariner': cpu(0.12) })
    expect(statusOf(base, current)).toEqual({ 'mariner.render.light.w1.cpu.mariner': 'ok' })
    expect(statusOf(base, file({ 'mariner.render.light.w1.cpu.mariner': cpu(0.2) }))).toEqual({
      'mariner.render.light.w1.cpu.mariner': 'regressed',
    })
  })

  it('holds a fixed rate’s latency to a quarter of a millisecond: k6’s and the loopback’s jitter', () => {
    const base = file({ 'mariner.render.light.w1.fixed.p50': metric(0.5) })
    expect(statusOf(base, file({ 'mariner.render.light.w1.fixed.p50': metric(0.7) }))).toEqual({
      'mariner.render.light.w1.fixed.p50': 'ok',
    })
    expect(statusOf(base, file({ 'mariner.render.light.w1.fixed.p50': metric(0.8) }))).toEqual({
      'mariner.render.light.w1.fixed.p50': 'regressed',
    })
  })

  it('gives a start its own tolerance and floor', () => {
    const startup = (value: number) => metric(value, { kind: 'startup' })
    const base = file({ 'startup.w1.listen': startup(40), 'startup.w4.listen': startup(400) })
    const current = file({ 'startup.w1.listen': startup(64), 'startup.w4.listen': startup(640) })
    // +60% both: under the 25 ms floor for one, a regression for the other
    expect(statusOf(base, current)).toEqual({ 'startup.w1.listen': 'ok', 'startup.w4.listen': 'regressed' })
  })

  it('takes a kind’s own floor first: a paint a frame later is no regression', () => {
    const base = file({ 'browser.a.fcp': metric(12, { kind: 'browser' }) })
    expect(statusOf(base, file({ 'browser.a.fcp': metric(20, { kind: 'browser' }) }))).toEqual({
      'browser.a.fcp': 'ok',
    })
    expect(statusOf(base, file({ 'browser.a.fcp': metric(24, { kind: 'browser' }) }))).toEqual({
      'browser.a.fcp': 'regressed',
    })
  })

  it('compares only sizes and ratios on another machine, and says what differs', () => {
    const base = file({
      'http.a.p50': metric(10),
      'sizes.x.gzip': metric(100, { unit: 'B', kind: 'size' }),
      'ratios.proxy': metric(2, { unit: '×', kind: 'ratio' }),
    })
    const other = { ...machine, cpu: 'Intel Xeon', node: 'v24.16.0' }
    const current = file(
      {
        'http.a.p50': metric(30),
        'sizes.x.gzip': metric(100, { unit: 'B', kind: 'size' }),
        'ratios.proxy': metric(3, { unit: '×', kind: 'ratio' }),
      },
      { machine: other },
    )
    const comparison = compare(base, current)
    expect(comparison.sameMachine).toBe(false)
    expect(comparison.machineDiff).toEqual(['CPU Apple M5 → Intel Xeon', 'Node v26.14.0 → v24.16.0'])
    expect(statusOf(base, current)).toEqual({
      'http.a.p50': 'not compared',
      'sizes.x.gzip': 'ok',
      'ratios.proxy': 'regressed',
    })
  })

  it('leaves Laravel’s scenarios out when PHP changed (their knees too), and ignores the OS release', () => {
    const knee = (value: number) => metric(value, { unit: 'views/s', better: 'higher', kind: 'capacity' })
    const base = file({
      'laravel.front-buffered.light.w1.fixed.p50': metric(10, { kind: 'laravel' }),
      'laravel.front-buffered.light.w1.knee': knee(1000),
      'http.a.p50': metric(10),
    })
    const current = file(
      {
        'laravel.front-buffered.light.w1.fixed.p50': metric(20, { kind: 'laravel' }),
        'laravel.front-buffered.light.w1.knee': knee(500),
        'http.a.p50': metric(10),
      },
      { machine: { ...machine, php: '8.7.0', os: 'darwin 28.0.0' } },
    )
    expect(compare(base, current).sameMachine).toBe(true)
    expect(statusOf(base, current)).toEqual({
      'laravel.front-buffered.light.w1.fixed.p50': 'not compared',
      'laravel.front-buffered.light.w1.knee': 'not compared',
      'http.a.p50': 'ok',
    })
  })

  it('reads a capacity as higher-is-better, with its own floor, and compares it on the same machine only', () => {
    const capacity = (value: number, overrides: Partial<Metric> = {}) =>
      metric(value, { unit: 'req/s', better: 'higher', kind: 'capacity', ...overrides })
    const base = file({
      'capacity.render.light.w1': capacity(2000),
      'capacity.render.heavy.w1': capacity(12),
      'ratios.capacity.render.heavy.w4-vs-w1': capacity(3.6, { unit: '×' }),
    })
    const current = file({
      'capacity.render.light.w1': capacity(1100),
      // 33% less, but under the 5 req/s floor
      'capacity.render.heavy.w1': capacity(8),
      'ratios.capacity.render.heavy.w4-vs-w1': capacity(2, { unit: '×' }),
    })
    expect(statusOf(base, current)).toEqual({
      'capacity.render.light.w1': 'regressed',
      'capacity.render.heavy.w1': 'ok',
      'ratios.capacity.render.heavy.w4-vs-w1': 'regressed',
    })
    const elsewhere = { ...current, machine: { ...machine, cores: 4 } }
    expect(new Set(Object.values(statusOf(base, elsewhere)))).toEqual(new Set(['not compared']))
  })

  it('leaves capacities out under other TCP limits, and still compares the CPU per view', () => {
    const network = { somaxconn: 128, timeWait: 30, ports: 16384 }
    const capacity = (value: number) => metric(value, { unit: 'views/s', better: 'higher', kind: 'capacity' })
    const cpu = (value: number) => metric(value, { kind: 'cpu' })
    const base = file(
      { 'capacity.render.light.w1': capacity(4000), 'capacity.cpu.render.light.w1.mariner': cpu(1) },
      { machine: { ...machine, network } },
    )
    const raised = file(
      { 'capacity.render.light.w1': capacity(2000), 'capacity.cpu.render.light.w1.mariner': cpu(1.5) },
      { machine: { ...machine, network: { ...network, somaxconn: 4096, timeWait: 2 } } },
    )
    const comparison = compare(base, raised)
    expect(comparison.sameMachine).toBe(true)
    expect(comparison.networkDiff).toEqual(['somaxconn 128 → 4096', 'TIME_WAIT 30 s → 2 s'])
    expect(statusOf(base, raised)).toEqual({
      'capacity.render.light.w1': 'not compared',
      'capacity.cpu.render.light.w1.mariner': 'regressed',
    })
    // The same limits: compared
    const same = file(raised.metrics, { machine: { ...machine, network } })
    expect(compare(base, same).networkDiff).toEqual([])
    expect(statusOf(base, same)['capacity.render.light.w1']).toBe('regressed')
  })

  it('reports a contaminated cell’s metrics as such, never as regressions', () => {
    const capacity = (value: number) => metric(value, { unit: 'views/s', better: 'higher', kind: 'capacity' })
    const base = file({
      'capacity.render.light.w1': capacity(4000),
      'capacity.render.light.w1.p99': metric(10, { kind: 'capacity', gate: false }),
      'capacity.render.light.w10': capacity(4000),
    })
    const current = file(
      {
        'capacity.render.light.w1': capacity(1000),
        'capacity.render.light.w1.p99': metric(90, { kind: 'capacity', gate: false }),
        'capacity.render.light.w10': capacity(1000),
      },
      { contaminated: { 'capacity.render.light.w1': '450% (dotnet 450%)' } },
    )
    const comparison = compare(base, current)
    expect(statusOf(base, current)).toEqual({
      'capacity.render.light.w1': 'contaminated',
      'capacity.render.light.w1.p99': 'contaminated',
      // another cell, whose id only starts the same
      'capacity.render.light.w10': 'regressed',
    })
    expect(comparison.regressions.map((row) => row.id)).toEqual(['capacity.render.light.w10'])
    expect(contaminatedCell(current.contaminated, 'capacity.render.light.w1')).toBe(true)
    expect(contaminatedCell(undefined, 'capacity.render.light.w1')).toBe(false)
  })

  it('compares a fixed rate’s readings only with readings at that rate (one without a rate with any)', () => {
    const cpu = (value: number, rate?: number) => metric(value, { kind: 'cpu', ...(rate !== undefined && { rate }) })
    const base = file({ 'laravel.a.cpu.php': cpu(2, 50), 'laravel.b.cpu.php': cpu(2, 50), 'mariner.c.cpu': cpu(1) })
    const current = file({
      'laravel.a.cpu.php': cpu(4, 200),
      'laravel.b.cpu.php': cpu(4, 50),
      'mariner.c.cpu': cpu(2, 400),
    })
    expect(statusOf(base, current)).toEqual({
      'laravel.a.cpu.php': 'not compared',
      'laravel.b.cpu.php': 'regressed',
      'mariner.c.cpu': 'regressed',
    })
  })

  it('holds instructions per view to 15%, above a floor of 50,000', () => {
    const instructions = (value: number) => metric(value, { kind: 'instructions', unit: 'M' })
    const base = file({ 'a.instructions': instructions(5), 'b.instructions': instructions(5), c: instructions(0.2) })
    const current = file({
      'a.instructions': instructions(5.7),
      'b.instructions': instructions(5.8),
      c: instructions(0.24),
    })
    expect(statusOf(base, current)).toEqual({ 'a.instructions': 'ok', 'b.instructions': 'regressed', c: 'ok' })
  })

  it('marks metrics the baseline lacks as new and lists those the run did not measure', () => {
    const base = file({ 'http.a.p50': metric(10), 'nitro.b.p50': metric(5) })
    const current = file({ 'http.a.p50': metric(10), 'http.c.p50': metric(1) })
    const comparison = compare(base, current)
    expect(statusOf(base, current)).toEqual({ 'http.a.p50': 'ok', 'http.c.p50': 'new' })
    expect(comparison.missing).toEqual(['nitro.b.p50'])
    expect(statusOf(undefined, current)).toEqual({ 'http.a.p50': 'new', 'http.c.p50': 'new' })
  })

  it('handles a zero baseline', () => {
    const base = file({ 'proxy.errors': metric(0, { unit: 'B', kind: 'size' }) })
    expect(statusOf(base, file({ 'proxy.errors': metric(0, { unit: 'B', kind: 'size' }) }))).toEqual({
      'proxy.errors': 'ok',
    })
    expect(statusOf(base, file({ 'proxy.errors': metric(100, { unit: 'B', kind: 'size' }) }))).toEqual({
      'proxy.errors': 'regressed',
    })
  })
})

describe('mergeBaseline', () => {
  const known = (id: string) => /^(mariner|sizes)\./.test(id)
  const ratios = (metrics: Record<string, Metric>): Record<string, Metric> =>
    metrics['mariner.a.w1.knee'] && metrics['mariner.a.w4.knee']
      ? {
          'ratios.mariner.a.w4-vs-w1': metric(metrics['mariner.a.w4.knee'].value / metrics['mariner.a.w1.knee'].value, {
            unit: '×',
            kind: 'ratio',
          }),
        }
      : {}

  it('replaces the scenarios that ran, keeps the others, drops retired metrics and computes the ratios again', () => {
    const base = file({
      'mariner.a.w1.knee': metric(1000),
      'mariner.a.w1.cpu.mariner': metric(1),
      // the scenario no longer records it: gone with it
      'mariner.a.w1.gone': metric(1),
      'mariner.a.w4.knee': metric(2000),
      // another scenario whose id only starts the same
      'mariner.a.w10.knee': metric(5000),
      'sizes.island.gzip': metric(4000, { unit: 'B', kind: 'size' }),
      // an old suite's
      'capacity.render.light.w1': metric(3000),
      'ratios.mariner.a.w4-vs-w1': metric(2, { unit: '×', kind: 'ratio' }),
    })
    const current = file(
      { 'mariner.a.w1.knee': metric(1250), 'mariner.a.w1.cpu.mariner': metric(0.9) },
      { commit: 'def5678', scenarios: { 'mariner.a.w1': { status: 'ok', s: 60 } } },
    )
    const merged = mergeBaseline(base, current, { ran: ['mariner.a.w1'], known, ratios })
    expect(merged.commit).toBe('def5678')
    expect(Object.keys(merged.metrics)).toEqual([
      'mariner.a.w1.cpu.mariner',
      'mariner.a.w1.knee',
      'mariner.a.w10.knee',
      'mariner.a.w4.knee',
      'ratios.mariner.a.w4-vs-w1',
      'sizes.island.gzip',
    ])
    expect(merged.metrics['mariner.a.w1.knee'].value).toBe(1250)
    expect(merged.metrics['ratios.mariner.a.w4-vs-w1'].value).toBe(1.6)
    expect(merged.scenarios).toEqual({ 'mariner.a.w1': { status: 'ok', s: 60 } })
  })
})
