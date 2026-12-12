import fs from 'node:fs'
import path from 'node:path'
import { createMarinerRenderer, type MarinerRendererOptions, type RenderIslandsInput } from 'mariner-fe/server'
import { openCacheStore, type OpenedStore } from '../../src/server/serve/cache-store'
import { APPS, DIST, PORTS, ROOT_BASE } from '../lib/config'
import { fetchOnce } from '../lib/load'
import { loadEstimate, profileTarget, runLoad, type LoadTarget } from '../lib/load-scenario'
import { HEAVY, THREE, variedIslands } from '../lib/pages.mjs'
import type { Part, Scenario, ScenarioContext } from '../lib/scenario'
import { cachedServer, redisBinary, redisServer, site, type CacheSetup, type CachedServer } from '../lib/servers'
import { median, percentile, Samples } from '../lib/stats'
import { marks, type Page } from '../lib/views'
import { keptCopy } from '../lib/workspace'
import { probeOf } from './mariner'

// Caching per microfrontend under load: the apps keep their renders (`ssr: { cache: { maxAge } }`, a copy of the bench
// build), Mariner in front of the site (`sail serve --render --proxy`, buffered) with four workers, and the pages'
// props varied over VARIANTS values (each view asks `/kept/{page}?v={n}`, n at random: each island a key of its own),
// the light apps' cargo embedded by the site (the same values on every page: what the keys hold). Three setups,
// `cached.{setup}.{page}.w4`: `off` (no render cache: every island rendered), `local` (each process its own cache)
// and `redis` (each process's cache, then the store the processes share: a Redis of the bench's own, its CPU a party
// of the view). The warm-up is long enough for every key to have been rendered and expired once (WARMUP_MS against
// MAX_AGE): the window measures the steady state, its renders a view (`{id}.renders`, the islands each view had
// rendered, counted in Mariner's processes) beside the CPU. `bench:pairs cached.local.heavy.w4 cached.redis.heavy.w4`
// compares two setups (both started fresh for each window).
//
// `cached.cost` (in this process, Redis needed): what one island's page costs when it is rendered, replayed from the
// process's cache, replayed from the store (a renderer whose own cache holds nothing, over records another renderer
// wrote), and a miss with and without the store (the lookup and the write on top of the render)

/** Each page's props vary over this many values */
export const VARIANTS = 300
/** How long the apps keep a render, s */
export const MAX_AGE = 20
/** The warm-up before the window: two of MAX_AGE, so the window sees keys expiring and rendered again */
const WARMUP_MS = 2 * MAX_AGE * 1000
const WORKERS = 4
const SETUPS: CacheSetup[] = ['off', 'local', 'redis']
const PAGE_LIST: Page[] = ['light', 'heavy']
/** The pages' rates, views/s: the light page's fixed rate; the heavy page's well under four workers' knee */
export const CACHED_RATE: Record<Page, number> = { light: 400, heavy: 40 }

const KEPT = { light: { path: '/kept/three', islands: THREE }, heavy: { path: '/kept/heavy', islands: HEAVY } }

/** The copy of the bench build whose apps keep their renders (made once, removed as the process exits) */
let kept: string | undefined
const keptDist = () => {
  if (!kept) {
    const dir = keptCopy({ maxAge: MAX_AGE })
    kept = dir
    process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true }))
  }
  return kept
}

/** Of the parts asked, the CPU window alone */
const cpuOnly = (parts: ReadonlySet<Part>): ReadonlySet<Part> => new Set([...parts].filter((part) => part === 'cpu'))

const serverKey = (setup: CacheSetup) => `cached:w${WORKERS}:${setup}`

const appsOf = (page: Page) => [...new Set(KEPT[page].islands.map((island) => island.app))]

const cachedScenario = (setup: CacheSetup, page: Page): Scenario => {
  const id = `cached.${setup}.${page}.w${WORKERS}`
  return {
    id,
    title:
      `The ${page} page's renders ${setup === 'off' ? 'not kept' : setup === 'local' ? 'kept in each process' : 'kept in each process and in Redis'}` +
      `, props over ${VARIANTS} values, ${WORKERS} workers`,
    servers: [serverKey(setup)],
    missing: () => (setup === 'redis' && !redisBinary() ? 'no redis-server (Homebrew: brew install redis)' : undefined),
    k6: true,
    load: true,
    rate: CACHED_RATE[page],
    estimate: (durations, parts) =>
      loadEstimate({ ...durations, warmup: Math.max(durations.warmup, WARMUP_MS) }, cpuOnly(parts), { start: 5 }),
    run: async (context) => {
      const dist = keptDist()
      const { variant } = context
      const key = `${serverKey(setup)}${variant ? `:${variant.name}` : ''}`
      let server: CachedServer
      if (context.profile) {
        await context.servers.drop(key)
        server = await context.servers.use(`${key}:profile`, () =>
          cachedServer(WORKERS, setup, dist, { profile: profileTarget(context, id), cli: variant?.cli }),
        )
      } else server = await context.servers.use(key, () => cachedServer(WORKERS, setup, dist, { cli: variant?.cli }))
      const siteServer = await site()
      const { path: pagePath } = KEPT[page]
      const expect = [...marks(appsOf(page)), '</html>']
      // One view first: a page whose islands fell back fails here, with what Mariner said
      const answer = await fetchOnce(PORTS.cached, { path: `${pagePath}?v=0` })
      const missing = expect.filter((mark) => !answer.body.includes(mark))
      if (answer.status !== 200 || missing.length)
        throw new Error(
          `${id}: ${pagePath} answered ${answer.status}${missing.length ? ` without ${missing.join(', ')}` : ''}` +
            `\n${server.output().trim().split('\n').slice(-3).join('\n')}`,
        )
      const target: LoadTarget = {
        id,
        port: PORTS.cached,
        view: { parts: [{ path: pagePath, variants: VARIANTS, expect }] },
        rate: context.rate ?? CACHED_RATE[page],
        parties: () => [
          { name: 'mariner', pids: [server.child.pid!] },
          { name: 'site', pids: [siteServer.child.pid!] },
          ...(server.redis ? [{ name: 'redis', pids: [server.redis.child.pid!] }] : []),
        ],
        main: 'mariner',
        cpuKind: 'cpu',
        latencyKind: 'http',
        ramp: { from: 10, to: 2 * CACHED_RATE[page], ms: context.durations.ramp },
        gateKnee: false,
        probe: probeOf(PORTS.cached, WORKERS),
        renders: 'mariner',
        detail: true,
        why: () => server.output().trim().split('\n').at(-1)?.slice(0, 200) ?? '',
      }
      // The steady state: every key rendered and expired once before the window. No ramp or verify: the knee is
      // not what these compare
      const durations = { ...context.durations, warmup: Math.max(context.durations.warmup, WARMUP_MS) }
      await runLoad({ ...context, durations, parts: cpuOnly(context.parts) }, target)
    },
  }
}

/** One call at a time for `ms`, at least 5: the calls' wall times (sorted) and this process's CPU a call, ms */
const timed = async (ms: number, task: () => Promise<unknown>) => {
  const times = new Samples()
  const cpuBefore = process.cpuUsage()
  const until = performance.now() + ms
  while (performance.now() < until || times.length < 5) {
    const started = performance.now()
    await task()
    times.push(performance.now() - started)
  }
  const cpu = process.cpuUsage(cpuBefore)
  return { sorted: times.sorted(), cpu: (cpu.user + cpu.system) / 1000 / times.length }
}

/** A case's p50 and p95 (ms) and CPU a call (ms): the median of the rounds' after one round of warm-up */
const measure = async (
  { durations, rounds }: Pick<ScenarioContext, 'durations' | 'rounds'>,
  task: () => Promise<unknown>,
) => {
  await timed(durations.inProcess / 2, task)
  const p50s: number[] = []
  const p95s: number[] = []
  const cpus: number[] = []
  for (let round = 0; round < Math.max(3, rounds); round++) {
    const { sorted, cpu } = await timed(durations.inProcess, task)
    p50s.push(percentile(sorted, 0.5))
    p95s.push(percentile(sorted, 0.95))
    cpus.push(cpu)
  }
  return { p50: median(p50s), p95: median(p95s), cpu: median(cpus) }
}

const inputOf = (page: Page, variant: number, cargo: Record<string, unknown>): RenderIslandsInput => ({
  islands: variedIslands(KEPT[page].islands, variant).map(({ app, id, props }) => ({ app, id, props })),
  request: { url: 'http://localhost/bench', headers: { 'accept-language': 'en' } },
  ...(page === 'light' && { cargo }),
})

/** The cases of `cached.cost`, per page */
const COST_CASES = ['render', 'local-hit', 'store-hit', 'miss', 'store-miss'] as const

const costScenario: Scenario = {
  id: 'cached.cost',
  title: "an island's render against a kept one, from the process and from Redis, in this process",
  servers: [],
  missing: () => (redisBinary() ? undefined : 'no redis-server (Homebrew: brew install redis)'),
  estimate: (durations) => {
    const s = 5 + (PAGE_LIST.length * COST_CASES.length * durations.inProcess * 4) / 1000
    return { s, max: 2 * s + 10 }
  },
  run: async (context) => {
    const { record, log } = context
    const dist = keptDist()
    const redis = await redisServer()
    const stores: OpenedStore[] = []
    const renderers: Array<ReturnType<typeof createMarinerRenderer>> = []
    try {
      const store = async () => {
        const opened = await openCacheStore({ kind: 'redis', url: `redis://127.0.0.1:${PORTS.redis}` })
        stores.push(opened)
        return opened
      }
      const renderer = (cache: MarinerRendererOptions['cache']) => {
        const made = createMarinerRenderer({ dist, rootBase: ROOT_BASE, timeout: 10_000, cache })
        renderers.push(made)
        return made
      }
      // A: writes the store; B: its own cache too small for any record, so every island is asked of the store; C: its
      // own cache only
      const writer = renderer({ store: await store() })
      const reader = renderer({ maxSize: 1024, store: await store() })
      const local = renderer({})
      const cargo: Record<string, unknown> = {}
      for (const app of APPS) {
        const module = (await import(path.join(DIST, ROOT_BASE, app, 'cargo.mjs'))) as { cargo: () => unknown }
        cargo[app] = await module.cargo()
      }
      let fresh = 100_000
      for (const page of PAGE_LIST) {
        const input = inputOf(page, 0, cargo)
        const call = (on: typeof writer, given: RenderIslandsInput, cached: boolean | undefined) => async () => {
          const result = await on.renderIslands(given)
          const failed = result.islands.find((island) => island.error || !island.html)
          if (failed) throw new Error(`${failed.app}: ${failed.error ?? 'no HTML'}`)
          if (cached !== undefined && result.islands.some((island) => (island.cached === true) !== cached))
            throw new Error(`cached.cost ${page}: an island was ${cached ? 'rendered' : 'kept'}`)
          return result
        }
        // The writer's render goes to the store (its write is not waited for: settled before the reader asks)
        await call(writer, input, false)()
        await new Promise((resolve) => setTimeout(resolve, 200))
        const cases: Record<(typeof COST_CASES)[number], () => Promise<unknown>> = {
          render: call(local, { ...input, cache: false }, false),
          'local-hit': call(local, input, true),
          'store-hit': call(reader, input, true),
          miss: () => call(local, inputOf(page, fresh++, cargo), false)(),
          'store-miss': () => call(reader, inputOf(page, fresh++, cargo), false)(),
        }
        await call(local, input, false)()
        const line: string[] = []
        for (const name of COST_CASES) {
          const { p50, p95, cpu } = await measure(context, cases[name])
          const metric = (unit: string) => ({
            unit,
            better: 'lower' as const,
            kind: 'in-process' as const,
            gate: false,
          })
          record(`cached.cost.${page}.${name}.p50`, p50, metric('ms'))
          record(`cached.cost.${page}.${name}.p95`, p95, metric('ms'))
          record(`cached.cost.${page}.${name}.cpu`, cpu, metric('ms'))
          line.push(`${name} ${p50.toFixed(3)} ms (CPU ${cpu.toFixed(3)})`)
        }
        log(`    ${page}: ${line.join(' · ')}`)
      }
      const { store: shared } = reader.cacheStats() ?? {}
      if (shared) log(`    the reader's store: ${JSON.stringify(shared)}`)
    } finally {
      for (const made of renderers) made.close()
      for (const opened of stores) await opened.dispose()
      await redis.stop()
    }
  },
}

/** The cached scenarios in run order: by setup (one server each), the light page then the heavy; then the costs */
export const cachedScenarios = (): Scenario[] => [
  ...SETUPS.flatMap((setup) => PAGE_LIST.map((page) => cachedScenario(setup, page))),
  costScenario,
]
