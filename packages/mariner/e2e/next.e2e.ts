import type { Page } from '@playwright/test'
import { NEXT_E2E, SSR_E2E } from './ssr-workspace'
import { test, expect } from './setup'

// `mariner-fe/next` (server rendering, experimental) in Chromium: a Next.js app (e2e/next-entry.ts, port 4914) whose
// Server Components and Pages Router page render islands of the ssr project's build in Next's own process, with the
// built package (the build served on 4901): the head hoisted, a page streamed through Suspense, a strict CSP, client
// navigations, the Pages Router, the seed cookie from the app's proxy; and the same page over HTTP, through 4901's
// render endpoint, in Node's runtime and in the edge runtime

const APP = `http://localhost:${NEXT_E2E.port}`
const BUILD = `http://localhost:${SSR_E2E.port}/${SSR_E2E.rootBase}`

type Recorded = {
  type: string
  island: string | null
  phase?: string
  info?: string
  hydrated?: boolean
  message: string
}

// Every page records the islands' events and the CSP's violations from its first script (an init script: the CSP
// does not apply), and the time each island started and the document was parsed
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const recorded: Recorded[] = []
    const times: Record<string, number> = {}
    Object.assign(window, { events: recorded, times, violations: [] as string[] })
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
          if (type === 'mariner-island:mount' && island) times[island.id] = performance.now()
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
    document.addEventListener('DOMContentLoaded', () => (times.parsed = performance.now()))
    addEventListener('securitypolicyviolation', (event) =>
      (window as unknown as { violations: string[] }).violations.push(`${event.violatedDirective} ${event.blockedURI}`),
    )
  })
})

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${APP}/`)
  if (!response.ok()) throw new Error(`${APP} is not served: build mariner-fe (pnpm build in packages/mariner)`)
})

const events = (page: Page) => page.evaluate(() => (window as unknown as { events: Recorded[] }).events)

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

test('renders a Server Component’s islands in Next’s process: hydrated with no error, the head hoisted, a seed for a new visitor', async ({
  page,
  context,
}) => {
  const cargoData = requestsEnding(page, '/cargo-data.js')
  const response = (await page.goto(`${APP}/`))!
  expect(response.status()).toBe(200)
  const headers = await response.allHeaders()
  // A dynamic page (the islands read the request's headers); the proxy gave the new visitor its seed
  expect(headers['cache-control']).toContain('no-store')
  expect(headers['set-cookie']).toMatch(/^mariner_seed=[\w-]+; Max-Age=2592000; Path=\/; SameSite=Lax; HttpOnly$/)

  const recorded = await mounted(page, ['shop', 'react', 'who'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  // The server's HTML hydrated (page-ssr is plain JavaScript: its own hydrate)
  expect(recorded.filter((event) => event.island !== 'who').every((event) => event.hydrated === true)).toBe(true)

  await expect(page.locator('#shop .greeting')).toHaveText('runtime cargo Ada')
  await expect(page.locator('#react label')).toContainText('Hello inline cargo')
  // The cargo the page gave: no run
  await expect(page.locator('#who .who')).toHaveText('Ada <the app>')
  await expect(page.locator('main > #between')).toHaveText('the app')
  // Pinned to its release, on the build's origin
  expect(await page.locator('#shop').getAttribute('src')).toMatch(
    new RegExp(`^${BUILD}/vue-shop/navigator-[\\w-]+\\.js$`),
  )
  // React hoisted the stylesheets (one per app) and the runtime into <head>; the cargo scripts beside the islands
  await expect(page.locator('head link[data-mariner-css="vue-shop"][data-precedence="mariner"]')).toHaveCount(1)
  await expect(page.locator('head link[data-mariner-css="react-app"]')).toHaveCount(1)
  await expect(page.locator(`head script[type="module"][src="${BUILD}/mariner-island.js"]`)).toHaveCount(1)
  await expect(page.locator('#shop .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
  await expect(page.locator('style')).toHaveCount(0)
  for (const app of ['vue-shop', 'react-app', 'page-ssr']) {
    await expect(page.locator(`main script[data-mariner="cargo"][data-app="${app}"]`)).toHaveCount(1)
  }
  expect(cargoData).toEqual([])

  await page.locator('#shop button').click()
  await expect(page.locator('#shop button')).toHaveText('clicked 1')

  // A returning visitor keeps the seed: none set again
  expect((await context.cookies()).some((cookie) => cookie.name === 'mariner_seed')).toBe(true)
  const again = (await page.goto(`${APP}/`))!
  expect((await again.allHeaders())['set-cookie']).toBeUndefined()
})

test('streams through Suspense: the shell’s island starts before the boundary comes, the boundary’s with its app’s second call', async ({
  page,
}) => {
  const cargoData = requestsEnding(page, '/cargo-data.js')
  await page.goto(`${APP}/streamed`)
  const recorded = await mounted(page, ['shop', 'react', 'shop-late'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(recorded.every((event) => event.hydrated === true)).toBe(true)

  // The shell's island hydrated while the boundary was held (1.2 s), before the document was parsed
  const times = await page.evaluate(() => (window as unknown as { times: Record<string, number> }).times)
  expect(times.shop).toBeLessThan(times.parsed!)
  expect(times.shop).toBeLessThan(times['shop-late']!)
  await expect(page.locator('#waiting')).toHaveCount(0)

  await expect(page.locator('#shop-late .greeting')).toHaveText('runtime cargo Bea')
  await expect(page.locator('#react label')).toContainText('Hello inline cargo')
  // vue-shop's second call carried the first's context: its cargo and stylesheet once
  await expect(page.locator('script[data-mariner="cargo"][data-app="vue-shop"]')).toHaveCount(1)
  await expect(page.locator('head link[data-mariner-css="vue-shop"]')).toHaveCount(1)
  await expect(page.locator('#shop-late .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
  expect(await page.locator('#shop-late').getAttribute('src')).toBe(await page.locator('#shop').getAttribute('src'))
  expect(cargoData).toEqual([])
  await page.locator('#shop-late button').click()
  await expect(page.locator('#shop-late button')).toHaveText('clicked 1')
})

test('takes the page’s nonce under a strict CSP: the runtime and the stylesheets carry it, no violation', async ({
  page,
}) => {
  const response = (await page.goto(`${APP}/csp`))!
  expect((await response.allHeaders())['content-security-policy']).toContain("'nonce-e2e-next'")
  const recorded = await mounted(page, ['shop', 'react', 'who'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  // The browser hides a nonce from the attribute once the element is in the document: its property keeps it
  expect(
    await page
      .locator(`head script[src="${BUILD}/mariner-island.js"]`)
      .evaluate((script) => (script as HTMLScriptElement).nonce),
  ).toBe('e2e-next')
  expect(
    await page.locator('head link[data-mariner-css="vue-shop"]').evaluate((link) => (link as HTMLLinkElement).nonce),
  ).toBe('e2e-next')
  await expect(page.locator('#shop .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
  await page.locator('#shop button').click()
  await expect(page.locator('#shop button')).toHaveText('clicked 1')
  expect(await page.evaluate(() => (window as unknown as { violations: string[] }).violations)).toEqual([])
})

test('a client navigation renders the next page’s islands too: each starts in place, interactive', async ({ page }) => {
  await page.goto(`${APP}/`)
  await mounted(page, ['shop', 'react', 'who'])
  await page.evaluate(() => Object.assign(window, { sameDocument: true }))

  await page.locator('#to-streamed').click()
  await expect(page).toHaveURL(`${APP}/streamed`)
  await expect(page.locator('#shop-late .greeting')).toHaveText('runtime cargo Bea', { timeout: 15000 })
  await expect(page.locator('#who')).toHaveCount(0)
  await page.locator('#shop-late button').click()
  await expect(page.locator('#shop-late button')).toHaveText('clicked 1')

  await page.locator('#to-home').click()
  await expect(page).toHaveURL(`${APP}/`)
  await expect(page.locator('#who .who')).toHaveText('Ada <the app>', { timeout: 15000 })
  await page.locator('#shop button').click()
  await expect(page.locator('#shop button')).toHaveText('clicked 1')
  // No page load: the same document
  expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true)
  // The browser's apps keep the first page view's cargo (vue-shop's and react-app's count their runs): a hydration
  // finding the new render's other count is a mismatch the app recovers from, never another failure
  const failures = (await events(page)).filter(
    (event) => event.type !== 'mariner-island:mount' && !(event.phase === 'hydrate' && event.info === 'mismatch'),
  )
  expect(failures).toEqual([])
})

test('renders a Pages Router page in getServerSideProps: hydrated, the cargo given, a client-only island mounted', async ({
  page,
}) => {
  const cargoData = requestsEnding(page, '/cargo-data.js')
  const response = (await page.goto(`${APP}/legacy`))!
  expect(response.status()).toBe(200)
  const recorded = await mounted(page, ['shop', 'who', 'react'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(recorded.find((event) => event.island === 'shop')?.hydrated).toBe(true)
  // The client-only island: no server HTML, its live module
  expect(recorded.find((event) => event.island === 'react')?.hydrated).toBeFalsy()
  expect(await page.locator('#react').getAttribute('ssr')).toBeNull()

  await expect(page.locator('#shop .greeting')).toHaveText('runtime cargo Ada')
  await expect(page.locator('#who .who')).toHaveText('Ada <the app>')
  await expect(page.locator('#react label')).toContainText('Hello inline cargo')
  // The Pages Router renders its body apart from <head>: React puts the stylesheets at its start
  await expect(page.locator('link[data-mariner-css="vue-shop"]')).toHaveCount(1)
  await expect(page.locator('#shop .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
  await expect(page.locator('script[data-mariner="cargo"][data-app="vue-shop"]')).toHaveCount(1)
  expect(cargoData).toEqual([])
  await page.locator('#shop button').click()
  await expect(page.locator('#shop button')).toHaveText('clicked 1')
})

test('renders over HTTP through a Mariner server’s render endpoint, in Node’s runtime and the edge runtime: hydrated with no error', async ({
  page,
}) => {
  const cargoData = requestsEnding(page, '/cargo-data.js')
  for (const path of ['/http', '/edge']) {
    const response = (await page.goto(`${APP}${path}`))!
    expect(response.status()).toBe(200)
    // The edge runtime's page says so
    expect((await response.allHeaders())['x-edge-runtime']).toBe(path === '/edge' ? '1' : undefined)
    const recorded = await mounted(page, ['shop', 'react', 'who'])
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    // The endpoint's HTML hydrated (page-ssr is plain JavaScript: its own hydrate)
    expect(recorded.filter((event) => event.island !== 'who').every((event) => event.hydrated === true)).toBe(true)
    await expect(page.locator('#shop .greeting')).toHaveText('runtime cargo Ada')
    await expect(page.locator('#react label')).toContainText('Hello inline cargo')
    // The page's cargo went with the call: no run there, one script
    await expect(page.locator('#who .who')).toHaveText('Ada <the app>')
    expect(await page.locator('#shop').getAttribute('src')).toMatch(
      new RegExp(`^${BUILD}/vue-shop/navigator-[\\w-]+\\.js$`),
    )
    await expect(page.locator('head link[data-mariner-css="vue-shop"][data-precedence="mariner"]')).toHaveCount(1)
    await expect(page.locator('#shop .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
    await expect(page.locator('style')).toHaveCount(0)
    for (const app of ['vue-shop', 'react-app', 'page-ssr']) {
      await expect(page.locator(`main script[data-mariner="cargo"][data-app="${app}"]`)).toHaveCount(1)
    }
    await page.locator('#shop button').click()
    await expect(page.locator('#shop button')).toHaveText('clicked 1')
  }
  expect(cargoData).toEqual([])
})
