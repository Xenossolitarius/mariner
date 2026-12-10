// The bench's profiling agent (`pnpm bench --profile <cell>`, `pnpm bench:ab --profile`): preloaded into every process
// of the server under test with `NODE_OPTIONS=--import …` (node:cluster passes NODE_OPTIONS on, so the workers get it
// too; no product code changes). The first SIGUSR2 starts V8's sampling CPU profiler, its sampling heap profiler and an
// event-loop delay histogram; the next stops them and writes `{dir}/{cell}-{role}-{pid}.cpuprofile` (VS Code's and
// speedscope's format), `….heapprofile` (every allocation sampled, the objects already collected included: what makes
// the GC's work; Chrome's DevTools and VS Code open it) and, last, `….loop.json` (the event loop's delay p50/p99/max
// and its use over the same window). So the profiles hold the measured window only: no startup, no JIT warm-up. Plain
// JavaScript: Node preloads it with no loader. Until the first SIGUSR2 it only holds an inspector session, idle.
//
// BENCH_PROFILE_DIR (required), BENCH_PROFILE_CELL, BENCH_PROFILE_INTERVAL_US (default 100),
// BENCH_PROFILE_HEAP_BYTES (the heap sampler's mean interval, default 32768; 0: no heap profile)
import fs from 'node:fs'
import { Session } from 'node:inspector'
import path from 'node:path'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'

const dir = process.env.BENCH_PROFILE_DIR
if (dir) {
  const cell = process.env.BENCH_PROFILE_CELL || 'cell'
  const interval = Number(process.env.BENCH_PROFILE_INTERVAL_US) || 100
  const heapBytes = Number(process.env.BENCH_PROFILE_HEAP_BYTES ?? 32768)
  // A `sail serve --workers` worker is forked with SAIL_SERVE_WORKER; else the server's own process
  const role = process.env.SAIL_SERVE_WORKER === '1' ? 'worker' : 'server'
  const base = path.join(dir, `${cell}-${role}-${process.pid}`)
  const session = new Session()
  session.connect()
  const post = (method, params = {}) =>
    new Promise((resolve, reject) =>
      session.post(method, params, (error, result) => (error ? reject(error) : resolve(result))),
    )
  /** Written whole, then renamed: the bench waits for the name */
  const write = (file, text) => {
    fs.writeFileSync(`${file}.partial`, text)
    fs.renameSync(`${file}.partial`, file)
  }

  let window
  let busy = Promise.resolve()
  const start = async () => {
    await post('Profiler.enable')
    await post('Profiler.setSamplingInterval', { interval })
    await post('Profiler.start')
    if (heapBytes > 0) {
      await post('HeapProfiler.enable')
      await post('HeapProfiler.startSampling', {
        samplingInterval: heapBytes,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      })
    }
    const delay = monitorEventLoopDelay({ resolution: 1 })
    delay.enable()
    window = { delay, use: performance.eventLoopUtilization(), at: performance.now() }
    write(`${base}.started`, '')
  }
  const stop = async () => {
    const { delay, use, at } = window
    window = undefined
    const { profile } = await post('Profiler.stop')
    const heap = heapBytes > 0 ? (await post('HeapProfiler.stopSampling')).profile : undefined
    delay.disable()
    const utilization = performance.eventLoopUtilization(use)
    const ms = (ns) => Math.round((ns / 1e6) * 100) / 100
    write(`${base}.cpuprofile`, JSON.stringify(profile))
    if (heap) write(`${base}.heapprofile`, JSON.stringify({ ...heap, samplingInterval: heapBytes }))
    write(
      `${base}.loop.json`,
      `${JSON.stringify(
        {
          pid: process.pid,
          role,
          cell,
          windowMs: Math.round(performance.now() - at),
          intervalUs: interval,
          delay: {
            p50: ms(delay.percentile(50)),
            p99: ms(delay.percentile(99)),
            max: ms(delay.max),
            mean: ms(delay.mean),
          },
          utilization: Math.round(utilization.utilization * 1000) / 1000,
          activeMs: Math.round(utilization.active),
        },
        null,
        2,
      )}\n`,
    )
    fs.rmSync(`${base}.started`, { force: true })
  }
  process.on('SIGUSR2', () => {
    busy = busy.then(() => (window ? stop() : start())).catch((error) => console.error('profile agent:', error))
  })
}
