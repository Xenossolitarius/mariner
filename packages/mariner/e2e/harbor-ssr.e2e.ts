import type { Page, Response } from '@playwright/test'
import { test, expect } from '@playwright/test'

/**
 * Harbor rendered on the server (experimental): `playground/client/harbor/ssr.mjs`, Mariner in front of Harbor's page
 * as a site with a backend puts it (the Proxy guide). The site serves the page with every island `ssr` and Mariner's
 * root at `/harbor/`; Mariner answers every page on the way through, each island's HTML rendered by its app: `catalog`
 * (Vue, vue-router), `orders` (React, React Router with loaders), `help` (Vue, `defineRoutes`), `header` and `promo`
 * (plain TypeScript, their own `render` and `hydrate`) and `chaos` (React, breaks on purpose).
 *
 * Against a build (`sail serve --proxy` on :4941, the site on :4942: the fleet built into `playground/dist/harbor`,
 * production) and against the sources (`--dev`: `sail dev --proxy` on :4943, the site on :4944, development, where
 * Vue and React report every mismatch). The client-only page, the showcase and the screenshot are `harbor.e2e.ts`'s
 */

type Target = { label: string; origin: string; dev: boolean }

const SERVED: Target = { label: 'a build behind sail serve --proxy', origin: 'http://localhost:4941', dev: false }
const DEV: Target = { label: 'the sources behind sail dev --proxy', origin: 'http://localhost:4943', dev: true }

type Recorded = { starts: string[]; errors: string[]; first: Record<string, Element | undefined> }

/**
 * Records, from the document's start: each island's start (`mariner-island:mount`: `{name} hydrated` or
 * `{name} mounted`), the errors (`mariner:error` and `mariner-island:error`, with the phase, and a hydration's `info`: `mismatch`), and each
 * island's first element as parsed but its scripts (once the document is parsed, before the deferred and module
 * scripts run: the server's nodes, which hydration keeps; the header's and chaos's props script the runtime removes)
 */
const record = () => {
  const recorded: Recorded = { starts: [], errors: [], first: {} }
  Object.assign(window, { harborSsr: recorded })
  document.addEventListener('readystatechange', () => {
    if (document.readyState !== 'interactive') return
    for (const island of document.querySelectorAll('mariner-island'))
      recorded.first[island.getAttribute('name') ?? ''] = [...island.children].find(
        (child) => child.localName !== 'script',
      )
  })
  window.addEventListener('mariner-island:mount', (event) => {
    const { name, hydrated } = (event as CustomEvent<{ name: string; hydrated?: boolean }>).detail
    recorded.starts.push(`${name} ${hydrated ? 'hydrated' : 'mounted'}`)
  })
  for (const type of ['mariner:error', 'mariner-island:error']) {
    window.addEventListener(type, (event) => {
      const detail = (
        event as CustomEvent<{ app?: string; name?: string; phase: string; info?: unknown; error: unknown }>
      ).detail
      const message = detail.error instanceof Error ? detail.error.message : String(detail.error)
      recorded.errors.push(
        `${type} ${detail.app ?? detail.name} ${detail.phase}${detail.phase === 'hydrate' && typeof detail.info === 'string' ? ` ${detail.info}` : ''}: ${message}`,
      )
    })
  }
}

const recorded = (page: Page) => page.evaluate(() => (window as unknown as { harborSsr: Recorded }).harborSsr)

/** The islands whose first element (but their scripts) is still the one the server sent */
const keptNodes = (page: Page) =>
  page.evaluate(() => {
    const { first } = (window as unknown as { harborSsr: Recorded }).harborSsr
    return [...document.querySelectorAll('mariner-island')]
      .filter((island) => {
        const parsed = first[island.getAttribute('name') ?? '']
        return parsed && [...island.children].find((child) => child.localName !== 'script') === parsed
      })
      .map((island) => island.getAttribute('name') ?? '')
      .sort()
  })

/** Uncaught errors, console errors and warnings, answers of 400 or more: what went wrong so far */
const problemsOf = (page: Page) => {
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning')
      problems.push(`${message.type()}: ${message.text()}`)
  })
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`)
  })
  return () => problems
}

/** The islands above the fold, each started once a page loaded (chaos waits to scroll into view) */
const ABOVE = ['catalog', 'header', 'help', 'orders', 'promo']

/** Opens a path of the shop and waits until the islands above the fold started and the panel is drawn */
const open = async (page: Page, target: Target, path: string): Promise<Response> => {
  await page.context().addInitScript(record)
  const response = await page.goto(`${target.origin}${path}`)
  await settled(page)
  return response!
}

const settled = async (page: Page) => {
  await expect
    .poll(async () => [...new Set((await recorded(page)).starts.map((start) => start.split(' ')[0]))].sort(), {
      timeout: 30000,
    })
    .toEqual(ABOVE)
  await expect(page.locator('#under-the-hood[data-ready]')).toBeAttached()
}

const island = (page: Page, name: string) => page.locator(`mariner-island[name="${name}"]`)
const heading = (page: Page, name: string) => island(page, name).locator('h1')
const badge = (page: Page) => island(page, 'header').getByTestId('cart-badge')
const headerLink = (page: Page, name: string) => island(page, 'header').getByRole('link', { name, exact: true })
const add = (page: Page, product: string) =>
  island(page, 'catalog')
    .getByRole('button', { name: `Add to cart: ${product}` })
    .click()
const loadsState = (page: Page, name: string) =>
  page
    .locator('#under-the-hood section[aria-labelledby="hood-loads"] tbody tr')
    .filter({ has: page.locator(`th code:text-is("${name}")`) })
    .locator('.hood-state')

/** The island tag the server wrote for an app: `ssr`, and its module (a build's pinned release, dev's navigator.js) */
const islandTag = (target: Target, name: string) =>
  new RegExp(
    `<mariner-island ssr name="${name}"[^>]*src="${
      target.dev ? `${target.origin}/harbor/${name}/navigator\\.js` : `/harbor/${name}/navigator-[\\w-]+\\.js`
    }"[^>]*>`,
  )

/** What breaking chaos logs (React's and the island's report of it): expected, never anything else */
const CHAOS_LOGS = /rogue wave|capsized|The above error occurred|\[mariner-island\] chaos|%o/

for (const target of [SERVED, DEV]) {
  test.describe(`Harbor rendered on the server — ${target.label}`, () => {
    test.describe.configure({ timeout: 60000 })

    test('the first answer holds every app’s HTML, stylesheet and state; each island hydrates it in place, no mismatch', async ({
      page,
    }) => {
      const problems = problemsOf(page)
      const requests: string[] = []
      page.on('request', (request) => requests.push(request.url()))
      const response = await open(page, target, '/catalog')
      const html = await response.text()
      // Per-request cargo or a dev render: never stored; a build's page may be kept, keyed by the visitor's cookie
      expect(response.headers()['cache-control']).toBe(target.dev ? 'no-store' : 'no-cache')
      if (!target.dev) expect(response.headers()['vary']).toBe('Cookie')
      for (const name of [...ABOVE, 'chaos']) expect(html).toMatch(islandTag(target, name))
      // Each app's HTML, as the visitor sees it before any script runs
      expect(html).toContain('<h1>Catalog</h1>')
      expect(html).toContain('Compass')
      expect(html).toContain('<span class="harbor-header-name">Harbor</span>')
      expect(html).toContain('>promo v1</span>')
      expect(html).toContain('Rough seas')
      // The header's current section and its cart, empty on the server (the cart is the tab's own sessionStorage)
      expect(html).toMatch(/<a class="harbor-header-link" href="\/catalog" aria-current="page">Catalog<\/a>/)
      expect(html).toMatch(/data-testid="cart-badge"[^>]*data-count="0"/)
      // The head: each app's stylesheet, and its Lighthouse state for the hydration
      const head = html.slice(0, html.indexOf('</head>'))
      for (const name of ['catalog', 'header', 'orders', 'help', 'promo', 'chaos'])
        expect(head).toMatch(new RegExp(`<link rel="stylesheet" href="[^"]+" data-mariner-css="${name}"`))
      expect(head).toContain('data-mariner="lighthouse" data-app="catalog"')

      // Orders renders nothing at the catalog's URL: no HTML to hydrate, it mounts
      expect((await recorded(page)).starts.sort()).toEqual([
        'catalog hydrated',
        'header hydrated',
        'help hydrated',
        'orders mounted',
        'promo hydrated',
      ])
      expect(await keptNodes(page)).toEqual(expect.arrayContaining(['catalog', 'header', 'promo']))
      await expect(loadsState(page, 'catalog')).toHaveText('hydrated')
      await expect(loadsState(page, 'orders')).toHaveText('mounted')
      await expect(loadsState(page, 'chaos')).toHaveText('waits to scroll into view')
      // Dev: Vite's stylesheets take over from the server's once the app started; a build keeps its file
      await expect(page.locator('link[data-mariner-css="catalog"]')).toHaveCount(target.dev ? 0 : 1)
      if (!target.dev) {
        // The pinned releases' modules, never navigator.js
        expect(requests.filter((url) => url.endsWith('/navigator.js'))).toEqual([])
      }

      // Interactive: the catalog's add reaches the header's badge
      await add(page, 'Compass')
      await expect(badge(page)).toHaveText('1')
      await expect(island(page, 'catalog').locator('[data-product="compass"]').getByTestId('in-cart')).toHaveText(
        '1 in cart',
      )
      // One page router under the three: the header's link is a same-document navigation
      await headerLink(page, 'Help').click()
      await expect(page).toHaveURL(`${target.origin}/help`)
      await expect(heading(page, 'help')).toHaveText('Help')
      await expect(island(page, 'catalog').locator('> *')).toHaveCount(0)
      expect((await recorded(page)).starts).toHaveLength(5)
      expect((await recorded(page)).errors).toEqual([])
      expect(problems()).toEqual([])
    })

    test('a deep order URL: its loader ran on the server, help’s line follows orders’ route, every island hydrates', async ({
      page,
    }) => {
      const problems = problemsOf(page)
      const response = await open(page, target, '/orders/1')
      const html = await response.text()
      // A loader ran for the page view: its answer is never stored
      expect(response.headers()['cache-control']).toBe('no-store')
      // React's text nodes apart, as it writes them for the hydration
      expect(html).toContain('<h1>Order <!-- -->1</h1>')
      expect(html).toContain('Delivered')
      // help renders one line at another app's URL, from useHelm('orders:order') on the server
      expect(html).toContain('Waiting for order 1?')
      expect(html).toMatch(/<a class="harbor-header-link" href="\/orders" aria-current="page">Orders<\/a>/)

      expect((await recorded(page)).starts.sort()).toEqual(ABOVE.map((name) => `${name} hydrated`))
      expect(await keptNodes(page)).toEqual(expect.arrayContaining(['header', 'help', 'orders', 'promo']))
      await expect(heading(page, 'orders')).toHaveText('Order 1')
      await expect(island(page, 'orders').getByTestId('order-status')).toHaveText('Delivered')
      await expect(island(page, 'help').getByTestId('order-help')).toContainText('Waiting for order 1?')

      // React Router's link to the catalog's item, then back
      await island(page, 'orders').getByRole('link', { name: 'Compass' }).first().click()
      await expect(page).toHaveURL(`${target.origin}/catalog/compass`)
      await expect(heading(page, 'catalog')).toHaveText('Compass')
      await page.goBack()
      await expect(heading(page, 'orders')).toHaveText('Order 1')
      expect((await recorded(page)).errors).toEqual([])
      expect(problems()).toEqual([])
    })

    test('the cart and a placed order are the tab’s: the server renders an empty cart, the browser its own, no mismatch', async ({
      page,
    }) => {
      const problems = problemsOf(page)
      page.on('dialog', (dialog) => void dialog.accept())
      await open(page, target, '/catalog')
      await add(page, 'Compass')
      await add(page, 'Lantern')
      await expect(badge(page)).toHaveText('2')

      // A page load of the cart: the server has no cart (persisted beacons are undefined there), the hydration starts
      // from what the server rendered and the tab's cart follows at once
      const response = await page.goto(`${target.origin}/orders/cart`)
      const html = await response!.text()
      expect(html).toMatch(/data-testid="cart-badge"[^>]*data-count="0"/)
      await settled(page)
      await expect(badge(page)).toHaveText('2')
      await expect(island(page, 'orders').locator('[data-line="compass"]')).toBeVisible()
      await expect(island(page, 'orders').locator('[data-line="lantern"]')).toBeVisible()
      expect((await recorded(page)).starts.sort()).toEqual(ABOVE.map((name) => `${name} hydrated`))

      // The checkout, and an order placed in this tab
      await island(page, 'orders').getByRole('link', { name: 'Checkout' }).click()
      await expect(heading(page, 'orders')).toHaveText('Checkout')
      await island(page, 'orders').getByLabel('Name on the order').fill('Ada Lovelace')
      await island(page, 'orders').getByLabel('Port of delivery').selectOption('lisbon')
      await island(page, 'orders').getByRole('button', { name: 'Place order' }).click()
      await expect(page).toHaveURL(`${target.origin}/orders/H1001`)
      await expect(heading(page, 'orders')).toHaveText('Order H1001')

      // A reload: the server cannot know the tab's order (its loader finds none); the browser's loader runs again
      // once hydrated and finds it in sessionStorage
      await page.reload()
      await settled(page)
      await expect(heading(page, 'orders')).toHaveText('Order H1001')
      await expect(island(page, 'orders').getByTestId('order-status')).toHaveText('Being packed')
      await expect(badge(page)).toHaveText('0')
      expect((await recorded(page)).errors).toEqual([])
      expect(problems()).toEqual([])
    })

    test('chaos hydrates as it scrolls into view, breaks alone, and a relaunch hydrates the server’s HTML again', async ({
      page,
    }) => {
      const problems = problemsOf(page)
      await open(page, target, '/catalog')
      await page.locator('#harbor-chaos').scrollIntoViewIfNeeded()
      const chaos = island(page, 'chaos')
      await expect(chaos.getByRole('button', { name: 'Ride a wave' })).toBeVisible()
      await expect.poll(async () => (await recorded(page)).starts).toContain('chaos hydrated')
      expect(await keptNodes(page)).toContain('chaos')
      await chaos.getByRole('button', { name: 'Ride a wave' }).click()
      await expect(chaos.getByTestId('waves')).toHaveText('Waves ridden: 1')

      await chaos.getByRole('button', { name: 'Break me' }).click()
      const message = 'A rogue wave capsized chaos after 1 wave'
      await expect
        .poll(async () => (await recorded(page)).errors)
        .toEqual([`mariner-island:error chaos render: ${message}`, `mariner:error chaos render: ${message}`])
      await expect(page.locator('#harbor-capsized')).toBeVisible()
      // The rest of the page never noticed
      await page.evaluate(() => scrollTo(0, 0))
      await add(page, 'Compass')
      await expect(badge(page)).toHaveText('1')

      // The page's clean copy, taken before the runtime ran, holds the server's HTML (waves at 0 before it starts):
      // it hydrates, and answers
      await page.locator('#harbor-chaos').scrollIntoViewIfNeeded()
      await page.getByRole('button', { name: 'Relaunch chaos' }).click()
      await expect
        .poll(async () => (await recorded(page)).starts.filter((start) => start.startsWith('chaos')))
        .toEqual(['chaos hydrated', 'chaos hydrated'])
      await expect(loadsState(page, 'chaos')).toHaveText('hydrated')
      await island(page, 'chaos').getByRole('button', { name: 'Ride a wave' }).click()
      await expect(island(page, 'chaos').getByTestId('waves')).toHaveText('Waves ridden: 1')
      expect(problems().filter((problem) => !CHAOS_LOGS.test(problem))).toEqual([])
      expect(problems().filter((problem) => problem.startsWith('pageerror'))).toEqual([])
    })
  })
}
