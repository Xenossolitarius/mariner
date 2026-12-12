import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

// Tests only (not built): a Redis server of the test's own, for the cache store shared between processes
// (`--cache-store redis://…`): a plain `redis-server` process (Homebrew's, else the PATH's) on a free port of the
// loopback, saving nothing (`--save ''`, `--appendonly no`), its dir a temp dir removed when it stops. Where there is
// no `redis-server`, `redisServerBinary()` is undefined and the tests that need one skip

/** The `redis-server` to run: Homebrew's, else the PATH's; undefined when there is none */
export const redisServerBinary = (): string | undefined => {
  for (const candidate of ['/opt/homebrew/bin/redis-server', '/usr/local/bin/redis-server', '/usr/bin/redis-server']) {
    if (fs.existsSync(candidate)) return candidate
  }
  const found = spawnSync('which', ['redis-server'], { encoding: 'utf8' })
  return found.status === 0 && found.stdout.trim() ? found.stdout.trim() : undefined
}

/** A port nothing listens on now (the loopback's) */
export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })

export type RedisDouble = {
  /** `redis://127.0.0.1:{port}` */
  url: string
  port: number
  /** Stops the server (SIGTERM, waited for) and removes its dir */
  stop: () => Promise<void>
}

/** Starts a Redis server; resolves once it accepts connections */
export const startRedis = async (binary = redisServerBinary()): Promise<RedisDouble> => {
  if (!binary) throw new Error('no redis-server (Homebrew: brew install redis)')
  const port = await freePort()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-redis-'))
  const child = spawn(
    binary,
    ['--port', String(port), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no', '--dir', dir],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let output = ''
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`redis-server did not start in 10 s:\n${output}`)), 10_000)
      const read = (chunk: Buffer) => {
        output += String(chunk)
        if (output.includes('Ready to accept connections')) {
          clearTimeout(timer)
          resolve()
        }
      }
      child.stdout.on('data', read)
      child.stderr.on('data', read)
      child.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`redis-server exited (${String(code)}):\n${output}`))
      })
    })
  } catch (error) {
    child.kill('SIGKILL')
    fs.rmSync(dir, { recursive: true, force: true })
    throw error
  }
  return {
    url: `redis://127.0.0.1:${port}`,
    port,
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
        await exited
      }
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}
