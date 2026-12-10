import fs from 'node:fs'
import os from 'node:os'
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
// call), the heavy apps at their two sizes, and the streamed call's first part and end; then the kept renders (caching
// per microfrontend, `ssr: { cache }`) over a copy of the build whose apps keep them: a call whose cargo changes per
// run (every island a miss: what the cache costs a render) and calls with the backend's cargo and the heavy apps (every
// island a hit: what a kept render costs)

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

/** Its cases: two scans, nine renders, the streamed call, four kept renders */
const CASES = 16

/** The policy the kept cases' copy of the build gives every app: kept an hour, varying on the language */
const KEPT_POLICY = { maxAge: 3600, vary: { headers: ['accept-language'] } }

/** What the copy changes of a manifest: its `ssr` */
type ManifestJson = { ssr?: Record<string, unknown> }

/** A JSON file of the copy changed by `change` (which returns whether it changed it) */
const rewriteJson = <T>(file: string, change: (value: T) => boolean) => {
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as T
  if (change(value)) fs.writeFileSync(file, JSON.stringify(value, null, 2))
}

/**
 * A copy of the bench build whose `ssr` apps keep their renders: the render service reads an app's policy from the
 * manifest it renders (the live one, or its release record's), so the copy needs no build of its own
 */
const keptCopy = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-bench-kept-'))
  fs.cpSync(DIST, dir, { recursive: true })
  const root = path.join(dir, ROOT_BASE)
  let kept = 0
  const keep = (manifest: ManifestJson | undefined) => {
    if (!manifest?.ssr) return false
    manifest.ssr.cache = KEPT_POLICY
    kept++
    return true
  }
  for (const file of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    const parts = file.split(path.sep)
    if (parts.length === 2 && parts[1] === 'mariner-manifest.json')
      rewriteJson<ManifestJson>(path.join(root, file), keep)
    if (parts.length === 4 && parts[0] === '_releases' && parts[1] !== '_shared' && parts[3] === 'release.json') {
      rewriteJson<{ manifest?: ManifestJson }>(path.join(root, file), (record) => keep(record.manifest))
    }
  }
  if (kept === 0) throw new Error('the bench build has no ssr app to keep the renders of')
  return dir
}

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

      // The kept renders: the same calls over a copy whose apps keep their renders
      const copy = keptCopy()
      const keeping = createMarinerRenderer({ dist: copy, rootBase: ROOT_BASE, timeout: 10_000 })
      try {
        const kept: [string, RenderIslandsInput, boolean][] = [
          // Their own cargo runs per call, and its values change (the time, a count): every island a miss
          ['three-kept', islandsInput(THREE), false],
          ['three-cargo-kept', islandsInput(THREE, cargo), true],
          ['ten-cargo-kept', islandsInput(TEN, cargo), true],
          ['heavy-kept', islandsInput(HEAVY), true],
        ]
        for (const [name, input, hits] of kept) {
          const call = async () => {
            const result = await keeping.renderIslands(input)
            const failed = result.islands.find((island) => island.error || !island.html)
            if (failed) throw new Error(`${failed.app}: ${failed.error ?? 'no HTML'}`)
            return result
          }
          await call()
          const { p50, p95 } = await measure(context, call)
          const last = await call()
          const other = last.islands.find((island) => (island.cached === true) !== hits)
          if (other) throw new Error(`${name}: ${other.app}'s island ${hits ? 'was rendered' : 'was kept'}`)
          ms(`in-process.render.${name}.p50`, p50, true)
          ms(`in-process.render.${name}.p95`, p95, false)
        }
      } finally {
        keeping.close()
        fs.rmSync(copy, { recursive: true, force: true })
      }
    } finally {
      renderer.close()
    }
  },
}
