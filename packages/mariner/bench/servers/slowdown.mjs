// Bench-only (packages/mariner/bench): with BENCH_SERVER_SPIN_MS=n, every HTTP request a server under test answers
// costs n ms more of CPU (a busy wait before Node hands it to the server), to check that the bench catches a slower
// server. The runner loads it into the servers' processes with NODE_OPTIONS=--import, which node:cluster's workers
// inherit; nothing of Mariner knows of it. Plain JavaScript, no loader
import { EventEmitter } from 'node:events'
import http from 'node:http'

const spin = Number(process.env.BENCH_SERVER_SPIN_MS ?? 0)

if (spin > 0) {
  // A server's own emit is EventEmitter's (http.Server's prototype has none of its own): this one goes in front of it
  http.Server.prototype.emit = function (event, ...args) {
    if (event === 'request') {
      const until = performance.now() + spin
      while (performance.now() < until);
    }
    return EventEmitter.prototype.emit.call(this, event, ...args)
  }
}
