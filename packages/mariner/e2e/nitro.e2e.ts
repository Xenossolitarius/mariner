import type { Page, Request } from '@playwright/test'
import http from 'node:http'
import { canaryBucket } from '../src/server/releases/choice'
import { NITRO_E2E } from './nitro-workspace'
import { test, expect } from './setup'

// mariner-fe/nitro (experimental) in Chromium: a Nitro node server over a build of three apps, one per cargo
// mode, v1 and v2 (live), a 50% canary of inline-app v1 (e2e/nitro-entry.ts, started by playwright.config.ts),
// with cache rules over runtime-app's cargo-data.js and inline-app's navigator.js. The host page is on another
// origin (a server of the test's own on port 4178), loading the apps with the build's importmap.js and
// mariner-island.js from Nitro, as a site does.

const HOST = 'http://localhost:4178/'
const ORIGIN = `http://localhost:${NITRO_E2E.port}`
const BASE = `${ORIGIN}/${NITRO_E2E.rootBase}`

let host: http.Server
let body = ''

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${BASE}/mariner-island.js`)
  if (!response.ok()) throw new Error(`${BASE} is not served: build mariner-fe (pnpm build in packages/mariner)`)
  host = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
    res.end(body)
  })
  await new Promise<void>((resolve) => host.listen(4178, 'localhost', resolve))
})

test.afterAll(async () => {
  await new Promise((resolve) => host.close(resolve))
})

const ISLANDS = `<mariner-island id="inline" name="inline-app"></mariner-island>
  <mariner-island id="runtime" name="runtime-app"></mariner-island>
  <mariner-island id="build" name="build-app"></mariner-island>`

const open = async (page: Page) => {
  body = `<!doctype html>
    <html><head><meta charset="utf-8" /><title>nitro</title>
      <script src="${BASE}/importmap.js"></script>
      <script type="module" src="${BASE}/mariner-island.js"></script>
    </head><body>${ISLANDS}</body></html>`
  await page.goto(HOST)
}

type Rendered = { code: string; cargo: { release: string; run: number } | null }

const rendered = async (page: Page, island: string): Promise<Rendered> => {
  const out = page.locator(`${island} pre`)
  await expect(out).toBeVisible({ timeout: 15000 })
  return JSON.parse((await out.textContent())!) as Rendered
}

const responsesEnding = (page: Page, suffix: string) => {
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

test.describe('mariner-fe/nitro — a Nitro server', () => {
  test('every cargo mode renders, and the cache rule keeps the runtime cargo across loads', async ({ page }) => {
    const cargoData = responsesEnding(page, '/runtime-app/cargo-data.js')
    await open(page)
    const runtime = await rendered(page, '#runtime')
    expect(runtime).toMatchObject({ code: 'v2', cargo: { release: 'v2' } })
    expect((await rendered(page, '#build')).cargo).toMatchObject({ release: 'v2' })
    const inline = await rendered(page, '#inline')
    expect(inline.cargo!.release).toBe(inline.code)

    const first = await cargoData[0].response()
    expect(first!.headers()['access-control-allow-origin']).toBe('http://localhost:4178')
    await page.reload()
    // Kept by the cache rule (the module request of another origin sends no cookie: one entry for all of them)
    expect((await rendered(page, '#runtime')).cargo!.run).toBe(runtime.cargo!.run)
    const again = await cargoData.at(-1)!.response()
    expect(again!.headers()['x-cache']).toBe('HIT')
  })

  test("the inline app's canary: each browser gets one release's code with its data, kept per seed", async ({
    page,
    context,
  }) => {
    for (const [inside, release] of [
      [true, 'v1'],
      [false, 'v2'],
    ] as const) {
      await context.clearCookies()
      await context.addCookies([{ name: 'mariner_seed', value: seedIn('inline-app', inside), url: `${ORIGIN}/` }])
      const navigators = responsesEnding(page, '/inline-app/navigator.js')
      await open(page)
      const first = await rendered(page, '#inline')
      expect([first.code, first.cargo!.release]).toEqual([release, release])
      expect(new URL(navigators[0].url()).searchParams.get('mariner_seed')).toBe(seedIn('inline-app', inside))
      await page.reload()
      expect((await rendered(page, '#inline')).cargo!.run).toBe(first.cargo!.run)
      expect((await navigators.at(-1)!.response())!.headers()['x-cache']).toBe('HIT')
      page.removeAllListeners('request')
    }
  })
})
