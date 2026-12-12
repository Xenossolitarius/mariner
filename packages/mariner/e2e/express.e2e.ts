import type { Page } from '@playwright/test'
import { EXPRESS_E2E, SSR_E2E } from './ssr-workspace'
import { test, expect } from './setup'

// `mariner-fe/express` (server rendering, experimental) in Chromium: an Express app (e2e/express-entry.ts, port 4913)
// whose EJS views write islands with `res.locals.mariner`, rendered in its own process by the built middleware over
// the ssr project's build, which the same app serves under `/e2e-ssr/` (`serve`): buffered, under a strict CSP,
// streamed in order and in any order, the view's own cargo

const APP = `http://localhost:${EXPRESS_E2E.port}`
const ROOT = `/${SSR_E2E.rootBase}`

type Recorded = {
  type: string
  island: string | null
  phase?: string
  info?: string
  hydrated?: boolean
  message: string
}

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${APP}${ROOT}/importmap.js`)
  if (!response.ok()) throw new Error(`${APP} is not served: build mariner-fe (pnpm build in packages/mariner)`)
})

const events = (page: Page) => page.evaluate(() => (window as unknown as { events: Recorded[] }).events)

/** Waits for these islands' mount events; the events */
const mounted = async (page: Page, ids: string[]) => {
  await expect
    .poll(
      async () =>
        (await events(page))
          .filter((event) => event.type === 'mariner-island:mount')
          .map((event) => event.island ?? '')
          .sort(),
      { timeout: 15000 },
    )
    .toEqual([...ids].sort())
  return events(page)
}

/** The page's requests whose path ends with `suffix` */
const requestsEnding = (page: Page, suffix: string) => {
  const urls: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith(suffix)) urls.push(request.url())
  })
  return urls
}

test('renders a view’s islands in the app’s process: hydrated with no error, the CSS linked, the cargo embedded once', async ({
  page,
}) => {
  const cargoData = requestsEnding(page, '/cargo-data.js')
  const response = (await page.goto(`${APP}/`))!
  expect(response.status()).toBe(200)
  const headers = await response.allHeaders()
  // The strictest of the view's and the render's (vue-shop's cargo runs per request); the app's cookie kept
  expect(headers['cache-control']).toBe('no-store, private')
  expect(headers['set-cookie']).toContain('app_session=abc')
  expect(Number(headers['content-length'])).toBe((await response.body()).byteLength)

  const recorded = await mounted(page, ['react', 'shop'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(recorded.every((event) => event.hydrated === true)).toBe(true)

  await expect(page.locator('#shop .greeting')).toHaveText('runtime cargo Ada')
  await expect(page.locator('#react label')).toContainText('Hello inline cargo')
  await expect(page.locator('main > #between')).toHaveText('the app')
  // Pinned to its release, root-relative: the app serves the build
  expect(await page.locator('#shop').getAttribute('src')).toMatch(
    new RegExp(`^${ROOT}/vue-shop/navigator-[\\w-]+\\.js$`),
  )
  expect(await page.locator('.fallback').count()).toBe(0)
  await expect(page.locator('head link[data-mariner-css="vue-shop"]')).toHaveCount(1)
  await expect(page.locator('#shop .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
  await expect(page.locator('script[data-mariner="cargo"][data-app="vue-shop"]')).toHaveCount(1)
  expect(cargoData).toEqual([])

  await page.locator('#shop button').click()
  await expect(page.locator('#shop button')).toHaveText('clicked 1')
})

test('under a strict CSP with Trusted Types: the nonce on what the view and the render add, no violation', async ({
  page,
}) => {
  await page.goto(`${APP}/csp`)
  const recorded = await mounted(page, ['react', 'shop'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  await expect(page.locator('#shop .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
  for (const selector of ['script[src$="/mariner-island.js"]', 'head link[data-mariner-css="vue-shop"]']) {
    expect(await page.locator(selector).evaluate((element) => (element as HTMLElement).nonce)).toBe('e2e-express')
  }
  await page.locator('#shop button').click()
  await expect(page.locator('#shop button')).toHaveText('clicked 1')
  expect(await page.evaluate(() => (window as unknown as { violations: string[] }).violations)).toEqual([])
})

test('streams in order when the route says so: each island in place as its app finishes, a failed one mounted', async ({
  page,
}) => {
  const response = (await page.goto(`${APP}/stream`))!
  const headers = await response.allHeaders()
  expect(headers['cache-control']).toBe('no-store, private')
  expect(headers['x-accel-buffering']).toBe('no')
  expect(headers['mariner-stream']).toBeUndefined()
  expect(headers['set-cookie']).toMatch(/mariner_seed=/)
  const recorded = await mounted(page, ['broken', 'react', 'shop'])
  const hydrated = recorded.filter((event) => event.type === 'mariner-island:mount' && event.hydrated)
  expect(hydrated.map((event) => event.island ?? '').sort()).toEqual(['react', 'shop'])
  expect(recorded.some((event) => event.info === 'mismatch')).toBe(false)
  await expect(page.locator('#broken')).not.toHaveAttribute('ssr')
  await expect(page.locator('mariner-swap')).toHaveCount(0)
  await expect(page.locator('#shop .greeting')).toHaveText('runtime cargo Ada')
})

test('streams in any order: every island first with its fallback, the results before </body>, hydrated', async ({
  page,
}) => {
  await page.goto(`${APP}/any`)
  const recorded = await mounted(page, ['broken', 'react', 'shop'])
  expect(recorded.some((event) => event.info === 'mismatch')).toBe(false)
  await expect(page.locator('mariner-island[stream]')).toHaveCount(0)
  await expect(page.locator('template[data-mariner-result]')).toHaveCount(0)
  await expect(page.locator('ul > li > #react label')).toContainText('Hello inline cargo')
  await expect(page.locator('#shop .greeting')).toHaveText('runtime cargo Ada')
})

test('the view’s cargo scripts are the render’s cargo: no run, one script per app', async ({ page }) => {
  const cargoData = requestsEnding(page, '/cargo-data.js')
  await page.goto(`${APP}/cargo`)
  const recorded = await mounted(page, ['shop', 'who'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  await expect(page.locator('#who .who')).toHaveText('Ada <the app>')
  await expect(page.locator('#who .who')).toHaveAttribute('data-browser', 'Ada <the app>')
  await expect(page.locator('#shop .greeting')).toHaveText('cargo from the view Ada')
  for (const app of ['page-ssr', 'vue-shop']) {
    await expect(page.locator(`script[data-mariner="cargo"][data-app="${app}"]`)).toHaveCount(1)
  }
  expect(cargoData).toEqual([])
})

test('answers an island’s redirect as the page’s where the route says so: a 302 with the app’s cookie', async ({
  page,
  request,
}) => {
  const answer = await request.get(`${APP}/routed/gone`, { maxRedirects: 0 })
  expect(answer.status()).toBe(302)
  expect(answer.headers().location).toBe('/routed/orders')
  expect(answer.headers()['cache-control']).toBe('no-store')
  expect(answer.headers()['set-cookie']).toContain('app_session=abc')
  expect(await answer.text()).toBe('')

  const response = (await page.goto(`${APP}/routed/gone`))!
  expect(response.url()).toBe(`${APP}/routed/orders`)
  const recorded = await mounted(page, ['orders'])
  expect(recorded).toEqual([expect.objectContaining({ type: 'mariner-island:mount', hydrated: true })])
  await expect(page.locator('#orders .orders-count')).toHaveText('3 orders')
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('a form an app rendered runs its route’s action in the app’s process, behind a body parser: its data, a 303', async ({
    page,
  }) => {
    await page.goto(`${APP}/contact`)
    await page.getByLabel('message').fill('ahoy')
    await page.locator('#orders .send').click()
    await expect(page.locator('#orders .sent')).toHaveText('got "ahoy" in the server')
    const names = (await page.context().cookies()).map((cookie) => cookie.name)
    expect(names).toEqual(expect.arrayContaining(['app_session', 'contact']))
    const moved = page.waitForResponse((one) => one.request().method() === 'POST')
    await page.locator('#orders .send-away').click()
    expect((await moved).status()).toBe(303)
    await expect(page).toHaveURL(`${APP}/orders`)
    await expect(page.locator('#orders .orders-count')).toHaveText('3 orders')
  })
})
