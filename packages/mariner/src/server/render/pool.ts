import { newSeed } from '../releases/choice'
import type { CanaryConfig } from '../releases/types'
import type { ServeState } from '../serve/state'
import { RENDER_CACHE_SIZE, type RenderCacheOptions, type RenderCacheStats } from './cache'
import {
  checkRenderInput,
  decodeContext,
  decodeContexts,
  encodeContext,
  type PageViewContext,
  type RenderedApp,
  type RenderedIsland,
  type RenderedRest,
  type RenderIslandsInput,
  type RenderIslandsResult,
} from './call'
import { RENDER_TIMED_OUT } from './page'
import {
  type AppHead,
  type CallOptions,
  RENDER_SERVICE_TIMEOUT,
  type RenderCallOptions,
  type RenderService,
  type RenderStreamOptions,
  type ServiceCargoRun,
  type ServiceWarm,
  WARM_RENDER_TIMEOUT,
} from './service'
import { checkStreamInput, streamParts } from './stream'

// The render pool (server rendering, experimental; opt-in: `sail serve --render-threads <n>`,
// `createMarinerRenderer({ threads })`, `createMarinerHandler({ renderThreads })`): the render service in n worker
// threads, each with its own server modules, cargo caches and render cache, behind the service's own API. A call's
// apps go to the threads in groups (the apps whose modules need one another, and need the same apps, together: one
// cargo run and one head part per app, as one call gives them), each group to a thread of its own, and the answers are
// merged as one call's. A render that never ends (a loop in an app's code) blocks only its thread: past the call's
// timeout and a grace the thread is terminated and replaced, its islands answered without HTML (they mount in the
// browser), and its other calls too. No Node here: the threads come from a spawner (`pool-node.ts`); where there are
// none, the main thread's service renders

/** How much longer than a call's timeout a thread may take to answer before it is taken for stuck, in ms */
export const POOL_GRACE = 1000

/** How long a thread may take to warm before it is taken for stuck, in ms */
export const POOL_WARM_TIMEOUT = 2 * WARM_RENDER_TIMEOUT

/** Threads failing before they answered at all, in a row, after which the main thread renders */
export const POOL_START_FAILURES = 3

/** The error of an island whose thread was replaced while it rendered (another render on it never ended) */
export const THREAD_REPLACED = 'its render thread was stopped and replaced: a render on it took longer than its timeout'

/** The error of an island whose thread stopped while it rendered */
export const THREAD_STOPPED = (reason: string) => `its render thread stopped (${reason})`

/** What a thread is told: a call (with its hooks when streamed), an abort, warming */
export type ToThread =
  | { type: 'call'; id: number; input: RenderIslandsInput; timeout?: number; context?: false; stream: boolean }
  | { type: 'abort'; id: number }
  | { type: 'warm'; id: number; render: boolean }

/** What a thread answers */
export type FromThread =
  | { type: 'ready' }
  | { type: 'start'; id: number; head: string; apps: AppHead[] }
  | { type: 'app'; id: number; part: RenderedApp }
  | { type: 'rest'; id: number; part: RenderedRest }
  | { type: 'done'; id: number; result: RenderIslandsResult; heads: AppHead[]; stats?: RenderCacheStats }
  | { type: 'failed'; id: number; error: string; typeError: boolean }
  | { type: 'warmed'; id: number; report: ServiceWarm; stats?: RenderCacheStats }
  | { type: 'cargo'; app: string; run: ServiceCargoRun }

/** What a thread's service is made with (`workerData`): the dir on disk and the renderer's options */
export type ThreadData = {
  dist: string
  rootBase: string
  origin?: string
  overrides?: boolean
  overrideSecret?: string
  canary?: Record<string, CanaryConfig | null>
  releaseTtl?: number
  timeout?: number
  cache?: RenderCacheOptions
  /** Send each cargo run back (the preview panel's) */
  cargoRuns?: boolean
}

/** One thread as the pool sees it */
export type PoolThread = { post: (message: ToThread) => void; terminate: () => void }

/** Starts a thread; its events: each message, and its end (once, with why) */
export type ThreadSpawner = (events: {
  message: (message: FromThread) => void
  exit: (reason: string) => void
}) => PoolThread

export type RenderPoolOptions = {
  /** How many threads (from 1) */
  threads: number
  /** The main thread's service: the page cache's keys, and every call where there are no threads */
  main: RenderService
  /** The dir as the main thread reads it: which apps of a call render together */
  state: () => Promise<ServeState>
  /** How threads are started, loaded on first use; undefined: none here (the main thread renders) */
  spawner: () => Promise<ThreadSpawner | undefined>
  /** A call's timeout when it names none (the threads' services have the same), in ms */
  timeout?: number
  /** How much longer than a call's timeout a thread may take, in ms (default `POOL_GRACE`) */
  grace?: number
  /** The render cache the threads share out (each `maxSize / threads`): its counts are theirs summed */
  cache?: RenderCacheOptions
  onCargoRun?: (app: string, run: ServiceCargoRun) => void
  warn?: (message: string) => void
}

/** A thread's slot: the thread there now (replaced when it stops), its calls, its cache's last counts */
type Slot = {
  index: number
  thread?: PoolThread
  /** The thread there now (a stopped one's events are not its) */
  token?: object
  ready: boolean
  jobs: Map<number, Job>
  stats?: RenderCacheStats
}

/** A call or a warm on a thread */
type Job = {
  /** When its own timeout passed (then its thread gets no new call) */
  deadline: number
  watchdog: ReturnType<typeof setTimeout>
  message: (message: FromThread) => void
  /** Its thread stopped: why, whether it timed out, and whether the thread never answered at all (it may run again) */
  stopped: (reason: string, never: boolean) => void
}

/** A group's answer: its result and each app's head part apart */
type GroupRun = { result: RenderIslandsResult; heads: AppHead[] }

/** FNV-1a: an app's thread when it is not busier than the others */
const hashOf = (text: string) => {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return hash >>> 0
}

/**
 * The apps an app's modules may need, from every manifest the dir holds of it (the live one and each release's):
 * the apps its server module imports and those it bundles
 */
const neighboursOf = (state: ServeState, app: string) => {
  const served = state.apps.get(app)
  const found = new Set<string>()
  if (!served) return found
  const manifests = [served.manifest]
  for (const record of served.records.values()) manifests.push(record.manifest)
  for (const manifest of manifests) {
    for (const other of manifest?.ssr?.imports ?? []) found.add(other)
    for (const other of manifest?.ssr?.bundles ?? []) found.add(other)
  }
  return found
}

/**
 * A call's islands in groups (their indexes, each group in page order, the groups by their first island): the apps
 * whose modules need one another or a same app render together (one cargo run, one head part per app); every other
 * app alone
 */
export const callGroups = (islands: readonly { app: string }[], state: ServeState): number[][] => {
  const parent = new Map<string, string>()
  const find = (app: string): string => {
    let root = app
    while (parent.has(root) && parent.get(root) !== root) root = parent.get(root)!
    parent.set(app, root)
    return root
  }
  const join = (a: string, b: string) => {
    const one = find(a)
    const other = find(b)
    if (one !== other) parent.set(other, one)
  }
  const seen = new Set<string>()
  for (const { app } of islands) {
    if (seen.has(app)) continue
    seen.add(app)
    find(app)
    // Every app its modules reach: whoever else reaches one of them renders with it
    const reached = new Set([app])
    const queue = [app]
    while (queue.length > 0) {
      for (const other of neighboursOf(state, queue.pop()!)) {
        if (reached.has(other)) continue
        reached.add(other)
        queue.push(other)
        join(app, other)
      }
    }
  }
  const groups = new Map<string, number[]>()
  islands.forEach(({ app }, index) => {
    const root = find(app)
    const group = groups.get(root)
    if (group) group.push(index)
    else groups.set(root, [index])
  })
  return [...groups.values()]
}

const addStats = (total: RenderCacheStats, one: RenderCacheStats) => {
  total.hits += one.hits
  total.misses += one.misses
  total.entries += one.entries
  total.size += one.size
  total.maxSize += one.maxSize
}

/**
 * The render service in worker threads, with the service's API (`RenderService`): `renderIslands`,
 * `renderIslandsStream`, `warm` (every thread), `pageKey` (the main thread's), `cacheStats` (the threads' summed) and
 * `close` (the threads terminated)
 */
export const createRenderPool = (options: RenderPoolOptions): RenderService => {
  const { main } = options
  const size = Math.max(1, Math.floor(options.threads))
  const serviceTimeout = options.timeout ?? RENDER_SERVICE_TIMEOUT
  const grace = options.grace ?? POOL_GRACE
  const warn = options.warn ?? ((message: string) => console.warn(message))
  const cacheShare =
    options.cache === false
      ? undefined
      : Math.max(1024, Math.floor((options.cache?.maxSize ?? RENDER_CACHE_SIZE) / size))
  const slots: Slot[] = []
  let spawner: ThreadSpawner | undefined
  let loading: Promise<boolean> | undefined
  /** The threads could not start (or there are none): the main thread renders */
  let fallback = false
  let startFailures = 0
  let closed = false
  let nextId = 1
  /** What the threads replaced since kept (their hits and misses stay counted) */
  const retired = { hits: 0, misses: 0 }

  const start = (slot: Slot) => {
    const token = {}
    slot.token = token
    slot.ready = false
    slot.thread = spawner!({
      message: (message) => {
        if (slot.token === token) received(slot, message)
      },
      exit: (reason) => {
        if (slot.token === token) exited(slot, reason)
      },
    })
  }

  const received = (slot: Slot, message: FromThread) => {
    if (message.type === 'ready') {
      slot.ready = true
      startFailures = 0
      return
    }
    if (message.type === 'cargo') {
      options.onCargoRun?.(message.app, message.run)
      return
    }
    slot.jobs.get(message.id)?.message(message)
  }

  /** The slot's thread is gone: its jobs end, a new thread takes its place (unless the threads cannot start) */
  const vacate = (slot: Slot, reason: (job: Job) => string, never: boolean, cause = '') => {
    slot.token = undefined
    slot.thread = undefined
    if (slot.stats) {
      retired.hits += slot.stats.hits
      retired.misses += slot.stats.misses
      slot.stats = undefined
    }
    const jobs = [...slot.jobs.values()]
    slot.jobs.clear()
    if (never && ++startFailures >= POOL_START_FAILURES && !fallback) {
      fallback = true
      warn(`[mariner] The render threads did not start (${cause}): the main thread renders`)
    }
    if (!closed && !fallback) start(slot)
    for (const job of jobs) {
      clearTimeout(job.watchdog)
      job.stopped(reason(job), never)
    }
  }

  const exited = (slot: Slot, reason: string) => {
    const never = !slot.ready
    if (!never) warn(`[mariner] Render thread ${slot.index + 1} stopped (${reason}): replaced`)
    vacate(slot, () => THREAD_STOPPED(reason), never, reason)
  }

  /** A job's thread did not answer in time: terminated and replaced */
  const stuck = (slot: Slot, late: Job, timedOut: string) => {
    if (![...slot.jobs.values()].includes(late)) return
    const thread = slot.thread
    warn(`[mariner] Render thread ${slot.index + 1} did not answer in time: stopped and replaced`)
    vacate(slot, (job) => (job === late ? timedOut : THREAD_REPLACED), false)
    thread?.terminate()
  }

  const ready = () =>
    (loading ??= options.spawner().then(
      (found) => {
        if (!found) {
          warn('[mariner] No worker threads here: the main thread renders')
          fallback = true
          return false
        }
        spawner = found
        for (let index = 0; index < size; index++) {
          const slot: Slot = { index, ready: false, jobs: new Map() }
          slots.push(slot)
          if (!closed) start(slot)
        }
        return true
      },
      (error: unknown) => {
        warn(
          `[mariner] The render threads could not start (${error instanceof Error ? error.message : String(error)}): the main thread renders`,
        )
        fallback = true
        return false
      },
    ))

  /**
   * The thread for a group: its first app's own (its modules loaded, its renders kept there), unless another has fewer
   * calls (a call's groups go to threads of their own); never one with a call past its time while another has none
   */
  const choose = (app: string) => {
    const now = Date.now()
    const live = slots.filter((slot) => slot.thread)
    const fresh = live.filter((slot) => {
      for (const job of slot.jobs.values()) if (job.deadline < now) return false
      return true
    })
    const candidates = fresh.length > 0 ? fresh : live
    let least = Infinity
    for (const slot of candidates) least = Math.min(least, slot.jobs.size)
    const own = slots[hashOf(app) % slots.length]!
    if (candidates.includes(own) && own.jobs.size <= least) return own
    return candidates.find((slot) => slot.jobs.size === least)
  }

  /** A group's islands answered without HTML: those of the apps whose part had not come (streamed: given now) */
  const stoppedRun = (
    input: RenderIslandsInput,
    call: CallOptions,
    reason: string,
    given: Map<string, RenderedApp>,
    began: number,
  ): GroupRun => {
    const ms = Date.now() - began
    const missing = new Map<string, RenderedIsland[]>()
    const islands = input.islands.map((island) => {
      const part = given.get(island.app)
      const rendered = part?.islands.find((one) => one.id === island.id)
      if (rendered) return rendered
      const failed: RenderedIsland = {
        app: island.app,
        ...(island.id !== undefined && { id: island.id }),
        attributes: {},
        ms,
        error: reason,
      }
      if (!part) {
        const list = missing.get(island.app)
        if (list) list.push(failed)
        else missing.set(island.app, [failed])
      }
      return failed
    })
    for (const [app, failed] of missing) call.onApp?.({ app, islands: failed, head: '' })
    const carried = decodeContexts(input.context)
    return {
      result: {
        islands,
        head: '',
        context: call.context === false || !carried ? '' : encodeContext(carried),
        cacheControl: 'no-cache',
        cookies: [],
      },
      heads: [],
    }
  }

  /** One group on a thread (the main thread's service once the threads cannot start) */
  const runGroup = (input: RenderIslandsInput, call: CallOptions): Promise<GroupRun> => {
    const slot = fallback ? undefined : choose(input.islands[0]!.app)
    if (!slot) {
      let heads: AppHead[] = []
      return main
        .pooledCall(input, { ...call, onHeads: (found) => (heads = found) })
        .then((result) => ({ result, heads }))
    }
    return new Promise<GroupRun>((resolve, reject) => {
      const id = nextId++
      const began = Date.now()
      const timeout = call.timeout ?? serviceTimeout
      const given = new Map<string, RenderedApp>()
      let heard = false
      const abort = () => {
        if (slot.jobs.get(id) === job) slot.thread?.post({ type: 'abort', id })
      }
      const done = () => {
        clearTimeout(job.watchdog)
        slot.jobs.delete(id)
        call.signal?.removeEventListener('abort', abort)
      }
      const job: Job = {
        deadline: began + timeout,
        watchdog: setTimeout(() => stuck(slot, job, RENDER_TIMED_OUT(timeout)), timeout + grace),
        message: (message) => {
          heard = true
          if (message.type === 'start') call.onStart?.(message.head, message.apps)
          else if (message.type === 'app') {
            given.set(message.part.app, message.part)
            call.onApp?.(message.part)
          } else if (message.type === 'rest') call.onRest?.(message.part)
          else if (message.type === 'done') {
            done()
            slot.stats = message.stats
            resolve({ result: message.result, heads: message.heads })
          } else if (message.type === 'failed') {
            done()
            reject(message.typeError ? new TypeError(message.error) : new Error(message.error))
          }
        },
        stopped: (reason, never) => {
          call.signal?.removeEventListener('abort', abort)
          // A thread that never answered rendered nothing: the group goes to another (or the main thread)
          if (never && !heard) runGroup(input, call).then(resolve, reject)
          else resolve(stoppedRun(input, call, reason, given, began))
        },
      }
      slot.jobs.set(id, job)
      call.signal?.addEventListener('abort', abort, { once: true })
      slot.thread!.post({
        type: 'call',
        id,
        input,
        ...(call.timeout !== undefined && { timeout: call.timeout }),
        ...(call.context === false && { context: false as const }),
        stream: call.onApp !== undefined,
      })
    })
  }

  /** The groups' answers as one call's: the islands in page order, the heads per app in first-island order */
  const merged = (input: RenderIslandsInput, groups: number[][], runs: GroupRun[], call: CallOptions) => {
    const first = new Map<string, number>()
    input.islands.forEach(({ app }, index) => {
      if (!first.has(app)) first.set(app, index)
    })
    const islands: RenderedIsland[] = new Array(input.islands.length)
    groups.forEach((group, g) => group.forEach((index, i) => (islands[index] = runs[g]!.result.islands[i]!)))
    const heads = runs.flatMap((run) => run.heads).sort((a, b) => first.get(a[0])! - first.get(b[0])!)
    let context = ''
    if (call.context !== false) {
      // The context carried in, each group's own apps over it (a group carries the others' as they came)
      const carried = decodeContexts(input.context)
      const into: PageViewContext = {
        v: 1,
        releases: { ...carried?.releases },
        cargo: { ...carried?.cargo },
        apps: [...(carried?.apps ?? [])],
        ...(carried?.seed !== undefined && { seed: carried.seed }),
        ...(carried?.varies && { varies: true }),
        ...(carried?.state && { state: { ...carried.state } }),
      }
      const before = new Set(into.apps)
      groups.forEach((group, g) => {
        const one = decodeContext(runs[g]!.result.context)
        if (!one) return
        const rendered = new Set(group.map((index) => input.islands[index]!.app))
        const own = new Set(rendered)
        for (const app of one.apps) {
          if (!before.has(app)) own.add(app)
          if (!into.apps.includes(app)) into.apps.push(app)
        }
        for (const app of own) {
          if (app in one.releases) into.releases[app] = one.releases[app]!
          if (app in one.cargo) into.cargo[app] = one.cargo[app]
        }
        for (const app of rendered) {
          const state = one.state?.[app]
          if (state) (into.state ??= {})[app] = state
          else if (into.state) delete into.state[app]
        }
        if (one.seed !== undefined && into.seed === undefined) into.seed = one.seed
        if (one.varies) into.varies = true
      })
      if (into.state && Object.keys(into.state).length === 0) delete into.state
      context = encodeContext(into)
    }
    const cookies: string[] = []
    for (const run of runs) for (const cookie of run.result.cookies) if (!cookies.includes(cookie)) cookies.push(cookie)
    return {
      islands,
      head: heads.map(([, head]) => head).join('\n'),
      context,
      cacheControl: runs.some((run) => run.result.cacheControl === 'no-store') ? 'no-store' : 'no-cache',
      cookies,
    } satisfies RenderIslandsResult
  }

  /** One call: its groups on the threads, merged; the main thread's service when there are no threads */
  const pooledCall = async (given: RenderIslandsInput, call: CallOptions = {}): Promise<RenderIslandsResult> => {
    const input = checkRenderInput(given)
    if (!(await ready()) || fallback) return main.pooledCall(input, call)
    const groups = callGroups(input.islands, await options.state())
    if (groups.length <= 1) {
      const run = await runGroup(input, call)
      call.onHeads?.(run.heads)
      return run.result
    }
    // One seed for every group: a canary splits each app alike, and one cookie is set
    const shared: RenderIslandsInput = input.seed === undefined ? { ...input, seed: newSeed() } : input
    // The start part once every group gave its own (or ended without one), each app's piece in first-island order
    const first = new Map<string, number>()
    input.islands.forEach(({ app }, index) => {
      if (!first.has(app)) first.set(app, index)
    })
    const { onHeads, onStart, ...hooks } = call
    const starts: (AppHead[] | undefined)[] = groups.map(() => undefined)
    let waiting = groups.length
    const started = (g: number, apps: AppHead[]) => {
      if (starts[g] !== undefined) return
      starts[g] = apps
      if (--waiting > 0 || !onStart) return
      const all = starts.flatMap((one) => one ?? []).sort((a, b) => first.get(a[0])! - first.get(b[0])!)
      onStart(all.map(([, head]) => head).join('\n'), all)
    }
    const runs = await Promise.all(
      groups.map((group, g) =>
        runGroup(
          { ...shared, islands: group.map((index) => shared.islands[index]!) },
          { ...hooks, ...(onStart && { onStart: (_head: string, apps: AppHead[]) => started(g, apps) }) },
        ).finally(() => started(g, [])),
      ),
    )
    const result = merged(input, groups, runs, call)
    onHeads?.(runs.flatMap((run) => run.heads).sort((a, b) => first.get(a[0])! - first.get(b[0])!))
    return result
  }

  const renderIslands = (input: RenderIslandsInput, options: RenderCallOptions = {}) =>
    pooledCall(input, {
      ...(options.signal && { signal: options.signal }),
      ...(options.timeout !== undefined && { timeout: options.timeout }),
      ...(options.context === false && { context: false as const }),
    })

  const renderIslandsStream = (input: RenderIslandsInput, options: RenderStreamOptions = {}) => {
    const checked = checkStreamInput(input)
    return streamParts(
      (hooks, signal) =>
        pooledCall(checked, { ...hooks, signal, ...(options.timeout !== undefined && { timeout: options.timeout }) }),
      options.signal,
    )
  }

  /** Every thread warmed (each imports the modules; with `render`, renders each app once) */
  const warm = async ({ render = false }: { render?: boolean } = {}): Promise<ServiceWarm> => {
    if (!(await ready()) || fallback) return main.warm({ render })
    const reports = await Promise.all(
      slots.map(
        (slot) =>
          new Promise<ServiceWarm>((resolve) => {
            if (!slot.thread) {
              resolve({ modules: 0, rendered: 0, failures: [] })
              return
            }
            const id = nextId++
            const job: Job = {
              deadline: Date.now() + POOL_WARM_TIMEOUT,
              watchdog: setTimeout(
                () => stuck(slot, job, `did not warm in ${POOL_WARM_TIMEOUT} ms`),
                POOL_WARM_TIMEOUT + grace,
              ),
              message: (message) => {
                if (message.type !== 'warmed') return
                clearTimeout(job.watchdog)
                slot.jobs.delete(id)
                slot.stats = message.stats
                resolve(message.report)
              },
              stopped: (reason) =>
                resolve({
                  modules: 0,
                  rendered: 0,
                  failures: [{ app: `render thread ${slot.index + 1}`, what: 'module', error: reason }],
                }),
            }
            slot.jobs.set(id, job)
            slot.thread.post({ type: 'warm', id, render })
          }),
      ),
    )
    const failures: ServiceWarm['failures'] = []
    const seen = new Set<string>()
    for (const report of reports) {
      for (const failure of report.failures) {
        const key = `${failure.app}\0${failure.what}\0${failure.error}`
        if (seen.has(key)) continue
        seen.add(key)
        failures.push(failure)
      }
    }
    return {
      modules: Math.max(0, ...reports.map((report) => report.modules)),
      rendered: Math.max(0, ...reports.map((report) => report.rendered)),
      failures,
    }
  }

  const cacheStats = (): RenderCacheStats | undefined => {
    if (fallback) return main.cacheStats()
    if (cacheShare === undefined) return undefined
    const total: RenderCacheStats = { hits: retired.hits, misses: retired.misses, entries: 0, size: 0, maxSize: 0 }
    for (let index = 0; index < size; index++) {
      const stats = slots[index]?.stats
      if (stats) addStats(total, stats)
      else total.maxSize += cacheShare
    }
    return total
  }

  return {
    renderIslands,
    renderIslandsStream,
    warm,
    pageKey: main.pageKey,
    pooledCall,
    cacheStats,
    close: () => {
      closed = true
      for (const slot of slots) {
        const thread = slot.thread
        vacate(slot, () => 'the renderer was closed', false)
        thread?.terminate()
      }
      main.close()
    },
  }
}

/** Each thread's share of the render cache (`createRenderPool`'s) with the store's spec: `false` stays `false` */
export const threadCache = (cache: RenderCacheOptions | undefined, threads: number): RenderCacheOptions =>
  cache === false
    ? false
    : {
        maxSize: Math.max(1024, Math.floor((cache?.maxSize ?? RENDER_CACHE_SIZE) / Math.max(1, Math.floor(threads)))),
        // A store's spec: each thread makes its own (a storage object cannot reach a thread)
        ...(typeof cache?.store === 'string' && { store: cache.store }),
        ...(cache?.storeTimeout !== undefined && { storeTimeout: cache.storeTimeout }),
      }

/**
 * A thread's side (`thread.ts`, and the tests' threads): each message the main thread sends answered with the
 * thread's service, a call's parts posted as they come, then its result with each app's head part apart
 */
export const answerThread = (service: RenderService, post: (message: FromThread) => void) => {
  /** The calls running, to abort one (its client went away) */
  const running = new Map<number, AbortController>()
  const call = async (message: Extract<ToThread, { type: 'call' }>) => {
    const { id } = message
    const controller = new AbortController()
    running.set(id, controller)
    let heads: AppHead[] = []
    try {
      const result = await service.pooledCall(message.input, {
        signal: controller.signal,
        ...(message.timeout !== undefined && { timeout: message.timeout }),
        ...(message.context === false && { context: false as const }),
        ...(message.stream && {
          onStart: (head: string, apps: AppHead[]) => post({ type: 'start', id, head, apps }),
          onApp: (part: RenderedApp) => post({ type: 'app', id, part }),
          onRest: (part: RenderedRest) => post({ type: 'rest', id, part }),
        }),
        onHeads: (found) => (heads = found),
      })
      const stats = service.cacheStats()
      post({ type: 'done', id, result, heads, ...(stats && { stats }) })
    } catch (error) {
      post({
        type: 'failed',
        id,
        error: error instanceof Error ? error.message : String(error),
        typeError: error instanceof TypeError,
      })
    } finally {
      running.delete(id)
    }
  }
  return (message: ToThread) => {
    if (message.type === 'abort') running.get(message.id)?.abort()
    else if (message.type === 'call') void call(message)
    else if (message.type === 'warm') {
      void service.warm({ render: message.render }).then((report) => {
        const stats = service.cacheStats()
        post({ type: 'warmed', id: message.id, report, ...(stats && { stats }) })
      })
    }
  }
}
