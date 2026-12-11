import http from 'node:http'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { acquireBenchLock, benchLockHeld } from '../../bench/lib/lock'
import {
  octaneMissing,
  PHP_PORTS,
  phpStackMissing,
  preparePhpStack,
  startOctaneStack,
  startPhpStack,
  type OctaneStack,
  type PhpStack,
} from '../../bench/lib/php-stack'
import { start, type Server } from '../../bench/lib/processes'

// The Laravel package's streamed pages as production serves them (server rendering, experimental): the bench's PHP
// stack (bench/lib/php-stack.ts: nginx in front of PHP-FPM, OPcache, Testbench's skeleton with the package's
// workbench) with nginx's gzip on, and Laravel under Octane with FrankenPHP (Octane's own command and Caddyfile, which
// compresses too), each answering a page of three islands in any order and in order, with and without
// `Accept-Encoding: gzip`. The render service is the package's stand-in endpoint
// (integrations/laravel/tests/fixtures/stream-endpoint.mjs), whose apps finish 200, 400 and 600 ms after the call: the
// test reads when each part reaches the client. The same page through the page endpoint's pipe (`mariner.form` `pipe`,
// set by its routes) goes to the shared fake page endpoint (integrations/fixtures/page-endpoint.mjs), which answers a
// streamed page in two parts 400 ms apart (`fixture:pause`): buffered, in order and in any order, the seed for a new
// visitor. Skipped without PHP-FPM, nginx or the package's vendor dir (Octane's part without FrankenPHP or Octane:
// `octaneMissing`), and while a bench run holds the stack's dir and ports; with LARAVEL_STACK_REQUIRED=1 (the Laravel
// workflow) a missing part fails instead

const REPO = path.resolve(import.meta.dirname, '../../../..')
const ENDPOINT = path.join(REPO, 'integrations/laravel/tests/fixtures/stream-endpoint.mjs')
const PAGE_ENDPOINT = path.join(REPO, 'integrations/fixtures/page-endpoint.mjs')
/** The fake page endpoint's port, in the stack's range (4990–4999) */
const PIPE_PORT = 4994

/** The page: fast (200 ms), slow (600 ms) and mid (400 ms), in that order, between text */
const ROUTES = `
$timed = static fn () => '<!DOCTYPE html><html><head><title>timed</title></head><body><h1>Top</h1>'
    . \\Mariner\\Laravel\\Facades\\Mariner::tag('fast', ['delay' => 200]) . '<p>one</p>'
    . \\Mariner\\Laravel\\Facades\\Mariner::tag('slow', ['delay' => 600]) . '<p>two</p>'
    . \\Mariner\\Laravel\\Facades\\Mariner::tag('mid', ['delay' => 400]) . "\\n</body></html>";
Route::get('/timed/any-order', $timed)->middleware('mariner:stream');
Route::get('/timed/in-order', $timed)->middleware('mariner:in-order');
$piped = static function () use ($timed) {
    config([
        'mariner.form' => 'pipe',
        'mariner.url' => 'http://127.0.0.1:${PIPE_PORT}/mfe/_mariner/render',
        'mariner.secret' => null,
    ]);

    return str_replace('<h1>Top</h1>', '<!-- fixture:pause=400 --><h1>Top</h1>', $timed());
};
Route::get('/pipe/buffered', $piped)->middleware('mariner:buffered');
Route::get('/pipe/any-order', $piped)->middleware('mariner:stream');
Route::get('/pipe/in-order', $piped)->middleware('mariner:in-order');
`

const missing = benchLockHeld() ? 'a bench run holds the PHP stack' : phpStackMissing({ build: false })
const octaneSkip = missing ?? octaneMissing()

type Timed = {
  status: number
  headers: http.IncomingHttpHeaders
  text: string
  /** When the part that completed `marker` arrived, in ms after the request went out (Infinity: never) */
  at: (marker: string) => number
}

/** One page, each part's arrival noted (decompressed as it arrives when the server compressed it) */
const timedPage = (port: number, pathname: string, gzip: boolean) =>
  new Promise<Timed>((resolve, reject) => {
    const sent = performance.now()
    const parts: { at: number; end: number }[] = []
    let text = ''
    http
      .get({ host: '127.0.0.1', port, path: pathname, headers: gzip ? { 'accept-encoding': 'gzip' } : {} }, (res) => {
        const body = res.headers['content-encoding'] === 'gzip' ? res.pipe(zlib.createGunzip()) : res
        body.on('data', (chunk: Buffer) => {
          text += chunk.toString()
          parts.push({ at: performance.now() - sent, end: text.length })
        })
        body.on('error', reject)
        body.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text,
            at: (marker) => {
              const found = text.indexOf(marker)
              return found < 0 ? Infinity : (parts.find((part) => part.end >= found + marker.length)?.at ?? Infinity)
            },
          }),
        )
      })
      .on('error', reject)
  })

let release: (() => void) | undefined
let endpoint: Server | undefined
let pageEndpoint: Server | undefined
let stack: PhpStack | undefined
let octane: OctaneStack | undefined

beforeAll(async () => {
  if (missing) return
  release = await acquireBenchLock(() => {})
  preparePhpStack({ routes: ROUTES, octane: !octaneSkip })
  endpoint = start('stream endpoint', process.execPath, [ENDPOINT, String(PHP_PORTS.mariner)])
  // Its stdin a pipe: it exits when its stdin ends
  pageEndpoint = start(
    'page endpoint',
    process.execPath,
    [PAGE_ENDPOINT, '--port', String(PIPE_PORT), '--root-base', 'mfe'],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )
  stack = await startPhpStack({ children: 2, gzip: true })
  if (!octaneSkip) octane = await startOctaneStack({ workers: 2 })
}, 120_000)

afterAll(async () => {
  await octane?.stop()
  await stack?.stop()
  await endpoint?.stop()
  await pageEndpoint?.stop()
  release?.()
}, 30_000)

it.runIf(!!process.env.LARAVEL_STACK_REQUIRED)('runs here, both stacks', () => {
  expect(missing).toBeUndefined()
  expect(octaneSkip).toBeUndefined()
})

const servers = [
  { name: 'nginx in front of PHP-FPM', port: PHP_PORTS.nginx, skip: missing, log: () => stack?.laravelLog() },
  { name: 'Octane with FrankenPHP', port: PHP_PORTS.octane, skip: octaneSkip, log: () => octane?.laravelLog() },
]

/** The `mariner_seed` cookie a page set, if any */
const seedOf = (timed: Timed) =>
  [timed.headers['set-cookie'] ?? []]
    .flat()
    .find((cookie) => cookie.startsWith('mariner_seed='))
    ?.split(/[=;]/)[1]

describe.each(servers)('$name', ({ port, skip, log }) => {
  // A worker serves request after request (Octane keeps Laravel in memory): each page view its own seed
  it.skipIf(!!skip)('a seed per new visitor, none for a returning one', async () => {
    const pages = [await timedPage(port, '/timed/any-order', false), await timedPage(port, '/timed/any-order', false)]
    const [first, second] = pages.map(seedOf)
    expect(first, log()?.slice(-3000)).toMatch(/^[\w-]{16}$/)
    expect(second).toMatch(/^[\w-]{16}$/)
    expect(second).not.toBe(first)
    const returning = await new Promise<http.IncomingHttpHeaders>((resolve, reject) =>
      http
        .get(
          { host: '127.0.0.1', port, path: '/timed/any-order', headers: { cookie: `mariner_seed=${first}` } },
          (res) => res.resume().on('end', () => resolve(res.headers)),
        )
        .on('error', reject),
    )
    // Laravel's own session and XSRF cookies (the web group) aside
    expect([returning['set-cookie'] ?? []].flat().filter((cookie) => cookie.startsWith('mariner_seed='))).toEqual([])
    // Through the pipe: the endpoint's seed for a new visitor (the cookie as it set it), none for a returning one
    expect(seedOf(await timedPage(port, '/pipe/any-order', false))).toBe('fixture-seed')
    const piped = await new Promise<http.IncomingHttpHeaders>((resolve, reject) =>
      http
        .get(
          { host: '127.0.0.1', port, path: '/pipe/any-order', headers: { cookie: `mariner_seed=${first}` } },
          (res) => res.resume().on('end', () => resolve(res.headers)),
        )
        .on('error', reject),
    )
    expect([piped['set-cookie'] ?? []].flat().filter((cookie) => cookie.startsWith('mariner_seed='))).toEqual([])
  })

  describe.skipIf(!!skip).each([
    { label: 'as it is', gzip: false },
    { label: 'gzip accepted', gzip: true },
  ])('$label', ({ gzip }) => {
    const page = async (pathname: string) => {
      await timedPage(port, pathname, gzip) // a warm worker: the first page of a process loads Laravel's classes
      const timed = await timedPage(port, pathname, gzip)
      expect(timed.status, log()?.slice(-3000)).toBe(200)
      expect(timed.headers['cache-control']).toBe('no-store, private')
      expect(timed.headers['content-length']).toBeUndefined()
      expect(timed.text.endsWith('</body></html>')).toBe(true)
      return timed
    }

    it('in any order: the page at once, then each result as its microfrontend finishes', async () => {
      const timed = await page('/timed/any-order')
      if (gzip && port === PHP_PORTS.nginx) expect(timed.headers['content-encoding']).toBe('gzip')
      const top = timed.at('<h1>Top</h1>')
      const [fast, mid, slow] = ['fast', 'mid', 'slow'].map((app) => timed.at(`data-mariner-result="${app}"`))
      expect(timed.text).toContain('<mariner-island name="slow" stream')
      expect(fast - top, 'the page went out before the first result').toBeGreaterThanOrEqual(150)
      expect(mid - fast).toBeGreaterThanOrEqual(150)
      expect(slow - mid).toBeGreaterThanOrEqual(150)
      expect(timed.text.indexOf('data-mariner-result="slow"')).toBeLessThan(timed.text.indexOf('</body>'))
    })

    it('through the pipe, buffered: the page whole, the answer’s headers', async () => {
      await timedPage(port, '/pipe/buffered', gzip)
      const timed = await timedPage(port, '/pipe/buffered', gzip)
      expect(timed.status, log()?.slice(-3000)).toBe(200)
      expect(timed.text).toContain('<fixture-render app="slow">')
      expect(timed.text).toContain('"stream":"buffered"')
      // A new visitor: the endpoint drew a seed, no-store
      expect(timed.headers['cache-control']).toContain('no-store')
      expect(seedOf(timed)).toBe('fixture-seed')
      expect(timed.text.endsWith('</body></html>')).toBe(true)
    })

    it.each(['any-order', 'in-order'])('through the pipe, %s: each part as the endpoint sends it', async (mode) => {
      const timed = await page(`/pipe/${mode}`)
      expect(timed.text).toContain(`"stream":"${mode}"`)
      expect(seedOf(timed)).toBe('fixture-seed')
      const top = timed.at('<h1>Top</h1>')
      const rest = timed.at('<fixture-render app="fast">')
      expect(timed.at('<fixture-render app="mid">')).toBe(rest)
      expect(rest - top, 'the first part went out before the rest came').toBeGreaterThanOrEqual(300)
    })

    it('in order: each island in its place as it finishes, mid right behind slow', async () => {
      const timed = await page('/timed/in-order')
      if (gzip && port === PHP_PORTS.nginx) expect(timed.headers['content-encoding']).toBe('gzip')
      const top = timed.at('<h1>Top</h1>')
      const [fast, slow, mid] = ['fast', 'slow', 'mid'].map((app) => timed.at(`<p>${app}</p>`))
      const order = ['<p>fast</p>', '<p>one</p>', '<p>slow</p>', '<p>two</p>', '<p>mid</p>'].map((text) =>
        timed.text.indexOf(text),
      )
      expect(order).toEqual([...order].sort((a, b) => a - b))
      expect(order[0]).toBeGreaterThan(timed.text.indexOf('<mariner-island name="fast"'))
      expect(fast - top, 'the page up to the first island went out before it rendered').toBeGreaterThanOrEqual(150)
      expect(slow - fast).toBeGreaterThanOrEqual(300)
      expect(mid - slow, 'mid, done at 400 ms, waited behind slow').toBeLessThan(100)
    })
  })
})
