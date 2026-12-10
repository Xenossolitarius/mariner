import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import net from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

/** A server under test: a child process, its output kept for when it fails */
export type Server = { name: string; child: ChildProcess; output: () => string; stop: () => Promise<void> }

const running = new Set<Server>()

/** Starts a child process; its output is kept (the last 64 KiB), printed when it fails to start */
export const start = (name: string, command: string, args: string[], options: SpawnOptions = {}): Server => {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options })
  let output = ''
  const keep = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-65536)
    if (process.env.BENCH_VERBOSE) process.stderr.write(`[${name}] ${chunk.toString()}`)
  }
  child.stdout?.on('data', keep)
  child.stderr?.on('data', keep)
  const server: Server = {
    name,
    child,
    output: () => output,
    stop: async () => {
      running.delete(server)
      if (child.exitCode !== null || child.signalCode !== null) return
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
      child.kill('SIGTERM')
      const killed = await Promise.race([exited.then(() => true), sleep(4000).then(() => false)])
      if (!killed) {
        child.kill('SIGKILL')
        await exited
      }
    },
  }
  running.add(server)
  return server
}

/** Stops every server still running */
export const stopAll = async () => {
  await Promise.all([...running].map((server) => server.stop()))
}

/** Waits until `check` is true (polled every 100 ms) or the server exits, for at most `timeout` ms */
export const waitFor = async (server: Server, what: string, check: () => Promise<boolean>, timeout = 60_000) => {
  const until = Date.now() + timeout
  for (;;) {
    if (server.child.exitCode !== null) throw new Error(`${server.name} exited before ${what}:\n${server.output()}`)
    if (await check().catch(() => false)) return
    if (Date.now() > until) throw new Error(`${server.name}: no ${what} in ${timeout / 1000} s:\n${server.output()}`)
    await sleep(100)
  }
}

/** Whether something listens on the port (localhost) */
export const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect({ port, host: 'localhost' })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })

/** Fails when one of the ports is taken: the bench's servers would answer someone else's */
export const ensureFree = async (ports: readonly number[]) => {
  const taken = (await Promise.all(ports.map(async (port) => ((await listening(port)) ? port : null)))).filter(
    (port) => port !== null,
  )
  if (taken.length) throw new Error(`port${taken.length > 1 ? 's' : ''} ${taken.join(', ')} already in use`)
}
