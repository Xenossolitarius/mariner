import type { Page } from '@playwright/test'
import { canaryBucket } from '../src/server/releases/choice'
import { NUXT5_E2E, NUXT_E2E, SSR_E2E } from './ssr-workspace'
import { test, expect } from './setup'

// `mariner-fe/nuxt` (server rendering, experimental) in Chromium: a Nuxt 4 app (e2e/nuxt-entry.ts, port 4915) whose
// pages render islands of the ssr project's build with `<MarinerIsland>` in Nuxt's own process, with the built package,
// and serve the build's files under /e2e-ssr/: hydrated with no mismatch, the head through useHead, the payload without
// the islands' HTML, the seed cookie of a canary, client-side navigations, client-only islands; a second app (4916)
// rendering the same page over HTTP, through 4901's render endpoint; and `nuxt dev` (4918) rendering through the running
// `sail dev`. Then the same on Nuxt 5 (4919, 4920, 4923: Nitro 3, h3 2), its first app rendering in a render thread

/** Each Nuxt's apps (a test's title says which) */
const VERSIONS = [
  { nuxt: '', ports: NUXT_E2E },
  { nuxt: ' (Nuxt 5)', ports: NUXT5_E2E },
].map(({ nuxt, ports }) => ({
  nuxt,
  APP: `http://localhost:${ports.port}`,
  HTTP_APP: `http://localhost:${ports.http}`,
  DEV_APP: `http://localhost:${ports.dev}`,
}))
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
  for (const { APP } of VERSIONS) {
    // Started one after the other: a port may open a moment later
    await expect
      .poll(
        () =>
          request.get(`${APP}/`).then(
            (response) => response.status(),
            () => 0,
          ),
        { message: `${APP} is not served: build mariner-fe (pnpm build in packages/mariner)` },
      )
      .toBe(200)
  }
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

/**
 * Nuxt's own app hydrated: until then a `<NuxtLink>` is a plain link, and a click loads the page. The islands do not
 * wait for it
 */
const nuxtHydrated = (page: Page) =>
  page.waitForFunction(
    () => (window as unknown as { useNuxtApp?: () => { isHydrating?: boolean } }).useNuxtApp?.().isHydrating === false,
  )

/** The page's requests whose path ends with `suffix` */
const requestsEnding = (page: Page, suffix: string) => {
  const urls: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith(suffix)) urls.push(request.url())
  })
  return urls
}

const SAIL_DEV = `http://localhost:${SSR_E2E.dev}/${SSR_E2E.rootBase}`

/**
 * Both dev pages loaded once in a page of their own until their islands mount: a dev server's dependency optimizer may
 * find more on a first load and reload the page (Nuxt's, or the apps' Vite servers in sail dev), which under the whole
 * suite's load came during the checked client-side navigation
 */
const warmDev = async (page: Page, DEV_APP: string) => {
  const warm = await page.context().newPage()
  await expect(async () => {
    await warm.goto(`${DEV_APP}/dev`)
    await expect(warm.locator('#shop .greeting')).toBeVisible({ timeout: 5000 })
    await expect(warm.locator('#react label')).toBeVisible({ timeout: 5000 })
    await warm.goto(`${DEV_APP}/dev/next`)
    await expect(warm.locator('#shop-2 .greeting')).toBeVisible({ timeout: 5000 })
    await expect(warm.locator('#react-2 label')).toBeVisible({ timeout: 5000 })
  }).toPass({ timeout: 60000 })
  await warm.close()
}

for (const { nuxt, APP, HTTP_APP, DEV_APP } of VERSIONS) {
  test(`renders a page’s islands in Nuxt’s process: hydrated with no mismatch, the head through useHead, the build served${nuxt}`, async ({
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

  test(`a canary: the new visitor’s seed set once with the page, its side kept over reloads${nuxt}`, async ({
    page,
  }) => {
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

  test(`a client-side navigation mounts the next page’s islands in the browser, with the release the server chose${nuxt}`, async ({
    page,
  }) => {
    const navigators = requestsEnding(page, '/navigator.js')
    await page.goto(`${APP}/`)
    await mounted(page, ['shop', 'react', 'who'])
    const src = await page.locator('#shop').getAttribute('src')
    await nuxtHydrated(page)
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

  test(`answers an island’s redirect as the page’s (islandRedirects): a 302 on the first load, its route in the browser${nuxt}`, async ({
    page,
    request,
  }) => {
    const answer = await request.get(`${APP}/routed/gone`, { maxRedirects: 0 })
    expect(answer.status()).toBe(302)
    expect(answer.headers().location).toBe('/routed/orders')
    expect(answer.headers()['cache-control']).toBe('no-store')

    const response = (await page.goto(`${APP}/routed/gone`))!
    expect(response.url()).toBe(`${APP}/routed/orders`)
    const recorded = await mounted(page, ['orders'])
    expect(recorded).toEqual([expect.objectContaining({ type: 'mariner-island:mount', hydrated: true })])
    await expect(page.locator('#orders .orders-count')).toHaveText('3 orders')
    expect(consoleOf(page)).toEqual([])
  })

  test(`client-only islands (ssr: false): mounted in the browser, the cargo the page gave embedded once${nuxt}`, async ({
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

  test(`renders over HTTP through a Mariner server’s render endpoint (no dist): hydrated with no mismatch, a canary’s seed kept${nuxt}`, async ({
    page,
    request,
  }) => {
    const BUILD = `http://localhost:${SSR_E2E.port}${ROOT}`
    // Started beside the other apps: its port may open a moment later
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

  test(`in nuxt dev, the islands render from the apps’ sources through the running sail dev: hydrated, then mounted by a client-side navigation${nuxt}`, async ({
    page,
  }) => {
    // A cold dev server: the warm-up may take a while
    test.slow()
    await warmDev(page, DEV_APP)
    const cargoData = requestsEnding(page, '/cargo-data.js')
    await page.goto(`${DEV_APP}/dev`)
    const recorded = await mounted(page, ['shop', 'react'])
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.every((event) => event.hydrated === true)).toBe(true)
    // sail dev's code (the apps' navigator.js, no release) and its importmap.js first in <head>, which loads the island
    // runtime after its map and React's refresh preamble
    expect(await page.locator('#shop').getAttribute('src')).toBe(`${SAIL_DEV}/vue-shop/navigator.js`)
    expect(await page.locator('#react').getAttribute('src')).toBe(`${SAIL_DEV}/react-app/navigator.js`)
    await expect(page.locator(`head script[src="${SAIL_DEV}/importmap.js?island"]`)).toHaveCount(1)
    await expect(page.locator(`script[src$="/mariner-island.js"]`)).toHaveCount(0)
    // The cargo the page gave: no run in sail dev
    await expect(page.locator('#shop .greeting')).toHaveText('dev cargo Ada')
    await expect(page.locator('#react label')).toContainText('Hello dev cargo')
    await expect(page.locator('#shop .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
    await page.locator('#shop button').click()
    await expect(page.locator('#shop button')).toHaveText('clicked 1')

    // A client-side navigation: the next page's islands mounted in the browser with sail dev's code
    await nuxtHydrated(page)
    await page.evaluate(() => Object.assign(window, { sameDocument: true }))
    await page.locator('#to-dev-next').click()
    await expect(page).toHaveURL(`${DEV_APP}/dev/next`)
    await mounted(page, ['shop-2', 'react-2'])
    expect(await page.locator('#shop-2').getAttribute('src')).toBe(`${SAIL_DEV}/vue-shop/navigator.js`)
    await expect(page.locator('#shop-2 .greeting')).toHaveText('dev cargo Bea')
    await expect(page.locator('#react-2 label')).toContainText('Hi dev cargo')
    await page.locator('#shop-2 button').click()
    await expect(page.locator('#shop-2 button')).toHaveText('clicked 1')
    expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(consoleOf(page).filter((line) => /hydrat|mismatch|error/i.test(line))).toEqual([])
    expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true)
    expect(cargoData).toEqual([])
  })
}

test('renders in a render thread of Nuxt’s process: its script traced into the output (Nuxt 5)', async ({
  request,
}) => {
  const { APP } = VERSIONS[1]!
  const html = await (await request.get(`${APP}/`)).text()
  expect(html).toContain('runtime cargo Ada')
  // The thread that rendered it, still running: without its script the main thread renders, with a warning
  expect(await (await request.get(`${APP}/threads`)).json()).toEqual({ online: 1, ended: 0 })
})
