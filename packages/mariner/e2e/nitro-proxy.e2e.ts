import type { Page } from '@playwright/test'
import { NITRO_PROXY_E2E } from './nitro-workspace'
import { talk } from './site-websocket'
import { SSR_E2E } from './ssr-workspace'
import { test, expect } from './setup'

// mariner-fe/nitro's proxy (server rendering, experimental) in Chromium: Nitro's node server (e2e/nitro-proxy-entry.ts,
// port 4921) over the ssr project's build, in front of a site of its own (port 4922) whose pages hold
// `<mariner-island … ssr>` tags with their fallbacks. The server modules are in the Nitro build: the pages come back
// with their islands rendered, buffered or in order as the site's `Mariner-Stream` says, and hydrate in the browser

const SITE = `http://localhost:${NITRO_PROXY_E2E.port}`
const ROOT = `/${SSR_E2E.rootBase}`

type Recorded = { type: string; island: string | null; phase?: string; info?: string; hydrated?: boolean }

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${SITE}${ROOT}/mariner-island.js`)
  if (!response.ok()) throw new Error(`${SITE} is not served: build mariner-fe (pnpm build in packages/mariner)`)
})

const events = (page: Page) => page.evaluate(() => (window as unknown as { events: Recorded[] }).events)

/** Waits for both islands' mount events; the events */
const mounted = async (page: Page) => {
  await expect
    .poll(
      async () =>
        (await events(page))
          .filter((event) => event.type === 'mariner-island:mount')
          .map((event) => event.island ?? '')
          .sort(),
      { timeout: 15000 },
    )
    .toEqual(['react', 'shop'])
  return events(page)
}

test("renders a site's page in Nitro: hydrated with no error or mismatch, the server's nodes kept", async ({
  page,
}) => {
  const cargoData: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/cargo-data.js')) cargoData.push(request.url())
  })
  const response = (await page.goto(`${SITE}/`))!
  expect(response.status()).toBe(200)
  const headers = await response.allHeaders()
  // The render's (vue-shop's cargo runs per request), the site having said nothing; its cookie kept
  expect(headers['cache-control']).toBe('no-store')
  expect(headers['set-cookie']).toContain('site_session=abc')
  // The server's HTML in the page as it came, before the runtime ran
  expect(await response.text()).toContain('runtime cargo Ada')

  const recorded = await mounted(page)
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(recorded.every((event) => event.hydrated === true)).toBe(true)
  // Hydrated in place: the nodes the parser saw kept, the site's markup around them; each island pinned to its release
  expect(await page.evaluate(() => (window as unknown as { firstNodes: Node[] }).firstNodes.length)).toBeGreaterThan(1)
  expect(
    await page.evaluate(() =>
      (window as unknown as { firstNodes: Node[] }).firstNodes.every((node) => node.isConnected),
    ),
  ).toBe(true)
  expect(await page.locator('#shop').getAttribute('src')).toMatch(
    new RegExp(`^${ROOT}/vue-shop/navigator-[\\w-]+\\.js$`),
  )
  await expect(page.locator('head link[data-mariner-css="vue-shop"]')).toHaveCount(1)
  await expect(page.locator('#shop .greeting')).toHaveText('runtime cargo Ada')
  await expect(page.locator('#react label')).toContainText('Hello inline cargo')
  await expect(page.locator('main > #between')).toHaveText('the site')
  await expect(page.locator('.fallback')).toHaveCount(0)
  // The page view's cargo embedded: no runtime cargo fetched
  expect(cargoData).toEqual([])
  await page.locator('#shop button').click()
  await expect(page.locator('#shop button')).toHaveText('clicked 1')
})

test('streams a page in order when the site says so: the islands hydrated before the document ends', async ({
  page,
}) => {
  const response = (await page.goto(`${SITE}/stream`, { waitUntil: 'commit' }))!
  const headers = await response.allHeaders()
  expect(headers['cache-control']).toBe('no-store, private')
  expect(headers['x-accel-buffering']).toBe('no')
  expect(headers['mariner-stream']).toBeUndefined()
  const recorded = await mounted(page)
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(recorded.every((event) => event.hydrated === true)).toBe(true)
  expect(
    await page.evaluate(() =>
      (window as unknown as { firstNodes: Node[] }).firstNodes.every((node) => node.isConnected),
    ),
  ).toBe(true)
  await expect(page.locator('#held')).toHaveText('held')
  await expect(page.locator('mariner-swap')).toHaveCount(0)
})

test('passes what is not a page through', async ({ request }) => {
  const data = await request.get(`${SITE}/data.json`)
  expect(data.headers().etag).toBe('"data-1"')
  expect(await data.json()).toEqual({ from: 'the site' })
  const missing = await request.get(`${SITE}/nope`)
  expect(missing.status()).toBe(404)
  expect(await missing.text()).toBe('not on the site')
})

test("passes a WebSocket on to the site, both ways, with the page's cookie", async ({ page }) => {
  await page.goto(`${SITE}/`)
  const socket = (path: string) => talk(page, `${SITE.replace('http', 'ws')}${path}`)
  expect(await socket('/live')).toEqual({
    greeting: {
      host: `localhost:${NITRO_PROXY_E2E.site}`,
      forwardedHost: `localhost:${NITRO_PROXY_E2E.port}`,
      proxy: '1',
      cookie: expect.stringContaining('site_session=abc') as unknown,
    },
    echo: 'ping',
  })
  // Neither opens: the site refuses another path (its 404 passed on), and Mariner's root has no WebSocket
  expect(await socket('/nowhere')).toEqual({ closed: 1006 })
  expect(await socket(`${ROOT}/live`)).toEqual({ closed: 1006 })
})
