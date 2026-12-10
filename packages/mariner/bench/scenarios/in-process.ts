import path from 'node:path'
import { createMarinerRenderer, type RenderIslandsInput } from 'mariner-fe/server'
import { createHtmlScanner } from '../../src/server/proxy/html'
import { createPageReader } from '../../src/server/proxy/page'
import { APPS, DIST, ROOT_BASE } from '../lib/config'
import { HEAVY, MEDIUM, scannerPage, TEN, THREE } from '../lib/pages.mjs'
import { median, percentile, Samples } from '../lib/stats'
import type { Scenario, ScenarioContext } from '../lib/scenario'

// In process: the proxy's HTML scanner (and the page reader over its tokens) on big pages, fed in 16 KiB chunks as a
// response arrives, and the render service (`createMarinerRenderer` from the built `mariner-fe/server`) over the bench
// build: each app alone, the three-app page, ten islands, with the backend's cargo and without (a run per app per
// call), the heavy apps at their two sizes, and the streamed call's first part and end

const CHUNK = 16 * 1024

/** Runs `task` for `window` ms per round, one call at a time; the median of the rounds' p50 and p95, in ms */
const measure = async (
  { durations, rounds }: Pick<ScenarioContext, 'durations' | 'rounds'>,
  task: () => unknown,
): Promise<{ p50: number; p95: number }> => {
  const run = async (ms: number) => {
    const times = new Samples()
    const until = performance.now() + ms
    // At least 5 calls a round, however slow
    while (performance.now() < until || times.length < 5) {
      const started = performance.now()
      await task()
      times.push(performance.now() - started)
    }
    return times.sorted()
  }
  await run(durations.inProcess / 2)
  const p50s: number[] = []
  const p95s: number[] = []
  for (let round = 0; round < rounds; round++) {
    const sorted = await run(durations.inProcess)
    p50s.push(percentile(sorted, 0.5))
    p95s.push(percentile(sorted, 0.95))
  }
  return { p50: median(p50s), p95: median(p95s) }
}

/** A page's bytes read as the proxy reads them, in chunks as they would arrive */
const scan = (page: Uint8Array) => {
  const scanner = createHtmlScanner()
  const reader = createPageReader()
  for (let at = 0; at < page.length; at += CHUNK)
    for (const token of scanner.write(page.subarray(at, at + CHUNK))) reader.read(token)
  for (const token of scanner.end()) reader.read(token)
  return reader.islands.length
}

const islandsInput = (islands: typeof THREE, cargo?: Record<string, unknown>): RenderIslandsInput => ({
  islands: islands.map(({ app, id, props }) => ({ app, id, props })),
  request: { url: 'http://localhost/bench', headers: { 'accept-language': 'en' } },
  ...(cargo && { cargo }),
})

/** Its cases: two scans, nine renders, the streamed call */
const CASES = 12

export const inProcess: Scenario = {
  id: 'in-process',
  title: "the proxy's scanner and the render service in this process",
  servers: [],
  estimate: (durations) => {
    const s = 2 + (CASES * durations.inProcess * 3.5) / 1000
    return { s, max: 2 * s + 10 }
  },
  run: async (context) => {
    const { record } = context
    const ms = (id: string, value: number, gate: boolean) =>
      record(id, value, { unit: 'ms', better: 'lower', kind: 'in-process', gate })

    for (const [name, size] of [
      ['50k', 50 * 1024],
      ['500k', 500 * 1024],
    ] as const) {
      const page = new TextEncoder().encode(scannerPage(size))
      const found = scan(page)
      if (found < 3) throw new Error(`the scanner found ${found} islands in the ${name} page`)
      const { p50 } = await measure(context, () => scan(page))
      record(`in-process.scan.${name}.throughput`, page.length / 1024 / 1024 / (p50 / 1000), {
        unit: 'MB/s',
        better: 'higher',
        kind: 'in-process',
        gate: true,
      })
      ms(`in-process.scan.${name}.p50`, p50, false)
    }

    const renderer = createMarinerRenderer({ dist: DIST, rootBase: ROOT_BASE, timeout: 10_000 })
    try {
      // Each app's cargo as its own built cargo function makes it: what a backend would send
      const cargo: Record<string, unknown> = {}
      for (const app of APPS) {
        const module = (await import(path.join(DIST, ROOT_BASE, app, 'cargo.mjs'))) as { cargo: () => unknown }
        cargo[app] = await module.cargo()
      }
      const render = async (input: RenderIslandsInput) => {
        const result = await renderer.renderIslands(input)
        const failed = result.islands.find((island) => island.error || !island.html)
        if (failed) throw new Error(`${failed.app}: ${failed.error ?? 'no HTML'}`)
        return result
      }
      const cases: [string, RenderIslandsInput][] = [
        ...APPS.map(
          (app) => [app, islandsInput(THREE.filter((island) => island.app === app))] as [string, RenderIslandsInput],
        ),
        ['three', islandsInput(THREE)],
        ['three-cargo', islandsInput(THREE, cargo)],
        ['ten', islandsInput(TEN)],
        ['ten-cargo', islandsInput(TEN, cargo)],
        // The heavy apps (ledger, Vue; roster, React): about 5 and 25 ms of render
        ['medium', islandsInput(MEDIUM)],
        ['heavy', islandsInput(HEAVY)],
      ]
      for (const [name, input] of cases) {
        await render(input)
        const { p50, p95 } = await measure(context, () => render(input))
        ms(`in-process.render.${name}.p50`, p50, true)
        ms(`in-process.render.${name}.p95`, p95, false)
      }

      // The streamed call: its first part (the early head, before any render) and its end
      const streamed = islandsInput(THREE)
      const firsts: number[] = []
      const { p50: end } = await measure(context, async () => {
        const started = performance.now()
        let first = -1
        for await (const part of renderer.renderIslandsStream(streamed)) {
          if (first < 0) first = performance.now() - started
          if (part.type === 'app' && part.islands.some((island) => island.error)) throw new Error(`${part.app} failed`)
        }
        firsts.push(first)
      })
      ms('in-process.stream.three.start.p50', percentile(Float64Array.from(firsts).sort(), 0.5), true)
      ms('in-process.stream.three.end.p50', end, true)
    } finally {
      renderer.close()
    }
  },
}
