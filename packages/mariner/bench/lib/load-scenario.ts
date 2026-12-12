import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Kind, Metric } from './compare'
import { BENCH_DIR } from './config'
import { connectionCounts } from './connections'
import { processTable, processTreesCpu, processTreesUsage, treeOf } from './cpu'
import { fixedRate, kneeOf, ramp, runK6, SLO, type K6Plan, type K6Result, type View, type ViewStats } from './k6'
import { networkLimits } from './machine'
import { timeWaits } from './ports'
import { profileLines, storedSummary, summarizeProfiles } from './profile'
import { metricOf, ms, type ScenarioContext } from './scenario'

// A load scenario's parts, with k6 (lib/k6.ts) sending the views:
//
// 1. the servers started or reused (the scenario's own code, before it calls runLoad), then settled: each worker and
//    the site answering at once;
// 2. a warm-up at the page's fixed rate, then the CPU window at that rate: every party's CPU (`ps`, the process trees)
//    and, on macOS, its instructions (`proc_pid_rusage`'s counters: far steadier than CPU time, which moves as macOS
//    moves a process between core types) read before and after it, divided by the views k6 completed in it; the
//    views' p50/p99 (and a streamed page's first byte) at that rate; the connections a view made between the stack's
//    servers, when the target names them (lib/connections.ts). One rate per page for every mode compared on it: CPU per view depends on the
//    rate (a view costs more when the server idles between views), so only readings at one rate compare;
// 3. the verify (the fast check): a share of the baseline's knee for a few seconds, a check;
// 4. the capacity ramp: one k6 `ramping-arrival-rate` run from `from` to `to` views/s, its views counted per second by
//    when they were sent; the knee is the first window of about 2 s (at least 100 views) with more than 1% of its views
//    over 100 ms (its p99 over the SLO) or more than 0.1% failed (502s count), at the rate offered when it began. The
//    run stops itself a little past it (a bucket with half its views slow or failed), or at a cap on its views;
// 5. a cool-down: the servers answering at once again (an overload leaves a backlog), at most `durations.cool`.

export type LoadTarget = {
  /** The scenario's id: its metrics are `{id}.…` */
  id: string
  port: number
  view: View
  /** The page's fixed rate for the CPU window, views/s */
  rate: number
  /** Whose CPU a view costs: each party's root pids (its process tree), read when the window starts */
  parties: () => Array<{ name: string; pids: number[] }>
  /** The party whose CPU per view is gated and whose memory is recorded (Mariner's) */
  main: string
  /**
   * The party whose peak memory `bench:pairs` compares, when not `main`: one started fresh for each of its windows
   * (Laravel in front: PHP's, while Mariner stays up)
   */
  memory?: string
  /** The kinds of the CPU and latency metrics (`cpu`/`http`; Laravel's `laravel`, compared only with its PHP) */
  cpuKind: Kind
  latencyKind: Kind
  /** The ramp: from, to (views/s), how long (ms) */
  ramp: { from: number; to: number; ms: number }
  /**
   * The connections a view makes between the stack's servers, counted in the CPU window by a party's preloaded counter
   * (lib/connections.ts; `{id}.connections`, new ones a view): the ones it `accepted` (Laravel in front: PHP's render
   * calls to Mariner) or `opened` (Mariner in front: its calls to nginx). `expected` a view: from 0.1 (CHURN), each
   * holds a port in TIME_WAIT once closed, so the CPU window waits for its ports and the ramp is capped (capOf); the
   * ramp goes by the larger of it and what the window counted
   */
  connections?: { party: string; count: 'accepted' | 'opened'; what: string; expected: number }
  /** Whether the knee is gated (not at 8 workers: k6 and the site want cores too) */
  gateKnee: boolean
  /** Answers at once when nothing is still busy (the slowest of its probes, ms) */
  probe: () => Promise<number>
  /** What a view sends the browser, bytes (recorded as `{id}.bytes`) */
  bytes?: number
  /**
   * The views' p95 too (`.fixed.p95`, and `.fixed.ttfb.p95` for a view with `ttfb`), and the main party's peak memory
   * (`{id}.peak`, MB: macOS's peak physical footprint of its processes, lib/rusage.py, after the window): a backend's
   * scenario (scenarios/backends.ts)
   */
  detail?: boolean
  /** Why views failed, from the servers' logs (nginx's last error) */
  why?: () => string
  /**
   * The party whose island renders a view caused are counted in the CPU window (`{id}.renders`, renders a view): its
   * processes preload the counter with BENCH_COUNT_RENDERS (servers/connections.mjs): the cached scenarios
   */
  renders?: string
}

/** What a part of the scenario costs in the budget, besides its own windows (k6's start, the settling) */
export const PART_OVERHEAD = 1.5

/** Waits until `probe` answers within `within` ms `times` in a row (at most `timeout` ms); whether it did */
export const settled = async (
  probe: () => Promise<number>,
  within: number,
  { pause = 150, times = 1, timeout = 5000 }: { pause?: number; times?: number; timeout?: number } = {},
) => {
  await sleep(pause)
  const until = Date.now() + timeout
  let row = 0
  while (Date.now() < until) {
    const took = await probe().catch(() => Infinity)
    row = took <= within ? row + 1 : 0
    if (row >= times) return true
    await sleep(row ? 50 : 100)
  }
  return false
}

const settle = async (context: ScenarioContext, target: LoadTarget, timeout: number, what: string) => {
  const started = performance.now()
  const ok = await settled(target.probe, 25, { times: 3, timeout: Math.max(1000, timeout) })
  const seconds = (performance.now() - started) / 1000
  if (!ok) context.log(`    ⚠ not settled ${what} in ${seconds.toFixed(0)} s (its probes still slow)`)
  else if (seconds > 2) context.log(`    settled ${what} in ${seconds.toFixed(1)} s`)
}

const plan = (target: LoadTarget, scenarios: K6Plan['scenarios'], extra: Partial<K6Plan> = {}): K6Plan => ({
  base: `http://localhost:${target.port}`,
  views: { view: target.view },
  scenarios,
  viewOf: Object.fromEntries(Object.keys(scenarios).map((name) => [name, 'view'])),
  ...extra,
})

const statsLine = (stats: ViewStats) =>
  `${stats.views} views, p50 ${stats.p50.toFixed(1)} ms, p99 ${stats.p99.toFixed(1)} ms` +
  (stats.ttfb ? ` (first byte p50 ${stats.ttfb.p50.toFixed(1)}, p99 ${stats.ttfb.p99.toFixed(1)})` : '') +
  (stats.failed ? `, ${stats.failed} failed` : '') +
  (stats.dropped ? `, ${stats.dropped} not sent (no VU free)` : '')

/** Whether views at a fixed rate kept the SLO (else what they measured is an overload) */
const kept = (stats: ViewStats) =>
  stats.views > 0 && stats.failed <= stats.views * SLO.errors && stats.p99 <= SLO.p99 && stats.dropped === 0

/** Runs a load scenario's parts on a target whose servers are up */
export const runLoad = async (context: ScenarioContext, target: LoadTarget) => {
  if (context.profile) return profileWindow(context, target)
  const { parts, signal } = context
  await settle(context, target, 10_000, 'before it')
  signal.throwIfAborted()
  const expected = target.connections?.expected ?? 0
  let perView = expected
  if (parts.has('cpu')) perView = Math.max(expected, (await cpuWindow(context, target)) ?? 0)
  signal.throwIfAborted()
  if (parts.has('verify')) await verify(context, target)
  signal.throwIfAborted()
  if (parts.has('ramp')) {
    await settle(context, target, 5000, 'before the ramp')
    signal.throwIfAborted()
    await rampKnee(context, target, perView)
    await settle(context, target, Math.min(context.durations.cool, context.left()), 'after the ramp')
  }
}

/**
 * The connections this run's own windows and ramps opened and closed (counted, or expected), each holding a port in
 * TIME_WAIT until `until`: what the ports' room goes by where the system does not list its sockets (timeWaits)
 */
const held: Array<{ until: number; count: number }> = []

/** Notes `count` connections just opened and closed by the stack (a churning window or ramp) */
const noteChurn = (count: number) => {
  if (count >= 1) held.push({ until: performance.now() + (networkLimits().timeWait ?? 30) * 1000, count })
}

/**
 * Ports free on the machine now: the ephemeral range less what TIME_WAIT holds (netstat's list, else this run's own
 * notes) and PORTS_SPARE
 */
const portsRoom = async () => {
  const waiting = await timeWaits()
  const now = performance.now()
  const own = held.filter((entry) => entry.until > now).reduce((sum, entry) => sum + entry.count, 0)
  return (networkLimits().ports ?? 16_384) - (waiting.listed ? waiting.total : own) - PORTS_SPARE
}

/** Waits (at most `wait` ms) until `needed` ports are free; says so when it had to */
const portsFor = async (context: ScenarioContext, needed: number, wait: number, what: string) => {
  const started = performance.now()
  const first = await portsRoom()
  let room = first
  while (room < needed && performance.now() - started < wait) {
    await sleep(1000)
    room = await portsRoom()
  }
  const seconds = (performance.now() - started) / 1000
  if (seconds >= 1)
    context.log(
      `    ports  waited ${seconds.toFixed(0)} s for ${what} (${Math.round(needed)} connections; ${first} free → ${room})`,
    )
}

/**
 * The views a window needs for its instructions per view to be gated: fewer carry the server's idle work (timers, the
 * state reread once a second) over too few views (the heavy page's 225 at 15 views/s: client-warm's 4.7 to 6.1 M in four
 * runs). The heavy page's CPU per view is gated still
 */
const INSTRUCTIONS_VIEWS = 1000

/** Connections a view opens from here: a port held in TIME_WAIT each once closed (the ports waited for, the ramp capped) */
const CHURN = 0.1

/**
 * The warm-up and the CPU window at the page's fixed rate; the connections a view opened to the target's server, when
 * it names one and they could be counted
 */
const cpuWindow = async (context: ScenarioContext, target: LoadTarget) => {
  const { durations, record, log, signal } = context
  const { id, rate, connections } = target
  if (connections && connections.expected >= CHURN) {
    const needed = (rate * (durations.warmup + durations.window) * connections.expected) / 1000
    await portsFor(context, needed, 30_000, 'the CPU window')
  }
  await runK6(plan(target, { warm: fixedRate(rate, durations.warmup) }), { signal })
  const parties = target.parties()
  const roots = parties.map((party) => party.pids)
  const before = await processTreesCpu(roots)
  // The counters (instructions, the performance cores' share), where macOS gives them
  const countersBefore = await processTreesUsage(roots)
  const counted = connections && parties.find((party) => party.name === connections.party)?.pids
  const connectionsBefore = counted && (await connectionCounts(counted))
  const rendering = target.renders ? parties.find((party) => party.name === target.renders)?.pids : undefined
  const rendersBefore = rendering && (await connectionCounts(rendering))
  const result = await runK6(plan(target, { window: fixedRate(rate, durations.window) }), { signal })
  const after = await processTreesCpu(roots)
  const countersAfter = countersBefore && (await processTreesUsage(roots))
  const connectionsAfter = counted && connectionsBefore && (await connectionCounts(counted))
  const rendersAfter = rendering && rendersBefore && (await connectionCounts(rendering))
  const renders = rendersBefore && rendersAfter ? rendersAfter.renders - rendersBefore.renders : undefined
  const stats = result.scenarios.window!
  const views = Math.max(1, stats.views)
  const clean = kept(stats)
  // Every reading of the window carries its rate: another rate's is not compared with it
  const at = (metric: Omit<Metric, 'value'>) => ({ ...metric, rate })
  const cpu = parties.map((party, index) => ({ name: party.name, ms: after[index]!.cpuMs - before[index]!.cpuMs }))
  const total = cpu.reduce((sum, party) => sum + party.ms, 0)
  // Gated where the window held enough CPU for ps's 10 ms steps, and the views kept the SLO
  for (const party of cpu)
    record(
      `${id}.cpu.${party.name}`,
      party.ms / views,
      at(metricOf(target.cpuKind, 'ms', 'lower', clean && party.name === target.main && party.ms >= 200)),
    )
  record(`${id}.cpu.total`, total / views, at(metricOf(target.cpuKind, 'ms', 'lower', false)))
  const usage =
    countersBefore && countersAfter
      ? parties.map((party, index) => {
          const [from, to] = [countersBefore[index]!, countersAfter[index]!]
          return {
            name: party.name,
            usage: {
              cpuMs: to.cpuMs - from.cpuMs,
              pCpuMs: to.pCpuMs - from.pCpuMs,
              instructions: to.instructions - from.instructions,
              cycles: to.cycles - from.cycles,
              // The most it held in its life: a fresh server's peak under this window's load (and its warm-up)
              peakBytes: to.peakBytes,
            },
          }
        })
      : undefined
  // Millions of instructions a view: gated for the main party where the views kept the SLO and were at least
  // INSTRUCTIONS_VIEWS (another machine, CPU or Node compares none: compare.ts)
  for (const party of usage ?? [])
    record(
      `${id}.instructions.${party.name}`,
      party.usage.instructions / views / 1e6,
      at(
        metricOf(
          'instructions',
          'M',
          'lower',
          clean && party.name === target.main && stats.views >= INSTRUCTIONS_VIEWS,
        ),
      ),
    )
  const perView =
    connections && connectionsBefore && connectionsAfter
      ? (connectionsAfter[connections.count] - connectionsBefore[connections.count]) / views
      : undefined
  if (perView !== undefined)
    record(`${id}.connections`, perView, at(metricOf(target.cpuKind, 'conn/view', 'lower', false)))
  if (renders !== undefined)
    record(`${id}.renders`, renders / views, at(metricOf(target.cpuKind, 'renders/view', 'lower', false)))
  context.onWindow?.({
    id,
    rate,
    views: stats.views,
    cpu: Object.fromEntries(cpu.map((party) => [party.name, party.ms])),
    main: target.main,
    ...(target.memory && { memory: target.memory }),
    p50: stats.p50,
    p95: stats.p95,
    p99: stats.p99,
    ...(stats.ttfb && { ttfb: stats.ttfb }),
    failed: stats.failed,
    kept: clean,
    ...(usage && { usage: Object.fromEntries(usage.map((party) => [party.name, party.usage])) }),
    ...(renders !== undefined && { renders }),
  })
  const main = parties.findIndex((party) => party.name === target.main)
  record(`${id}.rss`, after[main]!.rssKb / 1024, at(metricOf(target.cpuKind, 'MB', 'lower', false)))
  record(`${id}.fixed.p50`, stats.p50, at(ms(target.latencyKind, clean)))
  if (target.detail) record(`${id}.fixed.p95`, stats.p95, at(ms(target.latencyKind, false)))
  record(`${id}.fixed.p99`, stats.p99, at(ms(target.latencyKind, false)))
  if (stats.ttfb) {
    record(`${id}.fixed.ttfb.p50`, stats.ttfb.p50, at(ms(target.latencyKind, clean)))
    if (target.detail) record(`${id}.fixed.ttfb.p95`, stats.ttfb.p95, at(ms(target.latencyKind, false)))
    record(`${id}.fixed.ttfb.p99`, stats.ttfb.p99, at(ms(target.latencyKind, false)))
  }
  const peak = usage?.find((party) => party.name === target.main)?.usage.peakBytes
  if (target.detail && peak)
    record(`${id}.peak`, peak / 1024 / 1024, at(metricOf(target.cpuKind, 'MB', 'lower', false)))
  if (target.bytes !== undefined) record(`${id}.bytes`, target.bytes, metricOf('size', 'B', 'lower', false))
  const instructions = usage?.find((party) => party.name === target.main)?.usage.instructions
  log(
    `    cpu    ${rate} views/s: ${cpu.map((party) => `${party.name} ${(party.ms / views).toFixed(3)}`).join(' + ')}` +
      `${cpu.length > 1 ? ` = ${(total / views).toFixed(3)}` : ''} ms/view` +
      `${instructions === undefined ? '' : ` · ${target.main} ${(instructions / views / 1e6).toFixed(2)} M instructions/view`}` +
      (renders === undefined ? '' : ` · ${(renders / views).toFixed(3)} island renders/view`) +
      ` · RSS ${(after[main]!.rssKb / 1024).toFixed(0)} MB` +
      (target.detail && peak ? ` (peak ${(peak / 1024 / 1024).toFixed(1)} MB)` : '') +
      ` · ${statsLine(stats)}${clean ? '' : ' ✗ not kept at this rate: not gated'}${clean ? '' : whyOf(target)}`,
  )
  // A churning stack's connections, the warm-up's too, hold their ports a while
  const churn = Math.max(connections?.expected ?? 0, perView ?? 0)
  if (churn >= CHURN) noteChurn((churn * rate * (durations.warmup + durations.window)) / 1000)
  if (connections && perView !== undefined) {
    const more = perView >= Math.max(CHURN, connections.expected * 1.5)
    log(
      `    conns  ${perView.toFixed(3)} new connections a view, ${connections.what} (${connections.expected} expected)` +
        (more ? ` ⚠ more than expected: the ramp is capped for them` : ''),
    )
  }
  return perView
}

const whyOf = (target: LoadTarget) => {
  const why = target.why?.()
  return why ? `\n      ${why}` : ''
}

/** The verify's rate: this share of the baseline's knee (a clean run keeps it; a slower server does not) */
export const VERIFY_FRACTION = 0.7

/** A short window at VERIFY_FRACTION of the baseline's knee on this machine: a check, retried once after settling */
const verify = async (context: ScenarioContext, target: LoadTarget) => {
  const { baseline, durations, log, signal } = context
  const knee = baseline?.[`${target.id}.knee`]?.value
  if (knee === undefined) {
    log(`    verify no baseline knee on this machine (pnpm bench:update): not verified`)
    return
  }
  const rate = Math.max(1, Math.round(knee * VERIFY_FRACTION * 10) / 10)
  const once = async () => {
    const result = await runK6(
      plan(target, {
        warm: fixedRate(rate, 2000),
        verify: fixedRate(rate, durations.verify, 2000),
      }),
      { signal },
    )
    return result.scenarios.verify!
  }
  let stats = await once()
  let retried = false
  if (!kept(stats)) {
    await settle(context, target, 5000, 'before the second try')
    stats = await once()
    retried = true
  }
  const pass = kept(stats)
  const why = pass
    ? undefined
    : stats.failed > stats.views * SLO.errors
      ? `${stats.failed} of ${stats.views} failed`
      : stats.dropped
        ? `${stats.dropped} views not sent`
        : `p99 ${stats.p99.toFixed(1)} ms`
  context.check({
    id: target.id,
    pass,
    rate,
    baseline: knee,
    p50: Math.round(stats.p50 * 10) / 10,
    p99: Math.round(stats.p99 * 10) / 10,
    ...(why && { why }),
    ...(retried && { retried }),
  })
  log(
    `    verify ${rate} views/s (${VERIFY_FRACTION} × the baseline's knee ${Math.round(knee)}): ${statsLine(stats)} ` +
      `${pass ? '✓' : `✗ ${why}`}${retried ? ' (second try)' : ''}`,
  )
}

/** A ramp whose views open connections (CHURN or more a view: Laravel in front before PHP 8.5) stops after this many */
export const CONNECTION_CAP = 12_000
/** Ephemeral ports kept free of the cap (k6's own connections, the other servers') */
const PORTS_SPARE = 600

/**
 * The views a ramp may send when each opens `perView` connections that then hold a port in TIME_WAIT: CONNECTION_CAP's
 * worth, waiting (as long as the budget allows, at most 30 s) for the ports the scenario's own windows left held, else
 * fewer
 */
const capOf = async (context: ScenarioContext, perView: number, rampMs: number) => {
  const started = performance.now()
  const first = await portsRoom()
  let room = first
  const wait = Math.min(30_000, context.left() - rampMs - context.durations.cool - 5000)
  while (room < CONNECTION_CAP && performance.now() - started < wait) {
    await sleep(1000)
    room = await portsRoom()
  }
  const connections = Math.max(1000, Math.min(CONNECTION_CAP, room))
  const waited = (performance.now() - started) / 1000
  return { views: Math.floor(connections / perView), connections, waited, first }
}

/** The ramp and its knee; `perView` the connections a view opens (the target's guess, or the CPU window's count if more) */
const rampKnee = async (context: ScenarioContext, target: LoadTarget, perView: number) => {
  const { log, record, signal, quick } = context
  const { id } = target
  const { from, to, ms: rampMs } = target.ramp
  const cap = perView >= CHURN ? await capOf(context, perView, rampMs) : undefined
  const rateAt = (bucket: number) => from + ((to - from) * Math.min(rampMs, bucket * 1000)) / rampMs
  const count = Math.ceil(rampMs / 1000)
  // A bucket can stop the run once it should hold 20 views: one slow view in a smaller one is no overload
  let abortFrom = 0
  while (abortFrom < count && rateAt(abortFrom) < 20) abortFrom++
  const result: K6Result = await runK6(
    plan(
      target,
      { ramp: ramp(from, to, rampMs) },
      {
        buckets: { scenario: 'ramp', ms: 1000, count, abortBad: 0.5, abortFrom },
        ...(cap && { cap: { scenario: 'ramp', views: cap.views } }),
      },
    ),
    { signal },
  )
  const stats = result.scenarios.ramp!
  if (perView >= CHURN) noteChurn(stats.views * perView)
  const reached = result.stopped ? rateAt(result.buckets.length) : to
  const knee = kneeOf(result.buckets, rateAt, reached)
  const capacity = { unit: 'views/s', better: 'higher', kind: 'capacity' } as const
  record(`${id}.knee`, knee.rate, { ...capacity, gate: target.gateKnee && !knee.bound && !knee.below && !quick })
  if (knee.before) {
    record(`${id}.knee.p50`, knee.before.p50, ms('capacity', false))
    record(`${id}.knee.p99`, knee.before.p99, ms('capacity', false))
  }
  context.knee(id, { rate: knee.rate, bound: knee.bound, ...(knee.below && { below: true }) })
  const share = (value: number) => `${(value * 100).toFixed(value < 0.01 ? 2 : 1)}%`
  log(
    `    ramp   ${Math.round(from)} → ${Math.round(to)} views/s over ${(rampMs / 1000).toFixed(0)} s` +
      (cap
        ? ` (capped at ${cap.views} views, ${cap.connections} connections${cap.waited >= 1 ? `, after ${cap.waited.toFixed(0)} s for ports` : ''})`
        : '') +
      `: ${(result.ms / 1000).toFixed(0)} s, ${stats.views} views, k6 at most ${result.vus} VUs` +
      (stats.dropped ? `, ${stats.dropped} not sent` : '') +
      (result.stopped ? `, stopped (${result.stopped})` : ''),
  )
  log(
    `    knee   ${knee.bound ? '≥ ' : knee.below ? '≤ ' : ''}${Math.round(knee.rate)} views/s` +
      (knee.at
        ? ` (${knee.why}: ${share(knee.at.slow)} over ${SLO.p99} ms, ${share(knee.at.failed)} failed of ${knee.at.views}` +
          `${knee.below ? ": the ramp's first window, an upper bound (the next ramp starts lower)" : ''})`
        : knee.bound
          ? result.stopped === 'cap'
            ? ': the connection cap came first (TIME_WAIT: see the README), a lower bound'
            : ": no window broke the SLO up to the ramp's end, a lower bound (the next ramp goes higher)"
          : '') +
      (knee.before ? ` · before it p50 ${knee.before.p50.toFixed(1)} ms, p99 ${knee.before.p99.toFixed(1)} ms` : '') +
      (knee.why === 'errors' ? whyOf(target) : ''),
  )
  return knee
}

const PROFILE_DIR = path.join(BENCH_DIR, 'results/profiles')

/** Waits until the agent wrote its `{dir}/{name}-{role}-{pid}.{suffix}` file for every pid; whether it did in time */
const agentWrote = async (dir: string, name: string, pids: number[], suffix: string, timeout: number) => {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    const names = fs.readdirSync(dir).filter((file) => file.startsWith(`${name}-`))
    if (pids.every((pid) => names.some((file) => file.endsWith(`-${pid}.${suffix}`)))) return true
    await sleep(100)
  }
  return false
}

/** Where a profiled server's files go: `{dir}/{cell}-…` (default results/profiles/, the scenario's id) */
const profilePlace = (context: ScenarioContext, id: string) => ({
  dir: context.profile?.dir ?? PROFILE_DIR,
  cell: context.profile?.cell ?? id,
})

/** Where a scenario's profile goes (its server started with the agent writes there), its earlier files removed */
export const profileTarget = (context: ScenarioContext, id: string) => {
  const { dir, cell } = profilePlace(context, id)
  fs.mkdirSync(dir, { recursive: true })
  for (const file of fs.readdirSync(dir)) if (file.startsWith(`${cell}-`)) fs.rmSync(path.join(dir, file))
  return { dir, cell, intervalUs: context.profile!.intervalUs }
}

/**
 * `--profile <scenario>`: its warm-up, then its CPU window at the page's fixed rate with every process of Mariner's
 * server profiled (lib/profile-agent.mjs, preloaded when the scenario started its server: SIGUSR2 starts and stops it),
 * then the functions by self time and the event loops. No metric comes from a profiled run
 */
const profileWindow = async (context: ScenarioContext, target: LoadTarget) => {
  const { durations, log, signal } = context
  const { dir, cell } = profilePlace(context, target.id)
  const roots = target.parties().find((party) => party.name === target.main)!.pids
  await settle(context, target, 10_000, 'before it')
  await runK6(plan(target, { warm: fixedRate(target.rate, durations.warmup) }), { signal })
  const pids = treeOf(await processTable(), roots).map((row) => row.pid)
  for (const pid of pids) process.kill(pid, 'SIGUSR2')
  if (!(await agentWrote(dir, cell, pids, 'started', 5000)))
    throw new Error(`--profile ${target.id}: the profiling agent did not start in every process (${pids.join(', ')})`)
  const result = await runK6(plan(target, { window: fixedRate(target.rate, durations.window) }), { signal })
  for (const pid of pids) process.kill(pid, 'SIGUSR2')
  const stats = result.scenarios.window!
  log(`    profiled ${target.rate} views/s: ${statsLine(stats)}`)
  if (!(await agentWrote(dir, cell, pids, 'loop.json', 30_000)))
    throw new Error(`--profile ${target.id}: not every process wrote its profile in 30 s`)
  const files = fs
    .readdirSync(dir)
    .filter((file) => file.startsWith(`${cell}-`) && file.endsWith('.cpuprofile'))
    .map((file) => path.join(dir, file))
  const summary = summarizeProfiles(files, { views: stats.views })
  fs.writeFileSync(path.join(dir, `${cell}-summary.json`), `${JSON.stringify(storedSummary(summary), null, 2)}\n`)
  if (context.onProfile) return context.onProfile(summary)
  for (const line of profileLines(summary)) log(line)
  log(
    `  ${files.length} profile${files.length > 1 ? 's' : ''} in ${path.relative(process.cwd(), dir)}/${cell}-*: ` +
      `VS Code opens the .cpuprofile and .heapprofile files (its profile viewers), so does https://www.speedscope.app ` +
      `(the CPU); ${cell}-summary.json has the tables`,
  )
}

/** A load scenario's expected time and its worst case, s */
export const loadEstimate = (
  durations: ScenarioContext['durations'],
  parts: ScenarioContext['parts'],
  { start = 2, rampMs = durations.ramp }: { start?: number; rampMs?: number } = {},
) => {
  let s = start + 1
  let max = start + 10
  if (parts.has('cpu')) {
    s += (durations.warmup + durations.window) / 1000 + 2 * PART_OVERHEAD
    max += (durations.warmup + durations.window) / 1000 + 2 * PART_OVERHEAD
  }
  if (parts.has('verify')) {
    s += (durations.verify + 2000) / 1000 + PART_OVERHEAD
    max += 2 * ((durations.verify + 2000) / 1000 + PART_OVERHEAD)
  }
  if (parts.has('ramp')) {
    // The run stops a little past the knee: about two thirds of the ramp when the ceiling is twice the knee
    s += (rampMs / 1000) * 0.65 + PART_OVERHEAD + 3
    max += rampMs / 1000 + PART_OVERHEAD + durations.cool / 1000
  }
  return { s, max }
}
