import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { BENCH_DIR } from './config'

// The bench's HTTP load is k6's (bench/k6/views.js): one process per run, its plan a JSON file, its result
// handleSummary's JSON, which this module reads. A plan's scenarios are k6's own (`constant-arrival-rate` for a fixed
// rate, `ramping-arrival-rate` for a ramp; any number of them in one run, `startTime` to put them one after another);
// each runs one view. Pure parts (the plan's scenarios, the knee) are exported for the tests

const SCRIPT = path.join(BENCH_DIR, 'k6/views.js')

/** The service level a view is held to: p99 ≤ 100 ms per view, ≤ 0.1% failed */
export const SLO = { p99: 100, errors: 0.001 }

/** One request of a view: a 200 (or `status`) holding every `expect` mark, else the view failed */
export type ViewPart = {
  method?: 'GET' | 'POST'
  path: string
  headers?: Record<string, string>
  body?: string
  status?: number
  expect?: string[]
  /**
   * The path asked with `?v={n}` (`&v=` after a query), `n` drawn at random from 0 to `variants − 1` per view: a page
   * whose props vary over that many values (the cached scenarios' site)
   */
  variants?: number
}

/** A page view: its parts sent together; `ttfb`: the first part's first byte measured (a streamed page's) */
export type View = { parts: ViewPart[]; ttfb?: boolean }

/** A k6 scenario of the plan (k6's own options) */
type K6Scenario = Record<string, unknown> & { executor: string; exec: 'view' }

export type K6Plan = {
  /** `http://localhost:4978`: `localhost` is dialled at the address the server listens on (runK6) */
  base: string
  views: Record<string, View>
  scenarios: Record<string, K6Scenario>
  /** Scenario → the view it runs */
  viewOf: Record<string, string>
  /** The ramp's buckets of time (its views counted by when they were sent), and when a bucket stops the run */
  buckets?: { scenario: string; ms: number; count: number; abortBad?: number; abortFrom?: number }
  /** The run stops after this many views of the scenario */
  cap?: { scenario: string; views: number }
  /** Per request, `2s` */
  timeout?: string
}

/** A rate k6 takes: an integer per time unit (a slow rate per 10 s, so 15.6 views/s keeps its decimal) */
export const k6Rate = (rate: number) =>
  rate >= 100 || Number.isInteger(rate)
    ? { rate: Math.max(1, Math.round(rate)), timeUnit: '1s' }
    : { rate: Math.max(1, Math.round(rate * 10)), timeUnit: '10s' }

/** The VUs a rate needs: views in flight at `latency` ms each, at least a few, at most `max` (k6 keeps ~0.25 MB each) */
const vusFor = (rate: number, latency: number, max = 600) =>
  Math.min(max, Math.max(8, Math.ceil((rate * latency) / 1000)))

/** A fixed rate for `ms`, after `startTime` ms (k6 scenarios run at once unless told when) */
export const fixedRate = (rate: number, ms: number, startTime = 0): K6Scenario => ({
  executor: 'constant-arrival-rate',
  exec: 'view',
  ...k6Rate(rate),
  duration: `${Math.round(ms)}ms`,
  // A view in flight 500 ms at this rate before any is dropped: far past the SLO
  preAllocatedVUs: vusFor(rate, 100),
  maxVUs: vusFor(rate, 500),
  gracefulStop: '3s',
  ...(startTime > 0 && { startTime: `${Math.round(startTime)}ms` }),
})

/** A linear ramp from `from` to `to` views/s over `ms` */
export const ramp = (from: number, to: number, ms: number): K6Scenario => {
  const unit = to >= 100 ? 1 : 10
  return {
    executor: 'ramping-arrival-rate',
    exec: 'view',
    startRate: Math.max(1, Math.round(from * unit)),
    timeUnit: `${unit}s`,
    stages: [{ duration: `${Math.round(ms)}ms`, target: Math.max(1, Math.round(to * unit)) }],
    preAllocatedVUs: vusFor(to, 50),
    maxVUs: vusFor(to, 250),
    gracefulStop: '2s',
  }
}

/** A scenario's views */
export type ViewStats = {
  views: number
  p50: number
  p95: number
  p99: number
  max: number
  failed: number
  slow: number
  /** The first part's first byte, for a view with `ttfb` */
  ttfb?: { p50: number; p95: number; p99: number }
  /** Views k6 could not start in time (no VU free): a client that fell behind, or a server far past its knee */
  dropped: number
}

/** One bucket of the ramp */
export type Bucket = { views: number; failed: number; slow: number; p50: number; p99: number }

export type K6Result = {
  scenarios: Record<string, ViewStats>
  buckets: Bucket[]
  /** How long the run lasted, ms (shorter than planned when it stopped early) */
  ms: number
  /** Why it stopped early: a bucket past `abortBad`, the view cap, the caller's signal */
  stopped?: 'overload' | 'cap' | 'signal'
  /** The VUs k6 had at most */
  vus: number
}

type Values = Record<string, number>
type Summary = { state: { testRunDurationMs: number }; metrics: Record<string, { values: Values } | undefined> }

const values = (summary: Summary, name: string): Values => summary.metrics[name]?.values ?? {}
/** A Rate's true and false counts */
const counts = (summary: Summary, name: string) => {
  const of = values(summary, name)
  return { yes: of.passes ?? 0, all: (of.passes ?? 0) + (of.fails ?? 0) }
}

/** Reads handleSummary's JSON (pure) */
export const readSummary = (summary: Summary, plan: K6Plan): Omit<K6Result, 'stopped'> => {
  const scenarios: Record<string, ViewStats> = {}
  for (const name of Object.keys(plan.scenarios)) {
    const ms = values(summary, `view_ms{scenario:${name}}`)
    const failed = counts(summary, `view_failed{scenario:${name}}`)
    const slow = counts(summary, `view_slow{scenario:${name}}`)
    const ttfb = values(summary, `view_ttfb{scenario:${name}}`)
    scenarios[name] = {
      views: failed.all,
      p50: ms.med ?? 0,
      p95: ms['p(95)'] ?? 0,
      p99: ms['p(99)'] ?? 0,
      max: ms.max ?? 0,
      failed: failed.yes,
      slow: slow.yes,
      ...(plan.views[plan.viewOf[name]!]?.ttfb && {
        ttfb: { p50: ttfb.med ?? 0, p95: ttfb['p(95)'] ?? 0, p99: ttfb['p(99)'] ?? 0 },
      }),
      dropped: values(summary, `dropped_iterations{scenario:${name}}`).count ?? 0,
    }
  }
  const buckets: Bucket[] = []
  for (let index = 0; index < (plan.buckets?.count ?? 0); index++) {
    const ms = values(summary, `view_ms{b:${index}}`)
    const failed = counts(summary, `view_failed{b:${index}}`)
    buckets.push({
      views: failed.all,
      failed: failed.yes,
      slow: counts(summary, `view_slow{b:${index}}`).yes,
      p50: ms.med ?? 0,
      p99: ms['p(99)'] ?? 0,
    })
  }
  while (buckets.length && buckets.at(-1)!.views === 0) buckets.pop()
  return {
    scenarios,
    buckets,
    ms: summary.state.testRunDurationMs,
    vus: values(summary, 'vus_max').max ?? values(summary, 'vus_max').value ?? 0,
  }
}

/** Whether something listens on `host`:`port` */
const listensOn = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect({ host, port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })

/**
 * A `localhost` base as k6 dials it: Node's servers listen on `localhost` as the system resolves it (on macOS `::1`
 * only), while Go resolves it to 127.0.0.1 first; so the address that answers, and the Host header kept as `localhost`
 */
const dialled = async (base: string) => {
  const url = new URL(base)
  if (url.hostname !== 'localhost') return { base, host: undefined }
  const port = Number(url.port || 80)
  const address = (await listensOn('::1', port)) ? '[::1]' : '127.0.0.1'
  return { base: `${url.protocol}//${address}:${port}`, host: url.host }
}

let version: string | null | undefined

/** k6's version line, or null when there is no k6 on the PATH */
export const k6Version = () => {
  if (version !== undefined) return version
  try {
    version = execFileSync('k6', ['version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim()
      .split('\n')[0]!
  } catch {
    version = null
  }
  return version
}

/** Why the HTTP scenarios cannot run here (they are then skipped, with this note) */
export const k6Missing = () =>
  k6Version() ? undefined : 'no k6 on the PATH (brew install k6, or https://grafana.com/docs/k6/latest/set-up/)'

/** k6's exit codes: 99 a threshold crossed (the per-bucket aborts), 108 the script stopped it (the cap) */
const STOPPED: Record<number, K6Result['stopped']> = { 99: 'overload', 108: 'cap' }

/**
 * Runs a plan: one k6 process, its result read from handleSummary's file. `signal` stops it (SIGINT: k6 ends the run
 * and still writes the summary). Fails with k6's last lines when it fails or writes nothing
 */
/** The k6 processes running: killed when the runner exits (Ctrl+C), so none goes on loading a server */
const running = new Set<ReturnType<typeof spawn>>()
process.once('exit', () => {
  for (const child of running) child.kill('SIGKILL')
})

/**
 * Runs a plan; its result. A signal that aborts (the scenario's budget) stops k6 and rejects with its reason: what a
 * cut-short window measured is not a measurement
 */
export const runK6 = async (plan: K6Plan, { signal }: { signal?: AbortSignal } = {}): Promise<K6Result> => {
  if (!k6Version()) throw new Error(k6Missing())
  signal?.throwIfAborted()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-bench-k6-'))
  const planFile = path.join(dir, 'plan.json')
  const outFile = path.join(dir, 'summary.json')
  const { base, host } = await dialled(plan.base)
  fs.writeFileSync(planFile, JSON.stringify({ timeout: '2s', slow: SLO.p99, ...plan, base, host }))
  try {
    const child = spawn('k6', ['run', '--quiet', '--no-usage-report', '--no-color', SCRIPT], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, BENCH_PLAN: planFile, BENCH_OUT: outFile, K6_NO_USAGE_REPORT: 'true' },
    })
    running.add(child)
    child.once('exit', () => running.delete(child))
    let output = ''
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-8192)
    }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    let interrupted = false
    const stop = () => {
      interrupted = true
      child.kill('SIGINT')
      // k6 ends a run within its graceful stop; after that, it is stuck
      setTimeout(() => child.kill('SIGKILL'), 8000).unref()
    }
    signal?.addEventListener('abort', stop, { once: true })
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (exitCode) => resolve(exitCode))
    })
    signal?.removeEventListener('abort', stop)
    if (interrupted) signal?.throwIfAborted()
    if (!fs.existsSync(outFile) || (code !== 0 && !STOPPED[code ?? -1] && !interrupted))
      throw new Error(`k6 exited with ${code}:\n${output.trim().split('\n').slice(-12).join('\n')}`)
    const summary = JSON.parse(fs.readFileSync(outFile, 'utf8')) as Summary
    const result = readSummary(summary, plan)
    const stopped = interrupted ? 'signal' : STOPPED[code ?? 0]
    return { ...result, ...(stopped && { stopped }) }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** The knee of a ramp: where its views first broke the SLO, and how they did just before */
export type Knee = {
  /** The rate offered at the start of the first window that broke the SLO, views/s; the ceiling when none did */
  rate: number
  /** No window broke it: the server kept up to the end of the ramp (`rate` is a lower bound) */
  bound: boolean
  /** The ramp's first window broke it: the knee is at or under `rate` (an upper bound; the next ramp starts lower) */
  below?: boolean
  /** What broke it: `p99` (more than 1% of the window's views over 100 ms), `errors` (more than 0.1% failed) */
  why?: 'p99' | 'errors'
  /** The window before it: its views' p50 and p99 (the buckets' views-weighted median and their highest p99), ms */
  before?: { p50: number; p99: number; views: number }
  /** The first failing window's slow and failed shares */
  at?: { slow: number; failed: number; views: number }
}

/** A window: at least `minBuckets` buckets and `minViews` views (a slow ramp's windows are longer), at most `maxBuckets` */
export const WINDOW = { minBuckets: 2, minViews: 100, maxBuckets: 10 }

type Window = { from: number; to: number; views: number; failed: number; slow: number; p50: number; p99: number }

/** The window of buckets starting at `from` (or ending before `end`, `backward`), or undefined when there are too few */
const windowAt = (buckets: Bucket[], from: number, backward = false): Window | undefined => {
  let views = 0
  let failed = 0
  let slow = 0
  let weighted = 0
  let p99 = 0
  for (let count = 1; count <= WINDOW.maxBuckets; count++) {
    const index = backward ? from - count : from + count - 1
    const bucket = buckets[index]
    if (!bucket) return undefined
    views += bucket.views
    failed += bucket.failed
    slow += bucket.slow
    weighted += bucket.p50 * bucket.views
    p99 = Math.max(p99, bucket.p99)
    if (count >= WINDOW.minBuckets && views >= WINDOW.minViews)
      return {
        from: backward ? index : from,
        to: backward ? from - 1 : index,
        views,
        failed,
        slow,
        p50: views ? weighted / views : 0,
        p99,
      }
  }
  return undefined
}

/**
 * The knee (pure): sliding windows of about 2 s (at least 100 views: a slow ramp's are longer) over the ramp's buckets;
 * the first whose share of views over 100 ms passes 1% (its p99 over 100 ms) or whose failed share passes 0.1% is
 * the knee, at the rate offered when it began (`rateAt(bucket)`). None: the ramp's last rate, a lower bound. The first
 * window judged: the knee is at or under the ramp's start (`below`)
 */
export const kneeOf = (buckets: Bucket[], rateAt: (bucket: number) => number, ceiling: number): Knee => {
  let first: number | undefined
  for (let from = 0; from < buckets.length; from++) {
    const window = windowAt(buckets, from)
    // Too few views in MAX_BUCKETS (a slow ramp's start): judged later, in windows that hold enough
    if (!window && from + WINDOW.maxBuckets <= buckets.length) continue
    if (!window) break
    first ??= from
    const failedShare = window.failed / window.views
    const slowShare = window.slow / window.views
    if (failedShare <= SLO.errors && slowShare <= 0.01) continue
    const before = windowAt(buckets, from, true)
    return {
      rate: rateAt(from),
      bound: false,
      ...(from === first && { below: true }),
      why: failedShare > SLO.errors ? 'errors' : 'p99',
      ...(before && { before: { p50: before.p50, p99: before.p99, views: before.views } }),
      at: { slow: slowShare, failed: failedShare, views: window.views },
    }
  }
  const last = windowAt(buckets, buckets.length, true)
  return {
    rate: ceiling,
    bound: true,
    ...(last && { before: { p50: last.p50, p99: last.p99, views: last.views } }),
  }
}
