import fs from 'node:fs'
import { chromium, type Browser } from '@playwright/test'
import { PORTS } from '../lib/config'
import type { Scenario } from '../lib/scenario'
import { median } from '../lib/stats'
import { site } from '../lib/servers'
import { marinerServer } from './mariner'

// The browser's side (Playwright's Chromium, headless): pages of the bench's site through Mariner's server (`sail serve
// --render --proxy`, one worker: Mariner's scenarios' server), each load in a fresh context (no cache), every request
// to another origin than the bench's ports aborted. The first contentful paint, the largest one, and when the last
// island's `mariner-island:mount` fired (hydrated or mounted). `browser.light`: the light page client-only, buffered,
// in order, in any order; `browser.slow`: the same with the slow app first on the page (its render, and its
// client-only mount, take 600 ms)

type Variant = { id: string; path: string; islands: number; ssr: boolean }

const variants = (base: string, client: string, islands: number): Variant[] => [
  { id: 'client', path: client, islands, ssr: false },
  { id: 'buffered', path: base, islands, ssr: true },
  { id: 'in-order', path: `${base}/in-order`, islands, ssr: true },
  { id: 'any-order', path: `${base}/any-order`, islands, ssr: true },
]
const PAGES = {
  light: variants('/three', '/client', 3),
  slow: variants('/slow', '/client-slow', 4),
} as const

const BENCH_PORTS = new Set(Array.from({ length: 30 }, (_, i) => String(4970 + i)))

/** Only the bench's own servers: localhost on 4970–4999 */
const allowed = (url: string) => {
  const { protocol, hostname, port } = new URL(url)
  if (protocol === 'data:' || protocol === 'blob:') return true
  return (hostname === 'localhost' || hostname === '127.0.0.1') && BENCH_PORTS.has(port)
}

type Load = { fcp: number; lcp: number; mounted: number; hydrated: number; errors: string[] }

/** What the page's recorder keeps (lib/pages.mjs) */
type Recorded = { __bench: { mounts: { id: string; at: number; hydrated: boolean }[]; errors: string[] } }

const loadOnce = async (browser: Browser, { path, islands }: Variant): Promise<Load> => {
  const context = await browser.newContext()
  const refused: string[] = []
  await context.route(
    (url) => !allowed(url.href),
    (route) => {
      refused.push(route.request().url())
      return route.abort()
    },
  )
  try {
    const page = await context.newPage()
    await page.goto(`http://localhost:${PORTS.capacity}${path}`, { waitUntil: 'load' })
    await page.waitForFunction((count) => (window as unknown as Recorded).__bench.mounts.length >= count, islands, {
      timeout: 20_000,
    })
    const measured = await page.evaluate(async () => {
      // Both observed (buffered): a page whose islands all mounted before its first frame was presented has no paint
      // entry yet when this runs. No named function in here: tsx would wrap it in a `__name` the page lacks
      const [fcp, lcp] = await Promise.all(
        (['paint', 'largest-contentful-paint'] as const).map(
          (type) =>
            new Promise<number>((resolve) => {
              new PerformanceObserver((list) => {
                const entries = list.getEntries()
                const entry =
                  type === 'paint' ? entries.find((each) => each.name === 'first-contentful-paint') : entries.at(-1)
                if (entry) resolve(entry.startTime)
              }).observe({ type, buffered: true })
              setTimeout(() => resolve(NaN), 2000)
            }),
        ),
      )
      const { mounts, errors } = (window as unknown as Recorded).__bench
      return {
        fcp,
        lcp,
        mounted: Math.max(...mounts.map((mount) => mount.at)),
        hydrated: mounts.filter((mount) => mount.hydrated).length,
        errors,
      }
    })
    if (refused.length) measured.errors.push(`requests to other origins: ${refused.join(', ')}`)
    return measured
  } finally {
    await context.close()
  }
}

/** Why Chromium cannot run: Playwright's build is not installed */
const missing = () => {
  try {
    return fs.existsSync(chromium.executablePath())
      ? undefined
      : 'no Chromium for Playwright (pnpm exec playwright install chromium)'
  } catch {
    return 'no Chromium for Playwright (pnpm exec playwright install chromium)'
  }
}

const browserScenario = (name: keyof typeof PAGES): Scenario => ({
  id: `browser.${name}`,
  title: `the ${name === 'light' ? 'light' : 'slow'} page in Chromium (through sail serve --proxy, one worker)`,
  servers: ['mariner:w1'],
  missing,
  estimate: (durations) => {
    const s = 4 + PAGES[name].length * (durations.loads + 1) * (name === 'slow' ? 1.2 : 0.4)
    return { s, max: 2 * s + 20 }
  },
  run: async (context) => {
    const { durations, record, log } = context
    await site()
    await marinerServer(context, 1, `browser.${name}`)
    const instance = await chromium.launch({ headless: true })
    try {
      for (const variant of PAGES[name]) {
        context.signal.throwIfAborted()
        await loadOnce(instance, variant)
        const loads: Load[] = []
        for (let i = 0; i < durations.loads; i++) {
          const load = await loadOnce(instance, variant)
          if (load.errors.length) throw new Error(`${variant.path}: ${load.errors.join('; ')}`)
          const expected = variant.ssr ? variant.islands : 0
          if (load.hydrated !== expected)
            throw new Error(`${variant.path}: ${load.hydrated} islands hydrated, ${expected} expected`)
          loads.push(load)
        }
        const ms = (what: keyof Load) => median(loads.map((load) => load[what] as number))
        for (const what of ['fcp', 'lcp', 'mounted'] as const)
          record(`browser.${name}.${variant.id}.${what}`, ms(what), {
            unit: 'ms',
            better: 'lower',
            kind: 'browser',
            gate: true,
          })
        log(
          `    ${variant.id.padEnd(10)} FCP ${ms('fcp').toFixed(0)} ms · LCP ${ms('lcp').toFixed(0)} ms · ` +
            `all mounted ${ms('mounted').toFixed(0)} ms`,
        )
      }
    } finally {
      await instance.close()
    }
  },
})

export const browserScenarios = (): Scenario[] => [browserScenario('light'), browserScenario('slow')]
