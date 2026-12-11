import fs from 'node:fs'
import path from 'node:path'
import { LARAVEL_SOCKET } from '../lib/config'
import { fetchOnce } from '../lib/load'
import { CONNECTION_CAP, loadEstimate, profileTarget, runLoad, type LoadTarget } from '../lib/load-scenario'
import {
  DEFAULT_CHILDREN,
  PHP_DIR,
  PHP_PORTS,
  phpReusesConnections,
  phpStackMissing,
  phpStackVersions,
  preparePhpStack,
  startMarinerServer,
  startPhpStack,
  STATIC_PATH,
  type PhpStack,
} from '../lib/php-stack'
import type { Server } from '../lib/processes'
import type { Scenario, ScenarioContext } from '../lib/scenario'
import { marks, RUNTIME_PATH, type Page } from '../lib/views'
import { expectedKnee, HEAVY_CEILING } from './mariner'

// Laravel and Mariner on a production-style PHP stack (lib/php-stack.ts: nginx in front of PHP-FPM, a static pool of
// 8 children, OPcache on, Composer's optimized autoloader), the workbench's light page (tides, logbook and buoy with
// `@mariner`, promo client-only) and the bench's heavy page (ledger and roster, about 25 ms of render), one scenario per
// setup, mode, page and Mariner worker count:
//
// - `laravel.alone.{page}`: the page with no render call (`?ssr=0`: the islands left to the browser), what PHP serves;
// - `laravel.front-{mode}.{page}.w{n}`: nginx → PHP-FPM → the `mariner` middleware → `sail serve --render --workers n`,
//   buffered (one call per page), one call per app (`?calls=app`), streamed in any order (`/stream`) and in order
//   (`/in-order`);
// - `laravel.mariner-{mode}.{page}.w{n}`: `sail serve --proxy --workers n` → nginx → PHP-FPM, Laravel in its proxy mode
//   (the `Mariner-Proxy` header: no call, the islands left `ssr`), buffered, in order and in any order;
// - `laravel.pipe-{mode}.{page}.w1`: Laravel in front as `front-`, the package's other form (`MARINER_PAGE_FORM=pipe`,
//   its own PHP-FPM pool: the variable is the form, set by its environment; `front-` runs `render`): the middleware
//   posts the page to the page endpoint's pipe and copies the answer as it arrives, buffered (`/`), in order
//   (`/in-order`) and in any order (`/stream`). Each `front-`/`pipe-` view's PHP peak memory is what `bench:pairs`
//   compares (`memory`), and with it the first byte of every view (`ScenarioContext.firstByte`);
// - `laravel.socket-{mode}.{page}.w1`: Laravel in front as `front-`, its render calls over Mariner's Unix socket
//   (`MARINER_RENDER_SOCKET`: CURLOPT_UNIX_SOCKET_PATH, with the persistent curl share; its own PHP-FPM pool; the same
//   Mariner, which listens on its port and on LARAVEL_SOCKET, its socket's buffers raised to 128 KiB where the
//   system's are lower: `--socket-buffer`'s default; nginx stays on TCP toward k6), buffered and in order: for
//   `bench:pairs` against `front-`;
// - `laravel.socket-os-{mode}.{page}.w1`: the same with Mariner's socket keeping the system's buffers (a Mariner of its
//   own, `--socket-buffer off`; PHP's curl cannot set a Unix socket's buffers, so its end is the system's in both):
//   for `bench:pairs` against `socket-`.
//
// The CPU per view is every party's (PHP-FPM's master and children, nginx's, Mariner's), at one fixed rate per page for
// all of them (laravelRate). The CPU window counts the new connections a view opens (`{id}.connections`): Laravel in
// front's render calls to Mariner, Mariner in front's to nginx. On PHP 8.5+ the package keeps its connections to
// Mariner (a persistent curl share per PHP-FPM child): a view opens none. Before it, PHP's curl opens a connection per
// render call and closes it with the request, each holding a port in TIME_WAIT for 30 s (macOS), of 16,384: then the
// light page's rate is lower, Laravel in front's scenarios wait for ports before their CPU window when they must, and
// their ramp is capped at CONNECTION_CAP connections: a steeper, shorter ramp around the knee they expect (cappedRamp),
// its knee a lower bound when the cap comes first

type Setup = 'alone' | 'front' | 'mariner' | 'pipe' | 'socket' | 'socket-os'
const FRONT_MODES = ['buffered', 'calls-app', 'any-order', 'in-order'] as const
const MARINER_MODES = ['buffered', 'in-order', 'any-order'] as const
const PIPE_MODES = ['buffered', 'in-order', 'any-order'] as const
const SOCKET_MODES = ['buffered', 'in-order'] as const
type LaravelMode = (typeof FRONT_MODES)[number] | (typeof MARINER_MODES)[number]

const APPS: Record<Page, string[]> = { light: ['tides', 'logbook', 'buoy'], heavy: ['ledger', 'roster'] }
const PAGES: Page[] = ['light', 'heavy']
const WORKERS = [1, 4] as const

/**
 * Every Laravel scenario's fixed rate, views/s: one per page, the light page's about a sixth of its knee as Mariner
 * alone's is. Before PHP 8.5 a light view opens up to three connections (calls-app) of the 550 or so a second the
 * ports allow: 50 there
 */
export const laravelRate = (page: Page) => (page === 'heavy' ? 15 : phpReusesConnections() ? 200 : 50)

/** The knee when nothing is known, views/s at one Mariner worker (the light page is PHP's: no more with 4) */
const DEFAULT_KNEE: Record<Page, Record<string, number>> = {
  light: {
    alone: 2000,
    'front-buffered': 1250,
    'front-calls-app': 1000,
    'front-any-order': 1000,
    'front-in-order': 1250,
    'mariner-buffered': 1500,
    'mariner-in-order': 1500,
    'mariner-any-order': 1250,
    'pipe-buffered': 1250,
    'pipe-in-order': 1250,
    'pipe-any-order': 1000,
    'socket-buffered': 1250,
    'socket-in-order': 1250,
    'socket-os-buffered': 1250,
    'socket-os-in-order': 1250,
  },
  heavy: {
    alone: 2500,
    'front-buffered': 30,
    'front-calls-app': 27,
    'front-any-order': 30,
    'front-in-order': 30,
    'mariner-buffered': 30,
    'mariner-in-order': 30,
    'mariner-any-order': 27,
    'pipe-buffered': 30,
    'pipe-in-order': 30,
    'pipe-any-order': 30,
    'socket-buffered': 30,
    'socket-in-order': 30,
    'socket-os-buffered': 30,
    'socket-os-in-order': 30,
  },
}
const HEAVY_SCALE: Record<number, number> = { 1: 1, 4: 3 }

/** The page's route on the workbench: the light page's own, the heavy page's under `/heavy` */
const route = (page: Page, mode: LaravelMode | 'alone') => {
  const base = page === 'light' ? '' : '/heavy'
  if (mode === 'alone') return `${base || '/'}?ssr=0`
  if (mode === 'any-order') return `${base}/stream`
  if (mode === 'in-order') return `${base}/in-order`
  if (mode === 'calls-app') return `${base || '/'}?calls=app`
  return base || '/'
}

/** Whether Laravel calls Mariner over its Unix socket (`socket-`, `socket-os-`) */
const onSocket = (setup: Setup) => setup === 'socket' || setup === 'socket-os'

/** The render calls a view makes (Laravel in front: one per page, or one per app; on the pipe the page's one) */
const callsOf = (setup: Setup, mode: LaravelMode | 'alone', page: Page) =>
  setup === 'pipe' ? 1 : setup !== 'front' && !onSocket(setup) ? 0 : mode === 'calls-app' ? APPS[page].length : 1

/** The connections a view is expected to open: a render call's own before PHP 8.5, none after (the CPU window counts) */
const churnOf = (setup: Setup, mode: LaravelMode | 'alone', page: Page) =>
  phpReusesConnections() ? 0 : callsOf(setup, mode, page)

/**
 * The PHP stack of a setup: one pool per form of the package (`MARINER_PAGE_FORM`), `render` (the render endpoint:
 * `alone`, `front-`, and `mariner-`, where it makes no call) or `pipe` (the page endpoint's pipe), and one for the
 * render form over the socket (`socket-` and `socket-os-`, whose PHP is the same: MARINER_RENDER_SOCKET)
 */
const phpKey = (setup: Setup) => (setup === 'pipe' ? 'php-pipe' : onSocket(setup) ? 'php-socket' : 'php')
const formOf = (setup: Setup) => (setup === 'pipe' ? 'pipe' : 'render')
/** Laravel's environment for a setup: its form, and for `socket-` its render calls on the socket (the pool clears the rest) */
const phpEnv = (setup: Setup): Record<string, string> => ({
  MARINER_PAGE_FORM: formOf(setup),
  ...(onSocket(setup) && { MARINER_RENDER_SOCKET: LARAVEL_SOCKET }),
})
/** Mariner's server for a setup: one per worker count; `socket-os-` one of its own keeping the system's socket buffers */
const marinerKey = (workers: number, setup?: Setup) => `mariner-php:w${workers}${setup === 'socket-os' ? ':os' : ''}`
const socketBufferOf = (setup: Setup) => (setup === 'socket-os' ? 'off' : undefined)

let prepared: Promise<void> | undefined
const prepare = async (log: (line: string) => void) => {
  prepared ??= (async () => {
    const versions = phpStackVersions()
    const started = performance.now()
    preparePhpStack()
    log(
      `  ${versions.phpFpm} · nginx ${versions.nginx} · PHP-FPM static pool of ${DEFAULT_CHILDREN}, OPcache on, ` +
        `the optimized autoloader (ready in ${((performance.now() - started) / 1000).toFixed(1)} s)`,
    )
  })()
  await prepared
}

/** A request's time, ms; Infinity when it is not a 200 with `expect` in it (nginx's fast 502s are no answer) */
const timed = async (port: number, requestPath: string, expect?: string) => {
  const started = performance.now()
  const answer = await fetchOnce(port, { path: requestPath })
  if (answer.status !== 200 || (expect && !answer.body.includes(expect))) return Infinity
  return performance.now() - started
}

/**
 * Before each part: nginx's file and a Laravel page with no call answered at once, and with Mariner a page with its
 * render call and each worker's file (each fresh connection goes to the next worker): nothing still busy (the slowest)
 */
const probeOf = (workers: number) => async () => {
  let slowest = Math.max(await timed(PHP_PORTS.nginx, STATIC_PATH), await timed(PHP_PORTS.nginx, '/?ssr=0'))
  if (workers) {
    slowest = Math.max(slowest, await timed(PHP_PORTS.nginx, '/', 'tides-status'))
    for (let index = 0; index < workers; index++)
      slowest = Math.max(slowest, await timed(PHP_PORTS.mariner, RUNTIME_PATH))
  }
  return slowest
}

/** The last line of nginx's error log and of Laravel's: why views failed (PHP-FPM's backlog full, a call refused) */
const whyOf = (stack: PhpStack) => () => {
  const file = path.join(PHP_DIR, 'nginx/error.log')
  const nginx = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').at(-1) : undefined
  const laravel = stack.laravelLog().trim().split('\n').at(-1)
  return [nginx && `nginx: ${nginx.slice(0, 200)}`, laravel && `Laravel: ${laravel.slice(0, 200)}`]
    .filter(Boolean)
    .join('\n      ')
}

/**
 * Laravel in front's ramp under the connection cap: views of `perView` connections, CONNECTION_CAP of them, so the
 * ramp goes from 0.6 to 1.6 times the knee it expects, over as long as the cap allows (the knee is reached after about
 * 0.32·T·K views, and the 2 s after it need 2.4·K more), between 4 s and `durations.rampCapped`. A wrong guess makes a
 * lower bound (or a knee at the ramp's start): the next run starts from what this one found
 */
export const cappedRamp = (knee: number, perView: number, longest: number) => {
  const views = CONNECTION_CAP / perView
  const seconds = Math.min(longest / 1000, Math.max(4, (views - 2.4 * knee) / (0.32 * knee)))
  return { from: Math.max(2, 0.6 * knee), to: 1.6 * knee, ms: Math.round(seconds * 1000) }
}

/** The views a normal ramp sends until the knee and 2 s past it (from a tenth of `to`, to twice the knee) */
const rampViews = (knee: number, seconds: number) => 0.267 * seconds * knee + 2.4 * knee

const rampOf = (
  context: ScenarioContext,
  id: string,
  setup: Setup,
  mode: LaravelMode | 'alone',
  page: Page,
  w: number,
) => {
  const rendered = page === 'heavy' && setup !== 'alone'
  const fallback = DEFAULT_KNEE[page][setup === 'alone' ? 'alone' : `${setup}-${mode}`]!
  const knee = expectedKnee(context, id, fallback * (rendered ? HEAVY_SCALE[w]! : 1))
  const perView = churnOf(setup, mode, page)
  const longest = perView ? context.durations.rampCapped : context.durations.ramp
  if (perView && rampViews(knee, longest / 1000) * perView > CONNECTION_CAP) return cappedRamp(knee, perView, longest)
  const to = rendered ? Math.max(HEAVY_CEILING[w]!, 1.5 * knee) : 2 * knee
  return { from: Math.max(2, to / 10), to, ms: longest }
}

const scenarioOf = (setup: Setup, mode: LaravelMode | 'alone', page: Page, workers: number): Scenario => {
  const id = setup === 'alone' ? `laravel.alone.${page}` : `laravel.${setup}-${mode}.${page}.w${workers}`
  const port = setup === 'mariner' ? PHP_PORTS.mariner : PHP_PORTS.nginx
  const what =
    setup === 'alone'
      ? 'Laravel alone (no render call)'
      : setup === 'front'
        ? `Laravel in front, ${mode}`
        : setup === 'pipe'
          ? `Laravel in front on the page endpoint's pipe, ${mode}`
          : setup === 'socket'
            ? `Laravel in front over Mariner's Unix socket, ${mode}`
            : setup === 'socket-os'
              ? `Laravel in front over Mariner's Unix socket with the system's buffers, ${mode}`
              : `Mariner in front of Laravel, ${mode}`
  // Laravel calling Mariner, either form, either way: PHP's peak memory and every view's first byte for `bench:pairs`
  const inFront = setup === 'front' || setup === 'pipe' || onSocket(setup)
  return {
    id,
    title: `${what}, the ${page} page${setup === 'alone' ? '' : `, ${workers} Mariner worker${workers > 1 ? 's' : ''}`}`,
    servers: setup === 'alone' ? [phpKey(setup)] : [phpKey(setup), marinerKey(workers, setup)],
    missing: phpStackMissing,
    // `bench:pairs` against `front-`: Laravel's rate, not the page's FIXED_RATE (read when asked: PHP's version)
    ...((setup === 'pipe' || onSocket(setup)) && {
      get rate() {
        return laravelRate(page)
      },
    }),
    k6: true,
    load: true,
    prepare,
    estimate: (durations, parts) =>
      loadEstimate(durations, parts, {
        start: 3,
        rampMs: churnOf(setup, mode, page) ? durations.rampCapped : durations.ramp,
      }),
    run: async (context) => {
      const stack = await context.servers.use(phpKey(setup), () =>
        startPhpStack({ children: DEFAULT_CHILDREN, env: phpEnv(setup) }),
      )
      let mariner: Server | undefined
      if (setup !== 'alone') {
        // With a variant (`bench:ab`): its build, under a key of its own (the runner stops it before the other's starts)
        const variant = context.variant
        const key = `${marinerKey(workers, setup)}${variant ? `:${variant.name}` : ''}`
        const socketBuffer = socketBufferOf(setup)
        if (context.profile) {
          await context.servers.drop(key)
          mariner = await context.servers.use(`${key}:profile`, () =>
            startMarinerServer(workers, { profile: profileTarget(context, id), cli: variant?.cli, socketBuffer }),
          )
        } else
          mariner = await context.servers.use(key, () =>
            startMarinerServer(workers, { cli: variant?.cli, socketBuffer }),
          )
      }
      const requestPath = route(page, mode)
      const expect = setup === 'alone' ? ['</html>'] : [...marks(APPS[page]), '</html>']
      // One view first: a page whose islands fell back fails here, with what it answered
      const answer = await fetchOnce(port, { path: requestPath })
      const missing = expect.filter((mark) => !answer.body.includes(mark))
      if (answer.status !== 200 || missing.length)
        throw new Error(
          `${id}: ${requestPath} answered ${answer.status}${missing.length ? ` without ${missing.join(', ')}` : ''}` +
            `\n${whyOf(stack)()}`,
        )
      const target: LoadTarget = {
        id,
        port,
        view: {
          parts: [{ path: requestPath, expect }],
          ttfb: mode === 'any-order' || mode === 'in-order' || (inFront && !!context.firstByte),
        },
        rate: context.rate ?? laravelRate(page),
        parties: () => [
          { name: 'php', pids: [stack.fpm.child.pid!] },
          { name: 'nginx', pids: [stack.nginx.child.pid!] },
          ...(mariner ? [{ name: 'mariner', pids: [mariner.child.pid!] }] : []),
        ],
        main: mariner ? 'mariner' : 'php',
        ...(inFront && { memory: 'php' }),
        cpuKind: 'laravel',
        latencyKind: 'laravel',
        ramp: rampOf(context, id, setup, mode, page, workers),
        // Counted in Mariner's processes: PHP's connections it accepted (Laravel in front, over the port or the
        // socket), its own to nginx (in front)
        ...(inFront && {
          connections: {
            party: 'mariner',
            count: 'accepted',
            what: 'PHP to Mariner',
            expected: churnOf(setup, mode, page),
          },
        }),
        ...(setup === 'mariner' && {
          connections: { party: 'mariner', count: 'opened', what: 'Mariner to nginx', expected: 0 },
        }),
        gateKnee: true,
        probe: probeOf(mariner ? workers : 0),
        ...(workers === 1 && { bytes: Buffer.byteLength(answer.body) }),
        why: whyOf(stack),
      }
      await runLoad(context, target)
    },
  }
}

/**
 * Laravel's scenarios in run order: alone, then by Mariner's worker count (one server each), page, setup and mode, then
 * the pipe's and the socket's (a PHP-FPM pool of their own each, one Mariner worker), the socket's with the system's
 * buffers last (a Mariner of its own)
 */
export const laravelScenarios = (): Scenario[] => [
  ...PAGES.map((page) => scenarioOf('alone', 'alone', page, 0)),
  ...WORKERS.flatMap((workers) =>
    PAGES.flatMap((page) => [
      ...FRONT_MODES.map((mode) => scenarioOf('front', mode, page, workers)),
      ...MARINER_MODES.map((mode) => scenarioOf('mariner', mode, page, workers)),
    ]),
  ),
  ...PAGES.flatMap((page) => PIPE_MODES.map((mode) => scenarioOf('pipe', mode, page, 1))),
  ...PAGES.flatMap((page) => SOCKET_MODES.map((mode) => scenarioOf('socket', mode, page, 1))),
  ...PAGES.flatMap((page) => SOCKET_MODES.map((mode) => scenarioOf('socket-os', mode, page, 1))),
]
