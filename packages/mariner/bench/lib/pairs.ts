import { abStats, percent, type AbStats, type Pair } from './ab'
import type { WindowMeasure } from './scenario'

// `bench:pairs`' arithmetic (bench/pairs.ts runs it): two scenarios of one setup that differ in one parameter (a
// backend's client: `backend.go.json.light` against `backend.go.buffered.light`) compared in alternating CPU windows at
// one rate, as `bench:ab` compares two builds of Mariner (lib/ab.ts: the order, Student's t over the pairs). Each window
// gives every measure below; a pair's change is `after / before − 1` per measure, and each measure's mean change gets
// its 95% interval. Every measure is a cost (lower is better): the CPU and instructions per view of each party, the
// stack's CPU per view, the first byte's and the whole view's p50 and p95, the main party's peak memory.

export type PairMeasure = {
  key: string
  label: string
  unit: string
  digits: number
  /** The window's value, or nothing (not counted on this machine) */
  of: (window: WindowMeasure) => number | undefined
}

const perView = (window: WindowMeasure, value: number | undefined) =>
  value === undefined ? undefined : value / Math.max(1, window.views)

/** A party's CPU per view, ms: macOS's counters (ns), else `ps`'s (10 ms steps) */
const cpuOf = (window: WindowMeasure, party: string) =>
  perView(window, window.usage?.[party]?.cpuMs ?? window.cpu[party])

/**
 * The measures of a window whose parties are `main` (the backend) and `others` (Mariner); the peak memory is
 * `memory`'s (default `main`: the party started fresh for each window)
 */
export const pairMeasures = (main: string, others: readonly string[], memory = main): PairMeasure[] => [
  ...[main, ...others].flatMap((party): PairMeasure[] => [
    { key: `${party}.cpu`, label: `${party} CPU`, unit: 'ms/view', digits: 3, of: (window) => cpuOf(window, party) },
    {
      key: `${party}.instructions`,
      label: `${party} instructions`,
      unit: 'M/view',
      digits: 2,
      of: (window) => {
        const instructions = window.usage?.[party]?.instructions
        return instructions ? perView(window, instructions / 1e6) : undefined
      },
    },
  ]),
  {
    key: 'cpu.total',
    label: 'stack CPU',
    unit: 'ms/view',
    digits: 3,
    of: (window) => {
      const parties = [main, ...others].map((party) => cpuOf(window, party))
      return parties.every((value) => value !== undefined)
        ? parties.reduce((sum, value) => sum! + value!, 0)
        : undefined
    },
  },
  { key: 'ttfb.p50', label: 'first byte p50', unit: 'ms', digits: 2, of: (window) => window.ttfb?.p50 },
  { key: 'ttfb.p95', label: 'first byte p95', unit: 'ms', digits: 2, of: (window) => window.ttfb?.p95 },
  { key: 'p50', label: 'view p50', unit: 'ms', digits: 2, of: (window) => window.p50 },
  { key: 'p95', label: 'view p95', unit: 'ms', digits: 2, of: (window) => window.p95 },
  {
    key: `${memory}.peak`,
    label: `${memory} peak memory`,
    unit: 'MB',
    digits: 1,
    of: (window) => {
      const peak = window.usage?.[memory]?.peakBytes
      return peak ? peak / 1024 / 1024 : undefined
    },
  },
]

/** One measure's pairs and what they say */
export type PairResult = { key: string; label: string; unit: string; pairs: Pair[]; stats: AbStats }

/** Each measure over the pairs of windows that both kept the SLO (a measure a window lacks is left out) */
export const pairResults = (
  measures: readonly PairMeasure[],
  windows: ReadonlyArray<readonly [WindowMeasure | undefined, WindowMeasure | undefined]>,
): PairResult[] => {
  const kept = windows.filter(
    (pair): pair is readonly [WindowMeasure, WindowMeasure] => !!pair[0]?.kept && !!pair[1]?.kept,
  )
  return measures.flatMap((measure) => {
    const pairs = kept.map(([before, after]) => ({ before: measure.of(before), after: measure.of(after) }))
    if (!pairs.length || pairs.some((pair) => pair.before === undefined || pair.after === undefined)) return []
    const complete = pairs as Pair[]
    return [{ key: measure.key, label: measure.label, unit: measure.unit, pairs: complete, stats: abStats(complete) }]
  })
}

/** What a measure's interval says: `lower`/`higher` when it is all on one side of 0 */
export const pairVerdict = (stats: AbStats) =>
  stats.verdict === 'faster' ? 'lower' : stats.verdict === 'slower' ? 'higher' : stats.verdict

/** One measure in one line: `go CPU  0.628 → 0.512 ms/view  −18.5% (95%: −21.0% … −16.0%)  lower` */
export const pairLine = (result: PairResult, digits: number, width = 0) => {
  const { stats } = result
  return (
    `${result.label.padEnd(width)}  ${stats.before.toFixed(digits)} → ${stats.after.toFixed(digits)} ${result.unit}  ` +
    `${percent(stats.change).padStart(7)}` +
    (stats.low !== undefined && stats.high !== undefined
      ? ` (95%: ${percent(stats.low)} … ${percent(stats.high)})`
      : '') +
    `  ${pairVerdict(stats)}`
  )
}
