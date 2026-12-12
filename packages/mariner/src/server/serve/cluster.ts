import cluster, { type Worker } from 'node:cluster'
import type http from 'node:http'
import { SERVE_WORKER_ENV } from './cluster-env'
import type { MarinerHandler, WarmReport } from './handler'
import { type ServeOptions, STOP_DEADLINE } from './serve'
import { chmodSocket, DEFAULT_SOCKET_MODE, removeOnExit, socketIdentity, umaskFor } from './socket'
import { raiseListenerBuffers, SOCKET_BUFFER } from './socket-buffer'

// `sail serve --workers <n>`: n processes answer the port. The primary (the CLI's process, which checked the options
// and chose the port) forks them through node:cluster, which shares the listening socket: the primary accepts each
// connection and hands it to the workers in turn. Each worker is the CLI again (cluster's default: the same script),
// which sees SERVE_WORKER_ENV and runs `runServeWorker` instead of a command: it asks the primary for the server's
// options and runs the whole server (`createServeServer`: the handler, its release state, cargo and server module
// caches, its render service and proxy), all of its own, warmed before it listens (`warm`), so a cold worker (a
// replacement too) gets no connection. The primary says it is ready once every worker listens.
//
// A worker that dies is replaced: 100 ms later the first time, twice as long for each other death within
// CRASH_WINDOW (5 s at most); past CRASH_LIMIT deaths in that window the cluster gives up and stops. `stop` (the CLI
// calls it on SIGINT and SIGTERM) stops them gracefully: each worker's `/ready` answers 503 `stopping`, it accepts no more connections, closes its idle ones,
// finishes the requests it is answering (each keep-alive connection closed after its response) and exits; one still
// busy after the deadline has its connections closed, and one that does not exit 2 s later is killed. Workers ignore
// SIGINT and SIGTERM (Ctrl+C reaches every process of the terminal's group): the primary stops them. A worker whose
// primary is gone exits (node:cluster's own rule)
//
// A Unix socket (`--socket`) is shared as the port is: node:cluster's primary binds the path when the first worker
// listens on it and hands each connection on it to the workers in turn, as for the port. The primary binds it with
// the socket's mode as its umask (set once the workers are forked, so they keep the process's own; put back once
// every worker listens) and sets the mode again as each worker listens (a replacement may have bound it again), and
// raises the listener's buffers then too (`--socket-buffer`: on macOS the connections it accepts take them; on Linux
// each worker raises its connections, `socket-buffer.ts`). The file goes when the last worker leaves the handle (Node
// closes the primary's server, which removes it)

/** How long a stopping worker may take to finish the requests it is answering, in ms */
export { STOP_DEADLINE }
/** Deaths further apart than this are not a loop */
export const CRASH_WINDOW = 30_000
/** More deaths than this within CRASH_WINDOW: the cluster gives up */
export const CRASH_LIMIT = 5

type ToWorker = { type: 'mariner:serve'; options: ServeOptions } | { type: 'mariner:stop'; deadline: number }
type FromWorker =
  | { type: 'mariner:hello' }
  | { type: 'mariner:listening'; warm: WarmReport }
  | { type: 'mariner:failed'; message: string }

/**
 * How long to wait before replacing a worker that died now, given the times of the deaths so far (this one
 * included): 100 ms, doubled for each other death within `window` (at most 5 s); null past `limit` deaths in it
 */
export const restartDelay = (
  deaths: readonly number[],
  now: number,
  { window = CRASH_WINDOW, limit = CRASH_LIMIT }: { window?: number; limit?: number } = {},
) => {
  const recent = deaths.filter((at) => now - at < window).length
  if (recent > limit) return null
  return Math.min(100 * 2 ** Math.max(0, recent - 1), 5000)
}

const toPrimary = (message: FromWorker, then?: () => void) => {
  process.send?.(message, undefined, undefined, () => then?.())
}

/**
 * A worker: its options from the primary, then the server (the CLI's entry calls it instead of a command). It warms
 * before it listens (node:cluster hands connections only to listening workers: none reaches a cold one, a replacement
 * either), then tells the primary with what warming did. Stopped (`mariner:stop`): `/ready` answers 503 `stopping` at
 * once, then the graceful stop (`stopServer`); before it listens, it exits at once
 */
export const runServeWorker = async () => {
  // The primary stops the workers: Ctrl+C in a terminal signals every process of its group
  process.on('SIGINT', () => {})
  process.on('SIGTERM', () => {})
  let served: { servers: http.Server[]; handler: MarinerHandler } | undefined
  let stop: ((servers: http.Server[], handler: MarinerHandler, deadline: number) => Promise<void>) | undefined
  const options = await new Promise<ServeOptions>((resolve) => {
    process.on('message', (message: ToWorker) => {
      if (message?.type === 'mariner:serve') resolve(message.options)
      else if (message?.type === 'mariner:stop') {
        if (served?.servers.some((server) => server.listening) && stop) {
          void stop(served.servers, served.handler, message.deadline).then(() => process.exit(0))
        } else process.exit(0)
      }
    })
    toPrimary({ type: 'mariner:hello' })
  })
  const fail = (error: unknown) =>
    toPrimary({ type: 'mariner:failed', message: error instanceof Error ? error.message : String(error) }, () =>
      process.exit(1),
    )
  try {
    const { createServeServer, listening, stopServer } = await import('./serve')
    stop = stopServer
    // A cache store of its own, from the spec (each worker its own connection)
    const store = options.cacheStore
      ? await import('./cache-store').then(({ cacheStoreSpec, openCacheStore }) =>
          openCacheStore(cacheStoreSpec(options.cacheStore!)),
        )
      : undefined
    const { servers, handler } = createServeServer(options, { whenWarm: true, ...(store && { store }) })
    served = { servers, handler }
    // Every listener (the port, the socket) before it says it listens
    listening(servers).then(() => {
      void handler.warmed.then((warm) => toPrimary({ type: 'mariner:listening', warm }))
    }, fail)
  } catch (error) {
    fail(error)
  }
}

/** What the primary tells its caller as the workers live and die */
export type ClusterEvents = {
  /** A worker died; another starts in `delay` ms */
  restart?: (died: { pid: number | undefined; code: number | null; signal: string | null; delay: number }) => void
  /** A worker started in place of one that died listens, warm */
  replaced?: (pid: number | undefined, warm: WarmReport) => void
  /** Workers kept dying (more than CRASH_LIMIT within CRASH_WINDOW): the cluster stops */
  gaveUp?: (deaths: number) => void
}

export type ServeCluster = {
  /** The workers' process ids, those alive now */
  pids: () => number[]
  /** Stops every worker gracefully; resolves with the exit code once all exited (0, or 1 after giving up) */
  stop: () => Promise<number>
  /** Resolves with the exit code once the cluster stopped (by `stop`, or after giving up) */
  done: Promise<number>
  /** What each first worker's warming did, as it reported it before it listened */
  warm: WarmReport[]
}

/**
 * Forks `workers` processes serving `options` on its port; resolves once every one listens. Rejects when a worker
 * cannot start (the port taken, a dist dir it cannot read), after stopping the others
 */
export const serveCluster = (
  options: ServeOptions,
  {
    workers,
    events = {},
    stopDeadline = STOP_DEADLINE,
  }: { workers: number; events?: ClusterEvents; stopDeadline?: number },
) =>
  new Promise<ServeCluster>((resolve, reject) => {
    const live = new Set<Worker>()
    const listening = new Set<Worker>()
    const warm: WarmReport[] = []
    const deaths: number[] = []
    let started = false
    let stopping = false
    let failure: string | undefined
    let exitCode = 0
    // The process's umask while the primary binds the socket with its mode (`--socket`)
    let umask: number | undefined
    const putUmaskBack = () => {
      if (umask === undefined) return
      process.umask(umask)
      umask = undefined
    }
    let removeSocket: (() => void) | undefined
    let finish: (code: number) => void = () => {}
    const done = new Promise<number>((resolveDone) => {
      finish = resolveDone
    })

    // A worker whose channel closed is exiting: nothing to tell it (a send would be an 'error' event)
    const send = (worker: Worker, message: ToWorker) => {
      if (worker.isConnected()) worker.send(message)
    }

    const stop = (code = 0) => {
      if (stopping) return done
      stopping = true
      exitCode = code
      if (live.size === 0) finish(exitCode)
      for (const worker of live) send(worker, { type: 'mariner:stop', deadline: stopDeadline })
      // A worker that did not exit after its deadline is killed
      setTimeout(() => {
        for (const worker of live) worker.process.kill('SIGKILL')
      }, stopDeadline + 2000).unref()
      return done
    }

    const fork = () => {
      const worker = cluster.fork({ [SERVE_WORKER_ENV]: '1' })
      live.add(worker)
      // Its channel's errors (a message to a worker that just died): its 'exit' says what happened
      worker.on('error', () => {})
      worker.on('message', (message: FromWorker) => {
        if (message?.type === 'mariner:hello') send(worker, { type: 'mariner:serve', options })
        else if (message?.type === 'mariner:failed') failure ??= message.message
        else if (message?.type === 'mariner:listening') {
          listening.add(worker)
          if (options.socket) {
            chmodSocket(options.socket)
            raiseListenerBuffers(options.socket.path, options.socket.buffer ?? SOCKET_BUFFER)
            // This process holds the file: an exit without the workers' graceful stop (Ctrl+C twice) removes it (the
            // file as it is now: a replacement may have bound it again)
            const identity = socketIdentity(options.socket.path)
            removeSocket?.()
            removeSocket = identity ? removeOnExit(options.socket.path, identity) : undefined
          }
          if (started) events.replaced?.(worker.process.pid, message.warm)
          else {
            warm.push(message.warm)
            if (listening.size === workers) {
              started = true
              putUmaskBack()
              resolve({
                pids: () => [...live].flatMap((one) => one.process.pid ?? []),
                stop: () => stop(0),
                done,
                warm,
              })
            }
          }
        }
      })
      worker.once('exit', (code, signal) => {
        live.delete(worker)
        listening.delete(worker)
        if (stopping) {
          if (live.size === 0) finish(exitCode)
          return
        }
        if (!started) {
          // One could not start: the others would not either (the same port, the same dist dir)
          putUmaskBack()
          void stop(1)
          reject(new Error(failure ?? `a worker exited before it listened (${signal ?? `code ${code}`})`))
          return
        }
        const now = Date.now()
        deaths.push(now)
        const delay = restartDelay(deaths, now)
        if (delay === null) {
          events.gaveUp?.(deaths.length)
          void stop(1)
          return
        }
        events.restart?.({ pid: worker.process.pid, code, signal, delay })
        setTimeout(() => {
          if (!stopping) fork()
        }, delay)
      })
    }

    // The workers run this process's script again (its arguments do not matter: SERVE_WORKER_ENV makes it a worker),
    // their output this terminal's
    cluster.setupPrimary({ silent: false })
    for (let i = 0; i < workers; i++) fork()
    // The socket's mode for the primary's bind (the workers forked above keep the process's umask)
    if (options.socket) umask = umaskFor(options.socket.mode ?? DEFAULT_SOCKET_MODE)
  })
