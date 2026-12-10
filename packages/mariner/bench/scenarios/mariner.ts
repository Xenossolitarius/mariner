import { PORTS } from '../lib/config'
import { fixedRate, runK6 } from '../lib/k6'
import { fetchOnce } from '../lib/load'
import { loadEstimate, runLoad, profileTarget, type LoadTarget } from '../lib/load-scenario'
import type { Server } from '../lib/processes'
import { metricOf, ms, type Scenario, type ScenarioContext } from '../lib/scenario'
import { capacityServer, site } from '../lib/servers'
import {
  bytesOf,
  MODES,
  ORDER,
  PAGE_NAMES,
  pageRequest,
  RUNTIME_PATH,
  viewOf,
  viewsLine,
  viewsOf,
  type Mode,
  type Page,
  type Views,
} from '../lib/views'

// Mariner alone in front of the bench's site (`sail serve --render --proxy <site> --workers <n>`, port 4978): one
// scenario per mode, page and worker count (`mariner.{mode}.{page}.w{n}`), each its CPU per view at the page's fixed
// rate and its knee (lib/load-scenario.ts); head-of-line blocking (`hol.w{n}`): the light streamed page's first byte
// alone, then beside heavy pages, in one k6 run

/** Every page's fixed rate for the CPU window, views/s: one per page for every mode compared on it */
export const FIXED_RATE: Record<Page, number> = { light: 400, heavy: 15 }

/** Worker counts: 1 and 4 in the default set of scenarios, 2 and 8 in the full one */
export const WORKERS = [1, 2, 4, 8] as const
export const FULL_ONLY_WORKERS = new Set([2, 8])

/**
 * The knee when nothing is known (the baseline's, else the last run's: results/known.json), views/s at one worker: an
 * earlier search on the M5. A ramp goes to twice the knee it expects, so a wrong guess costs a run: the next one starts
 * from what this one found
 */
const DEFAULT_KNEE: Record<Page, Record<Mode, number>> = {
  light: {
    'client-cold': 1250,
    'client-warm': 1500,
    'rendered-cold': 875,
    'rendered-warm': 2500,
    render: 4000,
    'proxy-buffered': 2000,
    'proxy-in-order': 1500,
    'proxy-any-order': 1750,
  },
  heavy: {
    'client-cold': 2000,
    'client-warm': 3500,
    'rendered-cold': 31,
    'rendered-warm': 39,
    render: 39,
    'proxy-buffered': 39,
    'proxy-in-order': 39,
    'proxy-any-order': 39,
  },
}
/** How the default knee grows with the workers: what one process serves is light work; the heavy page's render scales */
const LIGHT_SCALE: Record<number, number> = { 1: 1, 2: 1.6, 4: 2.5, 8: 3 }
const HEAVY_SCALE: Record<number, number> = { 1: 1, 2: 1.6, 4: 3.2, 8: 4.8 }
/** The heavy page's rendered modes ramp to this, views/s (about 25 ms of render a view) */
export const HEAVY_CEILING: Record<number, number> = { 1: 50, 2: 100, 4: 150, 8: 250 }
/** Requests a second k6 is asked for at most (a client-cold view is about twenty): past it, the client is the limit */
const MAX_REQUESTS = 30_000

/** The knee a ramp expects: this run's or the last one's (results/known.json), else the baseline's, else `fallback` */
export const expectedKnee = (context: ScenarioContext, id: string, fallback: number) => {
  const known = context.known[id]
  // A knee at the ramp's start is an upper bound: half of it, so the next ramp starts well under it
  if (known) return known.below ? known.knee / 2 : known.knee
  return context.baseline?.[`${id}.knee`]?.value ?? fallback
}

const heavyWork = (mode: Mode, page: Page) => page === 'heavy' && !mode.startsWith('client')

/** A ramp from a tenth of its top to twice the knee it expects (the heavy page's rendered modes: at least HEAVY_CEILING) */
const rampOf = (context: ScenarioContext, id: string, mode: Mode, page: Page, workers: number, parts: number) => {
  const scale = heavyWork(mode, page) ? HEAVY_SCALE : LIGHT_SCALE
  const knee = expectedKnee(context, id, DEFAULT_KNEE[page][mode] * scale[workers]!)
  let to = heavyWork(mode, page) ? Math.max(HEAVY_CEILING[workers]!, 1.5 * knee) : 2 * knee
  to = Math.min(to, MAX_REQUESTS / parts)
  return { from: Math.max(2, to / 10), to, ms: context.durations.ramp }
}

/** The views of each page on each port, found once per run */
const viewCache = new Map<string, Promise<Views>>()
export const viewsFor = (port: number, page: Page, log: (line: string) => void) => {
  const key = `${port}:${page}`
  let views = viewCache.get(key)
  if (!views) {
    views = viewsOf(port, page).then((found) => {
      log(`    ${viewsLine(page, found)}`)
      return found
    })
    viewCache.set(key, views)
    views.catch(() => viewCache.delete(key))
  }
  return views
}

/**
 * Before each part: one request per worker on a fresh connection each (node:cluster hands each to the next worker),
 * answered at once, and one to the site (a proxied page waits for it): none still busy (the slowest, ms)
 */
export const probeOf = (port: number, workers: number) => async () => {
  const timed = async (on: number, path: string) => {
    const started = performance.now()
    const answer = await fetchOnce(on, { path })
    if (answer.status !== 200) return Infinity
    return performance.now() - started
  }
  let slowest = await timed(PORTS.site, '/data.json')
  for (let index = 0; index < workers; index++) slowest = Math.max(slowest, await timed(port, RUNTIME_PATH))
  return slowest
}

/** The pool's key for Mariner's server at a worker count (a profiled one is a server of its own) */
const serverKey = (workers: number) => `mariner:w${workers}`

/**
 * Mariner's server for a scenario: the pool's, or with --profile one with the agent in every process; with a variant
 * (`bench:ab`) one of its build, under a key of its own (the runner stops it before the other variant's starts)
 */
export const marinerServer = async (context: ScenarioContext, workers: number, id: string): Promise<Server> => {
  const variant = context.variant
  const key = `${serverKey(workers)}${variant ? `:${variant.name}` : ''}`
  if (context.profile) {
    // On the same port: the pool's server goes first
    await context.servers.drop(key)
    return context.servers.use(`${key}:profile`, () =>
      capacityServer(workers, { profile: profileTarget(context, id), cli: variant?.cli }),
    )
  }
  return context.servers.use(key, () => capacityServer(workers, { cli: variant?.cli }))
}

const modeScenario = (mode: Mode, page: Page, workers: number): Scenario => {
  const id = `mariner.${mode}.${page}.w${workers}`
  return {
    id,
    title: `Mariner alone, ${mode}, the ${page} page, ${workers} worker${workers > 1 ? 's' : ''}`,
    servers: [serverKey(workers)],
    k6: true,
    load: true,
    estimate: (durations, parts) => loadEstimate(durations, parts),
    run: async (context) => {
      const server = await marinerServer(context, workers, id)
      const siteServer = await site()
      const views = await viewsFor(PORTS.capacity, page, context.log)
      const view = viewOf(mode, page, views)
      const proxied = !!ORDER[mode]
      const target: LoadTarget = {
        id,
        port: PORTS.capacity,
        view,
        rate: context.rate ?? FIXED_RATE[page],
        parties: () => [
          { name: 'mariner', pids: [server.child.pid!] },
          ...(proxied ? [{ name: 'site', pids: [siteServer.child.pid!] }] : []),
        ],
        main: 'mariner',
        cpuKind: 'cpu',
        latencyKind: 'http',
        ramp: rampOf(context, id, mode, page, workers, view.parts.length),
        gateKnee: workers < 8,
        probe: probeOf(PORTS.capacity, workers),
        ...(workers === 1 && { bytes: bytesOf(mode, views) }),
        why: () => lastError(server),
      }
      await runLoad(context, target)
    },
  }
}

/** The server's last error line (a 502's: the site did not answer, and why) */
const lastError = (server: Server) => {
  const lines = server.output().trim().split('\n')
  const at = lines.findLastIndex((line) => /did not answer|Error|error/.test(line))
  return at >= 0 ? `${server.name}: ${lines[at]!.trim().slice(0, 200)}` : ''
}

/** The probe of head-of-line blocking: the light page streamed in any order (its first byte), this many per second */
const PROBE_RATE = 60

const holScenario = (workers: number): Scenario => {
  const id = `hol.w${workers}`
  const windows = (context: { durations: ScenarioContext['durations']; quick: boolean }) =>
    context.quick ? { warm: 2000, idle: 5000, loaded: 8000 } : { warm: 3000, idle: 10_000, loaded: 15_000 }
  return {
    id,
    title: `head-of-line blocking, ${workers} worker${workers > 1 ? 's' : ''}: the light streamed page beside heavy pages`,
    servers: [serverKey(workers)],
    k6: true,
    estimate: (durations) => {
      const { warm, idle, loaded } = windows({ durations, quick: durations.ramp < 60_000 })
      return { s: 4 + (warm + idle + 2000 + loaded) / 1000, max: 15 + (warm + idle + 2000 + loaded) / 1000 }
    },
    run: async (context) => {
      await marinerServer(context, workers, id)
      await site()
      const { warm, idle, loaded } = windows(context)
      // Heavy pages at half the heavy page's knee at this worker count: the same share of the server for 1 and 4
      const heavyKnee = expectedKnee(context, `mariner.proxy-buffered.heavy.w${workers}`, 39 * HEAVY_SCALE[workers]!)
      const background = Math.max(4, Math.round((heavyKnee / 2) * 10) / 10)
      const result = await runK6(
        {
          base: `http://localhost:${PORTS.capacity}`,
          views: {
            probe: { parts: [pageRequest('light', 'any-order')], ttfb: true },
            heavy: { parts: [pageRequest('heavy', 'buffered')] },
          },
          scenarios: {
            warm: fixedRate(PROBE_RATE, warm),
            idle: fixedRate(PROBE_RATE, idle, warm),
            heavy: fixedRate(background, loaded + 2000, warm + idle),
            loaded: fixedRate(PROBE_RATE, loaded, warm + idle + 2000),
          },
          viewOf: { warm: 'probe', idle: 'probe', heavy: 'heavy', loaded: 'probe' },
        },
        { signal: context.signal },
      )
      for (const state of ['idle', 'loaded'] as const) {
        const stats = result.scenarios[state]!
        context.record(`${id}.${state}.ttfb.p50`, stats.ttfb!.p50, ms('capacity', false))
        context.record(`${id}.${state}.ttfb.p99`, stats.ttfb!.p99, ms('capacity', false))
        context.record(`${id}.${state}.p99`, stats.p99, ms('capacity', false))
        context.log(
          `    ${state === 'idle' ? 'alone' : `beside heavy pages at ${background} views/s`}: first byte p50 ` +
            `${stats.ttfb!.p50.toFixed(1)} ms, p99 ${stats.ttfb!.p99.toFixed(1)} ms; whole page p99 ` +
            `${stats.p99.toFixed(1)} ms (${stats.views} probes${stats.failed ? `, ${stats.failed} failed` : ''})`,
        )
      }
      const heavy = result.scenarios.heavy!
      context.record(`${id}.background`, background, metricOf('capacity', 'views/s', 'higher', false))
      context.log(
        `    the heavy pages: ${heavy.views} views, p50 ${heavy.p50.toFixed(1)} ms, p99 ${heavy.p99.toFixed(1)} ms`,
      )
    },
  }
}

/** Mariner's scenarios in run order: by worker count (one server each), then page, then mode; head-of-line last */
export const marinerScenarios = (): Scenario[] =>
  WORKERS.flatMap((workers) => [
    ...PAGE_NAMES.flatMap((page) => MODES.map((mode) => modeScenario(mode, page, workers))),
    ...(workers === 1 || workers === 4 ? [holScenario(workers)] : []),
  ])

/** The fast check's modes: the light page's, but cold caches (their bytes are the sizes' business) */
export const CHECK_MODES: Mode[] = MODES.filter((mode) => !mode.endsWith('-cold'))
/** The fast check's verified scenarios (a short window at a share of the baseline's knee) */
export const VERIFIED = ['mariner.render.light.w1', 'mariner.rendered-warm.light.w1', 'mariner.proxy-buffered.light.w1']
