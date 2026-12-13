import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {
  claimSocket,
  DEFAULT_SOCKET_MODE,
  listenOnSocket,
  modeText,
  parseSocketMode,
  removeOnExit,
  SocketInUse,
  socketIdentity,
  socketPathProblem,
  sunPathSize,
} from './socket'

const unixOnly = process.platform === 'win32' ? describe.skip : describe

describe('socketPathProblem', () => {
  it('refuses Windows: a path there would be a named pipe', () => {
    expect(socketPathProblem('C:\\\\run\\\\m.sock', 'win32')).toMatch(/not available on Windows .*named pipe.*TCP port/)
  })

  it("takes a path shorter than sun_path's size: 104 bytes on macOS, 108 on Linux, with the closing NUL", () => {
    expect([sunPathSize('darwin'), sunPathSize('linux'), sunPathSize('freebsd')]).toEqual([104, 108, 104])
    const of = (bytes: number) => `/${'a'.repeat(bytes - 1)}`
    expect(socketPathProblem(of(103), 'darwin')).toBeUndefined()
    expect(socketPathProblem(of(104), 'darwin')).toBe(
      `the socket's path is 104 bytes; a Unix socket's path is at most 103 bytes on macOS (sun_path holds 104 with its closing NUL): choose a shorter one (${of(104)})`,
    )
    expect(socketPathProblem(of(107), 'linux')).toBeUndefined()
    expect(socketPathProblem(of(108), 'linux')).toMatch(/at most 107 bytes on Linux/)
    // Bytes, not characters
    expect(socketPathProblem(`/${'é'.repeat(52)}`, 'darwin')).toMatch(/is 105 bytes/)
    expect(socketPathProblem('', 'linux')).toBe('the socket needs a path')
  })
})

describe('parseSocketMode', () => {
  it('reads octal as chmod takes it, at most 777', () => {
    expect(DEFAULT_SOCKET_MODE).toBe(0o660)
    expect(['660', '0660', '0o660', ' 600 ', '7'].map(parseSocketMode)).toEqual([0o660, 0o660, 0o660, 0o600, 0o7])
    expect(['', '8', '1777', '0x1ff', 'rw-rw----', '-660'].map(parseSocketMode)).toEqual(Array(6).fill(undefined))
    expect([0o660, 0o600, 0o7].map(modeText)).toEqual(['660', '600', '007'])
  })
})

unixOnly('the socket file', () => {
  let dir: string
  const open: net.Server[] = []
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msk-'))
  })
  afterEach(async () => {
    await Promise.all(open.splice(0).map((server) => new Promise((resolve) => server.close(resolve))))
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  const listen = (socketPath: string) =>
    new Promise<net.Server>((resolve, reject) => {
      const server = net.createServer((client) => client.end())
      open.push(server)
      server.once('error', reject)
      server.listen(socketPath, () => resolve(server))
    })

  /** A socket file nothing answers on: what a server killed without closing leaves */
  const staleSocket = (socketPath: string) => {
    const server = net.createServer()
    // A bound handle closed without unlinking: listen on the path, then remove nothing (Node's close unlinks, so the
    // file is linked again to stand for the one a crash keeps)
    return new Promise<void>((resolve) => {
      server.listen(socketPath, () => {
        const kept = `${socketPath}.kept`
        fs.linkSync(socketPath, kept)
        server.close(() => {
          fs.renameSync(kept, socketPath)
          resolve()
        })
      })
    })
  }

  it('claims a free path', async () => {
    expect(await claimSocket(path.join(dir, 'free.sock'))).toBe('free')
  })

  it('removes a socket nothing answers on (a crash left it), and only that', async () => {
    const socketPath = path.join(dir, 'stale.sock')
    await staleSocket(socketPath)
    expect(fs.lstatSync(socketPath).isSocket()).toBe(true)
    expect(await claimSocket(socketPath)).toBe('stale')
    expect(fs.existsSync(socketPath)).toBe(false)
  })

  it('refuses a path a server answers on, and leaves it', async () => {
    const socketPath = path.join(dir, 'live.sock')
    await listen(socketPath)
    const refused = await claimSocket(socketPath).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(SocketInUse)
    expect(refused).toMatchObject({ code: 'answers', message: expect.stringContaining('another server answers on') })
    expect(fs.lstatSync(socketPath).isSocket()).toBe(true)
  })

  it('never removes a file, a directory or a link that is no socket', async () => {
    const file = path.join(dir, 'file.sock')
    const folder = path.join(dir, 'dir.sock')
    const link = path.join(dir, 'link.sock')
    fs.writeFileSync(file, 'keep me')
    fs.mkdirSync(folder)
    fs.symlinkSync(file, link)
    for (const [where, what] of [
      [file, 'a file'],
      [folder, 'a directory'],
      [link, 'a symbolic link'],
    ] as const) {
      await expect(claimSocket(where)).rejects.toMatchObject({
        code: 'not-a-socket',
        message: expect.stringContaining(`is not a socket (${what})`),
      })
    }
    expect(fs.readFileSync(file, 'utf8')).toBe('keep me')
    expect(fs.statSync(folder).isDirectory()).toBe(true)
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
  })

  it('listens with the mode (umask for the bind, then chmod), puts the umask back, and Node removes it on close', async () => {
    const socketPath = path.join(dir, 'mode.sock')
    const before = process.umask()
    const server = http.createServer((_request, response) => response.end('over the socket'))
    await new Promise<void>((resolve) => {
      server.once('listening', () => resolve())
      listenOnSocket(server, { path: socketPath, mode: 0o600 })
    })
    expect(process.umask()).toBe(before)
    expect(fs.lstatSync(socketPath).mode & 0o777).toBe(0o600)
    const body = await new Promise<string>((resolve, reject) => {
      http
        .get({ socketPath, path: '/', headers: { host: 'localhost' } }, (response) => {
          let text = ''
          response.on('data', (chunk) => (text += chunk))
          response.on('end', () => resolve(text))
        })
        .on('error', reject)
    })
    expect(body).toBe('over the socket')
    await new Promise((resolve) => server.close(resolve))
    expect(fs.existsSync(socketPath)).toBe(false)
  })

  it('listens with 660 by default', async () => {
    const socketPath = path.join(dir, 'default.sock')
    const server = http.createServer()
    await new Promise<void>((resolve) => {
      server.once('listening', () => resolve())
      listenOnSocket(server, { path: socketPath })
    })
    expect(fs.lstatSync(socketPath).mode & 0o777).toBe(0o660)
    await new Promise((resolve) => server.close(resolve))
  })

  it('removes on exit only the socket it made (its device and inode), never one made there since', async () => {
    const socketPath = path.join(dir, 'exit.sock')
    await staleSocket(socketPath)
    const identity = socketIdentity(socketPath)!
    expect(identity).toEqual({ dev: expect.any(Number), ino: expect.any(Number), born: expect.any(Number) })
    const exits = () => process.listeners('exit')
    const count = exits().length
    const stop = removeOnExit(socketPath, identity)
    expect(exits().length).toBe(count + 1)
    // Another server's socket there now: left alone
    fs.unlinkSync(socketPath)
    await staleSocket(socketPath)
    ;(exits().at(-1) as () => void)()
    expect(fs.existsSync(socketPath)).toBe(true)
    stop()
    expect(exits().length).toBe(count)
    // Its own: removed
    const again = removeOnExit(socketPath, socketIdentity(socketPath)!)
    ;(exits().at(-1) as () => void)()
    expect(fs.existsSync(socketPath)).toBe(false)
    again()
    expect(socketIdentity(socketPath)).toBeNull()
  })
})
