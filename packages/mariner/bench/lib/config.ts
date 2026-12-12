import os from 'node:os'
import path from 'node:path'

/** The package's dir, the repo's root and the built CLI the servers under test run */
export const PKG_DIR = path.resolve(import.meta.dirname, '../..')
export const REPO_ROOT = path.resolve(PKG_DIR, '../..')
export const CLI = path.join(PKG_DIR, 'bin/index.mjs')
export const BENCH_DIR = path.join(PKG_DIR, 'bench')
export const BASELINE_FILE = path.join(BENCH_DIR, 'baseline.json')
export const RESULTS_FILE = path.join(BENCH_DIR, 'results/latest.json')
/** The baseline as markdown (`pnpm bench:results`, written by `bench:update` with the baseline) and the last run's */
export const RESULTS_MARKDOWN = path.join(BENCH_DIR, 'RESULTS.md')
export const RESULTS_LATEST_MARKDOWN = path.join(BENCH_DIR, 'results/latest.md')
export const README_FILE = path.join(BENCH_DIR, 'README.md')
/** `bench:ab`'s dir: the saved build it compares with (`before/`), its last result, its profiles */
export const AB_DIR = path.join(BENCH_DIR, 'results/ab')
/** `bench:ab save`'s copy of the package's `bin/`, `dist/` and `package.json` (its own scope for `mariner-fe/…`) */
export const AB_BEFORE_DIR = path.join(AB_DIR, 'before')
/** A labeled A/B (`bench:ab --label <name>`), kept with the code: one JSON file per optimization */
export const HISTORY_DIR = path.join(BENCH_DIR, 'history')

/**
 * The bench's workspace (the system's temp dir): copies of the playground's `ssr` fleet (tides, logbook, buoy) and a
 * bench-only `drift` app (plain JavaScript, `ssr`: its render waits `props.delay` ms, its mount's `ready` too: the
 * slow app), built into `dist/bench` and run by `sail dev` for the dev scenario; the Nitro project in `nitro/`. Kept
 * between runs (a stamp says when to build again); `--clean` removes it first
 */
export const WORKSPACE = path.join(os.tmpdir(), 'mariner-bench')
export const ROOT_BASE = 'bench'
export const ROOT = `/${ROOT_BASE}`
export const DIST = path.join(WORKSPACE, 'dist')
/**
 * Where the render servers' Unix sockets are (BENCH_SOCKET_DIR, else the system's temp dir; a socket's path has at most
 * 103 bytes on macOS): Mariner beside a backend (`render.sock`) and beside Laravel (`laravel.sock`), each also on its
 * port. A backend's `-socket` client and Laravel's `socket-` setup call over it (MARINER_RENDER_SOCKET)
 */
export const SOCKET_DIR = process.env.BENCH_SOCKET_DIR || os.tmpdir()
export const RENDER_SOCKET = path.join(SOCKET_DIR, 'mariner-bench-render.sock')
export const LARAVEL_SOCKET = path.join(SOCKET_DIR, 'mariner-bench-laravel.sock')

/** Where the servers' connection counter writes each process's counts (servers/connections.mjs, lib/connections.ts) */
export const CONNECTIONS_DIR = path.join(os.tmpdir(), 'mariner-bench-connections')
export const APPS = ['tides', 'logbook', 'buoy'] as const
export const SLOW_APP = 'drift'
/**
 * The bench's heavy apps (the heavy page): a Vue table (`ledger`) and a React one (`roster`), `ssr`, no cargo,
 * whose render costs what their props say: `rows` rows, each with `work` rounds of arithmetic (the per-row compute a
 * real table does formatting its data). The pages give the sizes (`lib/pages.mjs` MEDIUM_ROWS, HEAVY_ROWS)
 */
export const HEAVY_APPS = ['ledger', 'roster'] as const
/** How long the slow app's render (and its client-only mount) takes, in ms */
export const SLOW_DELAY = 600

/** The bench's ports (4970–4999; none of them a developer's usual one; PHP's stack has 4990 and 4991, lib/php-stack.ts) */
export const PORTS = {
  /** The bench's site: static pages with `ssr` islands (servers/site.mjs) */
  site: 4970,
  /** The Nitro module's proxy (node preset) in front of the site */
  nitro: 4973,
  /** `sail dev --proxy` on the workspace in front of the site (its render endpoint too) */
  dev: 4974,
  /**
   * `sail serve --render --proxy --workers <n>` in front of the site over a copy of the bench build whose apps keep
   * their renders: the cached scenarios (scenarios/cached.ts), started again per setup
   */
  cached: 4975,
  /** The cached scenarios' Redis (a plain `redis-server`, saving nothing): the store the processes share */
  redis: 4976,
  /** `sail serve --render --proxy --workers <n>` in front of the site: Mariner's scenarios (started again per worker count) */
  capacity: 4978,
  /** The Nitro module's proxy, node-cluster preset (NITRO_CLUSTER_WORKERS) */
  nitroCluster: 4979,
  /** The startup scenarios' `sail serve` (started again and again) */
  startup: 4980,
  /** The Go backend (servers/go): its pages' islands rendered through the page endpoint on `render` */
  go: 4981,
  /** The Python backend under uvicorn (servers/python): the same through its ASGI middleware */
  python: 4982,
  /** `sail serve --render --workers <n>` alone: the backends' render service and page endpoint */
  render: 4983,
} as const

export const RENDER_SECRET = 'bench-secret'

/** Where the last knee each scenario found is kept: the next ramp's ceiling (`lib/load-scenario.ts`) */
export const KNOWN_FILE = path.join(BENCH_DIR, 'results/known.json')

/**
 * How long each part of a scenario runs, ms: the full set (`bench:capacity`, `bench:update`, scenarios by id), the fast
 * check (`pnpm bench`) or `--quick`
 */
export type Durations = {
  /** A scenario's whole budget: past it, it is stopped and marked `timed out` */
  budget: number
  /** The fixed rate's warm-up before the CPU window */
  warmup: number
  /** The CPU window, at the page's fixed rate */
  window: number
  /** The capacity ramp */
  ramp: number
  /** Laravel in front's ramp (its render calls' connections capped, lib/load-scenario.ts) */
  rampCapped: number
  /** The verify's window (a share of the baseline's knee) */
  verify: number
  /** The cool-down: at most this long for the server to answer at once again */
  cool: number
  /** Page loads per browser variant */
  loads: number
  /** In-process: each round's window */
  inProcess: number
}

export const FULL: Durations = {
  budget: 120_000,
  warmup: 10_000,
  window: 15_000,
  ramp: 60_000,
  rampCapped: 40_000,
  verify: 8000,
  cool: 10_000,
  loads: 6,
  inProcess: 500,
}
export const CHECK: Durations = { ...FULL, warmup: 5000, window: 10_000, verify: 6000, loads: 4, inProcess: 400 }
export const QUICK: Durations = {
  budget: 120_000,
  warmup: 3000,
  window: 6000,
  ramp: 25_000,
  rampCapped: 20_000,
  verify: 4000,
  cool: 5000,
  loads: 3,
  inProcess: 300,
}
