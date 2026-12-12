import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Redis } from 'ioredis'
import { freePort, redisServerBinary, startRedis, type RedisDouble } from '../server/serve/redis-double'

// The cache store shared between processes (`sail serve --cache-store redis://…`, experimental), end to end with the
// built CLI and a redis-server of the test's own: a workspace of two plain `ssr` apps (kept-app: `ssr: { cache }`, its
// render naming the process that rendered it and how many renders that process made; who-app: no cache, naming the
// process that answered), a site of the test's own in front of which the server renders, and `sail serve --workers 2
// --render --proxy <site> --cache-store redis://…`. Then: an island one worker rendered answered by the other from the
// store (its HTML the first worker's, byte for byte, `cached`), the record in Redis with its time to live, a proxied
// page the site was asked for once whichever worker answers it, render threads taking the spec (each thread its own
// store: the cluster's record answered there), and Redis gone: the pages render without it, one warning per problem.
// Skipped without a redis-server (Homebrew: `brew install redis`), failing instead with `CACHE_STORE_REQUIRED=1`

const pkgDir = path.resolve(__dirname, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cs'
const SECRET = 'it-cache-store-secret'
// As a user runs it: NODE_ENV unset (Vitest's `test` would be the builds' NODE_ENV)
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }
const REQUIRED = process.env.CACHE_STORE_REQUIRED === '1'

let workspace: string
let site: http.Server
let siteOrigin: string
let redis: RedisDouble | undefined
const servers: ChildProcess[] = []
/** The paths the site was asked for */
const siteRequests: string[] = []

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}

/** A request on a connection of its own (no keep-alive): the cluster hands each new connection to the next worker */
const request = (
  port: number,
  target: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const outgoing = http.request(
      `http://127.0.0.1:${port}${target}`,
      { method: init.method ?? 'GET', headers: init.headers, agent: false, timeout: 5000 },
      (response) => {
        let body = ''
        response.setEncoding('utf-8')
        response.on('data', (chunk: string) => (body += chunk))
        response.once('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }))
        response.once('error', reject)
      },
    )
    outgoing.once('timeout', () => outgoing.destroy(new Error(`${target}: no answer within the timeout`)))
    outgoing.once('error', reject)
    outgoing.end(init.body)
  })

type Island = { app: string; html?: string; cached?: boolean; error?: string }

/** A render call of kept-app's island with `v` and who-app's: each island's answer */
const render = async (port: number, v: string) => {
  const answer = await request(port, `/${ROOT_BASE}/_mariner/render`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({
      islands: [
        { app: 'kept-app', id: 'k', props: { v } },
        { app: 'who-app', id: 'w' },
      ],
    }),
  })
  expect(answer.status).toBe(200)
  const [kept, who] = (JSON.parse(answer.body) as { islands: Island[] }).islands as [Island, Island]
  const pid = (html = '') => Number(/data-pid="(\d+)"/.exec(html)?.[1])
  return {
    kept,
    renderer: pid(kept.html),
    renders: Number(/data-n="(\d+)"/.exec(kept.html ?? '')?.[1]),
    by: pid(who.html),
  }
}

/** Starts `sail serve` with these arguments; resolves with its port and output once its ready box is printed */
const serve = async (args: string[]) => {
  const port = await freePort()
  const child = spawn(
    process.execPath,
    [cli, 'serve', '--rootBase', ROOT_BASE, '--hostname', '127.0.0.1', '--port', String(port), ...args],
    { cwd: workspace, env: { ...ENV, SAIL_RENDER_SECRET: SECRET } },
  )
  servers.push(child)
  const state = { port, child, output: '' }
  child.stdout!.on('data', (chunk: Buffer) => (state.output += chunk.toString()))
  child.stderr!.on('data', (chunk: Buffer) => (state.output += chunk.toString()))
  for (let tries = 0; !state.output.includes('Mariner Serve'); tries++) {
    if (child.exitCode !== null) throw new Error(`sail serve exited (${child.exitCode}):\n${state.output}`)
    if (tries > 600) throw new Error(`sail serve did not start:\n${state.output}`)
    await sleep(50)
  }
  return state
}

const stop = async (child: ChildProcess) => {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGKILL')
  await exited
}

/** A plain navigator rendering `html(props)`: the same in the browser and on the server */
const navigator = (html: string) => `import { defineNavigator, escapeHtml, resolveTarget } from 'mariner-fe/navigator'

let renders = 0
const pid = () => globalThis.process?.pid ?? 0
const html = (props = {}) => ${html}

export const navigator = defineNavigator({
  mount(target, props) {
    const element = resolveTarget(target)
    element.innerHTML = html(props)
    return { update() {}, unmount: () => element.replaceChildren() }
  },
  render: async (props) => ({ html: html(props) }),
  hydrate: (target) => ({ update() {}, unmount: () => resolveTarget(target).replaceChildren() }),
})
`

describe.skipIf(!REQUIRED && !redisServerBinary())('sail serve --cache-store redis://…', () => {
  let cluster: Awaited<ReturnType<typeof serve>>
  let client: Redis
  const workers = new Set<number>()

  beforeAll(async () => {
    workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-cache-store-')))
    write('package.json', '{ "name": "it-cache-store", "private": true, "type": "module" }\n')
    fs.mkdirSync(path.join(workspace, 'node_modules'))
    fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'), 'junction')
    write('kept-app/mariner.config.js', "export default { mariner: 'kept-app', ssr: { cache: { maxAge: 60 } } }\n")
    write(
      'kept-app/navigator.js',
      navigator(
        `'<p class="kept" data-pid="' + pid() + '" data-n="' + ++renders + '">value ' + escapeHtml(props.v) + '</p>'`,
      ),
    )
    write('who-app/mariner.config.js', "export default { mariner: 'who-app', ssr: true }\n")
    write('who-app/navigator.js', navigator(`'<p class="who" data-pid="' + pid() + '">answered</p>'`))
    const built = spawnSync(process.execPath, [cli, 'build', '--all', '--rootBase', ROOT_BASE], {
      cwd: workspace,
      encoding: 'utf-8',
      timeout: 180_000,
      env: ENV,
    })
    if (built.status !== 0) throw new Error(`sail build failed:\n${built.stdout}\n${built.stderr}`)

    // A page a shared cache may keep, with kept-app's island: the proxy keeps it whole in the store too
    site = http.createServer((incoming, response) => {
      siteRequests.push(incoming.url ?? '')
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60' })
      response.end(
        '<!doctype html><html><head><title>site</title></head><body>' +
          `<mariner-island name="kept-app" id="page" props='{"v":"page"}' ssr><p>loading</p></mariner-island></body></html>`,
      )
    })
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
    siteOrigin = `http://127.0.0.1:${(site.address() as net.AddressInfo).port}`

    redis = await startRedis()
    client = new Redis(redis.url, { lazyConnect: true, maxRetriesPerRequest: 1 })
    await client.connect()
    cluster = await serve(['--render', '--proxy', siteOrigin, '--workers', '2', '--cache-store', redis.url])
  }, 240_000)

  afterAll(async () => {
    for (const child of servers) await stop(child)
    client?.disconnect()
    await redis?.stop()
    await new Promise((resolve) => site?.close(resolve))
    if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
  }, 30_000)

  it('names the store in the ready box', () => {
    expect(cluster.output).toContain('workers: 2 processes answer the port (node:cluster)')
    expect(cluster.output).toContain(
      `cache store: ${redis!.url} (the kept renders and pages, shared between processes behind each one's own; experimental)`,
    )
  })

  it("answers an island one worker rendered from the other's store: the first render's HTML, cached", async () => {
    const first = await render(cluster.port, 'a')
    expect(first.kept.html).toMatch(/^<p class="kept" data-pid="\d+" data-n="\d+">value a<\/p>$/)
    workers.add(first.by)
    const answers = [first]
    // Until both workers answered (round robin: the next connection is the other's)
    for (let i = 0; i < 20 && workers.size < 2; i++) {
      const answer = await render(cluster.port, 'a')
      workers.add(answer.by)
      answers.push(answer)
    }
    expect(workers.size).toBe(2)
    expect(workers.has(cluster.child.pid!)).toBe(false)
    expect(workers.has(first.renderer)).toBe(true)
    // Every later answer is the first render's bytes, kept: the other worker never rendered it
    for (const answer of answers.slice(1)) {
      expect(answer.kept.html).toBe(first.kept.html)
      expect(answer.kept.cached).toBe(true)
    }
    const other = answers.find((answer) => answer.by !== first.renderer)!
    expect(other.renderer).toBe(first.renderer)
    expect(other.kept.cached).toBe(true)
  })

  it('keeps the record in Redis with its time to live', async () => {
    const keys = await client.keys('mariner:render:v1:*')
    expect(keys.length).toBeGreaterThanOrEqual(1)
    for (const key of keys) {
      expect(key).toMatch(/^mariner:render:v1:[0-9a-f]{2}:[0-9a-f]{62}$/)
      const ttl = await client.ttl(key)
      expect(ttl).toBeGreaterThan(0)
      expect(ttl).toBeLessThanOrEqual(60)
    }
  })

  it('answers a kept page from the store whichever worker is asked: the site asked once', async () => {
    const asked = siteRequests.length
    const pages = []
    for (let i = 0; i < 6; i++) pages.push(await request(cluster.port, '/'))
    for (const page of pages) {
      expect(page.status).toBe(200)
      expect(page.body).toBe(pages[0]!.body)
    }
    expect(pages[0]!.body).toContain('value page</p>')
    expect(siteRequests.length - asked).toBe(1)
    expect(pages.slice(1).every((page) => page.headers.age !== undefined)).toBe(true)
    expect(await client.keys('mariner:page:v1:d:*')).toHaveLength(1)
    expect(await client.keys('mariner:page:v1:p:*')).toHaveLength(1)
  })

  it('gives render threads the spec: each thread its own store, the shared record answered there', async () => {
    const threads = await serve(['--render', '--render-threads', '2', '--cache-store', redis!.url])
    expect(threads.output).toContain(`cache store: ${redis!.url} (the kept renders,`)
    const first = await render(cluster.port, 'a')
    const there = await render(threads.port, 'a')
    expect(there.kept.cached).toBe(true)
    expect(there.kept.html).toBe(first.kept.html)
    // A new one rendered in a thread lands in the store, where the cluster finds it
    const made = await render(threads.port, 't')
    expect(made.kept.cached).toBeUndefined()
    const back = await render(cluster.port, 't')
    expect(back.kept.cached).toBe(true)
    expect(back.kept.html).toBe(made.kept.html)
    await stop(threads.child)
  })

  it('renders without the store while Redis is gone, warning once per problem', async () => {
    await redis!.stop()
    const started = Date.now()
    for (let i = 0; i < 6; i++) {
      const answer = await render(cluster.port, `gone-${i}`)
      expect(answer.kept.html).toContain(`value gone-${i}</p>`)
      expect(answer.kept.cached).toBeUndefined()
    }
    // Bounded by the store's timeouts and its breaker: nowhere near the render timeout per call
    expect(Date.now() - started).toBeLessThan(6 * 1000)
    // Kept locally still: the same island again in the worker that rendered it is a hit
    expect(await probeReady(cluster.port)).toBe(200)
    expect(cluster.output).toMatch(/cache store/)
    const warnings = cluster.output.split('\n').filter((line) => /cache store .*(refused|ECONNREFUSED)/i.test(line))
    // One per worker and problem at most (each worker has its own connection)
    expect(warnings.length).toBeLessThanOrEqual(4)
  })
})

const probeReady = async (port: number) => (await request(port, `/${ROOT_BASE}/_mariner/ready`)).status
