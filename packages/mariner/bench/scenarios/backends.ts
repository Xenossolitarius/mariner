import {
  clientParts,
  GO_CLIENTS,
  goMissing,
  goServer,
  prepareGo,
  preparePython,
  PYTHON_CLIENTS,
  pythonMissing,
  pythonServer,
} from '../lib/backends'
import { PORTS } from '../lib/config'
import { fetchOnce } from '../lib/load'
import { loadEstimate, profileTarget, runLoad, type LoadTarget } from '../lib/load-scenario'
import type { Server } from '../lib/processes'
import type { Scenario, ScenarioContext } from '../lib/scenario'
import { renderServer } from '../lib/servers'
import { marks, PAGES, RUNTIME_PATH, type Page } from '../lib/views'
import { expectedKnee, FIXED_RATE, HEAVY_CEILING } from './mariner'

// A backend package in front of Mariner's page endpoint, one scenario per language, client and page:
// `backend.{language}.{client}.{page}`. The backend (lib/backends.ts: Go's net/http app, servers/go; Python's ASGI app
// under uvicorn, servers/python) writes the bench's page with the package's template helper, its islands `ssr`, and its
// middleware sends it to the page endpoint of
// `sail serve --render` (one worker, no proxy); the browser gets the answer. The client is the package's code: `json`
// the page endpoint's JSON form (the package as of lib/backends.ts JSON_REVISION), the others its pipe in each stream
// mode (the working tree's package); Python's also with the ASGI path's client named (`in-order-threads`: the package
// without its `asgi` extra, the call and each wait for the answer in worker threads); Go's also over Mariner's Unix
// socket (`buffered-socket`, `in-order-socket`: the same Mariner, which listens on both), and with both ends' socket
// buffers the system's (`buffered-socket-os`, `in-order-socket-os`: the package's MARINER_RENDER_SOCKET_BUFFER=off and
// a Mariner of its own with `--socket-buffer off`), for `bench:pairs` against `-socket`.
//
// Each view is the page alone (k6 reads its first byte and its whole time). The CPU window reads every party's CPU
// and instructions (the backend's the main one), the views' p50, p95 and p99, the first byte's, and the backend's peak
// memory (a server started fresh for each scenario); it counts the connections the backend opened to Mariner (Mariner's
// accepted: a client that keeps its connections opens none a view)

const LANGUAGES = ['go', 'python'] as const
type Language = (typeof LANGUAGES)[number]

const PAGE_LIST: Page[] = ['light', 'heavy']

type Backend = {
  name: string
  port: number
  /** The clients it runs: one scenario each per page */
  clients: readonly string[]
  missing: (client: string) => string | undefined
  prepare: (clients: readonly string[]) => void
  server: (client: string) => Promise<Server>
  /** The knee when nothing is known, views/s */
  knee: Record<Page, number>
  /** The CPU window's rate, views/s (one uvicorn process is one core: Python's light page at half of Go's) */
  rate: Record<Page, number>
}

const BACKENDS: Record<Language, Backend> = {
  // One Mariner worker renders: Mariner alone's render call's knee, about
  go: {
    name: 'Go',
    port: PORTS.go,
    clients: GO_CLIENTS,
    missing: goMissing,
    prepare: prepareGo,
    server: goServer,
    knee: { light: 1250, heavy: 30 },
    rate: FIXED_RATE,
  },
  python: {
    name: 'Python',
    port: PORTS.python,
    clients: PYTHON_CLIENTS,
    missing: pythonMissing,
    prepare: preparePython,
    server: pythonServer,
    knee: { light: 600, heavy: 30 },
    rate: { light: 200, heavy: FIXED_RATE.heavy },
  },
}

const marinerKey = 'mariner-render:w1'
/** A backend per scenario: its peak memory is its own scenario's */
const backendKey = (language: Language, client: string, page: Page) => `${language}:${client}:${page}`

const prepared = new Map<Language, Promise<void>>()
const prepare = (language: Language) => async (log: (line: string) => void) => {
  let done = prepared.get(language)
  if (!done) {
    done = (async () => {
      const started = performance.now()
      BACKENDS[language].prepare(BACKENDS[language].clients)
      log(`  the ${BACKENDS[language].name} backend built (${((performance.now() - started) / 1000).toFixed(1)} s)`)
    })()
    prepared.set(language, done)
  }
  await done
}

const timed = async (port: number, path: string, expect?: string) => {
  const started = performance.now()
  const answer = await fetchOnce(port, { path })
  if (answer.status !== 200 || (expect && !answer.body.includes(expect))) return Infinity
  return performance.now() - started
}

/** Before each part: Mariner's file and the backend's light page rendered, answered at once (the slowest, ms) */
const probeOf = (port: number) => async () =>
  Math.max(await timed(PORTS.render, RUNTIME_PATH), await timed(port, PAGES.light.path, 'tides-status'))

/** The backend's last lines (its package's warnings: a call that failed, islands left to the browser) */
const whyOf = (server: Server) => () => {
  const last = server.output().trim().split('\n').at(-1)
  return last ? `backend: ${last.slice(0, 200)}` : ''
}

const rampOf = (context: ScenarioContext, id: string, page: Page, backend: Backend) => {
  const knee = expectedKnee(context, id, backend.knee[page])
  const to = page === 'heavy' ? Math.max(HEAVY_CEILING[1]!, 1.5 * knee) : 2 * knee
  return { from: Math.max(2, to / 10), to, ms: context.durations.ramp }
}

/** What the ASGI path's client named in a Python client is */
const HTTP_TITLES = { threads: 'in worker threads', aiohttp: 'on aiohttp' } as const

const scenarioOf = (language: Language, client: string, page: Page): Scenario => {
  const id = `backend.${language}.${client}.${page}`
  const { mode, http, socket, systemBuffers } = clientParts(client)
  const how =
    mode === 'json'
      ? 'the JSON form'
      : `the pipe, ${mode}${http ? `, the ASGI path ${HTTP_TITLES[http]}` : ''}` +
        `${socket ? ', over a Unix socket' : ''}${systemBuffers ? " with the system's buffers" : ''}`
  const backend = BACKENDS[language]
  // `-socket-os`: Mariner keeping the system's socket buffers, a server of its own
  const ownKey = systemBuffers ? `${marinerKey}:os` : marinerKey
  const socketBuffer = systemBuffers ? 'off' : undefined
  return {
    id,
    title: `The ${backend.name} package in front of the page endpoint, ${how}, the ${page} page`,
    servers: [ownKey, backendKey(language, client, page)],
    missing: () => backend.missing(client),
    k6: true,
    load: true,
    rate: backend.rate[page],
    prepare: prepare(language),
    estimate: (durations, parts) => loadEstimate(durations, parts, { start: 3 }),
    run: async (context) => {
      // `bench:ab`: Mariner of the variant's build, under a key of its own (the runner stops the other build's first)
      const { variant } = context
      const key = `${ownKey}${variant ? `:${variant.name}` : ''}`
      let mariner: Server
      if (context.profile) {
        await context.servers.drop(key)
        mariner = await context.servers.use(`${key}:profile`, () =>
          renderServer(1, { profile: profileTarget(context, id), cli: variant?.cli, socketBuffer }),
        )
      } else mariner = await context.servers.use(key, () => renderServer(1, { cli: variant?.cli, socketBuffer }))
      const server = await context.servers.use(backendKey(language, client, page), () => backend.server(client))
      const { path, apps } = PAGES[page]
      const expect = [...marks(apps), '</html>']
      // One view first: a page whose islands fell back fails here, with what the backend said
      const answer = await fetchOnce(backend.port, { path })
      const missing = expect.filter((mark) => !answer.body.includes(mark))
      if (answer.status !== 200 || missing.length)
        throw new Error(
          `${id}: ${path} answered ${answer.status}${missing.length ? ` without ${missing.join(', ')}` : ''}` +
            `\n${whyOf(server)()}`,
        )
      const target: LoadTarget = {
        id,
        port: backend.port,
        view: { parts: [{ path, expect }], ttfb: true },
        rate: context.rate ?? backend.rate[page],
        parties: () => [
          { name: language, pids: [server.child.pid!] },
          { name: 'mariner', pids: [mariner.child.pid!] },
        ],
        main: language,
        cpuKind: 'cpu',
        latencyKind: 'http',
        ramp: rampOf(context, id, page, backend),
        connections: { party: 'mariner', count: 'accepted', what: `${language} to Mariner`, expected: 0 },
        gateKnee: true,
        probe: probeOf(backend.port),
        bytes: Buffer.byteLength(answer.body),
        detail: true,
        why: whyOf(server),
      }
      await runLoad(context, target)
    },
  }
}

/** The backends' scenarios in run order: by language, client (one Mariner for all) and page */
export const backendScenarios = (): Scenario[] =>
  LANGUAGES.flatMap((language) =>
    BACKENDS[language].clients.flatMap((client) => PAGE_LIST.map((page) => scenarioOf(language, client, page))),
  )
