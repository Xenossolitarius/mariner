import net from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { PORTS, ROOT } from '../lib/config'
import { fixedRate, runK6 } from '../lib/k6'
import { fetchOnce } from '../lib/load'
import type { Server } from '../lib/processes'
import { metricOf, type Scenario, type ScenarioContext } from '../lib/scenario'
import { site, spawnCapacityServer } from '../lib/servers'
import { median } from '../lib/stats'
import { pageRequest } from '../lib/views'

// How Mariner's server starts (`sail serve --render --proxy <site>`, one process and 4 workers, on a port of its own):
// from the spawn, when it listens, when `/{rootBase}/_mariner/ready` first answers 200 (it says 503 `warming` until the
// server modules are imported; with --workers each worker warms before it listens), when the light page first comes
// back rendered; then the first requests' latency (each on a new connection: with workers, each goes to the next one)
// against the same requests once warm (after 3 s of pages at WARM_RATE). Three rounds (a --quick run two), the medians

const READY_PATH = `${ROOT}/_mariner/ready`
const PAGE = pageRequest('light', 'buffered')
/** The requests timed on a fresh server, then warm */
const FIRST = 10
const WARM_RATE = 100
const WARM_MS = 3000
/** How long a start may take before the round fails */
const START_TIMEOUT = 30_000

/** Whether the port takes a connection (any address localhost has) */
const connects = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect({ port, host: 'localhost', autoSelectFamily: true })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })

/** A page request's time, ms, and whether it came back rendered */
const pageOnce = async () => {
  const started = performance.now()
  const answer = await fetchOnce(PORTS.startup, PAGE).catch(() => undefined)
  const ms = performance.now() - started
  const ok = !!answer && answer.status === 200 && PAGE.expect!.every((mark) => answer.body.includes(mark))
  return { ms, ok, status: answer?.status }
}

type Round = { listen: number; ready?: number; page: number; first: number; firstTen: number[]; warm: number[] }

const alive = (server: Server, what: string) => {
  if (server.child.exitCode !== null || server.child.signalCode !== null)
    throw new Error(`${server.name} exited before ${what}:\n${server.output().slice(-2000)}`)
}

/** Polls `check` every 5 ms until it gives a value (or the start's time is up) */
const poll = async <T>(server: Server, what: string, since: number, check: () => Promise<T | undefined>) => {
  for (;;) {
    alive(server, what)
    const value = await check()
    if (value !== undefined) return value
    if (performance.now() - since > START_TIMEOUT)
      throw new Error(`${server.name}: no ${what} in ${START_TIMEOUT / 1000} s`)
    await sleep(5)
  }
}

const round = async (context: ScenarioContext, workers: number): Promise<Round> => {
  const spawned = performance.now()
  const server = spawnCapacityServer(workers, { port: PORTS.startup })
  try {
    await poll(server, 'listening port', spawned, async () => ((await connects(PORTS.startup)) ? true : undefined))
    const listen = performance.now() - spawned
    // 404: a build without the probes (they came with --workers)
    const ready = await poll(server, `200 from ${READY_PATH}`, spawned, async () => {
      const answer = await fetchOnce(PORTS.startup, { path: READY_PATH }).catch(() => undefined)
      if (answer?.status === 200) return performance.now() - spawned
      if (answer?.status === 404) return -1
      return undefined
    })
    let first = 0
    await poll(server, 'a rendered page', spawned, async () => {
      const once = await pageOnce()
      first = once.ms
      return once.ok ? true : undefined
    })
    const page = performance.now() - spawned
    const firstTen: number[] = []
    for (let index = 0; index < FIRST; index++) firstTen.push((await pageOnce()).ms)
    await runK6(
      {
        base: `http://localhost:${PORTS.startup}`,
        views: { page: { parts: [PAGE] } },
        scenarios: { warm: fixedRate(WARM_RATE, WARM_MS) },
        viewOf: { warm: 'page' },
      },
      { signal: context.signal },
    )
    const warm: number[] = []
    for (let index = 0; index < FIRST; index++) warm.push((await pageOnce()).ms)
    return { listen, ...(ready >= 0 && { ready }), page, first, firstTen, warm }
  } finally {
    await server.stop()
  }
}

const startupScenario = (workers: number): Scenario => {
  const id = `startup.w${workers}`
  return {
    id,
    title: `Mariner's server starting, ${workers === 1 ? 'one process' : `${workers} workers`}: listening, ready, first pages`,
    servers: [],
    k6: true,
    estimate: (durations) => {
      const rounds = durations.ramp < 60_000 ? 2 : 3
      return { s: 1 + rounds * (WARM_MS / 1000 + 0.5), max: rounds * 25 }
    },
    run: async (context) => {
      const { record, log, quick } = context
      await site()
      const rounds: Round[] = []
      for (let index = 0; index < (quick ? 2 : 3); index++) {
        context.signal.throwIfAborted()
        rounds.push(await round(context, workers))
      }
      const of = (pick: (one: Round) => number) => median(rounds.map(pick))
      const startup = (name: string, value: number, gate: boolean) =>
        record(`${id}.${name}`, value, metricOf('startup', 'ms', 'lower', gate))
      startup(
        'listen',
        of((one) => one.listen),
        true,
      )
      const readies = rounds.filter((one) => one.ready !== undefined)
      if (readies.length) startup('ready', median(readies.map((one) => one.ready!)), true)
      startup(
        'page',
        of((one) => one.page),
        true,
      )
      startup(
        'first',
        of((one) => one.first),
        false,
      )
      startup(
        'first10.p50',
        of((one) => median(one.firstTen)),
        false,
      )
      startup(
        'first10.max',
        of((one) => Math.max(...one.firstTen)),
        false,
      )
      startup(
        'warm.p50',
        of((one) => median(one.warm)),
        false,
      )
      log(
        `    listening ${of((one) => one.listen).toFixed(0)} ms · ` +
          (readies.length
            ? `ready ${median(readies.map((one) => one.ready!)).toFixed(0)} ms`
            : `ready unavailable (${READY_PATH} answered 404: a build without the probes)`) +
          ` · first rendered page ${of((one) => one.page).toFixed(0)} ms after the spawn (median of ${rounds.length})`,
      )
      log(
        `    the page on a fresh server: the first ${of((one) => one.first).toFixed(1)} ms, the next ${FIRST} p50 ` +
          `${of((one) => median(one.firstTen)).toFixed(1)} ms (max ${of((one) => Math.max(...one.firstTen)).toFixed(1)}); ` +
          `warm p50 ${of((one) => median(one.warm)).toFixed(1)} ms`,
      )
    },
  }
}

export const startupScenarios = (): Scenario[] => [startupScenario(1), startupScenario(4)]
