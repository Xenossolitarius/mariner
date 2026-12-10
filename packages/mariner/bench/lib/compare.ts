// The bench's regression model (pure: no I/O). A result file and the baseline hold the same metrics, each a
// scenario's (`{scenario}.…`, scenarios/index.ts); each metric has a kind, and each kind a tolerance: past it, a gated
// metric that got worse is a regression, one that got better is "faster". Changes under a floor never count (a 30 µs
// swing on a 0.1 ms answer is noise, not a regression). Another machine (CPU, cores, platform, Node's major) compares
// only sizes and ratios, which do not depend on it; Laravel's scenarios are compared only with the same PHP

export type Kind =
  | 'size'
  | 'in-process'
  | 'http'
  | 'browser'
  | 'dev'
  | 'laravel'
  | 'capacity'
  | 'cpu'
  | 'instructions'
  | 'ratio'
  | 'startup'
export type Better = 'lower' | 'higher'

export type Metric = {
  value: number
  unit: string
  better: Better
  kind: Kind
  /** Whether a change past the tolerance fails the run (p50s, throughput, sizes); p95/p99 are shown only */
  gate: boolean
  /** The fixed rate a CPU window measured it at, views/s: a reading at another rate is not compared */
  rate?: number
}

export type Machine = {
  cpu: string
  cores: number
  platform: string
  os: string
  arch: string
  node: string
  php: string | null
  /** The system's TCP limits a capacity runs into (absent in a baseline from before they were recorded) */
  network?: NetworkLimits
  /** What the processes outside the bench used when it started (3 s, % of one core, the busiest five) */
  foreign?: { cpu: number; top: Array<{ pid: number; name: string; cpu: number }> }
  /** The background the guard allowed for: `foreign` at the start, and the margin over it (% of one core) */
  background?: { cpu: number; margin: number }
  /** Memory when the run started, MB: the machine's, what is available (free, inactive, purgeable), swap in use */
  memory?: { total: number; available: number; swapUsed: number }
}

/**
 * The listen queue's cap (`kern.ipc.somaxconn`, `net.core.somaxconn`), how long a closed connection holds its port
 * (TIME_WAIT, s: 2 × `net.inet.tcp.msl` on macOS, 60 on Linux) and how many ports clients get (the ephemeral range);
 * null where the system would not say
 */
export type NetworkLimits = { somaxconn: number | null; timeWait: number | null; ports: number | null }

export type BenchFile = {
  version: 1
  machine: Machine
  date: string
  commit: string
  quick?: boolean
  rounds?: number
  /** Metric id (`{scenario}.what.stat`) → its value */
  metrics: Record<string, Metric>
  /** Each scenario the run had: how it ended and how long it took */
  scenarios?: Record<string, ScenarioRun>
  /** Scenarios skipped, and why */
  skipped?: Record<string, string>
  /** The run's checks (the verify's windows) */
  checks?: Check[]
  /** What the processes outside the bench used during each scenario, % of one core */
  foreign?: Record<string, number>
  /** The scenarios they went over the bound in (background + margin), and with what: not compared, not checked */
  contaminated?: Record<string, string>
  /** Each ramp's knee: a lower bound when no window broke the SLO before the ramp (or its connection cap) ended */
  knees?: Record<string, { rate: number; bound: boolean; below?: boolean }>
}

/** How a scenario ended: `timed out` past its budget (what it measured until then is kept), `failed` on an error */
export type ScenarioRun = { status: 'ok' | 'failed' | 'timed out'; s: number; estimate?: number; why?: string }

/** Whether a metric or a check belongs to a contaminated scenario (its own id, or `{scenario}.…`) */
export const contaminatedCell = (contaminated: Record<string, string> | undefined, id: string) =>
  !!contaminated && Object.keys(contaminated).some((cell) => id === cell || id.startsWith(`${cell}.`))

/** A check: a window at a share of the baseline's knee, which passes or not (no tolerance: the SLO) */
export type Check = {
  id: string
  pass: boolean
  /** The rate it ran at, views/s, and the baseline's capacity it is a fraction of */
  rate: number
  baseline: number
  p50: number
  p99: number
  /** Why it failed */
  why?: string
  /** It failed once and was run again */
  retried?: boolean
}

/** How far a metric may move before it counts, by kind (a fraction of the baseline's value) */
export const TOLERANCES: Record<Kind, number> = {
  size: 0.01,
  'in-process': 0.2,
  http: 0.25,
  browser: 0.35,
  dev: 0.5,
  laravel: 0.35,
  capacity: 0.4,
  cpu: 0.25,
  // Instructions a view (macOS's counters): the same work counts the same whichever core ran it. ±1–4% between runs
  // for most modes, ±7% for the cold ones (their files' I/O); a busy machine reads fewer (more requests a turn of the
  // event loop), never more: a baseline from a quiet machine
  instructions: 0.15,
  ratio: 0.35,
  startup: 0.5,
}

/**
 * Below these absolute differences a change is noise whatever its share: by `kind:unit`, else by unit (paint times
 * come in frames of a few ms; a 30 µs swing on a 0.1 ms answer is the machine, not the code)
 */
export const FLOORS: Record<string, number> = {
  'in-process:ms': 0.01,
  // A view's latency at a fixed rate: k6's and the loopback's own jitter
  'http:ms': 0.25,
  // A start's milliseconds: the spawn and the file system's
  'startup:ms': 25,
  'browser:ms': 8,
  'dev:ms': 1,
  'laravel:ms': 0.5,
  'capacity:ms': 1,
  'capacity:req/s': 5,
  'capacity:views/s': 5,
  // ps counts CPU in 10 ms steps: a few hundred views in the window make this the reading's own grain
  'cpu:ms': 0.05,
  // Millions of instructions a view: a light page's Mariner runs about 5
  'instructions:M': 0.05,
  // New connections a view (Laravel's render calls): a few a minute is a kept connection's lifetime, not churn
  'conn/view': 0.05,
  ms: 0.05,
  B: 16,
}

export type Status = 'ok' | 'faster' | 'slower' | 'regressed' | 'new' | 'not compared' | 'contaminated'

export type Row = {
  id: string
  metric: Metric
  base?: number
  /** (value − base) / base */
  delta?: number
  status: Status
}

export type Comparison = {
  rows: Row[]
  regressions: Row[]
  /** Whether the baseline was taken on this machine (else only sizes and ratios are compared) */
  sameMachine: boolean
  /** What differs between the machines */
  machineDiff: string[]
  /** What differs in the TCP limits (then capacities are not compared: kind `capacity`) */
  networkDiff: string[]
  /** Metrics of the baseline this run did not measure (scenarios left out, or retired ones) */
  missing: string[]
}

const nodeMajor = (version: string) => version.replace(/^v/, '').split('.')[0]

/** What differs between two machines, as far as times go (the OS's release and PHP are not in it) */
export const machineDifferences = (base: Machine, current: Machine) => {
  const differences: string[] = []
  if (base.cpu !== current.cpu) differences.push(`CPU ${base.cpu} → ${current.cpu}`)
  if (base.cores !== current.cores) differences.push(`cores ${base.cores} → ${current.cores}`)
  if (base.platform !== current.platform || base.arch !== current.arch)
    differences.push(`${base.platform}-${base.arch} → ${current.platform}-${current.arch}`)
  if (nodeMajor(base.node) !== nodeMajor(current.node)) differences.push(`Node ${base.node} → ${current.node}`)
  return differences
}

/**
 * What differs in the TCP limits, which cap a capacity (a listen queue of 128 turns connections away past a few
 * thousand a second; TIME_WAIT and the port range bound the connections a minute) but not a view's CPU
 */
export const networkDifferences = (base: Machine, current: Machine) => {
  const differences: string[] = []
  const was = base.network
  const now = current.network
  if (!was || !now) return was === now ? differences : ['TCP limits not recorded']
  if (was.somaxconn !== now.somaxconn) differences.push(`somaxconn ${was.somaxconn} → ${now.somaxconn}`)
  if (was.timeWait !== now.timeWait) differences.push(`TIME_WAIT ${was.timeWait} s → ${now.timeWait} s`)
  if (was.ports !== now.ports) differences.push(`ephemeral ports ${was.ports} → ${now.ports}`)
  return differences
}

const MACHINE_FREE = new Set<Kind>(['size', 'ratio'])

/** Compares a run with the baseline */
export const compare = (
  baseline: BenchFile | undefined,
  current: BenchFile,
  tolerances: Record<Kind, number> = TOLERANCES,
  floors: Record<string, number> = FLOORS,
): Comparison => {
  const machineDiff = baseline ? machineDifferences(baseline.machine, current.machine) : []
  const sameMachine = machineDiff.length === 0
  const networkDiff = baseline ? networkDifferences(baseline.machine, current.machine) : []
  const phpDiffers = !!baseline && baseline.machine.php !== current.machine.php
  // Laravel's scenarios run PHP: with another PHP, none of their metrics compare (knees and CPU alike)
  const php = (id: string) => id.startsWith('laravel.') || id.startsWith('ratios.laravel.')
  const rows: Row[] = []
  for (const [id, metric] of Object.entries(current.metrics)) {
    const base = baseline?.metrics[id]
    if (!base) {
      rows.push({ id, metric, status: 'new' })
      continue
    }
    if (contaminatedCell(current.contaminated, id)) {
      const delta = base.value === 0 ? 0 : (metric.value - base.value) / Math.abs(base.value)
      rows.push({ id, metric, base: base.value, delta, status: 'contaminated' })
      continue
    }
    // A reading at a fixed rate compares only with one at that rate (a view costs more when the server idles between)
    const otherRate = metric.rate !== undefined && base.rate !== undefined && metric.rate !== base.rate
    const comparable =
      !otherRate &&
      (MACHINE_FREE.has(metric.kind) ||
        (sameMachine && !(php(id) && phpDiffers) && !(metric.kind === 'capacity' && networkDiff.length)))
    const delta =
      base.value === 0 ? (metric.value === 0 ? 0 : Infinity) : (metric.value - base.value) / Math.abs(base.value)
    if (!comparable) {
      rows.push({ id, metric, base: base.value, delta, status: 'not compared' })
      continue
    }
    const worse = metric.better === 'lower' ? delta : -delta
    const tolerance = tolerances[metric.kind]
    const floor = floors[`${metric.kind}:${metric.unit}`] ?? floors[metric.unit] ?? 0
    const significant = Math.abs(metric.value - base.value) > floor
    let status: Status = 'ok'
    if (significant && worse > tolerance) status = metric.gate ? 'regressed' : 'slower'
    else if (significant && worse < -tolerance) status = 'faster'
    rows.push({ id, metric, base: base.value, delta, status })
  }
  const measured = new Set(Object.keys(current.metrics))
  const missing = baseline ? Object.keys(baseline.metrics).filter((id) => !measured.has(id)) : []
  return {
    rows,
    regressions: rows.filter((row) => row.status === 'regressed'),
    sameMachine,
    machineDiff,
    networkDiff,
    missing,
  }
}

const ofScenario = (scenario: string, id: string) => id === scenario || id.startsWith(`${scenario}.`)

/**
 * The baseline with this run's scenarios in place of theirs: a scenario that ran replaces every metric it had, the
 * others keep theirs; metrics no scenario of the bench has any more (`known`) are dropped, and the ratios computed again
 * over the result (`ratios`)
 */
export const mergeBaseline = (
  baseline: BenchFile | undefined,
  current: BenchFile,
  {
    ran,
    known,
    ratios,
  }: {
    ran: readonly string[]
    known: (id: string) => boolean
    ratios: (metrics: Record<string, Metric>) => Record<string, Metric>
  },
) => {
  const ownRatio = (id: string) => id.startsWith('ratios.')
  const kept = Object.entries(baseline?.metrics ?? {}).filter(
    ([id]) => !ownRatio(id) && known(id) && !ran.some((scenario) => ofScenario(scenario, id)),
  )
  const measured = Object.entries(current.metrics).filter(([id]) => !ownRatio(id))
  const merged: Record<string, Metric> = Object.fromEntries([...kept, ...measured])
  const all = { ...merged, ...ratios(merged) }
  const metrics = Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1)))
  const scenarios = { ...baseline?.scenarios, ...current.scenarios }
  return { ...current, metrics, ...(Object.keys(scenarios).length && { scenarios }) } satisfies BenchFile
}
