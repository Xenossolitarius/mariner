// The bench (packages/mariner/bench/README.md): scenarios, each one mode, one page, one worker count or PHP setup, each
// within a budget of 2 minutes; k6 sends the HTTP load. Compared with baseline.json.
//
//   pnpm bench                              the fast check (about 4 min): sizes, in-process, the CPU per view of the
//                                           light page's main modes at one process (three verified at a share of the
//                                           baseline's knee), the light page in Chromium
//   pnpm bench <id|prefix|glob>…            those scenarios, whole (`mariner.render.light.w1`, `laravel.front-*`)
//   pnpm bench:capacity                     the full set (--full; with --quick: without 2 and 8 workers)
//   pnpm bench:update [<id>…] [--force]     the full set (or those scenarios) written into the baseline
//   pnpm bench --list [ids…|--full]         the scenarios a run would have, with their estimated times
//   pnpm bench --profile <id>               one load scenario's CPU window profiled in every Mariner process
//
//   --quick (short windows and ramps; never --update) · --parts cpu,verify,ramp · --skip <patterns> · --rounds <n>
//   --foreign-margin <cores> (default 1) · --no-fail · --clean · --force · --profile-interval <µs>
//
// Servers under test run as child processes (the built CLI, the bench's site, Nitro's servers, nginx and PHP-FPM); the
// runner only drives them, except for the in-process scenario. One run at a time on the machine: it holds the bench's
// lock (lib/lock.ts). Each scenario waits while other processes use more than the background the run started with plus
// a margin (lib/foreign.ts; past it the scenario is contaminated: reported, not compared, its knee not kept). Exit 1 on
// a regression past its tolerance or a failed check (unless --no-fail), or a scenario that failed or timed out.
process.env.NODE_ENV ??= 'production'

import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { compare, contaminatedCell, mergeBaseline, type BenchFile, type Check, type Metric } from './lib/compare'
import {
  BASELINE_FILE,
  CHECK,
  FULL,
  KNOWN_FILE,
  PKG_DIR,
  PORTS,
  QUICK,
  README_FILE,
  RESULTS_FILE,
  RESULTS_LATEST_MARKDOWN,
  RESULTS_MARKDOWN,
  WORKSPACE,
} from './lib/config'
import { foreignLine } from './lib/cpu'
import { BACKGROUND_SAMPLE, createForeignGuard, FOREIGN_MARGIN, sampleForeign } from './lib/foreign'
import { k6Missing, k6Version } from './lib/k6'
import { acquireBenchLock } from './lib/lock'
import { commit, machine, MEMORY_LOW, sameMachine, sameNetwork, SOMAXCONN_LOW } from './lib/machine'
import { PHP_PORTS } from './lib/php-stack'
import { ensureFree, listening, stopAll } from './lib/processes'
import { ratios } from './lib/ratios'
import { formatValue, printComparison, printLeadTables } from './lib/report'
import { writeResultsMarkdown } from './lib/results-md'
import {
  createServerPool,
  duration,
  idMatcher,
  recorder,
  type Part,
  type Scenario,
  type ScenarioContext,
} from './lib/scenario'
import { prepareWorkspace } from './lib/workspace'
import {
  byPatterns,
  fastCheck,
  fullSet,
  knownMetric,
  MARINER_LOAD,
  scenarioOf,
  SCENARIOS,
  type Planned,
} from './scenarios'
import { laravelRate } from './scenarios/laravel'
import { FIXED_RATE } from './scenarios/mariner'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    full: { type: 'boolean', default: false },
    quick: { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
    update: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    'no-fail': { type: 'boolean', default: false },
    clean: { type: 'boolean', default: false },
    parts: { type: 'string' },
    skip: { type: 'string' },
    rounds: { type: 'string' },
    profile: { type: 'string' },
    'profile-interval': { type: 'string' },
    'foreign-margin': { type: 'string' },
  },
})

const log = (line: string) => console.log(line)
const list = (value: string | undefined) => (value ? value.split(',').map((name) => name.trim()) : [])

/** The run's plan, from its arguments */
const planOf = (): { planned: Planned[]; kind: string } => {
  if (values.profile) {
    const planned = byPatterns([values.profile], new Set<Part>(['cpu']))
    if (planned.length !== 1 || !MARINER_LOAD.test(planned[0]!.scenario.id))
      throw new Error(
        `--profile takes one of Mariner's or Laravel's load scenarios (mariner.render.light.w1, laravel.front-buffered.light.w1), not ${values.profile}`,
      )
    return { planned, kind: `profile of ${planned[0]!.scenario.id}` }
  }
  const parts = values.parts ? new Set(list(values.parts) as Part[]) : undefined
  for (const part of parts ?? [])
    if (!['cpu', 'verify', 'ramp'].includes(part)) throw new Error(`--parts: cpu, verify, ramp (not ${part})`)
  let planned: Planned[]
  let kind: string
  if (positionals.length) {
    planned = byPatterns(positionals, parts)
    kind = `${planned.length} scenario${planned.length > 1 ? 's' : ''}`
  } else if (values.full || values.update) {
    planned = fullSet(values.quick).map((one) => (parts ? { ...one, parts } : one))
    kind = values.quick ? 'the full set, quick (1 and 4 workers)' : 'the full set'
  } else {
    planned = fastCheck().map((one) => (parts && one.scenario.load ? { ...one, parts } : one))
    kind = 'the fast check'
  }
  const skip = list(values.skip).map(idMatcher)
  return { planned: planned.filter(({ scenario }) => !skip.some((test) => test(scenario.id))), kind }
}

/**
 * The baseline's metrics a scenario may use (the verify's knees, the ramps' ceilings): none from another machine; with
 * other TCP limits none of its knees (they cap them), its CPU readings still
 */
const usableBaseline = (baseline: BenchFile | undefined, info: BenchFile['machine']) => {
  if (!baseline || !sameMachine(baseline.machine, info)) return undefined
  if (sameNetwork(baseline.machine, info)) return baseline.metrics
  return Object.fromEntries(Object.entries(baseline.metrics).filter(([, metric]) => metric.kind !== 'capacity'))
}

type Known = Record<string, { knee: number; bound?: boolean; below?: boolean; date?: string }>
const readKnown = (): Known => {
  try {
    return JSON.parse(fs.readFileSync(KNOWN_FILE, 'utf8')) as Known
  } catch {
    return {}
  }
}
const writeKnown = (known: Known) => {
  fs.mkdirSync(path.dirname(KNOWN_FILE), { recursive: true })
  fs.writeFileSync(KNOWN_FILE, `${JSON.stringify(known, null, 2)}\n`)
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`

/** The estimates of a plan, s: expected and worst case */
const estimateOf = (planned: Planned[], durations: ScenarioContext['durations']) =>
  planned.reduce(
    (sum, { scenario, parts }) => {
      const one = scenario.estimate(durations, parts)
      return { s: sum.s + one.s, max: sum.max + Math.min(one.max, durations.budget / 1000) }
    },
    { s: 0, max: 0 },
  )

const main = async () => {
  const started = performance.now()
  if (values.update && values.quick) throw new Error('--update writes the baseline: not from a --quick run')
  const { planned, kind } = planOf()
  const durations = values.quick ? QUICK : positionals.length || values.full || values.update ? FULL : CHECK
  const estimate = estimateOf(planned, durations)

  if (values.list) {
    const width = Math.max(...planned.map(({ scenario }) => scenario.id.length))
    for (const { scenario, parts } of planned) {
      const one = scenario.estimate(durations, parts)
      const what = scenario.load ? [...parts].join('+') : 'whole'
      log(`${scenario.id.padEnd(width)}  ${duration(one.s).padStart(6)}  ${what.padEnd(15)} ${scenario.title}`)
    }
    log(`${planned.length} scenarios (${kind}): about ${duration(estimate.s)}, at most ${duration(estimate.max)}`)
    return 0
  }

  if (!fs.existsSync(path.join(PKG_DIR, 'dist/server/index.mjs')))
    throw new Error('mariner-fe is not built: pnpm --filter mariner-fe build')
  await acquireBenchLock(log)
  const ports = [...Object.values(PORTS), ...Object.values(PHP_PORTS)]
  await ensureFree(ports)

  const rounds = Number(values.rounds ?? (values.quick ? 1 : 3))
  const info = machine()
  const baseline = fs.existsSync(BASELINE_FILE)
    ? (JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')) as BenchFile)
    : undefined
  const k6 = k6Version()
  log(
    `Mariner bench · ${info.cpu}, ${info.cores} cores · Node ${info.node}${info.php ? ` · PHP ${info.php}` : ''}` +
      ` · ${k6 ?? 'no k6'}`,
  )
  const net = info.network
  if (net)
    log(
      `  TCP: listen queue ${net.somaxconn ?? '?'} (somaxconn) · TIME_WAIT ${net.timeWait ?? '?'} s · ` +
        `${net.ports?.toLocaleString('en') ?? '?'} ephemeral ports`,
    )
  if (net?.somaxconn != null && net.somaxconn < SOMAXCONN_LOW)
    log(
      `  ⚠ a listen queue of ${net.somaxconn}: past a few thousand requests a second per listener the knees are the ` +
        `system's limit, not Mariner's (bench/README.md, "The system's TCP limits"). CPU per view is not affected`,
    )
  const memory = info.memory
  if (memory) {
    log(
      `  memory: ${(memory.available / 1024).toFixed(1)} of ${(memory.total / 1024).toFixed(0)} GB available, ` +
        `${(memory.swapUsed / 1024).toFixed(1)} GB of swap in use`,
    )
    if (memory.available < MEMORY_LOW)
      log(`  ⚠ under ${MEMORY_LOW / 1024} GB available: servers that page measure the disk; close something first`)
  }
  const margin = values['foreign-margin'] ? Number(values['foreign-margin']) * 100 : FOREIGN_MARGIN
  if (!(margin >= 0)) throw new Error(`--foreign-margin ${values['foreign-margin']}: cores (1, 0.5)`)
  info.foreign = await sampleForeign(BACKGROUND_SAMPLE)
  const bound = info.foreign.cpu + margin
  info.background = { cpu: Math.round(info.foreign.cpu), margin }
  log(
    `  background: other processes at ${Math.round(info.foreign.cpu)}% of a core (${foreignLine(info.foreign)}); ` +
      `a scenario waits while they are over ${Math.round(bound)}% (+${margin / 100} core${margin === 100 ? '' : 's'}, --foreign-margin)`,
  )
  log(
    `  ${kind}, ${values.quick ? 'quick' : durations === CHECK ? 'the check' : 'full'} durations` +
      ` · about ${duration(estimate.s)} (at most ${duration(estimate.max)}) · workspace ${WORKSPACE}`,
  )
  if (!k6) log(`  ⚠ ${k6Missing()}: the HTTP scenarios are skipped`)
  if (prepareWorkspace({ clean: values.clean, log })) log('  (workspace built)')

  const metrics: Record<string, Metric> = {}
  const record = recorder(metrics)
  const checks: Check[] = []
  const result: BenchFile = {
    version: 1,
    machine: info,
    date: new Date().toISOString(),
    commit: commit(),
    ...(values.quick && { quick: true }),
    rounds,
    metrics,
    scenarios: {},
    knees: {},
  }
  const skipped: Record<string, string> = {}
  const foreign: Record<string, number> = {}
  const contaminated: Record<string, string> = {}
  const known = readKnown()
  const guard = createForeignGuard(bound, log)
  const pool = createServerPool()
  const usable = usableBaseline(baseline, info)
  const profile = values.profile
    ? { intervalUs: values['profile-interval'] ? Number(values['profile-interval']) : 100 }
    : undefined

  // What each scenario needs built first (the Nitro servers, the PHP stack's dir), once, outside the budgets
  const prepareFailed = new Map<Scenario['prepare'], string>()
  for (const { scenario } of planned) {
    if (!scenario.prepare || prepareFailed.has(scenario.prepare) || scenario.missing?.()) continue
    if (scenario.k6 && !k6) continue
    try {
      await scenario.prepare(log)
    } catch (error) {
      prepareFailed.set(scenario.prepare, error instanceof Error ? error.message : String(error))
    }
  }

  for (const { scenario, parts } of planned) {
    const { id } = scenario
    const missing =
      scenario.missing?.() ??
      (scenario.k6 && !k6 ? k6Missing() : undefined) ??
      (scenario.prepare && prepareFailed.get(scenario.prepare)
        ? `its preparation failed: ${prepareFailed.get(scenario.prepare)}`
        : undefined)
    if (missing) {
      skipped[id] = missing
      log(`\n▸ ${id}: skipped (${missing})`)
      continue
    }
    const expected = scenario.estimate(durations, parts)
    log(
      `\n▸ ${id} · ${scenario.title}${scenario.load ? ` [${[...parts].join(', ')}]` : ''} (≈ ${duration(expected.s)})`,
    )
    await pool.keep(scenario.servers)
    const span = scenario.steady ? undefined : await guard.before(id)
    const scenarioStarted = performance.now()
    const controller = new AbortController()
    const timer = setTimeout(
      () => controller.abort(new Error(`over its budget of ${durations.budget / 1000} s`)),
      durations.budget,
    )
    const knees: Known = {}
    const context: ScenarioContext = {
      durations,
      quick: values.quick,
      rounds,
      update: values.update,
      parts,
      baseline: usable,
      known,
      profile,
      signal: controller.signal,
      left: () => durations.budget - (performance.now() - scenarioStarted),
      servers: pool,
      log,
      record,
      check: (check) => checks.push(check),
      knee: (knee, found) => {
        knees[knee] = { knee: found.rate, bound: found.bound, ...(found.below && { below: true }) }
        result.knees![knee] = found
      },
    }
    let status: 'ok' | 'failed' | 'timed out' = 'ok'
    let why: string | undefined
    const aborted = new Promise<never>((_, reject) =>
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason as Error), { once: true }),
    )
    const running = scenario.run(context)
    running.catch(() => undefined)
    aborted.catch(() => undefined)
    try {
      await Promise.race([running, aborted])
    } catch (error) {
      status = controller.signal.aborted ? 'timed out' : 'failed'
      why = error instanceof Error ? error.message : String(error)
      if (status === 'failed') log(`  FAILED: ${error instanceof Error ? (error.stack ?? error.message) : why}`)
      // Its servers may be mid-overload or holding what it left: the next scenario starts them again
      for (const key of scenario.servers) await pool.drop(key)
    } finally {
      clearTimeout(timer)
    }
    const s = (performance.now() - scenarioStarted) / 1000
    const load = span && (await guard.after(span))
    if (load) foreign[id] = Math.round(load.cpu)
    if (load && load.cpu > bound) {
      contaminated[id] = `${Math.round(load.cpu)}% (${foreignLine(load)})`
      log(
        `  ⚠ contaminated: other processes used ${Math.round(load.cpu)}% of a core while it ran, over ` +
          `${Math.round(bound)}% (${foreignLine(load)})`,
      )
    } else {
      const date = new Date().toISOString().slice(0, 10)
      for (const [knee, found] of Object.entries(knees)) known[knee] = { ...found, date }
      if (Object.keys(knees).length) writeKnown(known)
    }
    result.scenarios![id] = {
      status,
      s: Math.round(s * 10) / 10,
      estimate: Math.round(expected.s),
      ...(why && { why }),
    }
    log(
      `  ${status === 'ok' ? 'done' : status === 'timed out' ? `TIMED OUT (${why}): what it measured before is kept` : 'failed'}` +
        ` in ${seconds(s * 1000)}`,
    )
  }
  await pool.keep([])
  await stopAll()

  if (profile) {
    const failed = Object.values(result.scenarios!).some((run) => run.status !== 'ok')
    log(`\n${failed ? 'Failed' : 'Done'} · ${seconds(performance.now() - started)}`)
    return failed ? 1 : 0
  }

  for (const [id, metric] of Object.entries(ratios(metrics))) metrics[id] = metric
  if (Object.keys(skipped).length) result.skipped = skipped
  if (checks.length) result.checks = checks
  if (Object.keys(foreign).length) result.foreign = foreign
  if (Object.keys(contaminated).length) result.contaminated = contaminated
  fs.mkdirSync(path.dirname(RESULTS_FILE), { recursive: true })
  fs.writeFileSync(RESULTS_FILE, `${JSON.stringify(result, null, 2)}\n`)
  const scenarioIds = SCENARIOS.map((scenario) => scenario.id)
  writeResultsMarkdown(result, {
    from: RESULTS_FILE,
    to: RESULTS_LATEST_MARKDOWN,
    readme: README_FILE,
    baseline: false,
    scenarios: scenarioIds,
  })

  const comparison = compare(baseline, result)
  printComparison(comparison, log, scenarioOf)
  printLeadTables(result, log, {
    ...FIXED_RATE,
    'laravel.light': laravelRate('light'),
    'laravel.heavy': laravelRate('heavy'),
  })
  log('')
  if (!baseline) log('No baseline yet: pnpm bench:update writes one.')
  else {
    log(`Baseline: ${baseline.commit}, ${baseline.date.slice(0, 10)}`)
    if (!comparison.sameMachine)
      log(`  another machine (${comparison.machineDiff.join('; ')}): only sizes and ratios compared`)
    else if (comparison.networkDiff.length)
      log(`  other TCP limits (${comparison.networkDiff.join('; ')}): knees not compared, nor verified`)
    const retired = comparison.missing.filter((id) => !knownMetric(id))
    const notRun = comparison.missing.length - retired.length
    if (comparison.missing.length)
      log(
        `  ${comparison.missing.length} of its metrics not measured here: ${notRun} of scenarios this run left out` +
          (retired.length ? `, ${retired.length} of suites the bench no longer has (bench:update drops them)` : ''),
      )
  }

  // The scenarios, their time against the estimate
  const runs = Object.entries(result.scenarios!)
  if (runs.length) {
    log('')
    log('Scenarios:')
    const width = Math.max(...runs.map(([id]) => id.length))
    for (const [id, run] of runs)
      log(
        `  ${id.padEnd(width)}  ${seconds(run.s * 1000).padStart(6)}  (est. ${run.estimate} s)` +
          `${run.status === 'ok' ? '' : `  ${run.status.toUpperCase()}${run.why ? `: ${run.why.split('\n')[0]!.slice(0, 120)}` : ''}`}` +
          `${contaminated[id] ? '  contaminated' : ''}`,
      )
  }
  if (Object.keys(skipped).length)
    log(
      `Skipped: ${Object.entries(skipped)
        .map(([id, why]) => `${id} (${why})`)
        .join(', ')}`,
    )
  log(
    `Results: ${path.relative(process.cwd(), RESULTS_FILE)} (as markdown: ` +
      `${path.relative(process.cwd(), RESULTS_LATEST_MARKDOWN)}) · ${duration((performance.now() - started) / 1000)}`,
  )

  const stillListening = (await Promise.all(ports.map(async (port) => ((await listening(port)) ? port : null)))).filter(
    (port) => port !== null,
  )
  if (stillListening.length) log(`Warning: something still listens on ${stillListening.join(', ')}`)

  const dirty = Object.keys(contaminated)
  if (dirty.length)
    log(
      `Contaminated: ${dirty.length} scenario${dirty.length > 1 ? 's' : ''} ran beside other work (over ` +
        `${Math.round(bound)}% of a core): not compared, not checked, their knees not kept`,
    )
  const failed = runs.filter(([, run]) => run.status !== 'ok').map(([id]) => id)
  if (failed.length) log(`Failed or timed out: ${failed.join(', ')}`)
  if (values.update) {
    if (failed.length && !values.force) {
      log('Baseline not written: a scenario failed or timed out (--force writes the others)')
      return 1
    }
    if (dirty.length && !values.force) {
      log('Baseline not written: run again when the machine is quiet (or --force to write it anyway)')
      return 1
    }
    const ran = runs.filter(([, run]) => run.status === 'ok').map(([id]) => id)
    const merged = mergeBaseline(baseline, result, { ran, known: knownMetric, ratios })
    fs.writeFileSync(BASELINE_FILE, `${JSON.stringify(merged, null, 2)}\n`)
    writeResultsMarkdown(merged, {
      from: BASELINE_FILE,
      to: RESULTS_MARKDOWN,
      readme: README_FILE,
      baseline: true,
      scenarios: scenarioIds,
    })
    log(
      `Baseline written: ${path.relative(process.cwd(), BASELINE_FILE)} (${ran.length} scenarios), with ` +
        `${path.relative(process.cwd(), RESULTS_MARKDOWN)}`,
    )
    return 0
  }
  const failedChecks = checks.filter((check) => !check.pass && !contaminatedCell(contaminated, check.id))
  const cleanChecks = checks.filter((check) => !contaminatedCell(contaminated, check.id))
  if (checks.length)
    log(
      `Verify: ${cleanChecks.length - failedChecks.length} of ${cleanChecks.length} scenarios kept their rate ` +
        `(a share of the baseline's knee, p99 ≤ 100 ms per view)` +
        (cleanChecks.length < checks.length ? `; ${checks.length - cleanChecks.length} contaminated, not checked` : ''),
    )
  if (comparison.regressions.length || failedChecks.length) {
    const count = comparison.regressions.length + failedChecks.length
    log(`${count} regression${count > 1 ? 's' : ''}:`)
    for (const row of comparison.regressions)
      log(
        `  ${row.id}: ${formatValue(row.metric.value, row.metric.unit)} (baseline ${formatValue(row.base, row.metric.unit)})`,
      )
    for (const check of failedChecks)
      log(
        `  ${check.id}: not kept at ${formatValue(check.rate, 'views/s')} (baseline knee ` +
          `${formatValue(check.baseline, 'views/s')}): ${check.why}`,
      )
    return values['no-fail'] ? 0 : 1
  }
  return failed.length ? 1 : 0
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
