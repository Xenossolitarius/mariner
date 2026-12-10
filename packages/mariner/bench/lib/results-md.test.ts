import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SCENARIOS } from '../scenarios'
import type { BenchFile, Metric } from './compare'
import { BASELINE_FILE, README_FILE, RESULTS_MARKDOWN } from './config'
import { markdownTable, resultsMarkdown } from './results-md'

const scenarios = SCENARIOS.map((scenario) => scenario.id)

const metric = (value: number, unit: string, extra: Partial<Metric> = {}): Metric => ({
  value,
  unit,
  better: 'lower',
  kind: 'cpu',
  gate: false,
  ...extra,
})

/** One run's file: two modes of the light page (one ramp a lower bound), Laravel, sizes, an old suite's metric */
const file: BenchFile = {
  version: 1,
  machine: {
    cpu: 'Apple M5',
    cores: 10,
    platform: 'darwin',
    os: 'darwin 27.2.0',
    arch: 'arm64',
    node: 'v26.14.0',
    php: '8.6.0',
    network: { somaxconn: 128, timeWait: 30, ports: 16_384 },
  },
  date: '2026-12-10T08:00:00.000Z',
  commit: 'abc1234',
  metrics: {
    'mariner.render.light.w1.cpu.mariner': metric(0.512, 'ms', { gate: true, rate: 400 }),
    'mariner.render.light.w1.cpu.total': metric(0.512, 'ms', { rate: 400 }),
    'mariner.render.light.w1.instructions.mariner': metric(5.123, 'M', { kind: 'instructions', rate: 400 }),
    'mariner.render.light.w1.fixed.p50': metric(0.41, 'ms', { kind: 'http', rate: 400 }),
    'mariner.render.light.w1.knee': metric(3101.4, 'views/s', { kind: 'capacity', better: 'higher' }),
    'mariner.render.light.w1.knee.p99': metric(48.2, 'ms', { kind: 'capacity' }),
    'mariner.render.light.w4.knee': metric(9000, 'views/s', { kind: 'capacity', better: 'higher' }),
    'mariner.proxy-in-order.light.w1.cpu.mariner': metric(0.9, 'ms', { rate: 400 }),
    'mariner.proxy-in-order.light.w1.cpu.site': metric(0.2, 'ms', { rate: 400 }),
    'mariner.proxy-in-order.light.w1.cpu.total': metric(1.1, 'ms', { rate: 400 }),
    'mariner.proxy-in-order.light.w1.fixed.ttfb.p50': metric(0.17, 'ms', { kind: 'http', rate: 400 }),
    'laravel.front-buffered.light.w1.cpu.php': metric(1.5, 'ms', { rate: 200 }),
    'laravel.front-buffered.light.w1.cpu.nginx': metric(0.1, 'ms', { rate: 200 }),
    'laravel.front-buffered.light.w1.cpu.mariner': metric(0.6, 'ms', { rate: 200 }),
    'laravel.front-buffered.light.w1.cpu.total': metric(2.2, 'ms', { rate: 200 }),
    'laravel.front-buffered.light.w1.connections': metric(0, 'conn/view', { rate: 200 }),
    'sizes.island.gzip': metric(4075, 'B', { kind: 'size', gate: true }),
    'capacity.render.light.w1': metric(4000, 'req/s', { kind: 'capacity', better: 'higher' }),
  },
  knees: { 'mariner.render.light.w4': { rate: 9000, bound: true } },
  scenarios: {
    'mariner.render.light.w1': { status: 'ok', s: 80 },
    'browser.light': { status: 'failed', s: 3, why: 'no Chromium' },
  },
  skipped: { 'laravel.alone.light': 'no PHP-FPM' },
  contaminated: { 'mariner.proxy-in-order.light.w1': '2 cores of other work' },
  checks: [{ id: 'mariner.render.light.w1', pass: true, rate: 2170, baseline: 3100, p50: 0.5, p99: 3.2 }],
}

const page = resultsMarkdown(file, { scenarios, source: 'latest.json', baseline: false, readme: '../README.md' })

describe('markdownTable', () => {
  it('pads every cell to its column, numbers to the right, as oxfmt writes it', () => {
    expect(
      markdownTable(
        [{ name: 'mode' }, { name: 'ms', right: true }],
        [
          ['render', '0.5'],
          ['a|b', '12.25'],
        ],
      ),
    ).toBe(['| mode   |    ms |', '| ------ | ----: |', '| render |   0.5 |', '| a\\|b   | 12.25 |'].join('\n'))
  })

  it('makes a column at least three wide', () => {
    expect(markdownTable([{ name: 'a' }], [['b']])).toBe('| a   |\n| --- |\n| b   |')
  })
})

describe('resultsMarkdown', () => {
  it('starts with the machine and the run, links relative to the page', () => {
    expect(page).toContain('[`latest.json`](latest.json)')
    expect(page).toContain("[the bench's README](../README.md)")
    expect(page).toContain('Apple M5, 10 cores · darwin 27.2.0, arm64 · Node v26.14.0 · PHP 8.6.0')
    expect(page).toContain('a listen queue of 128 · TIME_WAIT 30 s · 16,384 ephemeral ports')
    expect(page).toContain('- **Run**: 2026-12-10 at `abc1234`')
  })

  it("writes the lead tables a run prints, at the readings' rate, with their marks explained", () => {
    expect(page).toContain('## The light page, Mariner alone')
    expect(page).toContain('CPU ms per view at 400 views/s')
    expect(page).toMatch(/\| render +\| +0\.512 \| +5\.12 \| +· \| +0\.512 \| +0\.410 \| +3101 \| +≥9000 \|/)
    // A streamed page's p50 is its first byte; a contaminated scenario is marked
    expect(page).toMatch(/\| proxy-in-order +\| +0\.900! \| +· \| +0\.200 \| +1\.100 \| +0\.170† \|/)
    expect(page).toContain('† a streamed page: its first byte\\\n≥ a lower bound')
    expect(page).toContain('! ran beside other work (contaminated): not compared')
    expect(page).toContain('## The light page on Laravel')
    expect(page).toContain('CPU ms per view at 200 views/s')
    expect(page).toMatch(/\| Laravel in front, buffered +\| +1\.500 \| +0\.100 \| +0\.600 \| +2\.200 \|/)
    expect(page).not.toContain('The heavy page')
  })

  it('gives each load scenario a row, by family, its columns only those with a value', () => {
    const mariner = page.slice(page.indexOf("### Mariner's server"), page.indexOf('### Laravel'))
    expect(mariner).toMatch(
      /^\| scenario +\| rate \| CPU mariner \| CPU site \| CPU total \| M instr mariner \| p50 ms \| first byte p50 \| +knee \| knee p99 ms \|$/m,
    )
    expect(mariner).toMatch(
      /^\| render\.light\.w1 +\| +400 \| +0\.512 \| +· \| +0\.512 \| +5\.12 \| +0\.410 \| +· \| +3101 \| +48\.200 \|$/m,
    )
    expect(mariner).toMatch(/^\| render\.light\.w4 +\| +· \| .* \| +≥9000 \| +· \|$/m)
    expect(mariner).toMatch(/^\| proxy-in-order\.light\.w1 ! \| +400 \| +0\.900 \| +0\.200 \|/m)
    expect(mariner).toContain('! ran beside other work (contaminated): not compared')
    expect(page.slice(page.indexOf('### Laravel'))).toMatch(/\| conn\/view \|/)
  })

  it('lists every other metric by family, and the old suites apart', () => {
    expect(page).toContain('## Every other metric')
    expect(page).toMatch(
      /### Sizes\n\n\| metric +\| +value \| gated \|\n\| -+ \| -+: \| -+ \|\n\| island\.gzip \| 4,075 B \| yes +\|/,
    )
    expect(page).toContain('## Before the scenarios')
    expect(page).toMatch(/### `capacity`\n\n[^#]*\| render\.light\.w1 \| 4,000 req\/s \|/)
    // The load scenarios' metrics are in their rows, not again in the lists
    expect(page).not.toMatch(/\| render\.light\.w1\.cpu\.mariner/)
  })

  it("ends with the run's notes: failed, skipped and contaminated scenarios, the verify", () => {
    const notes = page.slice(page.indexOf("## The run's notes"))
    expect(notes).toContain('- `browser.light`: failed (no Chromium)')
    expect(notes).toContain('- `laravel.alone.light`: skipped (no PHP-FPM)')
    expect(notes).toContain('- `mariner.proxy-in-order.light.w1`: ran beside other work (2 cores of other work)')
    expect(notes).toMatch(/\| mariner\.render\.light\.w1 \| +2170 \| +3100 \| +0\.500 \| +3\.200 \| yes +\|/)
  })

  it('says when a baseline is from before the scenarios', () => {
    const old = resultsMarkdown(
      { ...file, metrics: { 'capacity.render.light.w1': file.metrics['capacity.render.light.w1']! } },
      { scenarios, source: 'baseline.json', baseline: true, readme: 'README.md' },
    )
    expect(old).toContain('from before the bench had scenarios')
    expect(old).toContain('- **Last updated**: 2026-12-10')
    expect(old).toContain("## The last update's notes")
  })
})

describe('RESULTS.md', () => {
  it('is baseline.json as `pnpm bench:results` writes it (run it after changing either)', () => {
    const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')) as BenchFile
    const expected = resultsMarkdown(baseline, {
      scenarios,
      source: 'baseline.json',
      baseline: true,
      readme: README_FILE.slice(README_FILE.lastIndexOf('/') + 1),
    })
    expect(fs.readFileSync(RESULTS_MARKDOWN, 'utf8'), 'pnpm bench:results writes it again').toBe(expected)
  })
})
