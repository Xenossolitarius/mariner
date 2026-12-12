import type { Check, Kind, Metric } from './compare'
import type { Durations } from './config'
import type { Usage } from './cpu'
import type { ProfileSummary } from './profile'
import { round } from './stats'

// The bench is a list of scenarios: one mode, one page, one worker count or PHP setup each, with a budget (2 minutes:
// past it a scenario is stopped, marked `timed out`, and the run goes on). A load scenario (lib/load-scenario.ts) has
// parts: its servers started or reused, a warm-up and the CPU window at the page's fixed rate, the verify (the fast
// check's), the capacity ramp and a cool-down. The servers live in a pool: a scenario names the ones it uses, the
// runner stops the others before it starts (scenarios are listed so that neighbours share theirs)

/** The parts of a load scenario a run asks for: the fast check's CPU window (and verify), or everything */
export type Part = 'cpu' | 'verify' | 'ramp'

export type ScenarioContext = {
  durations: Durations
  quick: boolean
  /** In-process rounds */
  rounds: number
  /** This run writes the baseline */
  update: boolean
  /** The parts to run (a scenario without parts runs whole) */
  parts: ReadonlySet<Part>
  /** The baseline's metrics from this machine (the verify's knees, the ramps' ceilings) */
  baseline?: Record<string, Metric>
  /** The last knee each scenario found here (results/known.json), when the baseline has none */
  known: Record<string, { knee: number; bound?: boolean; below?: boolean }>
  /**
   * `--profile`: profile this scenario's CPU window instead of measuring it (every server process of it); `dir` and
   * `cell` where the files go (default results/profiles/, the scenario's id)
   */
  profile?: { intervalUs: number; dir?: string; cell?: string }
  /** The CPU window's rate in place of the page's fixed rate, views/s (`bench:ab`: one rate for every setup of a page) */
  rate?: number
  /**
   * Measure the first byte of every view, a buffered page's too (`bench:pairs`: two setups compared measure alike;
   * Laravel's scenarios take it)
   */
  firstByte?: boolean
  /** `bench:ab`: the build whose CLI runs Mariner's server (its own pool key: `mariner:w1:before`) */
  variant?: Variant
  /** Each CPU window's measurement as it ends (`bench:ab`) */
  onWindow?: (window: WindowMeasure) => void
  /** A profiled window's summary, in place of printing it (`bench:ab --profile`) */
  onProfile?: (summary: ProfileSummary) => void
  /** The budget: aborted when the scenario's time is up (k6 is stopped, the scenario ends with what it has) */
  signal: AbortSignal
  /** ms left in the budget */
  left: () => number
  servers: ServerPool
  log: (line: string) => void
  record: (id: string, value: number, metric: Omit<Metric, 'value'>) => void
  check: (check: Check) => void
  /** A knee this scenario found: kept for the next run's ramp (results/known.json) */
  knee: (id: string, found: KneeFound) => void
}

/** A build of mariner-fe to run the servers under test with (`bench:ab`): the saved one or the package's own */
export type Variant = { name: 'before' | 'after'; cli: string }

/** One CPU window at a fixed rate: each party's CPU (ms, the whole window), the views and how they went */
export type WindowMeasure = {
  id: string
  rate: number
  views: number
  cpu: Record<string, number>
  /** The party whose CPU per view is the scenario's (Mariner's) */
  main: string
  /** The party whose peak memory `bench:pairs` compares, when not `main` (LoadTarget.memory) */
  memory?: string
  p50: number
  p95: number
  p99: number
  /** The first byte of the view's first part (a view with `ttfb`) */
  ttfb?: { p50: number; p95: number; p99: number }
  failed: number
  /** The views kept the SLO at this rate (else the window measured an overload) */
  kept: boolean
  /** Each party's counters over the window (macOS: instructions, cycles, the performance cores' CPU), when read */
  usage?: Record<string, Usage>
  /** The island renders the main party made in the window, when counted (LoadTarget.renders) */
  renders?: number
}

/** A knee as a run keeps it: `bound` a lower bound (no window broke the SLO), `below` an upper one (the first did) */
export type KneeFound = { rate: number; bound: boolean; below?: boolean }

export type Scenario = {
  id: string
  /** What it measures, one line */
  title: string
  /** The servers it uses (ServerPool keys): the runner stops every other one before it starts */
  servers: string[]
  /** Why it cannot run here (it is then skipped, with this note) */
  missing?: () => string | undefined
  /** It sends its load with k6 (skipped, with a note, where there is none) */
  k6?: boolean
  /** A load scenario (lib/load-scenario.ts): it runs the parts asked (the others run whole) */
  load?: boolean
  /** Its numbers do not depend on what else the machine does (the sizes): never held back or contaminated */
  steady?: boolean
  /** A load scenario's CPU window rate, views/s, when not its page's (`FIXED_RATE`): what `bench:pairs` takes too */
  rate?: number
  /** What it needs built first, once per run, outside its budget (the Nitro projects, the PHP stack's dir) */
  prepare?: (log: (line: string) => void) => Promise<void>
  /** Its expected time, s, for the parts asked (`--list`, the run's estimate); `max`: its worst case */
  estimate: (durations: Durations, parts: ReadonlySet<Part>) => { s: number; max: number }
  run: (context: ScenarioContext) => Promise<void>
}

/** Something a scenario started that the next ones may reuse */
export type Running = { stop: () => Promise<void> }

/** The servers kept between scenarios, by key (`mariner:w4`, `php`, `nitro:node`) */
export type ServerPool = {
  /** The server under `key`, started with `start` when it is not running */
  use: <T extends Running>(key: string, start: () => Promise<T>) => Promise<T>
  /** Stops every server whose key is not in `keys` */
  keep: (keys: readonly string[]) => Promise<void>
  /** Stops the server under `key` (a scenario that left it in a bad state) */
  drop: (key: string) => Promise<void>
}

export const createServerPool = (): ServerPool => {
  const running = new Map<string, Promise<Running>>()
  const stop = async (key: string) => {
    const server = running.get(key)
    running.delete(key)
    await server?.then((started) => started.stop()).catch(() => undefined)
  }
  return {
    use: async <T extends Running>(key: string, start: () => Promise<T>) => {
      let server = running.get(key) as Promise<T> | undefined
      if (!server) {
        server = start()
        running.set(key, server)
        // A start that failed is not kept
        server.catch(() => running.delete(key))
      }
      return server
    },
    keep: async (keys) => {
      for (const key of [...running.keys()]) if (!keys.includes(key)) await stop(key)
    },
    drop: stop,
  }
}

/** The metric helpers every scenario uses */
export const metricOf = (kind: Kind, unit: string, better: Metric['better'], gate: boolean) => ({
  unit,
  better,
  kind,
  gate,
})
export const ms = (kind: Kind, gate: boolean) => metricOf(kind, 'ms', 'lower', gate)

/** Records into `metrics`, refusing what is not a number */
export const recorder =
  (metrics: Record<string, Metric>) =>
  (id: string, value: number, metric: Omit<Metric, 'value'>): void => {
    if (!Number.isFinite(value)) throw new Error(`${id}: ${value} is no measurement`)
    metrics[id] = { value: round(value), ...metric }
  }

/** Whether a metric belongs to a scenario (its id, or `{scenario}.…`) */
export const ofScenario = (scenario: string, metric: string) => metric === scenario || metric.startsWith(`${scenario}.`)

/** `mariner.*.light.w1` → a test of ids (`*` any run of characters; a plain id matches itself and its prefix) */
export const idMatcher = (pattern: string) => {
  if (!pattern.includes('*')) return (id: string) => id === pattern || id.startsWith(`${pattern}.`)
  const parts = pattern.split('*').map((part) => RegExp.escape(part))
  const expression = new RegExp(`^${parts.join('.*')}$`)
  return (id: string) => expression.test(id)
}

/** `95 s`, `4 min`, `1 h 52 min` */
export const duration = (seconds: number) => {
  if (seconds < 120) return `${Math.round(seconds)} s`
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}
