import type { PairResult } from './pairs'
import type { ProfileDiff } from './profile'

// `bench:ab`'s arithmetic (bench/ab.ts runs it): the order of its windows, what the pairs say, and its history's lines.
// One scenario's A/B is pairs of CPU windows at one rate, one window of each build per pair, each on a server started
// fresh: a pair's change is `after / before − 1`, and the pairs' mean with Student's t over them says whether the
// change is more than the machine's noise. The measure is Mariner's instructions per view where macOS counts them (the
// same work reads the same on a performance or an efficiency core, at any clock), else its CPU time per view.

export type VariantName = 'before' | 'after'

/** The windows' order for `pairs` pairs: before, after, then after, before, … (a drift over the run cancels out) */
export const abOrder = (pairs: number): Array<{ pair: number; variant: VariantName }> =>
  Array.from({ length: pairs }, (_, pair) =>
    (pair % 2 === 0 ? (['before', 'after'] as const) : (['after', 'before'] as const)).map((variant) => ({
      pair,
      variant,
    })),
  ).flat()

/** Student's t for a two-sided 95% interval, by degrees of freedom (past the table: the normal's 1.96) */
const T95 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131]
export const t95 = (df: number) => T95[df - 1] ?? 1.96

/** One pair's value per view of the scenario's main party (Mariner's): CPU ms, or millions of instructions */
export type Pair = { before: number; after: number }
export type Verdict = 'faster' | 'slower' | 'no clear change' | 'too few pairs'

export type AbStats = {
  pairs: number
  /** The medians of each build's windows, per view */
  before: number
  after: number
  /** The mean of the pairs' changes (`after / before − 1`): −0.05 is 5% less CPU per view */
  change: number
  /** Its 95% interval (Student's t over the pairs), from two pairs on */
  low?: number
  high?: number
  /** `faster`/`slower`: the whole interval on one side of 0 */
  verdict: Verdict
}

export const median = (values: number[]) => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

/** What the pairs say about a cost per view (lower is better) */
export const abStats = (pairs: Pair[]): AbStats => {
  const changes = pairs.map((pair) => pair.after / pair.before - 1)
  const n = changes.length
  const mean = n ? changes.reduce((sum, change) => sum + change, 0) / n : 0
  const base = {
    pairs: n,
    before: median(pairs.map((pair) => pair.before)),
    after: median(pairs.map((pair) => pair.after)),
    change: mean,
  }
  if (n < 2) return { ...base, verdict: 'too few pairs' }
  const sd = Math.sqrt(changes.reduce((sum, change) => sum + (change - mean) ** 2, 0) / (n - 1))
  const half = (t95(n - 1) * sd) / Math.sqrt(n)
  const low = mean - half
  const high = mean + half
  return { ...base, low, high, verdict: high < 0 ? 'faster' : low > 0 ? 'slower' : 'no clear change' }
}

/** A change as a signed percentage (`−4.5%`) */
export const percent = (change: number, digits = 1) =>
  `${change > 0 ? '+' : change < 0 ? '−' : '±'}${Math.abs(change * 100).toFixed(digits)}%`

/** The stats in one line: `1.031 → 0.985 ms/view  −4.5% (95%: −6.1% … −2.9%)  faster` */
export const statsLine = (stats: AbStats, unit = 'ms/view', digits = 3) =>
  `${stats.before.toFixed(digits)} → ${stats.after.toFixed(digits)} ${unit}  ${percent(stats.change).padStart(7)}` +
  (stats.low !== undefined && stats.high !== undefined
    ? ` (95%: ${percent(stats.low)} … ${percent(stats.high)})`
    : '') +
  `  ${stats.verdict}`

/** `bench:ab save`'s record of what it saved */
export type Saved = {
  /** The commit the package was built from (`+dirty`: with changes not committed) */
  commit: string
  date: string
  /** A hash of the saved `dist/`'s files: the same as the package's means an A/A run */
  hash: string
}

/** One measure's pairs and what they say */
export type Measure = { pairs: Pair[]; stats: AbStats }

export type AbScenario = {
  /** The CPU window's rate, views/s */
  rate: number
  /** Mariner's CPU per view, ms (macOS's counters, else `ps`) */
  cpu: Measure
  /** Mariner's instructions per view, millions (macOS): the measure, when there */
  instructions?: Measure
  /** The share of Mariner's CPU time on the performance cores, the windows' medians (macOS) */
  pShare?: { before: number; after: number }
  /** The medians of the windows' p50, ms */
  p50: { before: number; after: number }
  /** Windows left out: their views broke the SLO at this rate (an overload measures no CPU per view) */
  notKept?: number
  /** Other processes used more than the background allows while it ran */
  contaminated?: string
  failed?: string
  /** The profiles' comparison (`--profile`), cut */
  profile?: ProfileDiff
  /** Every measure of the windows (lib/pairs.ts): each party's CPU and instructions, the first byte, the view */
  measures?: PairResult[]
}

/** One A/B run: `results/ab/latest.json`, and with `--label` `bench/history/{date}-{label}.json` */
export type AbResult = {
  version: 1
  label?: string
  date: string
  machine: { cpu: string; cores: number; node: string }
  before: Saved
  after: { commit: string; hash: string }
  /** Both builds are the same files: the run measured the noise */
  sameBuild: boolean
  durations: { warmup: number; window: number }
  scenarios: Record<string, AbScenario>
}

/** A scenario's result in one line: its measure (instructions, else CPU) */
export const measureLine = (scenario: AbScenario) =>
  scenario.instructions
    ? statsLine(scenario.instructions.stats, 'M instructions/view', 2)
    : statsLine(scenario.cpu.stats)

/** A label as a file name's part */
export const slugOf = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'ab'

/** The history (labeled runs, oldest first) as lines: one per run, one per scenario */
export const historyLines = (results: AbResult[]) => {
  const lines: string[] = []
  for (const result of [...results].sort((a, b) => a.date.localeCompare(b.date))) {
    lines.push(
      `${result.date.slice(0, 10)}  ${result.label ?? '(no label)'}  · ${result.before.commit} → ${result.after.commit}` +
        `${result.sameBuild ? ' (the same build: noise)' : ''} · Node ${result.machine.node}`,
    )
    const width = Math.max(...Object.keys(result.scenarios).map((id) => id.length))
    for (const [id, scenario] of Object.entries(result.scenarios))
      lines.push(
        `  ${id.padEnd(width)}  ${scenario.failed ? `failed: ${scenario.failed}` : measureLine(scenario)}` +
          `${scenario.contaminated ? '  (contaminated)' : ''}`,
      )
  }
  return lines
}
