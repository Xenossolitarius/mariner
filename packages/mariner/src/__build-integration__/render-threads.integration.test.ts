import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { type ChildProcess, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

// Render threads (server rendering, experimental) with the built package: `createMarinerRenderer({ threads })`,
// `createMarinerHandler({ renderThreads })` and `sail serve --render-threads`, over a dist dir written here by hand
// (no build: each app's manifest and its server module). fast-app renders at once; loop-app's render never ends with
// `props.stuck` (a loop: its thread's event loop blocked, which no timeout inside it can end); part-app imports
// lib-app (manifest `ssr.imports`: they render on one thread). The stuck render is stopped past its timeout, its thread
// terminated and replaced, the other apps of the call rendered, the next call answered by the new thread

const pkgDir = path.resolve(__dirname, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'it-threads'
const TIMEOUT = 300
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

let dist: string
let server: ChildProcess | undefined
let output = ''

const manifest = (app: string, ssr: Record<string, unknown>) =>
  JSON.stringify({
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
    ssr: { css: [], ...ssr },
  })

const write = (file: string, content: string) => {
  const full = path.join(dist, ROOT_BASE, file)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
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

type Renderer = {
  renderIslands: (
    input: unknown,
  ) => Promise<{ islands: { app: string; html?: string; error?: string }[]; head: string }>
  renderIslandsStream: (input: unknown) => AsyncIterable<{ type: string; app?: string; islands?: { html?: string }[] }>
  close: () => void
}
type Server = {
  createMarinerRenderer: (options: Record<string, unknown>) => Renderer
  createMarinerHandler: (options: Record<string, unknown>) => ((request: Request) => Promise<Response>) & {
    close: () => void
  }
}
const built = () => import(path.join(pkgDir, 'dist/server/index.mjs')) as Promise<Server>

beforeAll(() => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-threads-'))
  const apps: [string, Record<string, unknown>, string][] = [
    ['fast-app', {}, "render: async (props) => ({ html: `<p>fast ${props.name ?? ''}</p>` })"],
    [
      'loop-app',
      {},
      // A loop no timeout in the thread can end: only terminating the thread does
      'render: (props) => { if (props.stuck) for (;;) {} return Promise.resolve({ html: `<p>loop</p>` }) }',
    ],
    ['lib-app', {}, "render: async () => ({ html: '<p>lib</p>' }), label: 'lib'"],
    ['part-app', { imports: ['lib-app'] }, "render: async () => ({ html: '<p>part</p>' })"],
  ]
  for (const [app, ssr, navigator] of apps) {
    write(`${app}/navigator.js`, 'export const navigator = {}\n')
    write(`${app}/mariner-manifest.json`, manifest(app, { server: `server-${app}.mjs`, ...ssr }))
    write(`${app}/server-${app}.mjs`, `export const navigator = { ${navigator} }\n`)
  }
})

afterAll(async () => {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM')
    await new Promise((resolve) => server!.once('exit', resolve))
  }
  fs.rmSync(dist, { recursive: true, force: true })
})

const islands = (...apps: [string, Record<string, unknown>?][]) => ({
  islands: apps.map(([app, props = {}], i) => ({ app, props, id: `i${i}` })),
})

describe('render threads (server rendering, experimental)', () => {
  it('createMarinerRenderer({ threads }): the same answer, a stuck render stopped past its timeout, a new thread', async () => {
    const { createMarinerRenderer } = await built()
    const alone = createMarinerRenderer({ dist, rootBase: ROOT_BASE })
    const pooled = createMarinerRenderer({ dist, rootBase: ROOT_BASE, threads: 2, timeout: TIMEOUT })
    try {
      const call = islands(['fast-app', { name: 'a' }], ['part-app'], ['lib-app'], ['loop-app'])
      const [one, other] = await Promise.all([alone.renderIslands(call), pooled.renderIslands(call)])
      const shown = (result: typeof one) => result.islands.map(({ app, html, error }) => ({ app, html, error }))
      expect(shown(other)).toEqual(shown(one))
      expect(other.head).toBe(one.head)

      const began = Date.now()
      const stuck = await pooled.renderIslands(islands(['loop-app', { stuck: true }], ['fast-app', { name: 'b' }]))
      const took = Date.now() - began
      expect(took).toBeGreaterThanOrEqual(TIMEOUT)
      expect(took).toBeLessThan(TIMEOUT + 3000)
      expect(stuck.islands[0]).toMatchObject({
        app: 'loop-app',
        error: `the server render took longer than ${TIMEOUT} ms`,
      })
      expect(stuck.islands[0]!.html).toBeUndefined()
      expect(stuck.islands[1]!.html).toBe('<p>fast b</p>')

      // Its thread replaced: every app renders again, streamed too
      const again = await pooled.renderIslands(islands(['loop-app'], ['fast-app', { name: 'c' }]))
      expect(again.islands.map((island) => island.html)).toEqual(['<p>loop</p>', '<p>fast c</p>'])
      const parts: string[] = []
      for await (const part of pooled.renderIslandsStream(islands(['fast-app'], ['loop-app', { stuck: true }]))) {
        parts.push(part.type === 'app' ? `${part.app}:${part.islands![0]!.html ?? 'none'}` : part.type)
      }
      expect(parts).toEqual(['start', 'fast-app:<p>fast </p>', 'loop-app:none', 'end'])
    } finally {
      alone.close()
      pooled.close()
    }
  }, 30_000)

  it('createMarinerHandler({ renderThreads }): the render endpoint renders in the threads', async () => {
    const { createMarinerHandler } = await built()
    expect(() => createMarinerHandler({ dist, rootBase: ROOT_BASE, render: true, renderThreads: 0 })).toThrow(
      /renderThreads: a whole number from 1/,
    )
    const handler = createMarinerHandler({
      dist,
      rootBase: ROOT_BASE,
      render: { timeout: TIMEOUT },
      renderThreads: 1,
      warm: 'none',
    })
    try {
      const post = (body: unknown) =>
        handler(
          new Request(`http://localhost/${ROOT_BASE}/_mariner/render`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
        )
      const stuck = await post(islands(['loop-app', { stuck: true }]))
      expect(stuck.status).toBe(200)
      expect(((await stuck.json()) as { islands: { error: string }[] }).islands[0]!.error).toContain('took longer')
      const answer = await post(islands(['fast-app', { name: 'h' }]))
      expect(((await answer.json()) as { islands: { html: string }[] }).islands[0]!.html).toBe('<p>fast h</p>')
    } finally {
      handler.close()
    }
  }, 30_000)

  it('sail serve --render --render-threads 2: the endpoint over the dir under its root base', async () => {
    const port = await freePort()
    server = spawn(
      process.execPath,
      [
        cli,
        'serve',
        '--dist',
        dist,
        '--rootBase',
        ROOT_BASE,
        '--render',
        '--render-threads',
        '2',
        '--render-timeout',
        String(TIMEOUT),
        '--port',
        String(port),
      ],
      { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    server.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()))
    server.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()))
    const url = `http://localhost:${port}/${ROOT_BASE}/_mariner/render`
    const post = (body: unknown) =>
      fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    for (let i = 0; ; i++) {
      try {
        if ((await fetch(`http://localhost:${port}/${ROOT_BASE}/_mariner/health`)).ok) break
      } catch {
        if (i > 100) throw new Error(`sail serve did not start:\n${output}`)
        await sleep(100)
      }
    }
    const results = await Promise.all([
      post(islands(['loop-app', { stuck: true }])).then((response) => response.json()),
      post(islands(['fast-app', { name: 's' }], ['part-app'])).then((response) => response.json()),
    ])
    const [stuck, fine] = results as { islands: { html?: string; error?: string }[] }[]
    expect(stuck!.islands[0]!.error).toContain('took longer')
    expect(fine!.islands.map((island) => island.html)).toEqual(['<p>fast s</p>', '<p>part</p>'])
    expect(output).toContain('did not answer in time: stopped and replaced')
  }, 30_000)
})
