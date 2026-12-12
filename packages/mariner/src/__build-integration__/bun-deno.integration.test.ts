import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import zlib from 'node:zlib'
import { BUN, DENO } from './runtimes'

// Mariner run by Bun and by Deno, end to end with the built package: a workspace of two `ssr` apps (tide-app: plain
// JavaScript, runtime cargo, a plugin that prints; note-app: plain, no cargo file, so its `useCargo()` is null) built by Node once, and a site of the
// test's own (its page with both islands, plain and compressed). Each runtime runs the CLI (`sail build --json`
// against Node's build, `sail serve` behind a port and behind Unix sockets, with workers, `sail dev --proxy`) and
// `mariner-fe/server` on its own server (`Bun.serve`, `Deno.serve`). The Nitro module's presets for them are in
// `nitro-render.integration.test.ts`.

const pkgDir = path.resolve(__dirname, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'it-rt'
// As a user runs it: NODE_ENV unset (Vitest's `test` would be the builds' NODE_ENV)
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

let workspace: string
/** A short dir for the sockets: their paths must fit the system's limit */
let socketDir: string
let site: { origin: string; socket: string; hosts: string[]; close: () => Promise<void> }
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

const navigator = (
  text: string,
) => `import { defineNavigator, escapeHtml, resolveTarget, useCargo } from 'mariner-fe/navigator'

const html = (props) => '<p class="app">' + escapeHtml(${text}) + '</p>'

export const navigator = defineNavigator({
  mount(target, props = {}) {
    resolveTarget(target).innerHTML = html(props)
    return { update() {}, unmount: () => resolveTarget(target).replaceChildren() }
  },
  render: async (props = {}) => ({ html: html(props) }),
  hydrate: (target) => ({ update() {}, unmount: () => resolveTarget(target).replaceChildren() }),
})
`

const PAGE =
  '<!doctype html><html><head><title>Site</title></head><body>' +
  `<mariner-island ssr name="tide-app" id="t" props='{"name":"Ada"}'>wait</mariner-island>` +
  `<mariner-island ssr name="note-app" id="n">wait</mariner-island><footer>end</footer></body></html>`
/** What each of the page's islands renders */
const TIDE = '<p class="app">tide high Ada</p>'
const NOTE = '<p class="app">a note</p>'

/** The site on a port and on a Unix socket: its page (`/gzip`: compressed, though the proxy asks for no encoding) */
const startSite = async () => {
  const hosts: string[] = []
  const answer: http.RequestListener = (request, response) => {
    hosts.push(request.headers.host!)
    const gzip = request.url === '/gzip'
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      ...(gzip && { 'content-encoding': 'gzip' }),
    })
    response.end(gzip ? zlib.gzipSync(PAGE) : PAGE)
  }
  const servers = [http.createServer(answer), http.createServer(answer)]
  const socket = path.join(socketDir, 'site.sock')
  await Promise.all([
    new Promise<void>((resolve) => servers[0]!.listen(0, '127.0.0.1', resolve)),
    new Promise<void>((resolve) => servers[1]!.listen(socket, resolve)),
  ])
  return {
    origin: `http://127.0.0.1:${(servers[0]!.address() as net.AddressInfo).port}`,
    socket,
    hosts,
    close: async () => {
      for (const server of servers) {
        server.closeAllConnections()
        await new Promise((resolve) => server.close(resolve))
      }
    },
  }
}

/** A command of the workspace's, its output gathered */
const start = ([command, ...args]: readonly string[]) => {
  const child = spawn(command!, args, { cwd: workspace, env: ENV })
  running.add(child)
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', (code) => {
      running.delete(child)
      resolve(code)
    }),
  )
  const run = { child, exited, output: '' }
  child.stdout.on('data', (chunk: Buffer) => (run.output += chunk.toString()))
  child.stderr.on('data', (chunk: Buffer) => (run.output += chunk.toString()))
  return run
}

const printed = async (run: ReturnType<typeof start>, text: string) => {
  for (const until = Date.now() + 60_000; Date.now() < until; await sleep(25)) {
    if (run.output.includes(text)) return
    if (run.child.exitCode !== null) break
  }
  throw new Error(`no ${text} in the output (exit ${run.child.exitCode}):\n${run.output}`)
}

/** SIGTERM: the graceful stop, its exit code */
const stop = (run: ReturnType<typeof start>) => {
  run.child.kill('SIGTERM')
  return run.exited
}

/** A request on a connection of its own, to a port or a Unix socket */
const ask = (at: { port: number } | { socketPath: string }, url: string, body?: string, host = 'shop.test') =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = http.request(
      {
        ...('port' in at ? { host: '127.0.0.1', port: at.port } : at),
        path: url,
        agent: false,
        headers: { host, ...(body !== undefined && { 'content-type': 'application/json' }) },
        method: body === undefined ? 'GET' : 'POST',
      },
      (response) => {
        let text = ''
        response.setEncoding('utf-8')
        response.on('data', (chunk: string) => (text += chunk))
        response.once('end', () => resolve({ status: response.statusCode!, body: text }))
      },
    )
    request.once('error', reject)
    request.end(body)
  })

/** Every file of a build, with its bytes but for the JSON (which says when and how long) */
const filesOf = (dir: string) =>
  fs
    .readdirSync(dir, { recursive: true, encoding: 'utf-8' })
    .filter((file) => fs.statSync(path.join(dir, file)).isFile())
    .sort()
    .map((file) => [file, file.endsWith('.json') ? '' : fs.readFileSync(path.join(dir, file), 'utf-8')] as const)

/**
 * tide-app's browser code aside: it loads its cargo with `import()`, so it has Vite's preload helper, which Vite writes
 * from the function's own text (`preload.toString()`), and Bun prints a function its own way: the same code, another hash
 */
const withoutPreloadHelper = (files: ReturnType<typeof filesOf>) =>
  files.map(([file, code]) =>
    /tide-app\/(?:.+\/)?navigator[^/]*\.js$/.test(file)
      ? [file.replace(/navigator-[\w-]{8}/, 'navigator-*')]
      : [file, code],
  )

/** `sail build --all --json` by a command: its report, read from stdout alone */
const build = ([command, ...args]: readonly string[], outDir: string) => {
  fs.rmSync(path.join(workspace, 'dist', ROOT_BASE), { recursive: true, force: true })
  const result = spawnSync(
    command!,
    [...args, cli, 'build', '--all', '--rootBase', ROOT_BASE, '--release', 'v1', '--json'],
    { cwd: workspace, encoding: 'utf-8', env: ENV, timeout: 120_000 },
  )
  if (result.status !== 0) throw new Error(`the build failed:\n${result.stdout}\n${result.stderr}`)
  fs.cpSync(path.join(workspace, 'dist', ROOT_BASE), path.join(workspace, outDir, ROOT_BASE), { recursive: true })
  const report = JSON.parse(result.stdout) as { apps: { name: string; status: string }[] }
  return { apps: report.apps.map(({ name, status }) => `${name} ${status}`).sort(), stderr: result.stderr }
}

let nodeBuild: ReturnType<typeof build>

beforeAll(async () => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-rt-')))
  socketDir = fs.mkdtempSync('/tmp/mariner-rt-')
  write('package.json', '{ "name": "it-runtimes", "private": true, "type": "module" }\n')
  fs.mkdirSync(path.join(workspace, 'node_modules'))
  fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'), 'junction')
  write(
    'tide-app/mariner.config.js',
    `export default {
  mariner: 'tide-app',
  ssr: true,
  cargo: { mode: 'runtime' },
  plugins: [{ name: 'prints', buildStart() { console.log('printed by a plugin') } }],
}
`,
  )
  // As a cargo that asks a server of its own: Node's built-ins by both their names, one from a CommonJS package
  write('tide.txt', 'high\n')
  write(
    'tide-app/cargo.js',
    `import { readFile } from 'fs/promises'
import { EOL } from 'node:os'
import lines from 'old-lines'

export const cargo = async () => ({ tide: lines(await readFile(${JSON.stringify(path.join(workspace, 'tide.txt'))}, 'utf-8'), EOL) })
`,
  )
  write('tide-app/node_modules/old-lines/package.json', '{ "name": "old-lines", "main": "index.js" }')
  write(
    'tide-app/node_modules/old-lines/index.js',
    "const assert = require('assert')\nmodule.exports = (text, end) => (assert(end && require('ws')), text.trim())\n",
  )
  // A package Bun has a built-in of the same name for: bundled by every runtime's build
  write('tide-app/node_modules/ws/package.json', '{ "name": "ws", "main": "index.js" }')
  write('tide-app/node_modules/ws/index.js', 'exports.bundled = true\n')
  write('tide-app/navigator.js', navigator("'tide ' + useCargo().tide + ' ' + props.name"))
  write('note-app/mariner.config.js', "export default { mariner: 'note-app', ssr: true }\n")
  write('note-app/navigator.js', navigator("(useCargo()?.note ?? 'a note')"))
  nodeBuild = build([process.execPath], 'built')
  site = await startSite()
}, 180_000)

afterEach(async () => {
  for (const child of running) {
    child.kill('SIGKILL')
    await new Promise((resolve) => (child.exitCode === null ? child.once('exit', resolve) : resolve(null)))
  }
}, 30_000)

afterAll(async () => {
  await site?.close()
  for (const dir of [workspace, socketDir]) if (dir) fs.rmSync(dir, { recursive: true, force: true })
}, 30_000)

describe.each([BUN, DENO])('Mariner on $name', (runtime) => {
  const sail = (args: string[]) => start([...runtime.command(), cli, ...args])
  const serve = (args: string[]) => sail(['serve', '--dist', 'built', '--rootBase', ROOT_BASE, ...args])
  const answersThePage = async (at: Parameters<typeof ask>[0], url = '/') => {
    const { status, body } = await ask(at, url)
    expect(status).toBe(200)
    expect(body).toContain(TIDE)
    expect(body).toContain(NOTE)
    expect(body).toMatch(/<footer>end<\/footer><\/body><\/html>$/)
  }
  const RENDER = `/${ROOT_BASE}/_mariner/render`
  const CALL = JSON.stringify({ islands: [{ app: 'tide-app', props: { name: 'Bo' } }] })

  it("sail build: Node's output, file by file, and nothing but the report on stdout with --json", () => {
    const own = build(runtime.command(), `built-${runtime.name}`)
    expect(own.apps).toEqual(['note-app built', 'tide-app built'])
    expect(own.apps).toEqual(nodeBuild.apps)
    const files = filesOf(path.join(workspace, `built-${runtime.name}`))
    const nodes = filesOf(path.join(workspace, 'built'))
    if (runtime === BUN) expect(withoutPreloadHelper(files)).toEqual(withoutPreloadHelper(nodes))
    else expect(files).toEqual(nodes)
  }, 120_000)

  it('sail serve: the page rendered (a compressed one too), the render endpoint, the probes; SIGTERM stops it', async () => {
    const port = await freePort()
    const run = serve(['--port', String(port), '--hostname', '127.0.0.1', '--render', '--proxy', site.origin])
    await printed(run, '/_mariner/health')
    await answersThePage({ port })
    await answersThePage({ port }, '/gzip')
    const rendered = await ask({ port }, RENDER, CALL)
    expect(JSON.parse(rendered.body)).toMatchObject({ islands: [{ html: TIDE.replace('Ada', 'Bo') }] })
    expect((await ask({ port }, `/${ROOT_BASE}/_mariner/ready`)).status).toBe(200)
    expect(await stop(run)).toBe(0)
  }, 60_000)

  it('sail serve --workers 2: every connection answered, and both workers stopped', async () => {
    const port = await freePort()
    const run = serve(['--port', String(port), '--hostname', '127.0.0.1', '--proxy', site.origin, '--workers', '2'])
    await printed(run, 'workers: 2')
    for (let i = 0; i < 4; i++) await answersThePage({ port })
    expect(await stop(run)).toBe(0)
  }, 60_000)

  it('sail serve --socket in front of a site on a socket, and render calls over it from a page view', async () => {
    const socketPath = path.join(socketDir, `${runtime.name}.sock`)
    const run = serve(['--socket', socketPath, '--render', '--proxy', `unix:${site.socket}`])
    await printed(run, '/_mariner/health')
    site.hosts.length = 0
    await answersThePage({ socketPath })
    expect(site.hosts).toEqual(['shop.test'])
    write(
      `view-${runtime.name}.mjs`,
      `import { createNuxtServer } from 'mariner-fe/nuxt/server'
const server = createNuxtServer({ url: 'http://mariner.test${RENDER}', socket: ${JSON.stringify(socketPath)}, rootBase: '${ROOT_BASE}' })
const event = { req: new Request('http://shop.test/'), res: { headers: new Headers() }, context: {} }
console.log((await server.island(event, { name: 'tide-app', id: 'one', props: { name: 'Cy' } })).html)
process.exit(0)
`,
    )
    const view = start([...runtime.command(), `view-${runtime.name}.mjs`])
    expect(await view.exited).toBe(0)
    expect(view.output).toContain(TIDE.replace('Ada', 'Cy'))
    expect(await stop(run)).toBe(0)
    expect(fs.existsSync(socketPath)).toBe(false)
  }, 60_000)

  it.runIf(runtime === BUN)(
    "refuses --socket with --workers: Bun's node:cluster cannot share a socket",
    async () => {
      const run = serve(['--socket', path.join(socketDir, 'shared.sock'), '--workers', '2'])
      expect(await run.exited).toBe(1)
      expect(run.output).toContain("Bun's node:cluster cannot share a Unix socket between workers")
    },
    60_000,
  )

  it('sail dev --proxy: the page rendered from the sources', async () => {
    const port = await freePort()
    const run = sail([
      'dev',
      '--all',
      '--no-types',
      ...['--rootBase', ROOT_BASE, '--port', String(port), '--hostname', '127.0.0.1', '--proxy', site.origin],
    ])
    await printed(run, '_preview')
    await answersThePage({ port })
    await answersThePage({ port }, '/gzip')
    // Vite answers the hosts it knows: the server's own, not the visitor's
    expect((await ask({ port }, `/${ROOT_BASE}/tide-app/navigator.js`, undefined, 'localhost')).status).toBe(200)
  }, 60_000)

  it(`createMarinerHandler on ${runtime.name}.serve: the page, the render endpoint, the files`, async () => {
    const port = await freePort()
    write(
      `server-${runtime.name}.mjs`,
      `import { createMarinerHandler } from 'mariner-fe/server'
const handler = createMarinerHandler({ dist: 'built', rootBase: '${ROOT_BASE}', render: true, proxy: '${site.origin}' })
await handler.warmed
const options = { port: ${port}, hostname: '127.0.0.1' }
${
  runtime === BUN
    ? 'Bun.serve({ ...options, fetch: (request, server) => handler(request, { address: server.requestIP(request)?.address }) })'
    : 'Deno.serve(options, (request, info) => handler(request, { address: info.remoteAddr.hostname }))'
}
console.log('serving')
`,
    )
    const run = start([...runtime.command(), `server-${runtime.name}.mjs`])
    await printed(run, 'serving')
    await answersThePage({ port })
    await answersThePage({ port }, '/gzip')
    expect(JSON.parse((await ask({ port }, RENDER, CALL)).body)).toMatchObject({
      islands: [{ html: TIDE.replace('Ada', 'Bo') }],
    })
    const cargo = await ask({ port }, `/${ROOT_BASE}/tide-app/cargo-data.js`)
    expect(cargo.body).toContain('export default {"tide":"high"}')
  }, 60_000)
})
