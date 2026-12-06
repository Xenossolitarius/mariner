import type { Page, Request } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { canaryBucket } from '../src/server/releases/choice'
import { CARGO_E2E } from './cargo-modes-workspace'
import { test, expect } from './setup'

// Cargo modes in Chromium, against sail serve's server (e2e/cargo-modes-entry.ts, started by playwright.config.ts):
// inline-app (inline, from its config), runtime-app (runtime, from --cargo), build-app (build: its config wins
// over the flag), each built as v1 and v2 (live). Each app renders, as JSON, the release its code is from, its
// cargo and its props. The host page is on another origin (a server of the test's own on port 4176), loading
// the apps from theirs as a site does, with the build's importmap.js and mariner-island.js.

const HOST = 'http://localhost:4176/'
const ORIGIN = `http://localhost:${CARGO_E2E.port}`
const BASE = `${ORIGIN}/${CARGO_E2E.rootBase}`
const DIST = path.join(CARGO_E2E.workspace, 'dist', CARGO_E2E.rootBase)

let host: http.Server
let body = ''

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${BASE}/inline-app/navigator.js`)
  if (!response.ok()) throw new Error(`${BASE} is not served: build mariner-fe (pnpm build in packages/mariner)`)
  host = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
    res.end(body)
  })
  await new Promise<void>((resolve) => host.listen(4176, 'localhost', resolve))
})

test.afterAll(async () => {
  await new Promise((resolve) => host.close(resolve))
})

/** The host page: the build's importmap.js, the island runtime (with `crossorigin`, if given), the islands */
const open = async (
  page: Page,
  islands: string,
  { crossorigin, query = '' }: { crossorigin?: string; query?: string } = {},
) => {
  body = `<!doctype html>
    <html><head><meta charset="utf-8" /><title>cargo modes</title>
      <script src="${BASE}/importmap.js"></script>
      <script type="module" src="${BASE}/mariner-island.js"${crossorigin ? ` crossorigin="${crossorigin}"` : ''}></script>
    </head><body>${islands}</body></html>`
  await page.goto(`${HOST}${query}`)
}

type Rendered = { code: string; cargo: { release: string; run: number; html: string } | null; props: object }

/** What an island's app rendered */
const rendered = async (page: Page, island: string): Promise<Rendered> => {
  const out = page.locator(`${island} pre`)
  await expect(out).toBeVisible({ timeout: 15000 })
  return JSON.parse((await out.textContent())!) as Rendered
}

/** The requests of the page whose path ends with `suffix` */
const requestsEnding = (page: Page, suffix: string) => {
  const requests: Request[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith(suffix)) requests.push(request)
  })
  return requests
}

/** A seed whose bucket for the app is inside (or outside) a 50% canary */
const seedIn = (app: string, inside: boolean) => {
  for (let i = 0; ; i++) if (canaryBucket(`e2e-${i}`, app) < 50 === inside) return `e2e-${i}`
}

const canaryFile = path.join(DIST, '_releases/inline-app/canary.json')

/** The release of inline-app the page runs, as the import map noted it (window.__MARINER__.releases) */
const runningRelease = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __MARINER__?: { releases?: Record<string, string> } }).__MARINER__?.releases?.[
        'inline-app'
      ],
  )

test.describe('cargo modes — sail serve', () => {
  test("inline: navigator.js carries this load's data, in one request, never cached; no cargo-data.js", async ({
    page,
  }) => {
    const cargoData = requestsEnding(page, '/cargo-data.js')
    const navigators = requestsEnding(page, '/inline-app/navigator.js')
    await open(page, '<mariner-island id="inline" name="inline-app"><p>Loading</p></mariner-island>')
    const first = await rendered(page, '#inline')
    expect(first.code).toBe('v2')
    expect(first.cargo).toMatchObject({ release: 'v2', html: '</script><!-- \u2028' })
    expect(navigators).toHaveLength(1)
    const response = await navigators[0].response()
    expect(response!.headers()['cache-control']).toBe('no-store')
    expect(response!.headers()['vary']).toBe('Origin, Cookie, Mariner-Release')
    expect(cargoData).toEqual([])

    await page.reload()
    const second = await rendered(page, '#inline')
    expect(second.cargo!.run).not.toBe(first.cargo!.run)
    expect(cargoData).toEqual([])
  })

  test('runtime: the island preloads cargo-data.js with navigator.js, and the import reuses it', async ({
    page,
    context,
  }) => {
    for (const crossorigin of [undefined, 'use-credentials']) {
      // With crossorigin="use-credentials" the import sends the cookies: so does the preload
      await context.clearCookies()
      if (crossorigin) await context.addCookies([{ name: 'mariner_seed', value: 'e2e-seed', url: `${ORIGIN}/` }])
      const order: string[] = []
      page.on('request', (request) => order.push(new URL(request.url()).pathname))
      const cargoData = requestsEnding(page, '/runtime-app/cargo-data.js')
      await open(page, '<mariner-island id="runtime" name="runtime-app"></mariner-island>', { crossorigin })
      expect((await rendered(page, '#runtime')).cargo).toMatchObject({ release: 'v2' })

      // One request, made before the navigator module's: the preload's (the navigator's own import of it can
      // only start once that module is in), which the import then took from the module map
      expect(cargoData).toHaveLength(1)
      const cargoAt = order.findIndex((pathname) => pathname.endsWith('/runtime-app/cargo-data.js'))
      const navigatorAt = order.findIndex((pathname) => /\/runtime-app\/navigator[^/]*\.js$/.test(pathname))
      expect(cargoAt).toBeGreaterThan(-1)
      expect(cargoAt).toBeLessThan(navigatorAt)
      const link = page.locator('link[rel="modulepreload"]')
      await expect(link).toHaveAttribute('href', `${BASE}/runtime-app/cargo-data.js`)
      if (crossorigin) {
        await expect(link).toHaveAttribute('crossorigin', crossorigin)
        expect((await cargoData[0].allHeaders()).cookie).toContain('mariner_seed=e2e-seed')
      } else {
        expect((await cargoData[0].allHeaders()).cookie).toBeUndefined()
      }
      page.removeAllListeners('request')
    }
  })

  test('build: the config wins over --cargo runtime; the data is in the code, the same on every load', async ({
    page,
  }) => {
    const cargoData = requestsEnding(page, '/cargo-data.js')
    await open(page, '<mariner-island id="build" name="build-app"></mariner-island>')
    const first = await rendered(page, '#build')
    expect(first.cargo).toMatchObject({ release: 'v2' })
    await page.reload()
    expect((await rendered(page, '#build')).cargo!.run).toBe(first.cargo!.run)
    expect(cargoData).toEqual([])
  })

  test("a canary of an inline app: each browser gets one release's code with that release's data", async ({
    page,
    context,
  }) => {
    fs.writeFileSync(canaryFile, JSON.stringify({ release: 'v1', share: 50 }))
    try {
      for (const [inside, release] of [
        [true, 'v1'],
        [false, 'v2'],
      ] as const) {
        // The seed cookie goes to importmap.js (a classic script); the module request of another origin sends
        // none, so the map puts the seed in the navigator.js URL it names
        await context.clearCookies()
        await context.addCookies([{ name: 'mariner_seed', value: seedIn('inline-app', inside), url: `${ORIGIN}/` }])
        const navigators = requestsEnding(page, '/inline-app/navigator.js')
        await open(page, '<mariner-island id="inline" name="inline-app"></mariner-island>')
        const { code, cargo } = await rendered(page, '#inline')
        expect([code, cargo!.release]).toEqual([release, release])
        expect(new URL(navigators[0].url()).searchParams.get('mariner_seed')).toBe(seedIn('inline-app', inside))
        expect(await runningRelease(page)).toBe(release)
        page.removeAllListeners('request')
      }
    } finally {
      fs.rmSync(canaryFile, { force: true })
    }
  })

  test('?mariner= on the page picks an inline release: its code and its data, by its navigator.js URL', async ({
    page,
  }) => {
    await open(page, '<mariner-island id="inline" name="inline-app"></mariner-island>', {
      query: '?mariner=inline-app@v1',
    })
    const { code, cargo } = await rendered(page, '#inline')
    expect([code, cargo!.release]).toEqual(['v1', 'v1'])
    expect(await runningRelease(page)).toBe('v1')
    // The tab keeps it; inline-app@current drops it
    await open(page, '<mariner-island id="inline" name="inline-app"></mariner-island>', {
      query: '?mariner=inline-app@current',
    })
    expect((await rendered(page, '#inline')).cargo!.release).toBe('v2')
  })

  test('islands take their props from a JSON script child, unless a props attribute gives them', async ({ page }) => {
    await open(
      page,
      `<mariner-island id="script" name="build-app"><script type="application/json">{"title":"From the template \\u003C/script\\u003E","n":1}</script><p>Loading</p></mariner-island>
       <mariner-island id="attribute" name="build-app" props='{"title":"Attribute"}'><script type="application/json">{"title":"Script"}</script></mariner-island>
       <mariner-island id="cargo-script" name="build-app"><script type="application/json" data-mariner="cargo">{"title":"Not props"}</script></mariner-island>`,
    )
    expect((await rendered(page, '#script')).props).toEqual({ title: 'From the template </script>', n: 1 })
    expect((await rendered(page, '#attribute')).props).toEqual({ title: 'Attribute' })
    expect((await rendered(page, '#cargo-script')).props).toEqual({})
  })
})
