import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AnyProps } from '../../navigator/types'
import { type BundledFile, bundledFiles } from '../serve/files'
import { createStateCache, loadServeState } from '../serve/state'
import { contentTag } from '../utils/sha256'
import { decodeContext, type RenderIslandsInput } from './call'
import { RENDER_TIMED_OUT } from './page'
import {
  answerThread,
  callGroups,
  createRenderPool,
  type FromThread,
  POOL_START_FAILURES,
  THREAD_REPLACED,
  type ThreadSpawner,
  threadCache,
  type ToThread,
} from './pool'
import { createRenderService, type RenderService, type ServerModule } from './service'
import type { RenderStreamPart } from './stream'

// The render pool (server rendering, experimental) with threads made here: each a render service of its own over the
// same dir, its messages cloned and sent a task later as a worker's are. A stuck thread is one that never answers

const manifest = (app: string, ssr: Record<string, unknown>) => ({
  version: 1,
  name: app,
  entry: 'navigator.js',
  exports: ['navigator'],
  files: [],
  integrity: {},
  navigators: [],
  shared: {},
  cargo: null,
  links: 'pinned',
  ssr: { css: [`style-${app}.css`], ...ssr },
})

/** a imports b; c and loop alone (loop's render never ends: its thread never answers) */
const DIST: Record<string, string> = Object.fromEntries(
  [
    ['a', { server: 'server-a.mjs', imports: ['b'] }],
    ['b', { server: 'server-b.mjs' }],
    ['c', { server: 'server-c.mjs' }],
    ['loop', { server: 'server-loop.mjs' }],
  ].flatMap(([app, ssr]) => [
    [`${app as string}/navigator.js`, 'export const navigator = {}\n'],
    [`${app as string}/mariner-manifest.json`, JSON.stringify(manifest(app as string, ssr as Record<string, unknown>))],
    [`${app as string}/server-${app as string}.mjs`, `server ${app as string}`],
    [`${app as string}/style-${app as string}.css`, 'p{}'],
  ]),
)

const table = (files: Record<string, string>): Record<string, BundledFile> =>
  Object.fromEntries(
    Object.entries(files).map(([file, text]) => [
      file,
      { size: text.length, etag: contentTag(text), load: async () => ({ default: text }) },
    ]),
  )

const moduleOf = (app: string): ServerModule => ({
  navigator: {
    render: async (props: AnyProps) => ({ html: `<p>${app} ${String(props.name)}</p>`, head: `<meta name="${app}">` }),
  },
})

const serviceOf = (options: { timeout?: number; cache?: false } = {}) => {
  const files = bundledFiles(table(DIST))
  const state = createStateCache(() => loadServeState(files), 0)
  const service = createRenderService({
    files,
    state: state.get,
    cargo: () => Promise.reject(new Error('no cargo')),
    serverModules: async (file) => moduleOf(file.split('/')[0]!),
    ...options,
  })
  return { service, state: state.get }
}

type Threads = {
  spawner: ThreadSpawner
  spawned: number
  terminated: number
  aborted: number[]
  /** The calls each thread was given */
  calls: string[][]
}

/** Threads in this process: each its own service; one given a call of `stuckOn` answers nothing after it */
const threadsOf = ({ stuckOn, dying = 0 }: { stuckOn?: string; dying?: number } = {}): Threads => {
  const made: Threads = { spawner: undefined!, spawned: 0, terminated: 0, aborted: [], calls: [] }
  made.spawner = (events) => {
    const index = made.spawned++
    const calls: string[] = []
    made.calls.push(calls)
    let gone = false
    let blocked = false
    // The first `dying` threads end before they answer at all
    if (index < dying) {
      setTimeout(() => !gone && events.exit('exit code 1'), 0)
      return { post: () => {}, terminate: () => void (gone = true) }
    }
    const { service } = serviceOf()
    const post = (message: FromThread) => {
      const copy = structuredClone(message)
      setTimeout(() => !gone && !blocked && events.message(copy), 0)
    }
    const answer = answerThread(service, post)
    post({ type: 'ready' })
    return {
      post: (message: ToThread) => {
        const copy = structuredClone(message)
        if (gone || blocked) return
        if (copy.type === 'abort') made.aborted.push(copy.id)
        if (copy.type === 'call') {
          calls.push(copy.input.islands.map((island) => island.app).join(','))
          if (stuckOn && copy.input.islands.some((island) => island.app === stuckOn)) {
            blocked = true
            return
          }
        }
        setTimeout(() => answer(copy), 0)
      },
      terminate: () => {
        gone = true
        made.terminated++
      },
    }
  }
  return made
}

const poolOf = (
  threads: Threads | undefined,
  options: { threads?: number; timeout?: number; warn?: () => void } = {},
) => {
  const { service, state } = serviceOf({ cache: false })
  const warnings: string[] = []
  const pool = createRenderPool({
    threads: options.threads ?? 2,
    main: service,
    state,
    spawner: async () => threads?.spawner,
    grace: 30,
    ...(options.timeout !== undefined && { timeout: options.timeout }),
    warn: (message) => warnings.push(message),
  })
  return { pool, warnings }
}

const input = (...apps: string[]): RenderIslandsInput => ({
  islands: apps.map((app, i) => ({ app, props: { name: `n${i}` }, id: `i${i}` })),
  seed: 'seed-0',
})

const withoutMs = (result: { islands: { ms: number }[] }) => result.islands.map(({ ms: _, ...island }) => island)

const partsOf = async (stream: AsyncIterable<RenderStreamPart>) => {
  const parts: RenderStreamPart[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

let open: RenderService[] = []
afterEach(() => {
  for (const one of open) one.close()
  open = []
})
const kept = <T extends { pool: RenderService }>(made: T) => {
  open.push(made.pool)
  return made
}

describe('the render pool (server rendering, experimental)', () => {
  it("groups a call's islands: apps needing one another or a same app together, every other app alone", async () => {
    const { state } = serviceOf()
    const current = await state()
    expect(callGroups(input('a', 'c', 'b', 'a').islands, current)).toEqual([[0, 2, 3], [1]])
    expect(callGroups(input('c', 'loop').islands, current)).toEqual([[0], [1]])
    // An app it does not know: alone
    expect(callGroups(input('nope', 'c').islands, current)).toEqual([[0], [1]])
  })

  it('answers a call of several groups as one service answers it: the islands, the head in page order, the context', async () => {
    const threads = threadsOf()
    const { pool } = kept(poolOf(threads))
    const alone = serviceOf().service
    const call = input('a', 'c', 'b')
    const [pooled, direct] = await Promise.all([pool.renderIslands(call), alone.renderIslands(call)])
    expect(withoutMs(pooled)).toEqual(withoutMs(direct))
    expect(pooled.head).toBe(direct.head)
    expect(pooled.head.indexOf('style-c')).toBeLessThan(pooled.head.indexOf('style-b'))
    expect(pooled.cacheControl).toBe(direct.cacheControl)
    const context = decodeContext(pooled.context)!
    expect(context.apps.sort()).toEqual(decodeContext(direct.context)!.apps.sort())
    expect(context.releases).toEqual(decodeContext(direct.context)!.releases)
    // Two groups on the two threads: a and b on one, c on the other
    expect(threads.calls.flat().sort()).toEqual(['a,b', 'c'])
    // A call carrying the context gives no stylesheet again (only its renders' heads)
    const next = await pool.renderIslands({ ...input('c', 'a'), context: pooled.context })
    expect(next.head).toBe('<meta name="c">\n<meta name="a">')
    expect(next.islands.map((island) => island.html)).toEqual(['<p>c n0</p>', '<p>a n1</p>'])
  })

  it('streams a call of several groups: one start part (every app in page order), each app as it comes, one end', async () => {
    const { pool } = kept(poolOf(threadsOf()))
    const alone = serviceOf().service
    const [pooled, direct] = await Promise.all([
      partsOf(pool.renderIslandsStream(input('a', 'c', 'b'))),
      partsOf(alone.renderIslandsStream(input('a', 'c', 'b'))),
    ])
    expect(pooled[0]).toEqual(direct[0])
    expect(pooled.at(-1)!.type).toBe('end')
    expect(
      pooled.flatMap((part) => (part.type === 'app' ? [part.app] : [])).sort((x, y) => x.localeCompare(y)),
    ).toEqual(['a', 'b', 'c'])
  })

  it('stops a thread that does not answer past the timeout: its islands without HTML, the others rendered, a new thread', async () => {
    const threads = threadsOf({ stuckOn: 'loop' })
    const { pool, warnings } = kept(poolOf(threads, { timeout: 60 }))
    const began = Date.now()
    const result = await pool.renderIslands(input('c', 'loop'))
    expect(Date.now() - began).toBeLessThan(1000)
    expect(result.islands[0]!.html).toBe('<p>c n0</p>')
    expect(result.islands[1]).toMatchObject({ app: 'loop', id: 'i1', attributes: {}, error: RENDER_TIMED_OUT(60) })
    expect(result.islands[1]!.html).toBeUndefined()
    expect(threads.terminated).toBe(1)
    expect(threads.spawned).toBe(3)
    expect(warnings.join('\n')).toContain('did not answer in time: stopped and replaced')
    // The thread that replaced it renders
    const again = await pool.renderIslands(input('c', 'a'))
    expect(again.islands.map((island) => island.html)).toEqual(['<p>c n0</p>', '<p>a n1</p>'])
  })

  it('answers the other calls of a stopped thread too: their islands without HTML', async () => {
    const threads = threadsOf({ stuckOn: 'loop' })
    const { pool } = kept(poolOf(threads, { threads: 1, timeout: 60 }))
    const stuck = pool.renderIslands(input('loop'))
    // The same thread (the only one), before the stuck call's time: blocked behind it
    const behind = pool.renderIslands(input('c'))
    const [first, second] = await Promise.all([stuck, behind])
    expect(first.islands[0]!.error).toBe(RENDER_TIMED_OUT(60))
    expect(second.islands[0]!.error).toBe(THREAD_REPLACED)
    expect(threads.terminated).toBe(1)
  })

  it("streams a stopped group's apps without HTML, then the end", async () => {
    const { pool } = kept(poolOf(threadsOf({ stuckOn: 'loop' }), { timeout: 60 }))
    const parts = await partsOf(pool.renderIslandsStream(input('c', 'loop')))
    expect(parts.map((part) => part.type)).toEqual(['start', 'app', 'app', 'end'])
    const loop = parts.find((part) => part.type === 'app' && part.app === 'loop')
    expect(loop).toMatchObject({ islands: [{ app: 'loop', id: 'i1', error: RENDER_TIMED_OUT(60) }], head: '' })
    const c = parts.find((part) => part.type === 'app' && part.app === 'c')
    expect(c).toMatchObject({ islands: [{ html: '<p>c n0</p>' }] })
  })

  it('gives the call of a thread that ended before it answered to another; after three such ends, the main thread renders', async () => {
    const once = kept(poolOf(threadsOf({ dying: 1 }), { threads: 1 }))
    const result = await once.pool.renderIslands(input('c'))
    expect(result.islands[0]!.html).toBe('<p>c n0</p>')
    const never = kept(poolOf(threadsOf({ dying: 99 }), { threads: 1 }))
    const fallen = await never.pool.renderIslands(input('c'))
    expect(fallen.islands[0]!.html).toBe('<p>c n0</p>')
    expect(never.warnings).toEqual([
      '[mariner] The render threads did not start (exit code 1): the main thread renders',
    ])
    expect(POOL_START_FAILURES).toBe(3)
  })

  it('renders in the main thread where there are no threads, with a warning', async () => {
    const { pool, warnings } = kept(poolOf(undefined))
    const result = await pool.renderIslands(input('a', 'c'))
    expect(result.islands.map((island) => island.html)).toEqual(['<p>a n0</p>', '<p>c n1</p>'])
    expect(warnings).toEqual(['[mariner] No worker threads here: the main thread renders'])
  })

  it("aborts a call on its thread when the caller's signal does; a bad input throws as the service's", async () => {
    const threads = threadsOf({ stuckOn: 'loop' })
    const { pool } = kept(poolOf(threads, { timeout: 60 }))
    const controller = new AbortController()
    const call = pool.renderIslands(input('loop'), { signal: controller.signal })
    await vi.waitFor(() => expect(threads.calls.flat()).toContain('loop'))
    controller.abort()
    await call
    await expect(pool.renderIslands({ islands: 'no' } as never)).rejects.toThrow(TypeError)
    expect(() => pool.renderIslandsStream({ islands: [{ app: 'c' }] })).toThrow(/id/)
  })

  it("warms every thread and merges what they did; the cache's counts are the threads' summed", async () => {
    const threads = threadsOf()
    const { service, state } = serviceOf({ cache: false })
    const pool = createRenderPool({
      threads: 2,
      main: service,
      state,
      spawner: async () => threads.spawner,
      cache: { maxSize: 4096 },
    })
    open.push(pool)
    expect(pool.cacheStats()).toEqual({ hits: 0, misses: 0, entries: 0, size: 0, maxSize: 4096 })
    const warmed = await pool.warm({ render: true })
    expect(warmed).toEqual({ modules: 4, rendered: 4, failures: [] })
    // Each thread's own counts (here a 64 MiB cache each), summed
    expect(pool.cacheStats()).toMatchObject({ hits: 0, misses: 0, maxSize: 2 * 64 * 1024 * 1024 })
    expect(threads.spawned).toBe(2)
    pool.close()
    expect(threads.terminated).toBe(2)
  })
})

describe('threadCache', () => {
  it("divides the cache between the threads and gives each a store's spec, never a store object", () => {
    expect(threadCache(false, 4)).toBe(false)
    expect(threadCache({ maxSize: 64 * 1024 * 1024, store: 'redis://cache:6379', storeTimeout: 20 }, 4)).toEqual({
      maxSize: 16 * 1024 * 1024,
      store: 'redis://cache:6379',
      storeTimeout: 20,
    })
    expect(threadCache({ maxSize: 4096, store: { getItem: async () => null, setItem: async () => {} } }, 2)).toEqual({
      maxSize: 2048,
    })
  })
})
