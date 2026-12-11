import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

// `sail serve --socket` and `sail dev --socket` end to end with the built CLI: a workspace of one plain `ssr` app
// (pid-app: runtime cargo naming the process that ran it) built once, then the server on a Unix domain socket: alone
// (no TCP port), the render endpoint called over the socket with its secret, the probes there, the file's mode, the
// file removed on SIGTERM; with `--workers 2` and a port, both workers rendering over the socket and the port alike;
// a socket file a killed server left replaced, and a path that is no socket, or one a server answers on, refused with
// the file left as it was. `sail dev --socket`: the render and page endpoints over the socket, any other path a 404,
// the browser's modules on the port. `--proxy unix:<path>` (`sail serve`, `sail dev`): a site on a Unix socket, its pages
// rendered, each request there with the visitor's Host and X-Forwarded-*, a 502 while nothing answers on it.
// `--socket-buffer` (node:ffi, Node 26): the connections each worker accepts read back with the buffers raised (macOS:
// 128 KiB against 8 KiB with `off`; Linux: never below 128 KiB, its defaults), by a preload in every process; without
// node:ffi (Node 22, 24) the one warning of the process holding the listener where the buffers would be raised.

const pkgDir = path.resolve(__dirname, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cdn'
const SECRET = 'it-socket-secret'
// As a user runs it: NODE_ENV unset (Vitest's `test` would be the builds' NODE_ENV)
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

let workspace: string
/** Short: a socket's path has at most 103 bytes on macOS */
let sockets: string
const running = new Set<ChildProcess>()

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

type Target = { socketPath: string } | { port: number }

/** A request on a connection of its own, over the socket or the port */
const request = (
  target: Target,
  pathname: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const outgoing = http.request(
      {
        ...('socketPath' in target ? { socketPath: target.socketPath } : { host: '127.0.0.1', port: target.port }),
        path: pathname,
        method: init.method ?? 'GET',
        headers: { host: 'localhost', ...init.headers },
        agent: false,
        timeout: 10_000,
      },
      (response) => {
        let body = ''
        response.setEncoding('utf-8')
        response.on('data', (chunk: string) => (body += chunk))
        response.once('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }))
        response.once('error', reject)
      },
    )
    outgoing.once('timeout', () => outgoing.destroy(new Error(`${pathname}: no answer within the timeout`)))
    outgoing.once('error', reject)
    outgoing.end(init.body)
  })

/** A call of the render endpoint with the secret (`''`: none) */
const render = (target: Target, secret = SECRET) =>
  request(target, `/${ROOT_BASE}/_mariner/render`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(secret && { authorization: `Bearer ${secret}` }) },
    body: JSON.stringify({ islands: [{ app: 'pid-app', id: 'p' }] }),
  })

/** The process that rendered pid-app's island, from a render call's answer */
const renderedBy = async (target: Target) => {
  const answer = await render(target)
  expect(answer.status).toBe(200)
  const html = (JSON.parse(answer.body) as { islands: { html?: string }[] }).islands[0]!.html ?? ''
  return Number(/data-pid="(\d+)"/.exec(html)?.[1])
}

/** The built CLI in the workspace, its output gathered */
const sail = (args: string[], env: NodeJS.ProcessEnv = {}) => {
  const child = spawn(process.execPath, [cli, ...args], { cwd: workspace, env: { ...ENV, ...env } })
  running.add(child)
  child.once('exit', () => running.delete(child))
  const run = { child, output: '' }
  child.stdout!.on('data', (chunk: Buffer) => (run.output += chunk.toString()))
  child.stderr!.on('data', (chunk: Buffer) => (run.output += chunk.toString()))
  return run
}

/** Waits until the run printed `text` (at most `ms`); fails naming what it printed when it exited first */
const printed = async (run: ReturnType<typeof sail>, text: string | RegExp, ms = 60_000) => {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(25)) {
    const found = typeof text === 'string' ? run.output.includes(text) : text.test(run.output)
    if (found) return
    if (run.child.exitCode !== null) break
  }
  throw new Error(`no ${String(text)} in the output (exit ${run.child.exitCode}):\n${run.output}`)
}

const exited = (child: ChildProcess) =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve(child.exitCode)
    : new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))

/** A socket file nothing answers on: a process listening there killed with SIGKILL (Node never closed it) */
const staleSocket = async (socketPath: string) => {
  const holder = spawn(process.execPath, [
    '-e',
    `require('node:net').createServer().listen(${JSON.stringify(socketPath)}, () => console.log('up'))`,
  ])
  await new Promise<void>((resolve) => holder.stdout.once('data', () => resolve()))
  holder.kill('SIGKILL')
  await exited(holder)
}

const PID_NAVIGATOR = `import { defineNavigator, escapeHtml, resolveTarget, useCargo } from 'mariner-fe/navigator'

const html = () => '<p class="pid" data-pid="' + escapeHtml((useCargo() ?? {}).pid ?? 0) + '">rendered</p>'

export const navigator = defineNavigator({
  mount(target) {
    const element = resolveTarget(target)
    element.innerHTML = html()
    return { update() {}, unmount: () => element.replaceChildren() }
  },
  render: async () => ({ html: html() }),
  hydrate: (target) => ({ update() {}, unmount: () => resolveTarget(target).replaceChildren() }),
})
`

const unix = process.platform === 'win32' ? describe.skip : describe
const hasFfi = process.getBuiltinModule('node:ffi') !== undefined

/** How many times the run warned that the socket keeps the system's buffers: once where none can be raised (macOS
 * without node:ffi), else never (Linux's defaults are larger) */
const bufferWarnings = (output: string) => output.split("keeps the system's buffers (--socket-buffer)").length - 1
const BUFFER_WARNINGS = !hasFfi && process.platform === 'darwin' ? 1 : 0

/**
 * A preload for every process of a run (`NODE_OPTIONS=--import`): each connection a server of it accepts on a Unix
 * socket, read with getsockopt through node:ffi, as a line of `BUFFERS_FILE` (`{ pid, send, receive }`)
 */
const BUFFERS_PRELOAD = `import dc from 'node:diagnostics_channel'
import fs from 'node:fs'
const darwin = process.platform === 'darwin'
const { functions } = process.getBuiltinModule('node:ffi').dlopen(null, {
  getsockopt: { arguments: ['int32', 'int32', 'int32', 'buffer', 'buffer'], return: 'int32' },
})
const read = (fd, name) => {
  const value = new Int32Array(1)
  functions.getsockopt(fd, darwin ? 0xffff : 1, name, Buffer.from(value.buffer), Buffer.from(new Uint32Array([4]).buffer))
  return value[0]
}
dc.subscribe('net.server.socket', ({ socket }) => {
  const fd = socket._handle?.fd
  if (typeof socket.remoteAddress === 'string' || !(fd >= 0)) return
  const line = { pid: process.pid, send: read(fd, darwin ? 0x1001 : 7), receive: read(fd, darwin ? 0x1002 : 8) }
  fs.appendFileSync(process.env.BUFFERS_FILE, JSON.stringify(line) + '\\n')
})
`

const SITE_PAGE =
  '<!doctype html><html><head><title>Site</title></head><body><h1>Site</h1>' +
  '<mariner-island ssr name="pid-app" id="p">fallback</mariner-island></body></html>'

/** A site's server on a Unix socket: every path its page (`/streamed` with `Mariner-Stream: in-order`), each request's headers kept */
const startSite = async (socketPath: string) => {
  const seen: http.IncomingHttpHeaders[] = []
  const server = http.createServer((req, res) => {
    seen.push(req.headers)
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      ...(req.url === '/streamed' && { 'mariner-stream': 'in-order' }),
    })
    res.end(SITE_PAGE)
  })
  await new Promise<void>((resolve) => server.listen(socketPath, resolve))
  return {
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

beforeAll(() => {
  if (process.platform === 'win32') return
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-socket-')))
  sockets = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mks-')))
  write('package.json', '{ "name": "it-socket", "private": true, "type": "module" }\n')
  fs.mkdirSync(path.join(workspace, 'node_modules'))
  fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'), 'junction')
  write('pid-app/mariner.config.js', "export default { mariner: 'pid-app', ssr: true, cargo: { mode: 'runtime' } }\n")
  write('pid-app/navigator.js', PID_NAVIGATOR)
  write('pid-app/cargo.js', 'export const cargo = () => ({ pid: process.pid })\n')
  const built = spawnSync(process.execPath, [cli, 'build', '--all', '--rootBase', ROOT_BASE], {
    cwd: workspace,
    encoding: 'utf-8',
    timeout: 180_000,
    env: ENV,
  })
  if (built.status !== 0) throw new Error(`sail build failed:\n${built.stdout}\n${built.stderr}`)
}, 240_000)

afterEach(async () => {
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
  if (sockets) fs.rmSync(sockets, { recursive: true, force: true })
})

unix('sail serve --socket', () => {
  it('listens on the socket alone: the render endpoint with its secret, the probes, mode 660, removed on SIGTERM', async () => {
    const socketPath = path.join(sockets, 'alone.sock')
    const run = sail(
      ['serve', '--rootBase', ROOT_BASE, '--render', '--socket', socketPath, '--hostname', '127.0.0.1'],
      {
        SAIL_RENDER_SECRET: SECRET,
      },
    )
    await printed(run, 'warm:')
    expect(run.output).toContain(`Mariner Serve: unix:${socketPath}`)
    expect(run.output).toContain(`socket: ${socketPath} (mode 660; the only listener: pass --port`)
    expect(run.output).toContain(`render: POST http://localhost/${ROOT_BASE}/_mariner/render over ${socketPath}`)
    expect(run.output).toContain(
      `health: curl --unix-socket ${socketPath} http://localhost/${ROOT_BASE}/_mariner/health`,
    )
    // --hostname is the TCP port's, which is off
    expect(run.output).toContain('--hostname applies to the TCP port, which is off')
    expect(bufferWarnings(run.output), run.output).toBe(BUFFER_WARNINGS)
    expect(run.output).not.toContain('health: GET http')
    expect(fs.lstatSync(socketPath).mode & 0o777).toBe(0o660)

    const target = { socketPath }
    const pid = await renderedBy(target)
    expect(pid).toBe(run.child.pid)
    expect((await render(target, '')).status).toBe(401)
    expect((await render(target, 'wrong')).status).toBe(401)
    const health = await request(target, `/${ROOT_BASE}/_mariner/health`)
    expect([health.status, JSON.parse(health.body)]).toEqual([200, { status: 'ok' }])
    expect((await request(target, `/${ROOT_BASE}/_mariner/ready`)).status).toBe(200)
    // The rest of the server too: the browser's files (a reverse proxy on this host may serve them from here)
    const navigator = await request(target, `/${ROOT_BASE}/pid-app/navigator.js`)
    expect(navigator.status).toBe(200)
    expect(navigator.headers['content-type']).toBe('application/javascript; charset=utf-8')

    run.child.kill('SIGTERM')
    expect(await exited(run.child)).toBe(0)
    expect(fs.existsSync(socketPath)).toBe(false)
  })

  it('with --workers 2 and a port: both workers answer the socket and the port alike, the mode set, removed at the end', async () => {
    const socketPath = path.join(sockets, 'workers.sock')
    const port = await freePort()
    const run = sail(
      [
        'serve',
        '--rootBase',
        ROOT_BASE,
        '--render',
        '--socket',
        socketPath,
        '--socket-mode',
        '600',
        '--port',
        String(port),
        '--hostname',
        '127.0.0.1',
        '--workers',
        '2',
      ],
      { SAIL_RENDER_SECRET: SECRET },
    )
    await printed(run, 'warm:')
    expect(run.output).toContain(`Mariner Serve: http://127.0.0.1:${port}`)
    expect(run.output).toContain(`socket: ${socketPath} (mode 600)`)
    expect(run.output).toContain('workers: 2 processes answer the port and the socket (node:cluster)')
    expect(fs.lstatSync(socketPath).mode & 0o777).toBe(0o600)
    // The primary holds the listener: its warning alone, not each worker's
    expect(bufferWarnings(run.output), run.output).toBe(BUFFER_WARNINGS)

    const overSocket = new Set<number>()
    const overPort = new Set<number>()
    for (let i = 0; i < 40 && (overSocket.size < 2 || overPort.size < 2); i++) {
      overSocket.add(await renderedBy({ socketPath }))
      overPort.add(await renderedBy({ port }))
    }
    expect(overSocket.size).toBe(2)
    expect([...overSocket].sort((a, b) => a - b)).toEqual([...overPort].sort((a, b) => a - b))
    expect(overSocket.has(run.child.pid!)).toBe(false)

    run.child.kill('SIGTERM')
    expect(await exited(run.child)).toBe(0)
    expect(fs.existsSync(socketPath)).toBe(false)
  })

  it.runIf(hasFfi)(
    "--socket-buffer with --workers 2: the connections each worker accepts have the buffers (macOS: the primary's listener raised)",
    async () => {
      write('buffers.mjs', BUFFERS_PRELOAD)
      const connections = async (name: string, args: string[]) => {
        const socketPath = path.join(sockets, `${name}.sock`)
        const file = path.join(sockets, `${name}.jsonl`)
        const run = sail(
          ['serve', '--rootBase', ROOT_BASE, '--render', '--socket', socketPath, '--workers', '2', ...args],
          {
            SAIL_RENDER_SECRET: SECRET,
            BUFFERS_FILE: file,
            NODE_OPTIONS: `--import ${pathToFileURL(path.join(workspace, 'buffers.mjs')).href}`,
          },
        )
        await printed(run, 'warm:')
        const workers = new Set<number>()
        for (let i = 0; i < 40 && workers.size < 2; i++) workers.add(await renderedBy({ socketPath }))
        expect(workers.size).toBe(2)
        run.child.kill('SIGTERM')
        expect(await exited(run.child)).toBe(0)
        expect(bufferWarnings(run.output), run.output).toBe(0)
        const lines = fs
          .readFileSync(file, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { pid: number; send: number; receive: number })
        // Every connection was a worker's (the primary hands them over), each worker's had them
        expect(new Set(lines.map((line) => line.pid))).toEqual(workers)
        return lines
      }
      for (const line of await connections('raised', [])) {
        if (process.platform === 'darwin') expect([line.send, line.receive]).toEqual([131072, 131072])
        else expect(Math.min(line.send, line.receive)).toBeGreaterThanOrEqual(131072)
      }
      const off = await connections('off', ['--socket-buffer', 'off'])
      if (process.platform === 'darwin') for (const line of off) expect([line.send, line.receive]).toEqual([8192, 8192])
    },
  )

  it('replaces a socket file a killed server left, and says so', async () => {
    const socketPath = path.join(sockets, 'stale.sock')
    await staleSocket(socketPath)
    expect(fs.lstatSync(socketPath).isSocket()).toBe(true)
    const run = sail(['serve', '--rootBase', ROOT_BASE, '--render', '--socket', socketPath], {
      SAIL_RENDER_SECRET: SECRET,
    })
    await printed(run, 'warm:')
    expect(run.output).toContain(`removed ${socketPath}: a socket nothing answers on`)
    expect(await renderedBy({ socketPath })).toBe(run.child.pid)
  })

  it('refuses a path another server answers on, and one that is no socket: the file left as it was', async () => {
    const socketPath = path.join(sockets, 'taken.sock')
    const first = sail(['serve', '--rootBase', ROOT_BASE, '--socket', socketPath])
    await printed(first, 'warm:')
    const second = sail(['serve', '--rootBase', ROOT_BASE, '--socket', socketPath])
    expect(await exited(second.child)).toBe(1)
    expect(second.output).toContain(`--socket: another server answers on ${socketPath}: stop it first`)
    expect((await request({ socketPath }, `/${ROOT_BASE}/_mariner/health`)).status).toBe(200)

    const file = path.join(sockets, 'file.sock')
    fs.writeFileSync(file, 'keep me')
    const refused = sail(['serve', '--rootBase', ROOT_BASE, '--socket', file])
    expect(await exited(refused.child)).toBe(1)
    expect(refused.output).toContain(`--socket: ${file} exists and is not a socket (a file): Mariner never removes it`)
    expect(fs.readFileSync(file, 'utf8')).toBe('keep me')
  })

  it("refuses a path longer than sun_path holds, naming the platform's limit", async () => {
    const long = path.join(sockets, `${'s'.repeat(120)}.sock`)
    const run = sail(['serve', '--rootBase', ROOT_BASE, '--socket', long])
    expect(await exited(run.child)).toBe(1)
    expect(run.output).toMatch(/a Unix socket's path is at most (103 bytes on macOS|107 bytes on Linux)/)
  })
})

unix('sail serve --proxy unix:<path>', () => {
  it("renders the pages of a site on a socket, asked with the visitor's Host; 502 while nothing answers there", async () => {
    const sitePath = path.join(sockets, 'site.sock')
    const socketPath = path.join(sockets, 'front.sock')
    const port = await freePort()
    const site = await startSite(sitePath)
    try {
      const run = sail([
        'serve',
        '--rootBase',
        ROOT_BASE,
        '--proxy',
        `unix:${sitePath}`,
        '--hostname',
        '127.0.0.1',
        '--port',
        String(port),
        '--socket',
        socketPath,
      ])
      await printed(run, 'warm:')
      expect(run.output).toContain(`proxy: unix:${sitePath} answers every path outside /${ROOT_BASE}/`)

      // Over the port and over Mariner's own socket alike, buffered and in order
      for (const [target, page] of [
        [{ port }, '/catalog?x=1'],
        [{ socketPath }, '/catalog'],
        [{ port }, '/streamed'],
      ] as const) {
        const answer = await request(target, page, { headers: { host: 'shop.test', 'x-forwarded-proto': 'https' } })
        expect(answer.status, page).toBe(200)
        expect(answer.body, page).toContain(`data-pid="${run.child.pid}"`)
        expect(answer.body, page).toContain('<h1>Site</h1>')
      }
      expect(site.seen).toHaveLength(3)
      for (const headers of site.seen) {
        expect(headers).toMatchObject({
          host: 'shop.test',
          'x-forwarded-host': 'shop.test',
          'x-forwarded-proto': 'https',
          'mariner-proxy': '1',
        })
      }
      // Mariner's own paths never reach the site
      expect((await request({ port }, `/${ROOT_BASE}/pid-app/navigator.js`)).status).toBe(200)
      expect(site.seen).toHaveLength(3)

      await site.close()
      expect((await request({ port }, '/catalog', { headers: { host: 'shop.test' } })).status).toBe(502)
      expect(run.output).toContain(`unix:${sitePath} did not answer`)
      run.child.kill('SIGTERM')
      expect(await exited(run.child)).toBe(0)
      expect(fs.existsSync(socketPath)).toBe(false)
    } finally {
      await site.close().catch(() => {})
    }
  })
})

unix('sail dev --socket', () => {
  it('answers the render and page endpoints over the socket, any other path a 404; the browser stays on the port', async () => {
    const socketPath = path.join(sockets, 'dev.sock')
    const port = await freePort()
    const run = sail([
      'dev',
      '--all',
      '--rootBase',
      ROOT_BASE,
      '--hostname',
      '127.0.0.1',
      '--port',
      String(port),
      '--socket',
      socketPath,
    ])
    await printed(run, '_socket')
    expect(run.output).toContain(`_socket`)
    expect(run.output).toContain(socketPath)
    expect(fs.lstatSync(socketPath).mode & 0o777).toBe(0o660)

    const answer = await request({ socketPath }, `/${ROOT_BASE}/_mariner/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ islands: [{ app: 'pid-app', id: 'p' }] }),
    })
    expect(answer.status).toBe(200)
    const island = (JSON.parse(answer.body) as { islands: { html?: string; attributes: { src?: string } }[] })
      .islands[0]!
    expect(island.html).toContain('class="pid"')
    // The browser's module on the dev server's port, whoever asked
    expect(island.attributes.src).toBe(`http://127.0.0.1:${port}/${ROOT_BASE}/pid-app/navigator.js`)

    const page = await request({ socketPath }, `/${ROOT_BASE}/_mariner/page`, {
      method: 'POST',
      headers: { 'content-type': 'text/html', 'mariner-url': 'http://localhost/' },
      body: '<html><head></head><body><mariner-island name="pid-app" id="q" ssr>…</mariner-island></body></html>',
    })
    expect(page.status).toBe(200)
    expect(page.body).toContain('class="pid"')

    expect((await request({ socketPath }, `/${ROOT_BASE}/pid-app/navigator.js`)).status).toBe(404)
    expect((await request({ port }, `/${ROOT_BASE}/pid-app/navigator.js`)).status).toBe(200)

    run.child.kill('SIGTERM')
    await exited(run.child)
    expect(fs.existsSync(socketPath)).toBe(false)
  })

  it("--proxy unix:<path>: the site's pages rendered with the dev renderer, the path made absolute", async () => {
    const sitePath = path.join(sockets, 'dev-site.sock')
    const port = await freePort()
    const site = await startSite(sitePath)
    try {
      const run = sail([
        'dev',
        '--all',
        '--rootBase',
        ROOT_BASE,
        '--hostname',
        '127.0.0.1',
        '--port',
        String(port),
        '--proxy',
        `unix:${path.relative(workspace, sitePath)}`,
      ])
      await printed(run, '_proxy')
      expect(run.output).toContain(`unix:${sitePath} outside /${ROOT_BASE}/`)
      const answer = await request({ port }, '/catalog', { headers: { host: 'shop.test' } })
      expect(answer.status).toBe(200)
      expect(answer.body).toContain('class="pid"')
      expect(site.seen[0]).toMatchObject({ host: 'shop.test', 'x-forwarded-host': 'shop.test', 'mariner-proxy': '1' })
      run.child.kill('SIGTERM')
      await exited(run.child)
    } finally {
      await site.close()
    }
  })
})
