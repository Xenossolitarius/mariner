import { describe, it, expect, afterEach, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {
  listenerFd,
  parseSocketBuffer,
  raiseBuffers,
  raiseListenerBuffers,
  raiseServerBuffers,
  SOCKET_BUFFER,
  socketBuffers,
  socketLibrary,
} from './socket-buffer'

// `--socket-buffer`: the size parsed, the platforms and Node versions without the calls, and with node:ffi (Node 26)
// the real calls on a server's Unix socket: macOS raises the listener and its accepted connections take it; Linux
// gives accepted connections the system's defaults (about 208 KiB), never lowered. The cluster's worker check (the
// connections a worker accepts) is serve-socket.integration.test.ts'

const hasFfi = process.getBuiltinModule('node:ffi') !== undefined
const darwin = process.platform === 'darwin'
const servers: net.Server[] = []
const dirs: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))))
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/**
 * A server listening on a socket in a short temp dir (bound by its path relative to the process's directory with
 * `relative`, as node:cluster's primary binds it when that is shorter), and a client connection it accepted
 */
const listening = async ({ relative = false } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'))
  dirs.push(dir)
  const socketPath = path.join(dir, 's.sock')
  const accepted: net.Socket[] = []
  const server = net.createServer((connection) => accepted.push(connection))
  servers.push(server)
  await new Promise<void>((resolve) =>
    server.listen(relative ? path.relative(process.cwd(), socketPath) : socketPath, resolve),
  )
  const fd = (server as unknown as { _handle: { fd: number } })._handle.fd
  const connect = async () => {
    const client = net.connect(socketPath)
    await new Promise((resolve) => client.once('connect', resolve))
    for (let i = 0; i < 100 && accepted.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5))
    const connection = accepted.shift()!
    const acceptedFd = (connection as unknown as { _handle: { fd: number } })._handle.fd
    client.destroy()
    return acceptedFd
  }
  return { server, socketPath, fd, connect }
}

describe('parseSocketBuffer', () => {
  it('takes bytes from 1024, k, m and g (binary), and off; refuses anything else', () => {
    expect(['131072', '128k', '128K', '128kb', '128 KiB', '0.125m'].map(parseSocketBuffer)).toEqual(
      Array(6).fill(131072),
    )
    expect(parseSocketBuffer('1m')).toBe(1024 ** 2)
    expect(parseSocketBuffer('1024')).toBe(1024)
    expect(['off', 'OFF', ' none ', 'false', 'no', '0'].map(parseSocketBuffer)).toEqual(Array(6).fill(false))
    for (const value of ['1023', '2g', '-1', '', 'lots', '12q', '1.5'])
      expect(parseSocketBuffer(value), value).toBe(undefined)
    expect(parseSocketBuffer(String(2 ** 31 - 1))).toBe(2 ** 31 - 1)
    expect(SOCKET_BUFFER).toBe(128 * 1024)
  })
})

describe('where the calls are not', () => {
  it('names Windows and the platforms it has no constants for', () => {
    expect(socketLibrary('win32')).toEqual({ problem: 'not on Windows' })
    expect(socketLibrary('freebsd')).toEqual({ problem: `not on freebsd (${process.arch})` })
  })

  it.skipIf(hasFfi)('names node:ffi on a Node without it (22, 24)', () => {
    expect(socketLibrary()).toEqual({ problem: expect.stringContaining('node:ffi is not available') })
  })

  it('names the runtime without node:ffi, and a listener with no file descriptor to read (Bun)', async () => {
    const { server, socketPath } = await listening()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const handle = Object.getOwnPropertyDescriptor(server, '_handle')!
    Object.defineProperty(server, '_handle', { ...handle, value: undefined })
    const outcome = raiseServerBuffers(server, socketPath, SOCKET_BUFFER, { platform: 'darwin', worker: false })
    const worker = raiseServerBuffers(server, socketPath, SOCKET_BUFFER, { platform: 'darwin', worker: true })
    Object.defineProperty(server, '_handle', handle)
    expect(outcome).toEqual({
      problem: hasFfi
        ? 'the listener has no file descriptor to read'
        : `node:ffi is not available (Node ${process.versions.node}; Node 26 has it, unless --no-experimental-ffi)`,
    })
    expect(worker).toEqual({ done: 'nothing', reason: "the primary's listener" })
  })

  it('warns once per problem in a process that holds the listener, never in a worker, and runs on', async () => {
    const { server, socketPath } = await listening()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(raiseServerBuffers(server, socketPath, SOCKET_BUFFER, { platform: 'freebsd', worker: true })).toEqual({
      problem: `not on freebsd (${process.arch})`,
    })
    expect(warn).not.toHaveBeenCalled()
    raiseServerBuffers(server, socketPath, SOCKET_BUFFER, { platform: 'freebsd', worker: false })
    raiseServerBuffers(server, socketPath, SOCKET_BUFFER, { platform: 'freebsd', worker: false })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toBe(
      `[mariner] the socket ${socketPath} keeps the system's buffers (--socket-buffer): not on freebsd (${process.arch}). The server runs on; --socket-buffer off leaves them without this warning`,
    )
    // off: nothing asked, nothing said
    expect(raiseServerBuffers(server, socketPath, false, { platform: 'win32', worker: false })).toEqual({
      done: 'nothing',
      reason: 'off',
    })
    expect(raiseListenerBuffers(socketPath, false, { platform: 'win32' })).toEqual({ done: 'nothing', reason: 'off' })
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe.runIf(hasFfi)('with node:ffi (Node 26)', () => {
  it('loads without its experimental warning, every other warning still said', () => {
    // A process of its own: the warning is said once per process. Node 26 strips the module's types; its relative
    // imports name no extension, which a resolve hook adds
    const script = `
      import { registerHooks } from 'node:module'
      registerHooks({
        resolve: (specifier, context, next) =>
          specifier.startsWith('.') && !specifier.endsWith('.ts') ? next(specifier + '.ts', context) : next(specifier, context),
      })
      const module = await import(${JSON.stringify(path.join(__dirname, 'socket-buffer.ts'))})
      console.log(JSON.stringify(Object.keys(module.socketLibrary())))
      process.emitWarning('another one', 'ExperimentalWarning')`
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
    expect(run.status).toBe(0)
    expect(JSON.parse(run.stdout)).toEqual(['calls', 'platform'])
    expect(run.stderr).not.toContain('FFI')
    expect(run.stderr).toContain('ExperimentalWarning: another one')
  })

  it('finds the listening socket by its path among the open fds, not a connection it accepted', async () => {
    const { socketPath, fd, connect } = await listening()
    const acceptedFd = await connect()
    expect(listenerFd(socketPath)).toBe(fd)
    expect(acceptedFd).not.toBe(fd)
    expect(listenerFd(`${socketPath}.other`)).toBe(undefined)
  })

  it("finds a listener bound by its path relative to the process's directory (node:cluster's shorter path)", async () => {
    const { socketPath, fd } = await listening({ relative: true })
    expect(listenerFd(socketPath)).toBe(fd)
  })

  it('raises a buffer only where it is lower, never lowers one', async () => {
    const { fd } = await listening()
    const before = socketBuffers(fd)!
    const small = raiseBuffers(fd, 1024)
    expect(small).toEqual({ fd, before, after: before })
  })

  it.runIf(darwin)(
    'macOS: raises the listener; the connections it accepts take its buffers (8 KiB before)',
    async () => {
      const { server, socketPath, fd, connect } = await listening()
      expect(socketBuffers(await connect())).toEqual({ send: 8192, receive: 8192 })
      const outcome = raiseServerBuffers(server, socketPath, SOCKET_BUFFER, { worker: false })
      expect(outcome).toEqual({
        done: 'listener',
        raise: { fd, before: { send: 8192, receive: 8192 }, after: { send: 131072, receive: 131072 } },
      })
      expect(socketBuffers(await connect())).toEqual({ send: 131072, receive: 131072 })
    },
  )

  it.runIf(darwin)("macOS: a cluster's primary raises the listener it holds, found by its path", async () => {
    const { socketPath, fd, connect } = await listening()
    expect(raiseListenerBuffers(socketPath, 256 * 1024)).toMatchObject({ done: 'listener', raise: { fd } })
    expect(socketBuffers(await connect())).toEqual({ send: 262144, receive: 262144 })
    // A round-robin worker's handle has no fd: the primary's listener is the one raised
    const worker = new net.Server()
    expect(raiseServerBuffers(worker, socketPath, SOCKET_BUFFER, { worker: true })).toEqual({
      done: 'nothing',
      reason: "the primary's listener",
    })
  })

  it.runIf(process.platform === 'linux')(
    "Linux: accepted connections keep the system's buffers, never lowered",
    async () => {
      const { server, socketPath, connect } = await listening()
      const system = socketBuffers(await connect())!
      raiseServerBuffers(server, socketPath, SOCKET_BUFFER, { worker: false })
      const after = socketBuffers(await connect())!
      expect(after.send).toBeGreaterThanOrEqual(system.send)
      expect(after.receive).toBeGreaterThanOrEqual(system.receive)
    },
  )
})
