import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import WebSocket, { WebSocketServer } from 'ws'

// WebSockets through Mariner in front of a site, end to end with the built CLI: a workspace of one plain `ssr` app
// built once, a site of the test's own (a page with the app's island, a `ws` echo answering `who` with its connection's
// number), and `sail serve --proxy` (one process, and `--workers 2`) and `sail dev --proxy` in front of it: a
// WebSocket to a path of the site's joined to the site both ways (the page beside it still rendered), one to a path
// of Mariner's answered as the plain request it is, and SIGTERM with tunnels open ending them at once (a stop would
// otherwise wait for them: `server.close()` counts upgraded sockets).

const pkgDir = path.resolve(__dirname, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'it-ws'
// As a user runs it: NODE_ENV unset (Vitest's `test` would be the builds' NODE_ENV)
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

let workspace: string
const running = new Set<ChildProcess>()
const clients = new Set<WebSocket>()

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })

const NAVIGATOR = `import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'

const html = () => '<p class="live">rendered on the server</p>'

export const navigator = defineNavigator({
  mount(target) {
    resolveTarget(target).innerHTML = html()
    return { update() {}, unmount: () => resolveTarget(target).replaceChildren() }
  },
  render: async () => ({ html: html() }),
  hydrate: (target) => ({ update() {}, unmount: () => resolveTarget(target).replaceChildren() }),
})
`

const PAGE =
  '<!doctype html><html><head><title>Site</title></head><body>' +
  '<mariner-island ssr name="live-app" id="l">fallback</mariner-island></body></html>'

/** The site: its page on every path, a `ws` echo on every WebSocket (`who`: the connection's number) */
const startSite = async () => {
  const handshakes: http.IncomingHttpHeaders[] = []
  const open = new Set<Duplex>()
  const wss = new WebSocketServer({ noServer: true })
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(PAGE)
  })
  server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    open.add(socket)
    socket.once('close', () => open.delete(socket))
    handshakes.push(req.headers)
    const number = handshakes.length
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (data) =>
        ws.send((data as Buffer).toString() === 'who' ? `connection ${number}` : (data as Buffer)),
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as net.AddressInfo
  return {
    origin: `http://127.0.0.1:${port}`,
    handshakes,
    open,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of open) socket.destroy()
        wss.close()
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

/** The built CLI in the workspace, its output gathered */
const sail = (args: string[]) => {
  const child = spawn(process.execPath, [cli, ...args], { cwd: workspace, env: ENV })
  running.add(child)
  child.once('exit', () => running.delete(child))
  const run = { child, output: '' }
  child.stdout!.on('data', (chunk: Buffer) => (run.output += chunk.toString()))
  child.stderr!.on('data', (chunk: Buffer) => (run.output += chunk.toString()))
  return run
}

const printed = async (run: ReturnType<typeof sail>, text: string, ms = 60_000) => {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(25)) {
    if (run.output.includes(text)) return
    if (run.child.exitCode !== null) break
  }
  throw new Error(`no ${text} in the output (exit ${run.child.exitCode}):\n${run.output}`)
}

const exited = (child: ChildProcess) =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve(child.exitCode)
    : new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))

/** A WebSocket once open, its messages queued (none lost before a listener) */
const connect = (url: string) =>
  new Promise<{ ws: WebSocket; next: () => Promise<string>; closed: Promise<number> }>((resolve, reject) => {
    const ws = new WebSocket(url)
    clients.add(ws)
    const queue: string[] = []
    const waiting: ((text: string) => void)[] = []
    ws.on('message', (data) => {
      const text = (data as Buffer).toString()
      const taker = waiting.shift()
      if (taker) taker(text)
      else queue.push(text)
    })
    const closed = new Promise<number>((done) => ws.once('close', (code) => done(code)))
    ws.once('open', () =>
      resolve({
        ws,
        next: () => (queue.length > 0 ? Promise.resolve(queue.shift()!) : new Promise((take) => waiting.push(take))),
        closed,
      }),
    )
    ws.once('unexpected-response', (_request, response) => reject(new Error(`status ${response.statusCode}`)))
    ws.on('error', reject)
  })

/** A round trip on an open WebSocket */
const echoed = async ({ ws, next }: Awaited<ReturnType<typeof connect>>, text: string) => {
  ws.send(text)
  return next()
}

const page = (port: number, pathname = '/') =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: pathname, agent: false }, (response) => {
        let body = ''
        response.setEncoding('utf-8')
        response.on('data', (chunk: string) => (body += chunk))
        response.once('end', () => resolve({ status: response.statusCode ?? 0, body }))
      })
      .once('error', reject)
  })

beforeAll(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-ws-')))
  write('package.json', '{ "name": "it-ws", "private": true, "type": "module" }\n')
  fs.mkdirSync(path.join(workspace, 'node_modules'))
  fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'), 'junction')
  write('live-app/mariner.config.js', "export default { mariner: 'live-app', ssr: true }\n")
  write('live-app/navigator.js', NAVIGATOR)
  const built = spawnSync(process.execPath, [cli, 'build', '--all', '--rootBase', ROOT_BASE], {
    cwd: workspace,
    encoding: 'utf-8',
    timeout: 180_000,
    env: ENV,
  })
  if (built.status !== 0) throw new Error(`sail build failed:\n${built.stdout}\n${built.stderr}`)
}, 240_000)

afterEach(async () => {
  for (const ws of clients) ws.terminate()
  clients.clear()
  await Promise.all(
    [...running].map((child) => {
      const gone = exited(child)
      child.kill('SIGKILL')
      return gone
    }),
  )
})

afterAll(() => {
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
})

/** What every server in front of the site does: a tunnel, the page beside it, Mariner's paths left alone */
const throughTheProxy = async (port: number, site: Awaited<ReturnType<typeof startSite>>) => {
  const live = await connect(`ws://127.0.0.1:${port}/live?room=1`)
  expect(await echoed(live, 'ping')).toBe('ping')
  expect(await echoed(live, 'who')).toBe('connection 1')
  expect(site.handshakes[0]).toMatchObject({
    host: new URL(site.origin).host,
    'x-forwarded-host': `127.0.0.1:${port}`,
    'mariner-proxy': '1',
  })
  // The page beside it, rendered
  const answer = await page(port, '/catalog')
  expect(answer.status).toBe(200)
  expect(answer.body).toContain('rendered on the server')
  // A WebSocket to a path of Mariner's is the plain request it also is (no such file)
  await expect(connect(`ws://127.0.0.1:${port}/${ROOT_BASE}/live`)).rejects.toThrow('status 404')
  expect(site.handshakes).toHaveLength(1)
  return live
}

describe('sail serve --proxy: WebSockets to the site', () => {
  it('joins them to the site; SIGTERM ends them at once and exits 0', async () => {
    const site = await startSite()
    try {
      const port = await freePort()
      const run = sail([
        'serve',
        '--rootBase',
        ROOT_BASE,
        '--proxy',
        site.origin,
        '--hostname',
        '127.0.0.1',
        '--port',
        String(port),
      ])
      await printed(run, 'warm:')
      const live = await throughTheProxy(port, site)

      const stopping = Date.now()
      run.child.kill('SIGTERM')
      expect(await live.closed).toBeGreaterThan(0)
      expect(await exited(run.child)).toBe(0)
      // Well before the stop's deadline (10 s): nothing waited for the tunnel
      expect(Date.now() - stopping).toBeLessThan(5000)
      await expect.poll(() => site.open.size).toBe(0)
    } finally {
      await site.close()
    }
  })

  it('with --workers 2: every worker tunnels, and the stop ends them', async () => {
    const site = await startSite()
    try {
      const port = await freePort()
      const run = sail([
        'serve',
        '--rootBase',
        ROOT_BASE,
        '--proxy',
        site.origin,
        '--hostname',
        '127.0.0.1',
        '--port',
        String(port),
        '--workers',
        '2',
      ])
      await printed(run, 'warm:')
      const first = await throughTheProxy(port, site)
      // More connections than workers: node:cluster hands them out in turn
      const others = await Promise.all([1, 2, 3].map(() => connect(`ws://127.0.0.1:${port}/live`)))
      for (const [index, other] of others.entries())
        expect(await echoed(other, `hello ${index}`)).toBe(`hello ${index}`)
      expect(site.open.size).toBe(4)

      const stopping = Date.now()
      run.child.kill('SIGTERM')
      for (const one of [first, ...others]) expect(await one.closed).toBeGreaterThan(0)
      expect(await exited(run.child)).toBe(0)
      expect(Date.now() - stopping).toBeLessThan(5000)
    } finally {
      await site.close()
    }
  })
})

describe('sail dev --proxy: WebSockets to the site', () => {
  it("joins them to the site beside the dev server's pages", async () => {
    const site = await startSite()
    try {
      const port = await freePort()
      const run = sail([
        'dev',
        '--all',
        '--rootBase',
        ROOT_BASE,
        '--proxy',
        site.origin,
        '--hostname',
        '127.0.0.1',
        '--port',
        String(port),
      ])
      await printed(run, '_proxy')
      const live = await connect(`ws://127.0.0.1:${port}/live`)
      expect(await echoed(live, 'ping')).toBe('ping')
      expect(site.handshakes[0]).toMatchObject({ 'x-forwarded-host': `127.0.0.1:${port}`, 'mariner-proxy': '1' })
      expect((await page(port, '/catalog')).body).toContain('rendered on the server')
      await expect(connect(`ws://127.0.0.1:${port}/${ROOT_BASE}/live`)).rejects.toThrow(/status 404/)
      expect(site.handshakes).toHaveLength(1)

      run.child.kill('SIGTERM')
      expect(await live.closed).toBeGreaterThan(0)
      await exited(run.child)
    } finally {
      await site.close()
    }
  })
})
