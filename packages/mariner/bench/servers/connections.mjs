// Bench-only (packages/mariner/bench): counts the TCP connections a server under test accepted and opened (Node's
// `net.server.socket` and `net.client.socket` diagnostics channels: with node:cluster, a worker counts the connections
// handed to it, the primary none), for the CPU window's `{id}.connections` (lib/connections.ts). On SIGWINCH it writes
// `{ accepted, opened }` to `$BENCH_CONNECTIONS_DIR/{pid}.json`. The runner loads it with NODE_OPTIONS=--import, which
// node:cluster's workers inherit; nothing of Mariner knows of it. Counted in the server because the system's lists are
// closed to the bench: on macOS 27 netstat lists no socket, and its counters read 0, in a process pnpm 12 started.
// With BENCH_COUNT_RENDERS=1 it also counts the islands the process rendered (`renders`): Mariner's render global
// (`globalThis[Symbol.for('mariner.render')]`, protocol 1) is made here first, its `run` setter wrapped so each call
// whose scope holds an `island` (`renderIsland`: one island rendered, never a kept render replayed) is counted; the
// cached scenarios' renders per view. Plain JavaScript, no loader
import { subscribe } from 'node:diagnostics_channel'
import fs from 'node:fs'
import path from 'node:path'

const dir = process.env.BENCH_CONNECTIONS_DIR

if (dir) {
  let accepted = 0
  let opened = 0
  let renders = 0
  subscribe('net.server.socket', () => accepted++)
  subscribe('net.client.socket', () => opened++)
  if (process.env.BENCH_COUNT_RENDERS === '1') {
    const key = Symbol.for('mariner.render')
    let run
    const global = { protocol: 1 }
    Object.defineProperty(global, 'run', {
      enumerable: true,
      configurable: true,
      get: () => run,
      set: (value) => {
        run =
          typeof value === 'function'
            ? (scope, render) => {
                if (scope?.island) renders++
                return value(scope, render)
              }
            : value
      },
    })
    globalThis[key] ??= global
  }
  process.on('SIGWINCH', () => {
    const file = path.join(dir, `${process.pid}.json`)
    // Renamed into place: the reader never sees half a file
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ accepted, opened, renders }))
    fs.renameSync(`${file}.tmp`, file)
  })
}
