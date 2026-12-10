import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

// `sail serve --workers 2` (node:cluster) with the render endpoint and the proxy, end to end with the built CLI: a
// workspace of two plain `ssr` apps (pid-app: runtime cargo naming the process that ran it, its cargo module waiting
// WARM_DELAY ms as it is imported, the times its server module and its cargo were imported in its HTML; slow-app: a
// render that waits `props.delay` ms), a site of the test's own in front of which the server renders, then the
// server's workers seen through the pages they render: two processes answering, neither the primary, each warm before
// it listens (`/_mariner/ready` refused, never `warming`, then 200); one killed and replaced while the server keeps
// answering, the replacement's modules imported before its first request; SIGTERM letting a render in flight finish
// (`/ready` 503 `stopping` on its connection meanwhile) before every process exits. Then one process alone: listening
// at once, `/ready` 503 `warming` until it warmed, `stopping` on SIGTERM.
//
// node:cluster's round robin: a connection the primary hands to a worker in the instant it dies, before the primary
// saw it die, is lost (the client waits until its own timeout). So the test kills a worker and waits for the primary's
// line saying so before it asks again; every request is timed out, so a lost one fails the test at once

const pkgDir = path.resolve(__dirname, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cdn'
const SECRET = 'it-workers-secret'
/**
 * How long pid-app's cargo module takes to import (top-level await): warming waits for it. Written into the cargo:
 * Vite's build of a `cargo.mjs` replaces `process.env` (`globalThis.process.env` too) with `{}`
 */
const WARM_DELAY = 1500
// As a user runs it: NODE_ENV unset (Vitest's `test` would be the builds' NODE_ENV)
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

let workspace: string
let site: http.Server
let siteOrigin: string
let server: ChildProcess | undefined
let port: number
let output = ''
/** The paths the site was asked for */
const siteRequests: string[] = []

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

/** A request on a connection of its own (no keep-alive): the cluster hands each new connection to the next worker */
const request = (
  target: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; timeout?: number } = {},
) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const outgoing = http.request(
      `http://127.0.0.1:${port}${target}`,
      { method: init.method ?? 'GET', headers: init.headers, agent: false, timeout: init.timeout ?? 5000 },
      (response) => {
        let body = ''
        response.setEncoding('utf-8')
        response.on('data', (chunk: string) => (body += chunk))
        response.once('end', () => resolve({ status: response.statusCode ?? 0, body }))
        response.once('error', reject)
      },
    )
    outgoing.once('timeout', () => outgoing.destroy(new Error(`${target}: no answer within the timeout`)))
    outgoing.once('error', reject)
    outgoing.end(init.body)
  })

const render = (islands: { app: string; id: string; props?: object }[]) =>
  request(`/${ROOT_BASE}/_mariner/render`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({ islands }),
  })

/** Who rendered pid-app's island, from a render call's answer: the process, when its modules were imported */
const renderedWith = async () => {
  const sent = Date.now()
  const answer = await render([{ app: 'pid-app', id: 'p' }])
  expect(answer.status).toBe(200)
  const html = (JSON.parse(answer.body) as { islands: { html?: string }[] }).islands[0]!.html ?? ''
  const attribute = (name: string) => Number(new RegExp(`data-${name}="(\\d+)"`).exec(html)?.[1])
  return { pid: attribute('pid'), sent, moduleAt: attribute('module-at'), cargoAt: attribute('cargo-at') }
}
/** The process that rendered pid-app's island */
const renderedBy = async () => (await renderedWith()).pid

/** `/{rootBase}/_mariner/{probe}` on a connection of its own: its HTTP status (`code`) and JSON's, or `refused` */
const probe = async (name: 'health' | 'ready', at = port) => {
  try {
    const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const outgoing = http.get(
        `http://127.0.0.1:${at}/${ROOT_BASE}/_mariner/${name}`,
        { agent: false, timeout: 2000 },
        (response) => {
          let body = ''
          response.setEncoding('utf-8')
          response.on('data', (chunk: string) => (body += chunk))
          response.once('end', () => resolve({ status: response.statusCode ?? 0, body }))
        },
      )
      outgoing.once('timeout', () => outgoing.destroy(new Error('no answer')))
      outgoing.once('error', reject)
    })
    return { code: answer.status, status: (JSON.parse(answer.body) as { status: string }).status }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED') return 'refused' as const
    throw error
  }
}

/**
 * Two requests on one kept-alive connection: a render waiting `delay` ms, then `/ready` once `during` ran (the stop
 * signal, 200 ms after the render was sent) and the signal had 200 ms to arrive, while the render still waits (Node
 * runs a pipelined request's handler as it arrives, so `/ready` sent with the render would be answered before the
 * signal). Resolves with both answers' status lines and bodies, as the connection gave them
 */
const pipelined = (delay: number, during: () => void) =>
  new Promise<string>((resolve, reject) => {
    const body = JSON.stringify({ islands: [{ app: 'slow-app', id: 's', props: { delay } }] })
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(
        `POST /${ROOT_BASE}/_mariner/render HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n` +
          `Authorization: Bearer ${SECRET}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      )
      setTimeout(() => {
        during()
        setTimeout(() => socket.write(`GET /${ROOT_BASE}/_mariner/ready HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`), 200)
      }, 200)
    })
    let text = ''
    socket.setEncoding('utf-8')
    socket.on('data', (chunk: string) => {
      text += chunk
      // Both answers in: the second one's body ended (sent with its length; chunked, it ends with a last chunk)
      if ((text.match(/HTTP\/1\.1 /g) ?? []).length === 2 && /\{"status":"\w+"\}(\r\n0\r\n\r\n)?$/.test(text)) {
        socket.destroy()
        resolve(text)
      }
    })
    socket.once('error', reject)
    socket.once('close', () => resolve(text))
    socket.setTimeout(10_000, () => socket.destroy(new Error('pipelined: no answer within 10 s')))
  })

/** Waits until the server's output has `text` (at most `ms`) */
const printed = async (text: string | RegExp, ms = 10_000) => {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(25)) {
    const found = typeof text === 'string' ? output.includes(text) : text.exec(output)
    if (found) return found
  }
  throw new Error(`no ${String(text)} in the output:\n${output}`)
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const PID_NAVIGATOR = `import { defineNavigator, escapeHtml, resolveTarget, useCargo } from 'mariner-fe/navigator'

// When the server module was imported (its first evaluation)
const importedAt = Date.now()

const html = () => {
  const cargo = useCargo() ?? {}
  return '<p class="pid" data-pid="' + escapeHtml(cargo.pid ?? 0) + '" data-module-at="' + importedAt + '" data-cargo-at="' + escapeHtml(cargo.importedAt ?? 0) + '">rendered</p>'
}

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

const SLOW_NAVIGATOR = `import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'

export const navigator = defineNavigator({
  mount(target) {
    return { update() {}, unmount: () => resolveTarget(target).replaceChildren() }
  },
  async render(props = {}) {
    await new Promise((resolve) => setTimeout(resolve, props.delay ?? 0))
    return { html: '<p class="slow">waited ' + Number(props.delay ?? 0) + ' ms</p>' }
  },
  hydrate: (target) => ({ update() {}, unmount: () => resolveTarget(target).replaceChildren() }),
})
`

beforeAll(async () => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-workers-')))
  write('package.json', '{ "name": "it-workers", "private": true, "type": "module" }\n')
  fs.mkdirSync(path.join(workspace, 'node_modules'))
  fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'), 'junction')
  write('pid-app/mariner.config.js', "export default { mariner: 'pid-app', ssr: true, cargo: { mode: 'runtime' } }\n")
  write('pid-app/navigator.js', PID_NAVIGATOR)
  write(
    'pid-app/cargo.js',
    [
      `await new Promise((resolve) => setTimeout(resolve, ${WARM_DELAY}))`,
      'const importedAt = Date.now()',
      'export const cargo = () => ({ pid: process.pid, importedAt })',
      '',
    ].join('\n'),
  )
  write('slow-app/mariner.config.js', "export default { mariner: 'slow-app', ssr: true }\n")
  write('slow-app/navigator.js', SLOW_NAVIGATOR)
  const built = spawnSync(process.execPath, [cli, 'build', '--all', '--rootBase', ROOT_BASE], {
    cwd: workspace,
    encoding: 'utf-8',
    timeout: 180_000,
    env: ENV,
  })
  if (built.status !== 0) throw new Error(`sail build failed:\n${built.stdout}\n${built.stderr}`)

  site = http.createServer((incoming, response) => {
    siteRequests.push(incoming.url ?? '')
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(
      '<!doctype html><html><head><title>site</title></head><body>' +
        `<mariner-island name="pid-app" id="pid" ssr><p>loading</p></mariner-island></body></html>`,
    )
  })
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
  siteOrigin = `http://127.0.0.1:${(site.address() as net.AddressInfo).port}`

  port = await freePort()
  server = spawn(
    process.execPath,
    [
      cli,
      'serve',
      '--rootBase',
      ROOT_BASE,
      '--hostname',
      '127.0.0.1',
      '--port',
      String(port),
      '--render',
      '--proxy',
      siteOrigin,
      '--workers',
      '2',
    ],
    { cwd: workspace, env: { ...ENV, SAIL_RENDER_SECRET: SECRET } },
  )
  server.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()))
  server.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()))
  // `/ready` while the workers warm: no worker listens before it warmed, so the port refuses until one does
  for (let tries = 0; !output.includes('workers: 2'); tries++) {
    if (server.exitCode !== null) throw new Error(`sail serve exited (${server.exitCode}):\n${output}`)
    if (tries > 600) throw new Error(`sail serve did not start:\n${output}`)
    probes.push(await probe('ready'))
    await sleep(50)
  }
}, 240_000)

/** What `/ready` answered while the workers started */
const probes: Awaited<ReturnType<typeof probe>>[] = []

afterAll(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise((resolve) => server!.once('exit', resolve))
    server.kill('SIGKILL')
    await exited
  }
  await new Promise((resolve) => site?.close(resolve))
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
}, 30_000)

describe('sail serve --workers 2', () => {
  const seen = new Set<number>()

  it('warms each worker before it listens: /ready refused, never warming, then ready; the ready lines name the probes', async () => {
    // No cold worker gets a connection: until one listens the port refuses (both warm at once, so the primary may
    // print its lines before a probe finds one listening), then every answer is ready, never warming
    expect(probes[0]).toBe('refused')
    const answered = probes.filter((answer) => answer !== 'refused')
    expect(answered).toEqual(answered.map(() => ({ code: 200, status: 'ready' })))
    expect(await probe('ready')).toEqual({ code: 200, status: 'ready' })
    const warmed = (await printed(
      /warm: modules in (\d+) ms \(the slowest worker; each warms before it listens\): 1 cargo module, 2 server modules/,
    )) as RegExpExecArray
    expect(Number(warmed[1])).toBeGreaterThanOrEqual(WARM_DELAY)
    expect(output).toContain(`health: GET http://127.0.0.1:${port}/${ROOT_BASE}/_mariner/health (the process answers)`)
    expect(output).toContain(`GET http://127.0.0.1:${port}/${ROOT_BASE}/_mariner/ready (warm, not stopping`)
  })

  it('answers the probes itself, never the site', async () => {
    const asked = siteRequests.length
    expect(await probe('health')).toEqual({ code: 200, status: 'ok' })
    expect(await probe('ready')).toEqual({ code: 200, status: 'ready' })
    expect(siteRequests.length).toBe(asked)
  })

  it('says so once ready, and each worker renders: two processes answer, neither the primary', async () => {
    expect(output.match(/Mariner Serve:/g)).toHaveLength(1)
    expect(output).toContain('workers: 2 processes answer the port (node:cluster)')
    for (let i = 0; i < 40 && seen.size < 2; i++) seen.add(await renderedBy())
    expect(seen.size).toBe(2)
    expect(seen.has(server!.pid!)).toBe(false)
    for (const pid of seen) expect(alive(pid)).toBe(true)
  })

  it('renders a proxied page in a worker too', async () => {
    const page = await request('/')
    expect(page.status).toBe(200)
    const pid = Number(/data-pid="(\d+)"/.exec(page.body)?.[1])
    expect(seen.has(pid)).toBe(true)
  })

  it('replaces a worker that dies, the other one answering meanwhile', async () => {
    const [killed, kept] = [...seen]
    process.kill(killed!, 'SIGKILL')
    // Once the primary saw it die: the other worker answers every request while the new one starts
    await printed(`worker ${killed} exited (SIGKILL): another starts in 100 ms`)
    for (let i = 0; i < 10; i++) expect([kept]).toContain(await renderedBy())
    // It warmed before it listened: its cargo module alone takes WARM_DELAY ms to import
    const [, replaced, warmMs] = (await printed(
      /worker (\d+) answers in its place \(warmed in (\d+) ms first\)/,
    )) as RegExpExecArray
    const replacement = Number(replaced)
    expect([killed, kept]).not.toContain(replacement)
    expect(Number(warmMs)).toBeGreaterThanOrEqual(WARM_DELAY)
    const after = new Set<number>()
    const fromReplacement: Awaited<ReturnType<typeof renderedWith>>[] = []
    for (let i = 0; i < 10; i++) {
      const rendered = await renderedWith()
      after.add(rendered.pid)
      if (rendered.pid === replacement) fromReplacement.push(rendered)
    }
    expect(after).toEqual(new Set([kept!, replacement]))
    // Its first request found its server module and its cargo imported (a cold worker would import them for it, the
    // cargo WARM_DELAY ms after the request was sent)
    const [firstServed] = fromReplacement
    expect(firstServed!.moduleAt).toBeLessThanOrEqual(firstServed!.sent)
    expect(firstServed!.cargoAt).toBeLessThanOrEqual(firstServed!.sent)
    seen.clear()
    seen.add(kept!).add(replacement)
  }, 30_000)

  it('stops on SIGTERM once the requests in flight are answered (/ready stopping meanwhile), every process gone', async () => {
    const pids = [...seen]
    const exited = new Promise<number | null>((resolve) => server!.once('exit', (code) => resolve(code)))
    // A render in flight and /ready behind it on the same kept-alive connection: SIGTERM while the render waits
    const answers = await pipelined(800, () => server!.kill('SIGTERM'))
    const [render, ready] = answers.split(/(?=HTTP\/1\.1 )/)
    expect(render).toMatch(/^HTTP\/1\.1 200 /)
    expect(render).toContain('waited 800 ms')
    expect(ready).toMatch(/^HTTP\/1\.1 503 /)
    expect(ready).toMatch(/\r\nRetry-After: 1\r\n/i)
    expect(ready).toContain('{"status":"stopping"}')
    expect(await exited).toBe(0)
    expect(output).toContain('stopping 2 workers')
    for (const pid of pids) expect(alive(pid)).toBe(false)
    await expect(request('/')).rejects.toThrow()
  }, 30_000)
})

describe('sail serve, one process', () => {
  it('listens at once: /ready warming until it warmed, then ready; stopping on SIGTERM', async () => {
    const single = await freePort()
    let printedText = ''
    const alone = spawn(
      process.execPath,
      [cli, 'serve', '--rootBase', ROOT_BASE, '--hostname', '127.0.0.1', '--port', String(single), '--render'],
      { cwd: workspace, env: { ...ENV, SAIL_RENDER_SECRET: SECRET } },
    )
    alone.stdout!.on('data', (chunk: Buffer) => (printedText += chunk.toString()))
    alone.stderr!.on('data', (chunk: Buffer) => (printedText += chunk.toString()))
    try {
      const seenStates: string[] = []
      for (let tries = 0; !printedText.includes('Mariner Serve:'); tries++) {
        if (alone.exitCode !== null) throw new Error(`sail serve exited (${alone.exitCode}):\n${printedText}`)
        if (tries > 600) throw new Error(`sail serve did not start:\n${printedText}`)
        const ready = await probe('ready', single)
        if (ready !== 'refused') {
          seenStates.push(`${ready.code} ${ready.status}`)
          // The process answers while it warms
          if (ready.status === 'warming') expect(await probe('health', single)).toEqual({ code: 200, status: 'ok' })
        }
        await sleep(50)
      }
      // It listened before it warmed (warming takes WARM_DELAY ms): warming first, then ready, nothing else
      expect(seenStates[0]).toBe('503 warming')
      const warming = seenStates.indexOf('200 ready') < 0 ? seenStates.length : seenStates.indexOf('200 ready')
      expect(seenStates.slice(0, warming).every((state) => state === '503 warming')).toBe(true)
      expect(seenStates.slice(warming).every((state) => state === '200 ready')).toBe(true)
      expect(await probe('ready', single)).toEqual({ code: 200, status: 'ready' })
      expect(printedText).toMatch(/warm: modules in \d+ ms: 1 cargo module, 2 server modules/)

      const exited = new Promise<number | null>((resolve) => alone.once('exit', (code) => resolve(code)))
      const previous = port
      port = single
      try {
        const answers = await pipelined(600, () => alone.kill('SIGTERM'))
        const [render, ready] = answers.split(/(?=HTTP\/1\.1 )/)
        expect(render).toContain('waited 600 ms')
        expect(ready).toMatch(/^HTTP\/1\.1 503 /)
        expect(ready).toContain('{"status":"stopping"}')
      } finally {
        port = previous
      }
      expect(await exited).toBe(0)
      expect(printedText).toContain('stopping: /_mariner/ready answers 503')
    } finally {
      if (alone.exitCode === null && alone.signalCode === null) alone.kill('SIGKILL')
    }
  }, 30_000)
})
