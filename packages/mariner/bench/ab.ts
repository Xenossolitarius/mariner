// `pnpm bench:ab`: an optimization's A/B (bench/README.md, "A/B: measuring a change"). The regression bench's CPU
// tolerance is ±25%, and most optimizations are worth a few percent: this compares a saved build of mariner-fe (before)
// with the package's dist/ (after) in alternating CPU windows on the same machine, minutes apart, at one rate.
//
//   pnpm bench:ab save                         copy the package's built bin/, dist/ and package.json: "before"
//   pnpm bench:ab [<id|prefix|glob>…]          before against after on these scenarios (default: the optimization set)
//     --label <name>                           keep the result in bench/history/{date}-{name}.json (commit it with the
//                                              change: the optimizations' record)
//     --pairs <n>                              pairs of windows per scenario (default 4; 3 with --profile)
//     --profile                                then one profiled window of each build, compared per function
//     --foreign-margin <cores>                 as `pnpm bench`'s
//   pnpm bench:ab --history                    the labeled runs, oldest first
//
// Each window runs on a server started fresh (the scenario's own code, with the build's CLI), warmed, then measured:
// Mariner's CPU per view (its process tree, `ps`) at the page's rate (light 400 views/s, heavy 15, Laravel's setups
// too). A scenario's pairs go before, after, after, before, …; each pair's change is `after / before − 1`, and the mean
// of the changes with a 95% interval over the pairs (Student's t) says faster, slower or no clear change. Each
// scenario's whole A/B stays within 2 minutes. What the two builds serve is the same bench build (the workspace, built
// by the package's CLI): code the apps bundle (the adapters, Lighthouse, Helm) is not compared, the server is.
process.env.NODE_ENV ??= 'production'

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import {
  abOrder,
  abStats,
  historyLines,
  measureLine,
  median,
  slugOf,
  statsLine,
  type AbResult,
  type AbScenario,
  type Pair,
  type Saved,
  type VariantName,
} from './lib/ab'
import { AB_BEFORE_DIR, AB_DIR, CLI, FULL, HISTORY_DIR, PKG_DIR, PORTS, WORKSPACE, type Durations } from './lib/config'
import { foreignLine } from './lib/cpu'
import { BACKGROUND_SAMPLE, createForeignGuard, FOREIGN_MARGIN, sampleForeign } from './lib/foreign'
import { k6Missing, k6Version } from './lib/k6'
import { acquireBenchLock } from './lib/lock'
import { commit, machine } from './lib/machine'
import { PHP_PORTS } from './lib/php-stack'
import { ensureFree, stopAll } from './lib/processes'
import { pairLine, pairMeasures, pairResults } from './lib/pairs'
import { diffLines, diffProfiles, type ProfileSummary } from './lib/profile'
import { createServerPool, duration, type Scenario, type ScenarioContext, type WindowMeasure } from './lib/scenario'
import { prepareWorkspace } from './lib/workspace'
import { byPatterns, MARINER_LOAD } from './scenarios'
import { FIXED_RATE } from './scenarios/mariner'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    label: { type: 'string' },
    pairs: { type: 'string' },
    profile: { type: 'boolean', default: false },
    history: { type: 'boolean', default: false },
    'foreign-margin': { type: 'string' },
    rate: { type: 'string' },
    window: { type: 'string' },
  },
})

const log = (line: string) => console.log(line)

/**
 * The optimization set: the light page's main modes at one process, Mariner in front of Laravel, and the heavy page
 * rendered (where a render's cost, not the request's, is the view)
 */
const OPTIMIZATION_SET = [
  'mariner.client-warm.light.w1',
  'mariner.rendered-warm.light.w1',
  'mariner.render.light.w1',
  'mariner.proxy-buffered.light.w1',
  'laravel.mariner-buffered.light.w1',
  'mariner.rendered-warm.heavy.w1',
]

/** A window: a short warm-up on the fresh server, then the measured window */
const AB_DURATIONS: Durations = {
  ...FULL,
  warmup: 4000,
  window: values.window ? Number(values.window) * 1000 : 6000,
}
/** One window's run at most (its server's start, the warm-up, the window), ms */
const RUN_TIMEOUT = 60_000
/** A window's run, s, for the estimate: the start, the settling, k6 twice */
const RUN_S = 1.5 + 0.5 + (AB_DURATIONS.warmup + AB_DURATIONS.window) / 1000 + 2.5
const PROFILE_DIR = path.join(AB_DIR, 'profiles')
const SAVED_FILE = path.join(AB_BEFORE_DIR, 'saved.json')
const LATEST_FILE = path.join(AB_DIR, 'latest.json')
const BEFORE_CLI = path.join(AB_BEFORE_DIR, 'bin/index.mjs')

/** A hash of a dist dir's files (names and bytes): two builds of the same code hash alike */
const distHash = (dir: string) => {
  const hash = createHash('sha256')
  const walk = (at: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(at, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile()) hash.update(`${path.relative(dir, file)}\0`).update(fs.readFileSync(file))
    }
  }
  walk(dir)
  return hash.digest('hex').slice(0, 16)
}

/** The newest file under a dir, ms */
const newest = (dir: string): number => {
  let at = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) at = Math.max(at, newest(file))
    else if (entry.isFile()) at = Math.max(at, fs.statSync(file).mtimeMs)
  }
  return at
}

/** Throws when the package is not built; warns when its sources changed after the build */
const checkBuilt = () => {
  const built = path.join(PKG_DIR, 'dist/cli/index.mjs')
  if (!fs.existsSync(built)) throw new Error('mariner-fe is not built: pnpm --filter mariner-fe build')
  if (newest(path.join(PKG_DIR, 'src')) > fs.statSync(built).mtimeMs)
    log('⚠ src/ changed after the last build: pnpm --filter mariner-fe build first, or the build is not your code')
}

const save = () => {
  checkBuilt()
  fs.rmSync(AB_BEFORE_DIR, { recursive: true, force: true })
  fs.mkdirSync(AB_BEFORE_DIR, { recursive: true })
  for (const part of ['bin', 'dist'])
    fs.cpSync(path.join(PKG_DIR, part), path.join(AB_BEFORE_DIR, part), { recursive: true })
  // Its own package scope: the copy's `mariner-fe/…` imports resolve in it (the dependencies, up in the package's
  // node_modules, are the same)
  fs.copyFileSync(path.join(PKG_DIR, 'package.json'), path.join(AB_BEFORE_DIR, 'package.json'))
  const saved: Saved = { commit: commit(), date: new Date().toISOString(), hash: distHash(path.join(PKG_DIR, 'dist')) }
  fs.writeFileSync(SAVED_FILE, `${JSON.stringify(saved, null, 2)}\n`)
  log(`Saved the package's build (${saved.commit}) as before: ${path.relative(process.cwd(), AB_BEFORE_DIR)}`)
  log('Now change the code, pnpm --filter mariner-fe build, then pnpm bench:ab')
  return 0
}

const history = () => {
  const files = fs.existsSync(HISTORY_DIR) ? fs.readdirSync(HISTORY_DIR).filter((file) => file.endsWith('.json')) : []
  if (!files.length) {
    log('No labeled A/B yet (pnpm bench:ab --label <name> keeps one in bench/history/)')
    return 0
  }
  const results = files.map((file) => JSON.parse(fs.readFileSync(path.join(HISTORY_DIR, file), 'utf8')) as AbResult)
  for (const line of historyLines(results)) log(line)
  return 0
}

/** The scenario's rate, else its page's (light 400, heavy 15: Mariner's, for Laravel's setups too) */
const rateOf = (scenario: Scenario) =>
  values.rate
    ? Number(values.rate)
    : (scenario.rate ?? (scenario.id.includes('.heavy.') ? FIXED_RATE.heavy : FIXED_RATE.light))

const main = async () => {
  if (positionals[0] === 'save') return save()
  if (values.history) return history()
  checkBuilt()
  if (!fs.existsSync(SAVED_FILE)) throw new Error('nothing saved to compare with: pnpm bench:ab save (before a change)')
  const saved = JSON.parse(fs.readFileSync(SAVED_FILE, 'utf8')) as Saved
  const pairs = Number(values.pairs ?? (values.profile ? 3 : 4))
  if (!(pairs >= 1)) throw new Error(`--pairs ${values.pairs}: a count of pairs (4)`)
  const planned = byPatterns(positionals.length ? positionals : OPTIMIZATION_SET, new Set(['cpu']))
  const refused = planned.filter(({ scenario }) => !MARINER_LOAD.test(scenario.id))
  if (refused.length)
    throw new Error(
      `bench:ab compares Mariner's server: its load scenarios only (mariner.render.light.w1, ` +
        `laravel.mariner-buffered.light.w1), not ${refused.map(({ scenario }) => scenario.id).join(', ')}`,
    )
  const k6 = k6Version()
  if (!k6) throw new Error(k6Missing())

  await acquireBenchLock(log)
  await ensureFree([...Object.values(PORTS), ...Object.values(PHP_PORTS)])
  const info = machine()
  const after = { commit: commit(), hash: distHash(path.join(PKG_DIR, 'dist')) }
  const sameBuild = after.hash === saved.hash
  const perScenario = pairs * 2 * RUN_S + (values.profile ? 2 * (RUN_S + 3) : 0)
  log(`Mariner A/B · ${info.cpu}, ${info.cores} cores · Node ${info.node} · ${k6}`)
  log(
    `  before ${saved.commit} (saved ${saved.date.slice(0, 16).replace('T', ' ')}) · after ${after.commit}` +
      (sameBuild ? ' · the same build: an A/A run, the noise of this machine' : ''),
  )
  const margin = values['foreign-margin'] ? Number(values['foreign-margin']) * 100 : FOREIGN_MARGIN
  info.foreign = await sampleForeign(BACKGROUND_SAMPLE)
  const bound = info.foreign.cpu + margin
  log(
    `  background: other processes at ${Math.round(info.foreign.cpu)}% of a core (${foreignLine(info.foreign)}); ` +
      `a scenario waits while they are over ${Math.round(bound)}%`,
  )
  log(
    `  ${planned.length} scenario${planned.length > 1 ? 's' : ''}, ${pairs} pairs of ${AB_DURATIONS.window / 1000} s ` +
      `windows each${values.profile ? ', then one profiled window of each build' : ''} · about ` +
      `${duration(planned.length * perScenario)} (${duration(perScenario)} a scenario) · workspace ${WORKSPACE}`,
  )
  if (prepareWorkspace({ log })) log('  (workspace built)')
  const prepared = new Set<Scenario['prepare']>()
  for (const { scenario } of planned) {
    const missing = scenario.missing?.()
    if (missing) throw new Error(`${scenario.id}: ${missing}`)
    if (scenario.prepare && !prepared.has(scenario.prepare)) {
      await scenario.prepare(log)
      prepared.add(scenario.prepare)
    }
  }

  const variants: Record<VariantName, { name: VariantName; cli: string }> = {
    before: { name: 'before', cli: BEFORE_CLI },
    after: { name: 'after', cli: CLI },
  }
  const pool = createServerPool()
  const guard = createForeignGuard(bound, log)
  const result: AbResult = {
    version: 1,
    ...(values.label && { label: values.label }),
    date: new Date().toISOString(),
    machine: { cpu: info.cpu, cores: info.cores, node: info.node },
    before: saved,
    after,
    sameBuild,
    durations: { warmup: AB_DURATIONS.warmup, window: AB_DURATIONS.window },
    scenarios: {},
  }

  /** A window's CPU per view of Mariner, ms: macOS's counters (ns), else `ps`'s (10 ms steps) */
  const cpuOf = (window: WindowMeasure) =>
    (window.usage?.[window.main]?.cpuMs ?? window.cpu[window.main]!) / Math.max(1, window.views)
  /** A window's instructions per view of Mariner (millions) and the share of its CPU time on P cores, where counted */
  const countedOf = (window: WindowMeasure) => {
    const usage = window.usage?.[window.main]
    if (!usage?.instructions) return undefined
    return {
      instructions: usage.instructions / 1e6 / Math.max(1, window.views),
      pShare: usage.cpuMs ? usage.pCpuMs / usage.cpuMs : 0,
    }
  }

  /** One run of the scenario's CPU part with a build: its window's measure (or its profile's summary) */
  const runOnce = async (
    scenario: Scenario,
    variant: VariantName,
    extra: Partial<ScenarioContext> = {},
  ): Promise<{ window?: WindowMeasure; profile?: ProfileSummary }> => {
    // Every other server of the pool's stops: the other build's, on the same port (each window starts its own fresh)
    await pool.keep(scenario.servers)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error(`over ${RUN_TIMEOUT / 1000} s`)), RUN_TIMEOUT)
    const started = performance.now()
    const got: { window?: WindowMeasure; profile?: ProfileSummary } = {}
    try {
      await scenario.run({
        durations: AB_DURATIONS,
        quick: false,
        rounds: 1,
        update: false,
        parts: new Set(['cpu']),
        known: {},
        rate: rateOf(scenario),
        variant: variants[variant],
        signal: controller.signal,
        left: () => RUN_TIMEOUT - (performance.now() - started),
        servers: pool,
        // The windows' own lines are this runner's; the scenario's warnings and findings pass
        log: (line) => {
          if (!/^\s+(cpu|conns|profiled)\s/.test(line)) log(`  [${variant}]${line}`)
        },
        record: () => undefined,
        check: () => undefined,
        knee: () => undefined,
        onWindow: (window) => (got.window = window),
        onProfile: (summary) => (got.profile = summary),
        ...extra,
      })
    } finally {
      clearTimeout(timer)
    }
    return got
  }

  for (const { scenario } of planned) {
    const { id } = scenario
    log(`\n▸ ${id} · ${scenario.title} · ${rateOf(scenario)} views/s`)
    const span = await guard.before(id)
    const windows: Record<VariantName, Array<WindowMeasure | undefined>> = { before: [], after: [] }
    const entry: AbScenario = {
      rate: rateOf(scenario),
      cpu: { pairs: [], stats: abStats([]) },
      p50: { before: 0, after: 0 },
    }
    try {
      for (const { pair, variant } of abOrder(pairs)) {
        const { window } = await runOnce(scenario, variant)
        windows[variant][pair] = window
        if (!window) throw new Error(`no CPU window measured (${variant}, pair ${pair + 1})`)
        const counted = countedOf(window)
        log(
          `    ${pair + 1} ${variant.padEnd(6)}` +
            (counted ? `  ${counted.instructions.toFixed(2)} M instr` : '') +
            `  ${cpuOf(window).toFixed(3)} ms` +
            (counted ? ` (${(counted.pShare * 100).toFixed(0)}% on P cores)` : '') +
            `  p50 ${window.p50.toFixed(1)} ms  p99 ${window.p99.toFixed(1)} ms  ${window.views} views` +
            (window.kept ? '' : `  ✗ not kept at this rate (${window.failed} failed): left out`),
        )
      }
      const both = Array.from(
        { length: pairs },
        (_, pair) => [windows.before[pair], windows.after[pair]] as const,
      ).filter((pair): pair is readonly [WindowMeasure, WindowMeasure] => !!pair[0]?.kept && !!pair[1]?.kept)
      const cpuPairs: Pair[] = both.map(([before, afterWindow]) => ({
        before: cpuOf(before),
        after: cpuOf(afterWindow),
      }))
      entry.cpu = { pairs: cpuPairs, stats: abStats(cpuPairs) }
      if (both.every(([before, afterWindow]) => countedOf(before) && countedOf(afterWindow))) {
        const instructionPairs: Pair[] = both.map(([before, afterWindow]) => ({
          before: countedOf(before)!.instructions,
          after: countedOf(afterWindow)!.instructions,
        }))
        entry.instructions = { pairs: instructionPairs, stats: abStats(instructionPairs) }
        const share = (variant: VariantName) =>
          median(windows[variant].flatMap((window) => (window && countedOf(window) ? [countedOf(window)!.pShare] : [])))
        entry.pShare = { before: share('before'), after: share('after') }
      }
      const p50 = (variant: VariantName) => median(windows[variant].flatMap((window) => (window ? [window.p50] : [])))
      entry.p50 = { before: p50('before'), after: p50('after') }
      if (both.length < pairs) entry.notKept = pairs - both.length
      if (entry.instructions) log(`  instructions per view: ${measureLine(entry)}`)
      log(`  CPU per view: ${statsLine(entry.cpu.stats)}`)
      if (entry.pShare)
        log(
          `  on P cores: ${(entry.pShare.before * 100).toFixed(0)}% → ${(entry.pShare.after * 100).toFixed(0)}% of the ` +
            `CPU time (what moves CPU time and not instructions)`,
        )
      log(`  p50: ${entry.p50.before.toFixed(2)} → ${entry.p50.after.toFixed(2)} ms`)
      // Every party's CPU and instructions, the stack's, the first byte and the view at p50 and p95 (lib/pairs.ts)
      const first = both[0]?.[0]
      if (first) {
        const measures = pairMeasures(
          first.main,
          Object.keys(first.cpu).filter((party) => party !== first.main),
        )
        entry.measures = pairResults(measures, both)
        const width = Math.max(...entry.measures.map((result) => result.label.length))
        for (const result of entry.measures) {
          const { digits } = measures.find((measure) => measure.key === result.key)!
          log(`  ${pairLine(result, digits, width)}`)
        }
      }

      if (values.profile) {
        const summaries: Partial<Record<VariantName, ProfileSummary>> = {}
        for (const variant of ['before', 'after'] as const) {
          const { profile } = await runOnce(scenario, variant, {
            profile: { intervalUs: 100, dir: PROFILE_DIR, cell: `${id}.${variant}` },
          })
          if (!profile) throw new Error(`no profile (${variant})`)
          summaries[variant] = profile
        }
        const diff = diffProfiles(summaries.before!, summaries.after!)
        entry.profile = { ...diff, rows: diff.rows.slice(0, 25) }
        for (const line of diffLines(diff)) log(line)
        log(
          `  profiles: ${path.relative(process.cwd(), PROFILE_DIR)}/${id}.{before,after}-* (${id}.after-summary.json: ` +
            `the tables)`,
        )
      }
    } catch (error) {
      entry.failed = error instanceof Error ? error.message : String(error)
      log(`  FAILED: ${error instanceof Error ? (error.stack ?? error.message) : entry.failed}`)
      for (const key of scenario.servers) await pool.drop(key)
    }
    const load = await guard.after(span)
    if (load.cpu > bound) {
      entry.contaminated = `${Math.round(load.cpu)}% (${foreignLine(load)})`
      log(`  ⚠ contaminated: other processes used ${entry.contaminated} of a core while it ran`)
    }
    result.scenarios[id] = entry
  }
  await pool.keep([])
  await stopAll()

  log('')
  log(
    `A/B: before ${saved.commit} → after ${after.commit}${sameBuild ? ' (the same build)' : ''}, Mariner's ` +
      `instructions per view (CPU per view where not counted), ${pairs} pairs (95% interval over the pairs):`,
  )
  const width = Math.max(...Object.keys(result.scenarios).map((id) => id.length))
  for (const [id, entry] of Object.entries(result.scenarios))
    log(
      `  ${id.padEnd(width)}  ${entry.failed ? `FAILED: ${entry.failed.split('\n')[0]}` : measureLine(entry)}` +
        `${entry.notKept ? `  (${entry.notKept} pair${entry.notKept > 1 ? 's' : ''} left out)` : ''}` +
        `${entry.contaminated ? '  contaminated' : ''}`,
    )
  fs.mkdirSync(AB_DIR, { recursive: true })
  fs.writeFileSync(LATEST_FILE, `${JSON.stringify(result, null, 2)}\n`)
  log(`Result: ${path.relative(process.cwd(), LATEST_FILE)}`)
  if (values.label) {
    fs.mkdirSync(HISTORY_DIR, { recursive: true })
    const file = path.join(HISTORY_DIR, `${result.date.slice(0, 10)}-${slugOf(values.label)}.json`)
    fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`)
    log(`Kept: ${path.relative(process.cwd(), file)} (commit it with the change)`)
  }
  return Object.values(result.scenarios).some((entry) => entry.failed) ? 1 : 0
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
