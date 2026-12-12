import cluster from 'node:cluster'
import fs from 'node:fs'
import type net from 'node:net'
import path from 'node:path'
import { onNode, runtimeName } from '../../utils/runtime'
import { MAX_SOCKET_BUFFER as MAX_SIZE } from './socket-mode'

// `--socket-buffer <size|off>` (`sail serve`, `sail dev`): the send and receive buffers of the connections Mariner
// accepts on its Unix socket. macOS gives a Unix socket 8 KiB buffers (`net.local.stream.sendspace`/`recvspace`)
// against TCP's 128 KiB, so a large answer crosses it in many more pieces, each a wake-up of the backend reading it.
// Node has no option for a socket's buffers: Mariner calls the C library's `getsockopt`/`setsockopt` through Node's
// built-in `node:ffi` (Node 26, experimental; no native addon), raising a buffer only where the system's is lower,
// never lowering one. How a raise reaches the connections differs:
// - macOS (and the BSDs' way): an accepted socket takes the listening socket's buffers, so one raise on the listener
//   covers every connection. Its listener is the server's handle in one process, the primary's in a cluster
//   (node:cluster's round-robin handle, found by its path: `listenerFd`)
// - Linux: an accepted Unix socket takes the system's defaults (`net.core.wmem_default`/`rmem_default`, about 208 KiB),
//   not the listener's: nothing to do unless they are lower than the size, then each connection is raised as it is
//   accepted, in the process that accepts it (a cluster's workers)
// Where it cannot (Node 22 or 24: no `node:ffi`; the permission model without `--allow-ffi`; `--no-experimental-ffi`;
// Windows or another platform; a call that fails) the server says so once and runs on with the system's buffers.
// Loading `node:ffi` warns that it is experimental: that one warning is left out, every other goes through

export { parseSocketBuffer, SOCKET_BUFFER } from './socket-mode'

type SocketCalls = {
  getsockopt: (fd: number, level: number, name: number, value: Buffer, length: Buffer) => number
  setsockopt: (fd: number, level: number, name: number, value: Buffer, length: number) => number
  getsockname: (fd: number, address: Buffer, length: Buffer) => number
  getpeername: (fd: number, address: Buffer, length: Buffer) => number
}

/**
 * A platform's constants: `SOL_SOCKET`, `SO_SNDBUF`, `SO_RCVBUF`, where its open fds are listed, and whether an
 * accepted socket takes the listener's buffers
 */
type Platform = { level: number; send: number; receive: number; fds: string; inherits: boolean }

const PLATFORMS: Partial<Record<NodeJS.Platform, Platform>> = {
  darwin: { level: 0xffff, send: 0x1001, receive: 0x1002, fds: '/dev/fd', inherits: true },
  // asm-generic's values (x86, Arm, RISC-V, PowerPC, s390); MIPS has its own
  linux: { level: 1, send: 7, receive: 8, fds: '/proc/self/fd', inherits: false },
}

const SIGNATURES = {
  getsockopt: { arguments: ['int32', 'int32', 'int32', 'buffer', 'buffer'], return: 'int32' },
  setsockopt: { arguments: ['int32', 'int32', 'int32', 'buffer', 'uint32'], return: 'int32' },
  getsockname: { arguments: ['int32', 'buffer', 'buffer'], return: 'int32' },
  getpeername: { arguments: ['int32', 'buffer', 'buffer'], return: 'int32' },
} as const

/** The C library's socket calls and the platform's constants, or why there are none here */
export type SocketLibrary = { calls: SocketCalls; platform: Platform } | { problem: string }

type FfiModule = { dlopen: (path: string | null, definitions: typeof SIGNATURES) => { functions: unknown } }

/** Runs `load` with node:ffi's experimental warning left out (every other warning goes through) */
const quietly = <T>(load: () => T): T => {
  // the process's own function, kept to put back as it was (Reflect: no method read off its object)
  const emit = Reflect.get(process, 'emitWarning') as typeof process.emitWarning
  function filtered(this: unknown, warning: string | Error, ...rest: unknown[]) {
    const options = rest[0]
    const type = typeof options === 'string' ? options : (options as { type?: string } | undefined)?.type
    const message = typeof warning === 'string' ? warning : warning.message
    if ((type ?? (warning as Error).name) === 'ExperimentalWarning' && /\bFFI\b/.test(message)) return
    Reflect.apply(emit, this, [warning, ...rest])
  }
  process.emitWarning = filtered as typeof process.emitWarning
  try {
    return load()
  } finally {
    if (process.emitWarning === (filtered as typeof process.emitWarning)) process.emitWarning = emit
  }
}

let library: SocketLibrary | undefined

/** Loads the socket calls through node:ffi once per process (`platform`: the tests'; another one never cached) */
export const socketLibrary = (platformName: NodeJS.Platform = process.platform): SocketLibrary => {
  const cached = platformName === process.platform
  if (cached && library) return library
  const loaded = loadLibrary(platformName)
  if (cached) library = loaded
  return loaded
}

const loadLibrary = (platformName: NodeJS.Platform): SocketLibrary => {
  const platform = PLATFORMS[platformName]
  if (!platform || (platformName === 'linux' && process.arch.startsWith('mips'))) {
    return { problem: `not on ${platformName === 'win32' ? 'Windows' : `${platformName} (${process.arch})`}` }
  }
  const permission = (process as { permission?: { has: (scope: string) => boolean } }).permission
  if (permission && !permission.has('ffi')) return { problem: 'the permission model is on without --allow-ffi' }
  const ffi = quietly(() => process.getBuiltinModule('node:ffi') as FfiModule | undefined)
  if (!ffi) {
    return {
      problem: `node:ffi is not available (${runtimeName()}; Node 26 has it${onNode() ? ', unless --no-experimental-ffi' : ''})`,
    }
  }
  try {
    // The process itself: the C library's symbols in its scope (glibc and musl alike)
    const { functions } = quietly(() => ffi.dlopen(null, SIGNATURES))
    return { calls: functions as SocketCalls, platform }
  } catch (error) {
    return { problem: `node:ffi could not load the socket calls: ${(error as Error).message}` }
  }
}

/** A socket's send and receive buffers, in bytes, as `getsockopt` reports them (Linux: twice what was set) */
export type SocketBuffers = { send: number; receive: number }

const readOption = ({ calls, platform }: Exclude<SocketLibrary, { problem: string }>, fd: number, name: number) => {
  const value = new Int32Array(1)
  const length = new Uint32Array([4])
  const status = calls.getsockopt(fd, platform.level, name, Buffer.from(value.buffer), Buffer.from(length.buffer))
  return status === 0 ? value[0]! : undefined
}

const writeOption = (
  { calls, platform }: Exclude<SocketLibrary, { problem: string }>,
  fd: number,
  name: number,
  size: number,
) => calls.setsockopt(fd, platform.level, name, Buffer.from(new Int32Array([size]).buffer), 4) === 0

/** A socket's buffers as `getsockopt` reads them; undefined when it cannot */
export const socketBuffers = (fd: number, loaded: SocketLibrary = socketLibrary()): SocketBuffers | undefined => {
  if ('problem' in loaded) return undefined
  const send = readOption(loaded, fd, loaded.platform.send)
  const receive = readOption(loaded, fd, loaded.platform.receive)
  return send === undefined || receive === undefined ? undefined : { send, receive }
}

/** What a raise did: the buffers before and after, or why it could not */
export type BufferRaise = { fd: number; before: SocketBuffers; after: SocketBuffers } | { problem: string }

/** Raises the socket's send and receive buffers to `size` where they are lower; never lowers one */
export const raiseBuffers = (fd: number, size: number, loaded: SocketLibrary = socketLibrary()): BufferRaise => {
  if ('problem' in loaded) return loaded
  const before = socketBuffers(fd, loaded)
  if (!before) return { problem: `getsockopt failed on fd ${fd}` }
  const { send, receive } = before
  const target = Math.min(size, MAX_SIZE)
  const failed = [
    send < target && !writeOption(loaded, fd, loaded.platform.send, target) ? 'SO_SNDBUF' : [],
    receive < target && !writeOption(loaded, fd, loaded.platform.receive, target) ? 'SO_RCVBUF' : [],
  ].flat()
  if (failed.length > 0) return { problem: `setsockopt ${failed.join(' and ')} to ${target} failed on fd ${fd}` }
  return { fd, before, after: socketBuffers(fd, loaded) ?? before }
}

/**
 * The listening socket bound to `socketPath` among this process's open fds (node:cluster's primary holds it in a
 * handle of its own): a Unix socket whose address is the path and that has no peer (a connection it accepted has the
 * same address and a peer; macOS has no `SO_ACCEPTCONN` for `getsockopt`). node:cluster binds a path relative to the
 * process's directory when that is shorter (sun_path's limit): the address is resolved from there
 */
export const listenerFd = (socketPath: string, loaded: SocketLibrary = socketLibrary()) => {
  if ('problem' in loaded) return undefined
  let names: string[]
  try {
    names = fs.readdirSync(loaded.platform.fds)
  } catch {
    return undefined
  }
  const wanted = path.resolve(socketPath)
  for (const name of names) {
    const fd = Number(name)
    if (!Number.isInteger(fd)) continue
    const address = Buffer.alloc(128)
    const length = new Uint32Array([address.length])
    if (loaded.calls.getsockname(fd, address, Buffer.from(length.buffer)) !== 0) continue
    // sockaddr_un: `sun_len` then `sun_family` on macOS, a 16-bit `sun_family` on Linux; AF_UNIX is 1 on both
    const family = loaded.platform.inherits ? address[1] : new Uint16Array(address.buffer, address.byteOffset, 1)[0]
    if (family !== 1) continue
    const end = Math.min(length[0]!, address.length)
    const nul = address.indexOf(0, 2)
    const bound = address.subarray(2, nul >= 2 && nul < end ? nul : end)
    if (
      path.resolve(bound.toString()) === wanted &&
      loaded.calls.getpeername(fd, address, Buffer.from(length.fill(128).buffer)) !== 0
    ) {
      return fd
    }
  }
  return undefined
}

/** Linux's buffers for an accepted Unix socket: `net.core.wmem_default` and `rmem_default` (undefined: unknown) */
const linuxDefaults = (): SocketBuffers | undefined => {
  try {
    const read = (name: string) => Number(fs.readFileSync(`/proc/sys/net/core/${name}`, 'utf8').trim())
    const buffers = { send: read('wmem_default'), receive: read('rmem_default') }
    return Number.isFinite(buffers.send) && Number.isFinite(buffers.receive) ? buffers : undefined
  } catch {
    return undefined
  }
}

/** What raising a server's socket buffers did (`listener`, `connections`), why it did nothing, or why it could not */
export type SocketBufferOutcome =
  | { done: 'listener'; raise: Exclude<BufferRaise, { problem: string }> }
  | { done: 'connections'; defaults?: SocketBuffers }
  | { done: 'nothing'; reason: string }
  | { problem: string }

type Handle = { _handle?: { fd?: number } | null }
const fdOf = (thing: unknown) => {
  const fd = (thing as Handle)._handle?.fd
  return typeof fd === 'number' && fd >= 0 ? fd : undefined
}

/** The warnings said in this process: one each */
const said = new Set<string>()
const warnOnce = (socketPath: string, problem: string) => {
  if (said.has(problem)) return
  said.add(problem)
  console.warn(
    `[mariner] the socket ${socketPath} keeps the system's buffers (--socket-buffer): ${problem}. The server runs on; --socket-buffer off leaves them without this warning`,
  )
}

/**
 * Raises the buffers of the connections a server accepts on its Unix socket to `size` (where lower): on its listener
 * where accepted sockets take the listener's (macOS), else on each connection as it is accepted (Linux, when the
 * system's defaults are lower). In a cluster worker whose primary holds the listener (round-robin) it leaves the
 * listener to the primary ({@link raiseListenerBuffers}) and says nothing: the primary warns. A problem is said once
 * (`console.warn`) and the server runs on
 */
export const raiseServerBuffers = (
  server: net.Server,
  socketPath: string,
  size: number | false,
  { platform = process.platform, worker = cluster.isWorker }: { platform?: NodeJS.Platform; worker?: boolean } = {},
): SocketBufferOutcome => {
  const outcome = serverOutcome(server, socketPath, size, platform, worker)
  if ('problem' in outcome && !worker) warnOnce(socketPath, outcome.problem)
  return outcome
}

const serverOutcome = (
  server: net.Server,
  socketPath: string,
  size: number | false,
  platformName: NodeJS.Platform,
  worker: boolean,
): SocketBufferOutcome => {
  if (size === false) return { done: 'nothing', reason: 'off' }
  const known = PLATFORMS[platformName]
  if (known && !known.inherits) {
    // Linux: the connections' own buffers, from the system's defaults
    const defaults = linuxDefaults()
    if (defaults && defaults.send >= size && defaults.receive >= size) {
      return { done: 'nothing', reason: `the system's are larger (${defaults.send}/${defaults.receive})` }
    }
    const loaded = socketLibrary(platformName)
    if ('problem' in loaded) return loaded
    server.on('connection', (connection: net.Socket) => {
      const fd = fdOf(connection)
      if (fd === undefined) return
      const raise = raiseBuffers(fd, size, loaded)
      if ('problem' in raise && !worker) warnOnce(socketPath, raise.problem)
    })
    return { done: 'connections', ...(defaults && { defaults }) }
  }
  const fd = fdOf(server)
  // A round-robin worker's handle has no fd: the primary's listener is the one to raise
  if (fd === undefined) {
    if (known && worker) return { done: 'nothing', reason: "the primary's listener" }
    const loaded = socketLibrary(platformName)
    // Bun's servers have no handle to read an fd from
    return 'problem' in loaded ? loaded : { problem: 'the listener has no file descriptor to read' }
  }
  const raise = raiseBuffers(fd, size, socketLibrary(platformName))
  return 'problem' in raise ? raise : { done: 'listener', raise }
}

/**
 * node:cluster's primary: raises the listener it holds for its workers (found by the socket's path) where accepted
 * sockets take the listener's buffers (macOS); elsewhere the workers raise each connection
 * ({@link raiseServerBuffers}). A problem is said once
 */
export const raiseListenerBuffers = (
  socketPath: string,
  size: number | false,
  { platform = process.platform }: { platform?: NodeJS.Platform } = {},
): SocketBufferOutcome => {
  const outcome = listenerOutcome(socketPath, size, platform)
  if ('problem' in outcome) warnOnce(socketPath, outcome.problem)
  return outcome
}

const listenerOutcome = (socketPath: string, size: number | false, platformName: NodeJS.Platform) => {
  if (size === false) return { done: 'nothing', reason: 'off' } as const
  const known = PLATFORMS[platformName]
  if (known && !known.inherits) {
    const defaults = linuxDefaults()
    if (defaults && defaults.send >= size && defaults.receive >= size) {
      return { done: 'nothing', reason: `the system's are larger (${defaults.send}/${defaults.receive})` } as const
    }
    // The workers raise each connection; this process only says when they cannot
    const loaded = socketLibrary(platformName)
    return 'problem' in loaded ? loaded : ({ done: 'nothing', reason: "the workers' connections" } as const)
  }
  const loaded = socketLibrary(platformName)
  if ('problem' in loaded) return loaded
  const fd = listenerFd(socketPath, loaded)
  if (fd === undefined) return { problem: `no listening socket at ${socketPath} in this process` }
  const raise = raiseBuffers(fd, size, loaded)
  return 'problem' in raise ? raise : ({ done: 'listener', raise } as const)
}

/**
 * A client's side (`mariner-fe/next`, `mariner-fe/nuxt` over `MARINER_RENDER_SOCKET`, `render/socket-fetch.ts`): what
 * raises each connected socket's buffers to `size` where lower (undici's connector calls it), undefined when nothing
 * needs it (Linux's defaults are larger), or why it cannot (no node:ffi, …)
 */
export const connectionRaiser = (
  size: number,
  platformName: NodeJS.Platform = process.platform,
): ((connection: net.Socket) => BufferRaise | undefined) | { problem: string } | undefined => {
  const known = PLATFORMS[platformName]
  if (known && !known.inherits) {
    const defaults = linuxDefaults()
    if (defaults && defaults.send >= size && defaults.receive >= size) return undefined
  }
  const loaded = socketLibrary(platformName)
  if ('problem' in loaded) return loaded
  return (connection) => {
    const fd = fdOf(connection)
    return fd === undefined ? undefined : raiseBuffers(fd, size, loaded)
  }
}
