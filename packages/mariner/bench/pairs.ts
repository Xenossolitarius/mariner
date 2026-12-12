// `pnpm bench:pairs <before> <after>`: two scenarios of one setup that differ in one parameter, compared in
// alternating CPU windows at one rate (bench/README.md, "Pairs: comparing two scenarios"). The backends' scenarios take
// the package's client as theirs: `backend.go.json.light` (the page endpoint's JSON form) against
// `backend.go.buffered.light` (its pipe). Where `bench:ab` compares two builds of Mariner on one scenario, this compares
// two scenarios on one build.
//
//   pnpm bench:pairs <before-id> <after-id>
//     --pairs <n>               pairs of windows (default 5)
//     --warmup <s>              each window's warm-up (default 4)
//     --window <s>              each window (default: 1,000 views at the rate, 6 to 15 s)
//     --rate <views/s>          the rate (default the scenario's, else the page's: light 400, heavy 15)
//     --label <name>            also keep the result as results/pairs/{date}-{name}.json
//     --foreign-margin <cores>  as `pnpm bench`'s
//
// The windows go before, after, after, before, … (lib/ab.ts `abOrder`). The servers both scenarios use stay up for the
// whole run (Mariner, warm, as a deployment's); the others start fresh for each window (the backend: its peak memory is
// that window's). Each window measures every party's CPU and instructions per view, the stack's CPU, the first byte's
// (of every view: `firstByte`) and the whole view's p50 and p95, and the backend's peak memory (Laravel's scenarios:
// PHP's, `memory`); each measure's change is the mean of the pairs' `after / before − 1` with a 95% interval (Student's
// t), `lower`/`higher` when the whole interval is on one side of 0. A party only one scenario has (the cached
// scenarios' Redis) is in that one's stack CPU and shown apart with its own costs; the island renders a view where the
// scenario counts them (`renders`).
process.env.NODE_ENV ??= 'production'

import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { abOrder, type VariantName } from './lib/ab'
import { BENCH_DIR, FULL, PORTS, WORKSPACE, type Durations } from './lib/config'
import { foreignLine } from './lib/cpu'
import { BACKGROUND_SAMPLE, createForeignGuard, FOREIGN_MARGIN, sampleForeign } from './lib/foreign'
import { k6Missing, k6Version } from './lib/k6'
import { acquireBenchLock } from './lib/lock'
import { commit, machine } from './lib/machine'
import {
  commonParties,
  onlyParties,
  pairLine,
  pairMeasures,
  pairResults,
  type OnlyParty,
  type PairResult,
} from './lib/pairs'
import { PHP_PORTS } from './lib/php-stack'
import { ensureFree, stopAll } from './lib/processes'
import { createServerPool, duration, type Scenario, type WindowMeasure } from './lib/scenario'
import { prepareWorkspace } from './lib/workspace'
import { byPatterns } from './scenarios'
import { FIXED_RATE } from './scenarios/mariner'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    pairs: { type: 'string' },
    warmup: { type: 'string' },
    window: { type: 'string' },
    rate: { type: 'string' },
    label: { type: 'string' },
    'foreign-margin': { type: 'string' },
  },
})

const log = (line: string) => console.log(line)

const PAIRS_DIR = path.join(BENCH_DIR, 'results/pairs')
/** One window's run at most (its fresh servers' start, the warm-up, the window), ms */
const RUN_TIMEOUT = 90_000
/** The views a window holds by default (instructions per view are gated from 1,000 views on: lib/load-scenario.ts) */
const WINDOW_VIEWS = 1000

type PairsResult = {
  version: 1
  label?: string
  date: string
  commit: string
  machine: { cpu: string; cores: number; node: string }
  before: string
  after: string
  rate: number
  durations: { warmup: number; window: number }
  windows: Record<VariantName, Array<WindowMeasure | undefined>>
  measures: PairResult[]
  /** The parties only one setup has (the cached scenarios' Redis): their costs a view, compared with nothing */
  only?: Array<OnlyParty & { in: VariantName[] }>
  notKept?: number
  contaminated?: string
}

/** A scenario by its exact id */
const scenarioOf = (id: string): Scenario => {
  const found = byPatterns([id], new Set(['cpu'])).find(({ scenario }) => scenario.id === id)
  if (!found) throw new Error(`no scenario ${id} (pnpm bench --list shows them all)`)
  if (!found.scenario.load) throw new Error(`${id} is not a load scenario: it has no CPU window`)
  return found.scenario
}

const main = async () => {
  if (positionals.length !== 2)
    throw new Error('pnpm bench:pairs <before-id> <after-id> (backend.go.json.light backend.go.buffered.light)')
  const [beforeId, afterId] = positionals as [string, string]
  const scenarios: Record<VariantName, Scenario> = { before: scenarioOf(beforeId), after: scenarioOf(afterId) }
  const page = (id: string) => (id.includes('.heavy') ? 'heavy' : 'light')
  if (page(beforeId) !== page(afterId)) throw new Error(`${beforeId} and ${afterId} render different pages`)
  const rate = values.rate
    ? Number(values.rate)
    : (scenarios.before.rate ?? scenarios.after.rate ?? FIXED_RATE[page(beforeId)])
  const pairs = Number(values.pairs ?? 5)
  if (!(pairs >= 2)) throw new Error(`--pairs ${values.pairs}: two pairs at least (an interval needs them)`)
  const windowMs = values.window
    ? Number(values.window) * 1000
    : Math.min(15_000, Math.max(6000, Math.ceil(WINDOW_VIEWS / rate) * 1000))
  const durations: Durations = {
    ...FULL,
    warmup: values.warmup ? Number(values.warmup) * 1000 : 4000,
    window: windowMs,
  }
  const k6 = k6Version()
  if (!k6) throw new Error(k6Missing())
  for (const scenario of Object.values(scenarios)) {
    const missing = scenario.missing?.()
    if (missing) throw new Error(`${scenario.id}: ${missing}`)
  }

  await acquireBenchLock(log)
  await ensureFree([...Object.values(PORTS), ...Object.values(PHP_PORTS)])
  const info = machine()
  const runS = 1.5 + (durations.warmup + durations.window) / 1000 + 2.5
  log(`Pairs · ${info.cpu}, ${info.cores} cores · Node ${info.node} · ${k6}`)
  log(`  before ${beforeId} · after ${afterId} · ${rate} views/s`)
  const margin = values['foreign-margin'] ? Number(values['foreign-margin']) * 100 : FOREIGN_MARGIN
  info.foreign = await sampleForeign(BACKGROUND_SAMPLE)
  const bound = info.foreign.cpu + margin
  log(
    `  background: other processes at ${Math.round(info.foreign.cpu)}% of a core (${foreignLine(info.foreign)}); ` +
      `waiting while they are over ${Math.round(bound)}%`,
  )
  log(
    `  ${pairs} pairs of ${durations.window / 1000} s windows (${durations.warmup / 1000} s warm-up) · about ` +
      `${duration(pairs * 2 * runS)} · workspace ${WORKSPACE}`,
  )
  if (prepareWorkspace({ log })) log('  (workspace built)')
  const prepared = new Set<Scenario['prepare']>()
  for (const scenario of Object.values(scenarios))
    if (scenario.prepare && !prepared.has(scenario.prepare)) {
      await scenario.prepare(log)
      prepared.add(scenario.prepare)
    }

  // What both use stays up; the rest of a scenario's starts fresh for each window
  const shared = scenarios.before.servers.filter((key) => scenarios.after.servers.includes(key))
  const pool = createServerPool()
  const guard = createForeignGuard(bound, log)
  // Each window's own measures for its line; the comparison's by the parties every window has (computed at the end)
  const measuresOf = (window: WindowMeasure) =>
    pairMeasures(
      window.main,
      Object.keys(window.cpu).filter((party) => party !== window.main),
      window.memory,
    )
  const windows: Record<VariantName, Array<WindowMeasure | undefined>> = { before: [], after: [] }

  const runOnce = async (variant: VariantName) => {
    const scenario = scenarios[variant]
    await pool.keep(shared)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error(`over ${RUN_TIMEOUT / 1000} s`)), RUN_TIMEOUT)
    const started = performance.now()
    let measured: WindowMeasure | undefined
    try {
      await scenario.run({
        durations,
        quick: false,
        rounds: 1,
        update: false,
        parts: new Set(['cpu']),
        known: {},
        rate,
        firstByte: true,
        signal: controller.signal,
        left: () => RUN_TIMEOUT - (performance.now() - started),
        servers: pool,
        // The windows' own lines are this runner's; the scenario's warnings and findings pass
        log: (line) => {
          if (!/^\s+(cpu|conns)\s/.test(line)) log(`  [${variant}]${line}`)
        },
        record: () => undefined,
        check: () => undefined,
        knee: () => undefined,
        onWindow: (window) => (measured = window),
      })
    } finally {
      clearTimeout(timer)
    }
    return measured
  }

  const span = await guard.before(`${beforeId} / ${afterId}`)
  for (const { pair, variant } of abOrder(pairs)) {
    const window = await runOnce(variant)
    if (!window) throw new Error(`no CPU window measured (${variant}, pair ${pair + 1})`)
    windows[variant][pair] = window
    const measures = measuresOf(window)
    const value = (key: string) => measures.find((measure) => measure.key === key)?.of(window)
    const shown = (key: string, digits: number, unit: string) => {
      const got = value(key)
      return got === undefined ? '' : `  ${key} ${got.toFixed(digits)}${unit}`
    }
    log(
      `    ${pair + 1} ${variant.padEnd(6)}` +
        measures
          .filter((measure) => /\.(cpu|peak)$|^ttfb\.p50$|^p50$|^renders$/.test(measure.key))
          .map((measure) => shown(measure.key, measure.digits, measure.unit === 'MB' ? ' MB' : ''))
          .join('') +
        `  ${window.views} views` +
        (window.kept ? '' : `  ✗ not kept at this rate (${window.failed} failed): left out`),
    )
  }
  const load = await guard.after(span)
  await pool.keep([])
  await stopAll()

  const both = Array.from({ length: pairs }, (_, pair) => [windows.before[pair], windows.after[pair]] as const)
  const all = [...windows.before, ...windows.after].filter((window): window is WindowMeasure => !!window)
  const first = all[0]!
  const common = commonParties(all)
  const measures = pairMeasures(
    first.main,
    common.filter((party) => party !== first.main),
    first.memory,
  )
  const results = pairResults(measures, both)
  const only = onlyParties(all).map((entry) => ({
    ...entry,
    in: (['before', 'after'] as const).filter((variant) =>
      windows[variant].some((window) => window && entry.party in window.cpu),
    ),
  }))
  const notKept = both.filter(([before, after]) => !before?.kept || !after?.kept).length
  const result: PairsResult = {
    version: 1,
    ...(values.label && { label: values.label }),
    date: new Date().toISOString(),
    commit: commit(),
    machine: { cpu: info.cpu, cores: info.cores, node: info.node },
    before: beforeId,
    after: afterId,
    rate,
    durations: { warmup: durations.warmup, window: durations.window },
    windows,
    measures: results,
    ...(only.length > 0 && { only }),
    ...(notKept && { notKept }),
    ...(load.cpu > bound && { contaminated: `${Math.round(load.cpu)}% (${foreignLine(load)})` }),
  }

  log('')
  log(`${beforeId} → ${afterId}, ${results[0]?.pairs.length ?? 0} pairs (95% interval over the pairs):`)
  const width = Math.max(...results.map((entry) => entry.label.length))
  for (const entry of results)
    log(`  ${pairLine(entry, measures.find((measure) => measure.key === entry.key)!.digits, width)}`)
  for (const entry of only)
    log(
      `  ${entry.party} (${entry.in.map((variant) => (variant === 'before' ? beforeId : afterId)).join(', ')} only)` +
        `  CPU ${entry.cpu.toFixed(3)} ms/view` +
        (entry.instructions === undefined ? '' : `, ${entry.instructions.toFixed(2)} M instructions/view`) +
        ` (${entry.windows} windows; in the stack's CPU)`,
    )
  if (notKept) log(`  (${notKept} pair${notKept > 1 ? 's' : ''} left out: a window broke the SLO at this rate)`)
  if (result.contaminated) log(`  ⚠ contaminated: other processes used ${result.contaminated} of a core while it ran`)
  fs.mkdirSync(PAIRS_DIR, { recursive: true })
  const latest = path.join(PAIRS_DIR, 'latest.json')
  fs.writeFileSync(latest, `${JSON.stringify(result, null, 2)}\n`)
  log(`Result: ${path.relative(process.cwd(), latest)}`)
  if (values.label) {
    const file = path.join(
      PAIRS_DIR,
      `${result.date.slice(0, 10)}-${values.label.replace(/[^a-z0-9.-]+/gi, '-').toLowerCase()}.json`,
    )
    fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`)
    log(`Kept: ${path.relative(process.cwd(), file)}`)
  }
  return 0
}

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    if (stopping) return
    stopping = true
    void stopAll().finally(() => process.exit(130))
  })

main().then(
  (code) => process.exit(code),
  async (error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    await stopAll()
    process.exit(1)
  },
)
