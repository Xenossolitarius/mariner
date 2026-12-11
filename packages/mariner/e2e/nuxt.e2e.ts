import type { Page } from '@playwright/test'
import { canaryBucket } from '../src/server/releases/choice'
import { NUXT_E2E, SSR_E2E } from './ssr-workspace'
import { test, expect } from './setup'

// `mariner-fe/nuxt` (server rendering, experimental) in Chromium: a Nuxt 4 app (e2e/nuxt-entry.ts, port 4915) whose
// pages render islands of the ssr project's build with `<MarinerIsland>` in Nuxt's own process, with the built package,
// and serve the build's files under /e2e-ssr/: hydrated with no mismatch, the head through useHead, the payload without
// the islands' HTML, the seed cookie of a canary, client-side navigations, client-only islands; and a second app (4916)
// rendering the same page over HTTP, through 4901's render endpoint

const APP = `http://localhost:${NUXT_E2E.port}`
const ROOT = `/${SSR_E2E.rootBase}`

type Recorded = {
  type: string
  island: string | null
  phase?: string
  info?: string
  hydrated?: boolean
  message: string
}

// Every page records the islands' events, each island's first element once the document is parsed, and the console's
// errors and warnings
test.beforeEach(async ({ page }) => {
  const console: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') console.push(`${message.type()}: ${message.text()}`)
  })
  page.on('pageerror', (error) => console.push(`pageerror: ${error.message}`))
  Object.assign(page, { console })
  await page.addInitScript(() => {
    const recorded: Recorded[] = []
    const first: Record<string, Element | null> = {}
    Object.assign(window, { events: recorded, first })
    for (const type of ['mariner:error', 'mariner-island:error', 'mariner-island:mount']) {
      addEventListener(
        type,
        (event) => {
          const { detail, target } = event as CustomEvent<{
            phase?: string
            info?: string
            hydrated?: boolean
            error?: Error
          }>
          const island = (target as Element).closest?.('mariner-island') ?? null
          recorded.push({
            type,
            island: island?.id ?? null,
            phase: detail?.phase,
            info: detail?.info,
            hydrated: detail?.hydrated,
            message: String(detail?.error?.message ?? ''),
          })
        },
        true,
      )
    }
    document.addEventListener('DOMContentLoaded', () => {
      for (const island of document.querySelectorAll('mariner-island')) first[island.id] = island.firstElementChild
    })
  })
})

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${APP}/`)
  if (!response.ok()) throw new Error(`${APP} is not served: build mariner-fe (pnpm build in packages/mariner)`)
})

const events = (page: Page) => page.evaluate(() => (window as unknown as { events: Recorded[] }).events)
const consoleOf = (page: Page) => (page as unknown as { console: string[] }).console

/** Waits for these islands' mount events (each counted once); the events */
const mounted = async (page: Page, ids: string[]) => {
  await expect
    .poll(
      async () => [
        ...new Set(
          (await events(page)).filter((event) => event.type === 'mariner-island:mount').map((event) => event.island),
        ),
      ],
      { timeout: 15000 },
    )
    .toEqual(expect.arrayContaining(ids))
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

test('renders a page’s islands in Nuxt’s process: hydrated with no mismatch, the head through useHead, the build served', async ({
  page,
}) => {
  const cargoData = requestsEnding(page, '/cargo-data.js')
  const navigators = requestsEnding(page, '/navigator.js')
  const response = (await page.goto(`${APP}/`))!
  expect(response.status()).toBe(200)
  // Per-request cargo: not for a cache
  expect((await response.allHeaders())['cache-control']).toBe('no-store')

  const recorded = await mounted(page, ['shop', 'react', 'who'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(recorded.filter((event) => event.island !== 'who').every((event) => event.hydrated === true)).toBe(true)
  // The server's nodes kept: Vue hydrated the element and left its content to the island runtime
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll('mariner-island')].map(
        (island) =>
          (window as unknown as { first: Record<string, Element> }).first[island.id] === island.firstElementChild,
      ),
    ),
  ).toEqual([true, true, true])
  expect(consoleOf(page)).toEqual([])

  await expect(page.locator('#shop .greeting')).toHaveText('runtime cargo Ada')
  await expect(page.locator('#react label')).toContainText('Hello inline cargo')
  // The cargo the page gave: no run
  await expect(page.locator('#who .who')).toHaveText('Ada <the app>')
  await expect(page.locator('main > #between')).toHaveText('the app')
  // Pinned to its release, served by Nuxt's server (root-relative)
  expect(await page.locator('#shop').getAttribute('src')).toMatch(
    new RegExp(`^${ROOT}/vue-shop/navigator-[\\w-]+\\.js$`),
  )
  expect(navigators).toEqual([])
  // The head parts in <head> (useHead), still there once Vue hydrated: one stylesheet and one cargo script per app
  for (const app of ['vue-shop', 'react-app', 'page-ssr']) {
    await expect(page.locator(`head script[data-mariner="cargo"][data-app="${app}"]`)).toHaveCount(1)
  }
  await expect(page.locator('head link[data-mariner-css="vue-shop"]')).toHaveCount(1)
  await expect(page.locator('head link[data-mariner-css="react-app"]')).toHaveCount(1)
  await expect(page.locator(`head script[type="module"][src="${ROOT}/mariner-island.js"]`)).toHaveCount(1)
  await expect(page.locator('#shop .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
  await expect(page.locator('mariner-island style')).toHaveCount(0)
  expect(cargoData).toEqual([])
  // Nuxt's payload carries the islands' attributes, never their HTML
  const payload = JSON.stringify(JSON.parse((await page.locator('#__NUXT_DATA__').textContent())!))
  expect(payload).toContain(`${ROOT}/vue-shop/navigator-`)
  expect(payload).not.toContain('greeting')

  await page.locator('#shop button').click()
  await expect(page.locator('#shop button')).toHaveText('clicked 1')
  // A returning visitor: no canary on these apps, no seed cookie
  expect((await response.allHeaders())['set-cookie']).toBeUndefined()
})

test('a canary: the new visitor’s seed set once with the page, its side kept over reloads', async ({ page }) => {
  const response = (await page.goto(`${APP}/canary`))!
  const headers = await response.allHeaders()
  expect(headers['set-cookie']).toMatch(/^mariner_seed=[\w-]+; Max-Age=2592000; Path=\/; SameSite=Lax; HttpOnly$/)
  expect(headers['cache-control']).toBe('no-store')
  const recorded = await mounted(page, ['canary'])
  expect(recorded).toEqual([
    { type: 'mariner-island:mount', island: 'canary', hydrated: true, message: '' } as Recorded,
  ])
  const seed = (await page.context().cookies(APP)).find((cookie) => cookie.name === 'mariner_seed')!.value
  const edition = canaryBucket(seed, 'canary-app') < 50 ? 'two' : 'one'
  for (let view = 0; view < 2; view++) {
    await expect(page.locator('#canary .code')).toHaveText(`code ${edition}`)
    await expect(page.locator('#canary .edition')).toHaveText(`edition ${edition}`)
    await expect(page.locator('#canary .cargo')).toHaveText(`cargo ${edition}`)
    const again = (await page.reload())!
    expect((await again.allHeaders())['set-cookie']).toBeUndefined()
    await mounted(page, ['canary'])
  }
  expect(consoleOf(page)).toEqual([])
})

test('a client-side navigation mounts the next page’s islands in the browser, with the release the server chose', async ({
  page,
}) => {
  const navigators = requestsEnding(page, '/navigator.js')
  await page.goto(`${APP}/`)
  await mounted(page, ['shop', 'react', 'who'])
  const src = await page.locator('#shop').getAttribute('src')
  await page.evaluate(() => Object.assign(window, { sameDocument: true }))

  await page.locator('#to-other').click()
  await expect(page).toHaveURL(`${APP}/other`)
  await mounted(page, ['shop-other'])
  // No server HTML: mounted, the app's module the one the server's render pinned (no second copy of its code)
  expect((await events(page)).find((event) => event.island === 'shop-other')?.hydrated).toBeFalsy()
  expect(await page.locator('#shop-other').getAttribute('src')).toBe(src)
  expect(await page.locator('#shop-other').getAttribute('ssr')).toBeNull()
  await expect(page.locator('#shop-other .greeting')).toHaveText('runtime cargo Bea')
  await page.locator('#shop-other button').click()
  await expect(page.locator('#shop-other button')).toHaveText('clicked 1')

  await page.locator('#to-home').click()
  await expect(page).toHaveURL(`${APP}/`)
  await expect(page.locator('#who .who')).toHaveText('Ada <the app>', { timeout: 15000 })
  await expect(page.locator('#react label')).toContainText('Hello inline cargo')
  await page.locator('#shop button').click()
  await expect(page.locator('#shop button')).toHaveText('clicked 1')
  expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true)
  expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(navigators).toEqual([])
  expect(consoleOf(page)).toEqual([])
})

test('client-only islands (ssr: false): mounted in the browser, the cargo the page gave embedded once', async ({
  page,
}) => {
  const cargoData = requestsEnding(page, '/cargo-data.js')
  await page.goto(`${APP}/client`)
  const recorded = await mounted(page, ['who', 'react'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(recorded.some((event) => event.hydrated)).toBe(false)
  for (const id of ['who', 'react']) expect(await page.locator(`#${id}`).getAttribute('ssr')).toBeNull()
  // page-ssr's cargo from the page, read in the browser
  await expect(page.locator('#who .who')).toHaveText('Bea')
  expect(await page.locator('#who .who').getAttribute('data-browser')).toBe('Bea')
  await expect(page.locator('head script[data-mariner="cargo"][data-app="page-ssr"]')).toHaveCount(1)
  await expect(page.locator('script[data-mariner="cargo"][data-app="react-app"]')).toHaveCount(0)
  // react-app's live module with its inline cargo, from Nuxt's server
  await expect(page.locator('#react label')).toContainText('Hello inline cargo')
  expect(cargoData).toEqual([])
  expect(consoleOf(page)).toEqual([])
})

test('renders over HTTP through a Mariner server’s render endpoint (no dist): hydrated with no mismatch, a canary’s seed kept', async ({
  page,
  request,
}) => {
  const HTTP_APP = `http://localhost:${NUXT_E2E.http}`
  const BUILD = `http://localhost:${SSR_E2E.port}${ROOT}`
  // Started beside the first app: its port may open a moment later
  await expect
    .poll(() =>
      request.get(`${HTTP_APP}/`).then(
        (response) => response.status(),
        () => 0,
      ),
    )
    .toBe(200)
  const cargoData = requestsEnding(page, '/cargo-data.js')
  const navigators = requestsEnding(page, '/navigator.js')
  await page.context().clearCookies()
  const response = (await page.goto(`${HTTP_APP}/`))!
  expect(response.status()).toBe(200)
  const headers = await response.allHeaders()
  expect(headers['cache-control']).toBe('no-store')
  // No canary on these apps: no seed cookie
  expect(headers['set-cookie']).toBeUndefined()

  const recorded = await mounted(page, ['shop', 'react', 'who'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(recorded.filter((event) => event.island !== 'who').every((event) => event.hydrated === true)).toBe(true)
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll('mariner-island')].map(
        (island) =>
          (window as unknown as { first: Record<string, Element> }).first[island.id] === island.firstElementChild,
      ),
    ),
  ).toEqual([true, true, true])
  expect(consoleOf(page)).toEqual([])

  await expect(page.locator('#shop .greeting')).toHaveText('runtime cargo Ada')
  await expect(page.locator('#react label')).toContainText('Hello inline cargo')
  await expect(page.locator('#who .who')).toHaveText('Ada <the app>')
  // Pinned by the endpoint, on the Mariner server's origin; the runtime from there too
  expect(await page.locator('#shop').getAttribute('src')).toMatch(
    new RegExp(`^${BUILD}/vue-shop/navigator-[\\w-]+\\.js$`),
  )
  expect(navigators).toEqual([])
  await expect(page.locator(`head script[type="module"][src="${BUILD}/mariner-island.js"]`)).toHaveCount(1)
  for (const app of ['vue-shop', 'react-app', 'page-ssr']) {
    await expect(page.locator(`head script[data-mariner="cargo"][data-app="${app}"]`)).toHaveCount(1)
  }
  await expect(page.locator('head link[data-mariner-css="vue-shop"]')).toHaveCount(1)
  await expect(page.locator('#shop .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
  expect(cargoData).toEqual([])
  await page.locator('#shop button').click()
  await expect(page.locator('#shop button')).toHaveText('clicked 1')

  // A canary: the seed the endpoint drew set with the page, the visitor's cookie forwarded after, the side kept
  const canary = (await page.goto(`${HTTP_APP}/canary`))!
  expect((await canary.allHeaders())['set-cookie']).toMatch(
    /^mariner_seed=[\w-]+; Max-Age=2592000; Path=\/; SameSite=Lax; HttpOnly$/,
  )
  const seed = (await page.context().cookies(HTTP_APP)).find((cookie) => cookie.name === 'mariner_seed')!.value
  const edition = canaryBucket(seed, 'canary-app') < 50 ? 'two' : 'one'
  for (let view = 0; view < 2; view++) {
    await mounted(page, ['canary'])
    await expect(page.locator('#canary .code')).toHaveText(`code ${edition}`)
    await expect(page.locator('#canary .cargo')).toHaveText(`cargo ${edition}`)
    const again = (await page.reload())!
    expect((await again.allHeaders())['set-cookie']).toBeUndefined()
  }
  expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(consoleOf(page)).toEqual([])
})
