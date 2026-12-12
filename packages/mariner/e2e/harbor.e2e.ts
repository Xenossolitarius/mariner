import type { BrowserContext, Locator, Page } from '@playwright/test'
import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { pageScreenshot } from './helpers'

/**
 * Harbor, the playground's showcase fleet (`harbor`): six apps in three frameworks on one host page
 * (`playground/client/harbor/index.html`) with its Under the hood panel (`under-the-hood.js`): `catalog` (Vue,
 * vue-router; defines and owns the `harbor:cart` beacon), `orders` (React, React Router: the cart page, a checkout
 * with a loader and a leave guard, placed orders), `help` (Vue, `defineRoutes`), `header` (plain TypeScript: the
 * sections, the cart badge, a toast), `promo` (plain TypeScript, v1 and v2 by the build's env) and `chaos` (React,
 * breaks on purpose; `loading="visible"`, below the fold).
 *
 * Against `sail dev` (the page and the panel as they are on disk, routed for every document of `localhost:4182`
 * as `pnpm client:harbor` serves them: development, the map of :3000) and against the static showcase
 * (`e2e/showcase-entry.ts`: `scripts/build-showcase.mjs --site <temp dir>`, as the docs deploy it under
 * `/mariner/showcase/`, served on :4801 the way GitHub Pages serves the docs: production, `--overrides --overlay`,
 * promo v2 recorded but not live, each route's page with the HTML `sail build --prerender` wrote for its islands:
 * hydrated, where sail dev mounts them). The showcase alone: its pages as HTML, its deep links and 404 route,
 * `?mariner=promo@v2`, the overlay's releases, and the page's screenshot (`e2e/screenshots/harbor-page.jpeg`)
 */

const HARBOR = path.resolve(import.meta.dirname, '../../../playground/client/harbor')

/** The core's compatibility line: mariner-fe's major */
const CORE = `mariner-fe@${
  (
    JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../package.json'), 'utf-8')) as { version: string }
  ).version.split('.')[0]
}`

type Target = {
  label: string
  /** The page's origin */
  origin: string
  /** The page's base: Helm's, and where the shop's paths are ('' at the root) */
  base: string
  /** sail dev (development): a refused write throws, the overlay shows cargo, no releases */
  dev: boolean
}

const DEV: Target = { label: 'sail dev', origin: 'http://localhost:4182', base: '', dev: true }
const SHOWCASE: Target = {
  label: 'the static showcase',
  origin: 'http://localhost:4801',
  base: '/mariner/showcase',
  dev: false,
}

/** A URL of the shop: its path under the page's base */
const url = (target: Target, path: string) => `${target.origin}${target.base}${path}`

type Navigation = { from: string; to: string; type: string; app: string | null; ms: number }
type Reported = { type: string; app: string | null; phase: string; info?: string; message: string }
type Recorded = { mounts: string[]; navigations: Navigation[]; errors: Reported[] }

/**
 * Records, from each document's start (every page of the context, a second tab too): the islands mounted
 * (`mariner-island:mount`), Helm's navigations (`mariner-helm:navigate`) and the errors (`mariner:error`, its `info`
 * when Lighthouse's; `mariner-island:error`) in `window.harbor`. On `window`, where they all end: a tab opened by
 * `window.open` keeps the window of its first `about:blank` for the page (same origin), with the new document
 */
const recordEvents = () => {
  const recorded: Recorded = { mounts: [], navigations: [], errors: [] }
  Object.assign(window, { harbor: recorded })
  const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
  window.addEventListener('mariner-island:mount', (event) => {
    recorded.mounts.push((event as CustomEvent<{ name: string }>).detail.name)
  })
  window.addEventListener('mariner-helm:navigate', (event) => {
    const { from, to, type, app, ms } = (event as CustomEvent<Navigation>).detail
    recorded.navigations.push({ from, to, type, app, ms })
  })
  window.addEventListener('mariner:error', (event) => {
    const detail = (event as CustomEvent<{ app: string | null; phase: string; info?: string; error: unknown }>).detail
    recorded.errors.push({
      type: 'mariner:error',
      app: detail.app,
      phase: detail.phase,
      ...(detail.phase === 'lighthouse' && { info: detail.info }),
      message: messageOf(detail.error),
    })
  })
  window.addEventListener('mariner-island:error', (event) => {
    const detail = (event as CustomEvent<{ name: string; phase: string; error: unknown }>).detail
    recorded.errors.push({
      type: 'mariner-island:error',
      app: detail.name,
      phase: detail.phase,
      message: messageOf(detail.error),
    })
  })
}

/**
 * Before a page of the target opens: the events recorded, and in dev the host page and its panel for every document
 * of the page's origin (nothing serves it but the route; read per request, as they are on disk)
 */
const prepare = async (context: BrowserContext, target: Target) => {
  await context.addInitScript(recordEvents)
  if (!target.dev) return
  // Chromium takes a routed page for a public one, and asks before it reaches localhost: granted
  await context.grantPermissions(['local-network-access'])
  await context.route(
    (address) => address.origin === target.origin,
    (route) => {
      if (new URL(route.request().url()).pathname === '/under-the-hood.js')
        return route.fulfill({
          contentType: 'text/javascript; charset=utf-8',
          body: fs.readFileSync(path.join(HARBOR, 'under-the-hood.js')),
        })
      if (route.request().resourceType() === 'document')
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: fs.readFileSync(path.join(HARBOR, 'index.html')),
        })
      return route.fulfill({ status: 404 })
    },
  )
}

/** The islands above the fold: each mounted once a page has loaded (chaos waits to scroll into view) */
const ABOVE = ['catalog', 'header', 'help', 'orders', 'promo']

const recorded = (page: Page) => page.evaluate(() => (window as unknown as { harbor: Recorded }).harbor)

/** Waits until the shop is up: the islands above the fold mounted, the panel drawn */
const settled = async (page: Page) => {
  await expect
    .poll(async () => [...new Set((await recorded(page)).mounts)].filter((name) => name !== 'chaos').sort(), {
      timeout: 30000,
    })
    .toEqual(ABOVE)
  await expect(page.locator('#under-the-hood[data-ready]')).toBeAttached()
}

/** The contexts `prepare` has set up */
const prepared = new WeakSet<BrowserContext>()

/** Opens a path of the shop (its context prepared once) and waits until it is up */
const open = async (page: Page, target: Target, path: string) => {
  if (!prepared.has(page.context())) {
    prepared.add(page.context())
    await prepare(page.context(), target)
  }
  await page.goto(url(target, path))
  await settled(page)
}

/** What Chromium logs for a document answered 404 (the showcase's 404 page): checked by the answers instead */
const NOT_FOUND_LOG = 'error: Failed to load resource: the server responded with a status of 404 (Not Found)'

/**
 * The page's problems: uncaught errors, console errors and warnings, and every answer of 400 or more but the 404
 * documents `notFound` lists (as `{path}{query}`: the showcase's 404 page). A function: what went wrong so far
 */
const problemsOf = (page: Page, notFound: string[] = []) => {
  const problems: string[] = []
  let expected = 0
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning')
      problems.push(`${message.type()}: ${message.text()}`)
  })
  page.on('response', (response) => {
    if (response.status() < 400) return
    const address = new URL(response.url())
    if (response.request().resourceType() === 'document' && notFound.includes(`${address.pathname}${address.search}`))
      expected++
    else problems.push(`${response.status()} ${response.url()}`)
  })
  // Chromium logs each 404 document in the console: once per expected one, left out
  return () => {
    let allowed = expected
    return problems.filter((problem) => !(problem === NOT_FOUND_LOG && allowed-- > 0))
  }
}

/** Every URL the page requests */
const requestsOf = (page: Page) => {
  const urls: string[] = []
  page.on('request', (request) => urls.push(request.url()))
  return urls
}

/** The page's documents as they were answered: `{status} {path}{query}` */
const documentsOf = (page: Page) => {
  const documents: string[] = []
  page.on('response', (response) => {
    if (response.request().resourceType() !== 'document') return
    const address = new URL(response.url())
    documents.push(`${response.status()} ${address.pathname}${address.search}`)
  })
  return documents
}

const island = (page: Page, name: string) => page.locator(`mariner-island[name="${name}"]`)
/** What an app rendered: nothing at another app's URL */
const rendered = (page: Page, name: string) => island(page, name).locator('> *')
const heading = (page: Page, name: string) => island(page, name).locator('h1')
const badge = (page: Page) => island(page, 'header').getByTestId('cart-badge')
const toast = (page: Page) => island(page, 'header').getByRole('status')
const headerLink = (page: Page, name: string | RegExp) => island(page, 'header').getByRole('link', { name })
/** The header's current section (`aria-current="page"`) */
const current = (page: Page) => island(page, 'header').locator('a[aria-current="page"]')
const add = (page: Page, product: string) =>
  island(page, 'catalog')
    .getByRole('button', { name: `Add to cart: ${product}` })
    .click()
const cartLine = (page: Page, id: string) => island(page, 'orders').locator(`[data-line="${id}"]`)

/** A section of the Under the hood panel: navigation, state, loads, errors, try */
const hood = (page: Page, id: string) => page.locator(`#under-the-hood section[aria-labelledby="hood-${id}"]`)
/** A fact of a panel section (its `<dd>` after the `<dt>` named so) */
const fact = (section: Locator, name: string) =>
  section.locator(`xpath=.//dt[normalize-space(.)="${name}"]/following-sibling::dd[1]`)
/** A row of the panel's islands table */
const loadsRow = (page: Page, name: string) =>
  hood(page, 'loads')
    .locator('tbody tr')
    .filter({ has: page.locator(`th code:text-is("${name}")`) })

type BeaconInfo = {
  definer?: string | null
  owners: string[] | null
  actions: string[]
  writer?: string | null
  action?: string
}
type LighthouseRuntime = {
  forApp(app: string | null): { lighthouse(key: string): { get(): unknown; set(value: unknown): void } }
  inspect(): { beacons(): (BeaconInfo & { key: string })[] }
}
type HelmRuntime = { inspect(): { log(): { from: string; to: string; status: string; refusedBy?: string | null }[] } }

/** The cart as the page's Lighthouse inspector sees it */
const inspectedCart = (page: Page) =>
  page.evaluate(() => {
    const runtime = (globalThis as unknown as Record<symbol, LighthouseRuntime>)[Symbol.for('mariner.lighthouse')]
    const { definer, owners, actions, writer, action } = runtime
      .inspect()
      .beacons()
      .find((beacon) => beacon.key === 'harbor:cart')!
    return { definer, owners, actions, writer, action }
  })

/** A `set` of the cart as `app` through the page's runtime: `written`, or what it threw */
const setCartAs = (page: Page, app: string) =>
  page.evaluate((writer) => {
    const runtime = (globalThis as unknown as Record<symbol, LighthouseRuntime>)[Symbol.for('mariner.lighthouse')]
    try {
      runtime.forApp(writer).lighthouse('harbor:cart').set([])
      return 'written'
    } catch (error) {
      return (error as Error).message
    }
  }, app)

/** Helm's log, each navigation as `{path} → {path} {status}[ by {app}]` (the page's base left out) */
const helmLog = (page: Page, target: Target) =>
  page.evaluate((base) => {
    const runtime = (globalThis as unknown as Record<symbol, HelmRuntime>)[Symbol.for('mariner.helm')]
    const pathOf = (href: string) => new URL(href).pathname.slice(base.length)
    return runtime
      .inspect()
      .log()
      .map(
        (entry) =>
          `${pathOf(entry.from)} → ${pathOf(entry.to)} ${entry.status}${entry.refusedBy !== undefined ? ` by ${entry.refusedBy ?? 'page'}` : ''}`,
      )
  }, target.base)

/** The recorded navigations as `{app} {type} {path}` (`page` for the page's own; the base left out) */
const navigationsOf = async (page: Page, target: Target) =>
  (await recorded(page)).navigations.map(
    ({ app, type, to }) => `${app ?? 'page'} ${type} ${new URL(to).pathname.slice(target.base.length)}`,
  )

/**
 * How the panel says an island on the catalog's page started: the header and the catalog from their prerendered HTML
 * in the showcase, every other one (and all of them in sail dev, which prerenders nothing) mounted
 */
const started = (target: Target, name: string) =>
  !target.dev && ['header', 'catalog'].includes(name) ? 'hydrated' : 'mounted'

/** The refusal of a `set` of the cart by orders (the catalog owns it) */
const REFUSED = 'mariner lighthouse: "harbor:cart" is owned by catalog: orders may not set it (its actions it may call)'

/** What React and the island log when chaos breaks on purpose: expected, never anything else */
const CHAOS_LOGS = /rogue wave|capsized|The above error occurred|\[mariner-island\] chaos|%o/

const TIME = /\d\d:\d\d:\d\d/

for (const target of [DEV, SHOWCASE]) {
  test.describe(`Harbor — ${target.label}`, () => {
    test.describe.configure({ timeout: 60000 })

    test('loads: every island mounts (chaos once it scrolls into view), no errors, each shared module fetched once', async ({
      page,
    }) => {
      const problems = problemsOf(page)
      const requests = requestsOf(page)
      await open(page, target, '/')
      // No app has a route at the root: the page opens on the catalog
      await expect(page).toHaveURL(url(target, '/catalog'))
      await expect(heading(page, 'catalog')).toHaveText('Catalog')
      for (const name of ['orders', 'help']) await expect(rendered(page, name)).toHaveCount(0)
      await expect(island(page, 'promo').locator('[data-promo-version]')).toHaveAttribute('data-promo-version', 'v1')
      await expect(badge(page)).toHaveText('0')

      // chaos is below the fold (loading="visible"): nothing of it loaded yet
      await expect(loadsRow(page, 'chaos').locator('.hood-state')).toHaveText('waits to scroll into view')
      // (sail dev's importmap.js asks for each React app's refresh runtime up front, not for its code)
      expect(requests.filter((address) => /\/chaos\/(navigator\.js|src\/)/.test(new URL(address).pathname))).toEqual([])
      await page.locator('#harbor-chaos').scrollIntoViewIfNeeded()
      await expect(island(page, 'chaos').getByRole('heading', { name: 'Rough seas' })).toBeVisible({ timeout: 20000 })
      await expect(island(page, 'chaos').getByTestId('waves')).toHaveText('Waves ridden: 0')
      expect((await recorded(page)).mounts.sort()).toEqual([...ABOVE, 'chaos'].sort())
      for (const name of [...ABOVE, 'chaos'])
        await expect(loadsRow(page, name).locator('.hood-state')).toHaveText(started(target, name))
      // The showcase notes each app's release (all v1); sail dev has none
      await expect(hood(page, 'loads').locator('tbody .hood-release')).toHaveText(target.dev ? [] : Array(6).fill('v1'))

      // Vue, React and plain TypeScript on one page, each shared module requested once: no URL twice, and one
      // content-hashed module per file (another hash would be a second copy). sail dev's stable URLs are pointers to them
      const shared = requests.map((address) => new URL(address).pathname).filter((name) => name.includes('/_shared/'))
      const modules = shared.map((name) => name.slice(name.indexOf('/_shared/') + '/_shared/'.length))
      expect(new Set(modules).size).toBe(modules.length)
      expect([...new Set(modules.map((name) => name.split('/')[0]))].sort()).toEqual([
        CORE,
        'react-dom@19',
        'react@19',
        'vue@3',
      ])
      const hashed = modules.filter((name) => /-[\w-]{8}\.js$/.test(name))
      const files = hashed.map((name) => name.replace(/-[\w-]{8}\.js$/, '.js'))
      expect(new Set(files).size).toBe(files.length)
      for (const file of [`${CORE}/helm.js`, `${CORE}/lighthouse.js`, 'vue@3/index.js', 'react@19/index.js'])
        expect(files).toContain(file)
      await expect(hood(page, 'loads').locator('.hood-summary')).toHaveText(
        `${modules.length} shared modules, each fetched once for the whole page`,
      )
      await expect(hood(page, 'loads').locator('[data-count]:not([data-count="1"])')).toHaveCount(0)

      if (!target.dev) {
        // Everything the page asks for is the showcase's: Mariner's files under its --rootBase, on the page's origin
        expect(requests.filter((address) => !address.startsWith(`${SHOWCASE.origin}/mariner/showcase/`))).toEqual([])
      }
      expect((await recorded(page)).errors).toEqual([])
      expect(problems()).toEqual([])
    })

    test('the cart across frameworks: Vue adds, the plain TypeScript header counts, React lists and changes it through the actions', async ({
      page,
    }) => {
      const problems = problemsOf(page)
      await open(page, target, '/catalog')
      const state = hood(page, 'state')
      await expect(fact(state, 'Owner')).toHaveText('catalog')
      await expect(fact(state, 'Actions')).toHaveText('add() remove() clear()')
      await expect(fact(state, 'Value')).toHaveText('empty: [ ]')

      // From the list (Vue): the header's badge and toast (plain TypeScript), the catalog's own count
      await add(page, 'Compass')
      await expect(badge(page)).toHaveText('1')
      await expect(toast(page)).toHaveText('Compass added to your cart')
      await expect(island(page, 'catalog').locator('[data-product="compass"]').getByTestId('in-cart')).toHaveText(
        '1 in cart',
      )
      // From the detail page
      await island(page, 'catalog').getByRole('link', { name: 'Compass', exact: true }).click()
      await expect(heading(page, 'catalog')).toHaveText('Compass')
      await add(page, 'Compass')
      await expect(badge(page)).toHaveText('2')
      await expect(island(page, 'catalog').getByTestId('in-cart')).toHaveText('2 in cart')
      await island(page, 'catalog').getByRole('link', { name: 'Back to the catalog' }).click()
      await add(page, 'Lantern')
      await expect(badge(page)).toHaveText('3')
      await expect(toast(page)).toHaveText('Lantern added to your cart')
      await expect(fact(state, 'Last write')).toHaveText(new RegExp(`^catalog via add\\(\\)${TIME.source}$`))
      // Each add: the action's write and the catalog's event, newest first
      await expect(state.locator('ol > li').nth(0)).toHaveText(
        new RegExp(`^catalog emitted harbor:cart:add · Lantern${TIME.source}$`),
      )
      await expect(state.locator('ol > li').nth(1)).toHaveText(new RegExp(`^catalog via add\\(\\)${TIME.source}$`))

      // The cart page (React), by the header's link: its lines and subtotal
      await headerLink(page, 'Cart, 3 items').click()
      await expect(page).toHaveURL(url(target, '/orders/cart'))
      await expect(heading(page, 'orders')).toHaveText('Your cart')
      await expect(island(page, 'orders').locator('[data-line]')).toHaveCount(2)
      await expect(cartLine(page, 'compass').getByTestId('qty')).toHaveText('2')
      await expect(cartLine(page, 'compass').locator('.orders-amount')).toHaveText('€48')
      await expect(cartLine(page, 'lantern').getByTestId('qty')).toHaveText('1')
      await expect(island(page, 'orders').getByTestId('cart-total')).toHaveText('€65')

      // + and −: the catalog's actions, called by orders (its writes, the catalog's code)
      await island(page, 'orders').getByRole('button', { name: 'One more: Lantern' }).click()
      await expect(cartLine(page, 'lantern').getByTestId('qty')).toHaveText('2')
      await expect(badge(page)).toHaveText('4')
      await expect(island(page, 'orders').getByTestId('cart-total')).toHaveText('€82')
      await expect(fact(state, 'Last write')).toHaveText(new RegExp(`^orders via add\\(\\)${TIME.source}$`))
      await island(page, 'orders').getByRole('button', { name: 'One less: Compass' }).click()
      await expect(cartLine(page, 'compass').getByTestId('qty')).toHaveText('1')
      await expect(badge(page)).toHaveText('3')
      await expect(island(page, 'orders').getByTestId('cart-total')).toHaveText('€58')
      await expect(fact(state, 'Last write')).toHaveText(new RegExp(`^orders via remove\\(\\)${TIME.source}$`))
      await expect(fact(state, 'Value')).toHaveText(/^1 × Compass€24\s*2 × Lantern€34\s*3 items · €58$/)
      expect(await inspectedCart(page)).toEqual({
        definer: 'catalog',
        owners: ['catalog'],
        actions: ['add', 'remove', 'clear'],
        writer: 'orders',
        action: 'remove',
      })

      // orders may not set it: refused (in development thrown at the writer too), reported, the cart unchanged
      expect(await setCartAs(page, 'orders')).toBe(target.dev ? REFUSED : 'written')
      expect((await recorded(page)).errors).toEqual([
        { type: 'mariner:error', app: 'orders', phase: 'lighthouse', info: 'owner', message: REFUSED },
      ])
      await expect(badge(page)).toHaveText('3')
      await expect(fact(state, 'Last write')).toHaveText(new RegExp(`^orders via remove\\(\\)${TIME.source}$`))
      await expect(hood(page, 'errors').locator('ol > li')).toHaveCount(1)
      await expect(hood(page, 'errors').locator('ol > li')).toContainText(`mariner:error orders lighthouse`)
      await expect(hood(page, 'errors').locator('.hood-message')).toHaveText(REFUSED)
      expect(problems()).toEqual([])
    })

    test('navigation: one history entry per link across apps, back and forward, the current section, who navigated', async ({
      page,
    }) => {
      const problems = problemsOf(page)
      await open(page, target, '/catalog')
      await expect(current(page)).toHaveAccessibleName('Catalog')
      await expect(hood(page, 'navigation').locator('.hood-empty')).toHaveText(
        'No navigation yet: follow a link in the shop.',
      )
      const length = await page.evaluate(() => history.length)

      // The header's link (an island's plain link: the header's navigation)
      await headerLink(page, 'Orders').click()
      await expect(heading(page, 'orders')).toHaveText('Your orders')
      await expect(page).toHaveURL(url(target, '/orders'))
      await expect(rendered(page, 'catalog')).toHaveCount(0)
      await expect(current(page)).toHaveAccessibleName('Orders')
      // React Router's link: orders' own; its loader, and help's line about the order
      await island(page, 'orders').getByRole('link', { name: 'Order 1' }).click()
      await expect(island(page, 'orders').getByTestId('order-status')).toHaveText('Delivered')
      await expect(island(page, 'help').getByTestId('order-help')).toHaveText('Waiting for order 1? Delivery times')
      await expect(current(page)).toHaveAccessibleName('Orders')
      // orders' link to a catalog item, by name (HelmLink): a plain link in orders' island
      await island(page, 'orders').getByRole('link', { name: 'Compass' }).click()
      await expect(heading(page, 'catalog')).toHaveText('Compass')
      await expect(rendered(page, 'orders')).toHaveCount(0)
      await expect(rendered(page, 'help')).toHaveCount(0)
      await expect(current(page)).toHaveAccessibleName('Catalog')
      await headerLink(page, 'Help').click()
      await expect(heading(page, 'help')).toHaveText('Help')
      await expect(current(page)).toHaveAccessibleName('Help')
      // The promo's "Shop now" (plain TypeScript, href('catalog:list'))
      await island(page, 'promo').getByRole('link', { name: 'Shop now' }).click()
      await expect(heading(page, 'catalog')).toHaveText('Catalog')
      await expect(current(page)).toHaveAccessibleName('Catalog')
      expect(await page.evaluate(() => history.length)).toBe(length + 5)
      await expect
        .poll(() => navigationsOf(page, target))
        .toEqual([
          'header push /orders',
          'orders push /orders/1',
          'orders push /catalog/compass',
          'header push /help',
          'promo push /catalog',
        ])

      // Back and forward: the browser's traversals (the page's), the header following
      await page.goBack()
      await expect(heading(page, 'help')).toHaveText('Help')
      await expect(page).toHaveURL(url(target, '/help'))
      await expect(rendered(page, 'catalog')).toHaveCount(0)
      await expect(current(page)).toHaveAccessibleName('Help')
      await page.goBack()
      await expect(heading(page, 'catalog')).toHaveText('Compass')
      await expect(current(page)).toHaveAccessibleName('Catalog')
      await page.goForward()
      await expect(heading(page, 'help')).toHaveText('Help')
      await expect(current(page)).toHaveAccessibleName('Help')
      expect(await page.evaluate(() => history.length)).toBe(length + 5)
      await expect
        .poll(async () => (await navigationsOf(page, target)).slice(5))
        .toEqual(['page traverse /help', 'page traverse /catalog/compass', 'page traverse /help'])
      for (const { ms } of (await recorded(page)).navigations) expect(ms).toBeGreaterThanOrEqual(0)

      // The panel: the route now, the last six navigations newest first
      const navigation = hood(page, 'navigation')
      await expect(fact(navigation, 'Route')).toHaveText('help index')
      await expect(fact(navigation, 'Page base')).toHaveText(target.base || 'none (the site root)')
      const listed = navigation.locator('ol > li')
      await expect(listed).toHaveCount(6)
      const navigated = [
        'the page → /help',
        'the page → /catalog/compass',
        'the page → /help',
        'promo → /catalog',
        'header → /help',
        'orders → /catalog/compass',
      ]
      for (const [index, line] of navigated.entries())
        await expect(listed.nth(index)).toHaveText(
          new RegExp(`^${line.replace(/[/]/g, '\\/')}(push|traverse) · \\d+ ms$`),
        )
      expect((await recorded(page)).errors).toEqual([])
      expect(problems()).toEqual([])
    })

    test('checkout: the leave guard keeps the details or leaves, the loader’s ports and rates, a placed order survives a reload', async ({
      page,
    }) => {
      // The showcase has no page for a placed order: its 404 page answers the reload
      const problems = problemsOf(page, ['/mariner/showcase/orders/H1001'])
      const answers: boolean[] = []
      const asked: string[] = []
      page.on('dialog', (dialog) => {
        asked.push(dialog.message())
        void (answers.shift() ? dialog.accept() : dialog.dismiss())
      })
      await open(page, target, '/catalog')
      await add(page, 'Compass')
      await add(page, 'Lantern')
      await expect(badge(page)).toHaveText('2')

      await headerLink(page, 'Cart, 2 items').click()
      await island(page, 'orders').getByRole('link', { name: 'Checkout' }).click()
      await expect(page).toHaveURL(url(target, '/orders/checkout'))
      await expect(heading(page, 'orders')).toHaveText('Checkout')
      // The loader's data (100 ms), there when the page rendered: the ports, and shipping under €50
      await expect(island(page, 'orders').getByLabel('Port of delivery').locator('option')).toHaveText([
        'Choose a port…',
        'Lisbon · 3 days',
        'Plymouth · 4 days',
        'Valletta · 5 days',
        'Bergen · 6 days',
      ])
      await expect(island(page, 'orders').getByTestId('shipping')).toHaveText('€6')
      await expect(island(page, 'orders').getByTestId('checkout-total')).toHaveText('€47')
      await expect(current(page)).toHaveAccessibleName('Cart, 2 items')

      // Details typed: leaving asks. No: the page and the input stay
      const name = island(page, 'orders').getByLabel('Name on the order')
      await name.fill('Ada Lovelace')
      answers.push(false)
      await headerLink(page, 'Catalog').click()
      await expect.poll(() => helmLog(page, target)).toContain('/orders/checkout → /catalog refused by orders')
      await expect(page).toHaveURL(url(target, '/orders/checkout'))
      await expect(name).toHaveValue('Ada Lovelace')
      await expect(rendered(page, 'catalog')).toHaveCount(0)
      // Yes: it leaves
      answers.push(true)
      await headerLink(page, 'Catalog').click()
      await expect(heading(page, 'catalog')).toHaveText('Catalog')
      await expect(rendered(page, 'orders')).toHaveCount(0)
      expect(asked).toEqual(Array(2).fill('Leave the checkout? Your details are not saved.'))

      // Back to the checkout, and the order placed: the cart cleared through its action, the order's page
      await headerLink(page, 'Cart, 2 items').click()
      await island(page, 'orders').getByRole('link', { name: 'Checkout' }).click()
      await name.fill('Ada Lovelace')
      await island(page, 'orders').getByLabel('Port of delivery').selectOption('lisbon')
      await island(page, 'orders').getByRole('button', { name: 'Place order' }).click()
      await expect(heading(page, 'orders')).toHaveText('Order H1001')
      await expect(page).toHaveURL(url(target, '/orders/H1001'))
      await expect(island(page, 'orders').getByTestId('order-status')).toHaveText('Being packed')
      await expect(island(page, 'orders').getByTestId('order-total')).toHaveText('€47')
      await expect(island(page, 'orders')).toContainText('For Ada Lovelace, to Lisbon: about 3 days at sea.')
      await expect(badge(page)).toHaveText('0')
      await expect(fact(hood(page, 'state'), 'Last write')).toHaveText(
        new RegExp(`^orders via clear\\(\\)${TIME.source}$`),
      )
      await expect(fact(hood(page, 'state'), 'Value')).toHaveText('empty: [ ]')
      // Left without asking: the order was placed
      expect(asked).toHaveLength(2)

      // A reload finds the order again (this tab's sessionStorage). The showcase has no page for it: its 404 page
      // sends the path to the showcase's page without HTML (?p=), which puts it back before Helm starts
      const documents = documentsOf(page)
      await page.reload()
      await expect(heading(page, 'orders')).toHaveText('Order H1001', { timeout: 20000 })
      await expect(page).toHaveURL(url(target, '/orders/H1001'))
      await settled(page)
      expect(documents).toEqual(
        target.dev
          ? ['200 /orders/H1001']
          : ['404 /mariner/showcase/orders/H1001', '200 /mariner/showcase/shell/?p=%2Forders%2FH1001'],
      )
      await expect(badge(page)).toHaveText('0')
      // The orders list has it first
      await headerLink(page, 'Orders').click()
      await expect(island(page, 'orders').locator('.orders-row').first()).toContainText('Order H1001')
      expect((await recorded(page)).errors).toEqual([])
      expect(problems()).toEqual([])
    })

    test('two tabs: the second starts with the cart, and every add reaches the other tab', async ({ page }) => {
      const problems = problemsOf(page)
      await open(page, target, '/catalog')
      await add(page, 'Spyglass')
      await expect(badge(page)).toHaveText('1')

      // The panel's button opens the page again with the opener: its sessionStorage copied, the cart in it
      const [second] = await Promise.all([
        page.waitForEvent('popup'),
        hood(page, 'try').getByRole('button', { name: 'Open a second tab' }).click(),
      ])
      const secondProblems = problemsOf(second)
      await settled(second)
      await expect(badge(second)).toHaveText('1')
      await expect(island(second, 'catalog').locator('[data-product="spyglass"]').getByTestId('in-cart')).toHaveText(
        '1 in cart',
      )

      // An add in the second tab reaches the first (the beacon syncs), and back
      await add(second, 'Compass')
      await expect(badge(second)).toHaveText('2')
      await expect(badge(page)).toHaveText('2')
      await expect(island(page, 'catalog').locator('[data-product="compass"]').getByTestId('in-cart')).toHaveText(
        '1 in cart',
      )
      await page.bringToFront()
      await expect(fact(hood(page, 'state'), 'Last write')).toContainText('synced from another tab')
      await expect(hood(page, 'state').locator('ol > li').first()).toHaveText(
        new RegExp(`^synced from another tab${TIME.source}$`),
      )
      await add(page, 'Lantern')
      await expect(badge(page)).toHaveText('3')
      await second.bringToFront()
      await expect(badge(second)).toHaveText('3')
      await expect(fact(hood(second, 'state'), 'Value')).toContainText('3 items · €99')
      expect(problems()).toEqual([])
      expect(secondProblems()).toEqual([])
    })

    test('chaos breaks alone: both error events, its fallback and the panel’s entry; the shop works on; a relaunch starts at 0', async ({
      page,
    }) => {
      const problems = problemsOf(page)
      await open(page, target, '/catalog')
      await page.locator('#harbor-chaos').scrollIntoViewIfNeeded()
      const chaos = island(page, 'chaos')
      await chaos.getByRole('button', { name: 'Ride a wave' }).click()
      await chaos.getByRole('button', { name: 'Ride a wave' }).click()
      await expect(chaos.getByTestId('waves')).toHaveText('Waves ridden: 2')

      await chaos.getByRole('button', { name: 'Break me' }).click()
      const message = 'A rogue wave capsized chaos after 2 waves'
      // The adapter's report on the island, which relays it at once (so the relay reaches the page first)
      await expect
        .poll(async () => (await recorded(page)).errors)
        .toEqual([
          { type: 'mariner-island:error', app: 'chaos', phase: 'render', message },
          { type: 'mariner:error', app: 'chaos', phase: 'render', message },
        ])
      // The island has its fallback again, which the page replaces with its notice and the way back (focused: the
      // button that broke it is gone)
      await expect(chaos.getByRole('heading', { name: 'Rough seas' })).toHaveCount(0)
      await expect(chaos.locator('.harbor-fallback')).toBeAttached()
      const notice = page.locator('#harbor-capsized')
      await expect(notice).toBeVisible()
      await expect(notice.locator('[data-why]')).toHaveText(`render: ${message}`)
      await expect(notice.getByRole('button', { name: 'Relaunch chaos' })).toBeFocused()
      // The panel: both events, newest first, and the island failed
      const errors = hood(page, 'errors').locator('ol > li')
      await expect(errors).toHaveCount(2)
      await expect(errors.nth(0)).toContainText(`mariner:error chaos render`)
      await expect(errors.nth(1)).toContainText(`mariner-island:error chaos render`)
      await expect(errors.locator('.hood-message')).toHaveText([message, message])
      if (!target.dev) await expect(errors.locator('.hood-release')).toHaveText(['v1', 'v1'])
      await expect(loadsRow(page, 'chaos').locator('.hood-state')).toHaveText('failed (render)')

      // The rest of the page never noticed
      await page.evaluate(() => scrollTo(0, 0))
      await add(page, 'Compass')
      await expect(badge(page)).toHaveText('1')
      await expect(loadsRow(page, 'catalog').locator('.hood-state')).toHaveText(started(target, 'catalog'))

      // A fresh island in its place: a new mount, at 0
      await page.locator('#harbor-chaos').scrollIntoViewIfNeeded()
      await notice.getByRole('button', { name: 'Relaunch chaos' }).click()
      await expect(island(page, 'chaos').getByTestId('waves')).toHaveText('Waves ridden: 0')
      await expect(island(page, 'chaos').getByRole('button', { name: 'Ride a wave' })).toBeFocused()
      await expect(notice).toBeHidden()
      expect((await recorded(page)).mounts.filter((name) => name === 'chaos')).toHaveLength(2)
      await expect(loadsRow(page, 'chaos').locator('.hood-state')).toHaveText('mounted')
      await island(page, 'chaos').getByRole('button', { name: 'Ride a wave' }).click()
      await expect(island(page, 'chaos').getByTestId('waves')).toHaveText('Waves ridden: 1')
      // Only what breaking it logs (React's and the island's report of it), no uncaught error
      expect(problems().filter((problem) => !CHAOS_LOGS.test(problem))).toEqual([])
      expect(problems().filter((problem) => problem.startsWith('pageerror'))).toEqual([])
    })

    test.describe('narrow screens', () => {
      test.use({ viewport: { width: 420, height: 900 } })

      test('the panel is a drawer: the toggle opens it with the focus on its title, Escape and × close it', async ({
        page,
      }) => {
        await open(page, target, '/catalog')
        const toggle = page.getByRole('button', { name: 'Under the hood', exact: true })
        const sheet = page.locator('#hood-sheet')
        await expect(toggle).toBeVisible()
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await expect(sheet).toBeHidden()

        await toggle.click()
        await expect(sheet).toBeVisible()
        await expect(toggle).toHaveAttribute('aria-expanded', 'true')
        await expect(page.locator('#hood-title')).toBeFocused()
        await expect(page.locator('#under-the-hood')).toHaveAttribute('data-open', '')
        await page.keyboard.press('Escape')
        await expect(sheet).toBeHidden()
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await expect(toggle).toBeFocused()

        await page.keyboard.press('Enter')
        await expect(sheet).toBeVisible()
        await expect(page.locator('#hood-title')).toBeFocused()
        await page.getByRole('button', { name: 'Close Under the hood' }).click()
        await expect(sheet).toBeHidden()
        await expect(toggle).toBeFocused()
        // The shop under it works as on a wide screen
        await add(page, 'Compass')
        await expect(badge(page)).toHaveText('1')
      })
    })
  })
}

test.describe('Harbor — the static showcase only', () => {
  test.describe.configure({ timeout: 60000 })

  test('each route’s page has its islands’ HTML, whole without JavaScript, which the apps hydrate in place', async ({
    page,
    browser,
  }) => {
    const pages = [
      { path: '/', app: 'catalog', title: 'Catalog', section: 'Catalog' },
      { path: '/catalog/compass', app: 'catalog', title: 'Compass', section: 'Catalog' },
      { path: '/orders/1', app: 'orders', title: 'Order 1', section: 'Orders' },
      { path: '/help/contact', app: 'help', title: 'Write to us', section: 'Help' },
    ]
    const without = await browser.newContext({ javaScriptEnabled: false })
    const plain = await without.newPage()
    for (const { path, app, title, section } of pages) {
      await plain.goto(url(SHOWCASE, path))
      await expect(heading(plain, app)).toHaveText(title)
      await expect(current(plain)).toHaveText(section)
    }
    // A link of the HTML is a link: the next page is there without a script too
    await plain.goto(url(SHOWCASE, '/catalog'))
    await island(plain, 'catalog').getByRole('link', { name: 'Compass' }).first().click()
    await expect(heading(plain, 'catalog')).toHaveText('Compass')
    await without.close()

    // With JavaScript: the same elements, the app's now. Noted as the parser adds them, before any module runs
    await page.addInitScript(() => {
      const nodes: Record<string, Element | null> = {}
      Object.assign(window, { prerendered: nodes })
      document.addEventListener('DOMContentLoaded', () => {
        for (const element of document.querySelectorAll('mariner-island[ssr]'))
          nodes[element.getAttribute('name')!] = element.querySelector('h1, nav')
      })
    })
    const problems = problemsOf(page)
    for (const { path, app, title } of pages) {
      await open(page, SHOWCASE, path)
      await expect(heading(page, app)).toHaveText(title)
      for (const name of ['header', app])
        await expect(loadsRow(page, name).locator('.hood-state')).toHaveText('hydrated')
      expect(
        await page.evaluate(() =>
          Object.entries((window as unknown as { prerendered: Record<string, Element | null> }).prerendered)
            .map(([name, node]) => `${name} ${node?.isConnected ? 'kept' : 'replaced'}`)
            .sort(),
        ),
      ).toEqual([app, 'header'].sort().map((name) => `${name} kept`))
      expect((await recorded(page)).errors).toEqual([])
    }
    expect(problems()).toEqual([])
  })

  test('deep links load directly; an unknown showcase path comes back through 404.html; other misses stay 404', async ({
    page,
  }) => {
    const problems = problemsOf(page, ['/mariner/showcase/nowhere/at/all?x=1', '/mariner/not-a-page'])
    const documents = documentsOf(page)
    for (const [path, app, title] of [
      ['/catalog/compass', 'catalog', 'Compass'],
      ['/orders/cart', 'orders', 'Your cart'],
      ['/help/contact', 'help', 'Write to us'],
    ]) {
      documents.length = 0
      await open(page, SHOWCASE, path)
      await expect(heading(page, app)).toHaveText(title)
      // A page of its own: GitHub Pages adds the slash ({route}/index.html), the page drops it again
      expect(documents).toEqual([`301 /mariner/showcase${path}`, `200 /mariner/showcase${path}/`])
      await expect(page).toHaveURL(url(SHOWCASE, path))
    }

    // No page for it: 404.html sends it to the showcase's page without HTML, with the path and the query (?p=), put
    // back in place
    documents.length = 0
    await open(page, SHOWCASE, '/nowhere/at/all?x=1')
    await expect(page).toHaveURL(url(SHOWCASE, '/nowhere/at/all?x=1'))
    expect(documents).toEqual([
      '404 /mariner/showcase/nowhere/at/all?x=1',
      '200 /mariner/showcase/shell/?p=%2Fnowhere%2Fat%2Fall&x=1',
    ])
    await expect(fact(hood(page, 'navigation'), 'Route')).toHaveText('no app has a route at /nowhere/at/all?x=1')
    for (const name of ['catalog', 'orders', 'help']) await expect(rendered(page, name)).toHaveCount(0)
    expect(problems()).toEqual([])

    // Outside the showcase: the site's own 404 page, no redirect
    documents.length = 0
    const response = await page.goto(`${SHOWCASE.origin}/mariner/not-a-page`)
    expect(response?.status()).toBe(404)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('404')
    await expect(page.locator('body')).toContainText('Page not found')
    await expect(page).toHaveURL(`${SHOWCASE.origin}/mariner/not-a-page`)
    expect(documents).toEqual(['404 /mariner/not-a-page'])
    expect(problems()).toEqual([])
  })

  test('?mariner=promo@v2 runs promo’s other release, kept for the tab; @current and the panel’s buttons switch back and forth', async ({
    page,
  }) => {
    const problems = problemsOf(page)
    const promo = island(page, 'promo').locator('aside.harbor-promo')
    const button = hood(page, 'try').locator('button[aria-describedby="hood-promo-hint"]')
    const releaseOf = () =>
      page.evaluate(
        () => (window as unknown as { __MARINER__: { releases: Record<string, string> } }).__MARINER__.releases,
      )

    await open(page, SHOWCASE, '/catalog?mariner=promo@v2')
    await expect(promo).toHaveAttribute('data-promo-version', 'v2')
    await expect(promo).toHaveAttribute('data-tone', 'sea')
    await expect(promo).toContainText('Free shipping on orders over €50')
    expect(await releaseOf()).toMatchObject({ promo: 'v2', catalog: 'v1', header: 'v1' })
    await expect(loadsRow(page, 'promo').locator('.hood-release')).toHaveText('v2')
    await expect(loadsRow(page, 'catalog').locator('.hood-release')).toHaveText('v1')
    await expect(button).toHaveText('Back to the live promo')
    await expect(page.locator('#hood-promo-hint')).toHaveText(
      'promo runs v2 (an override, kept for this tab). ?mariner=promo@current goes back to the live one.',
    )

    // Kept for the tab: a load without the query still runs v2
    await open(page, SHOWCASE, '/help')
    await expect(promo).toHaveAttribute('data-promo-version', 'v2')
    await open(page, SHOWCASE, '/catalog?mariner=promo@current')
    await expect(promo).toHaveAttribute('data-promo-version', 'v1')
    await expect(promo).toContainText('Spring stock is in: brass sextants and sea charts')
    await expect(promo).toHaveAttribute('data-tone', 'brass')
    expect(await releaseOf()).toMatchObject({ promo: 'v1' })
    await expect(button).toHaveText('Run promo v2')
    await expect(page.locator('#hood-promo-hint')).toHaveText(
      'promo runs v1 (live). ?mariner=promo@v2 picks its other release in the browser: the import map points promo at it.',
    )

    // The panel's button: a reload with the query, answered by the route's page itself (the slash URL, no redirect)
    const documents = documentsOf(page)
    await Promise.all([page.waitForEvent('load'), button.click()])
    await settled(page)
    await expect(promo).toHaveAttribute('data-promo-version', 'v2')
    expect(documents).toEqual(['200 /mariner/showcase/catalog/?mariner=promo@v2'])
    await expect(page).toHaveURL(url(SHOWCASE, '/catalog?mariner=promo@v2'))
    await expect(button).toHaveText('Back to the live promo')
    await Promise.all([page.waitForEvent('load'), button.click()])
    await settled(page)
    await expect(promo).toHaveAttribute('data-promo-version', 'v1')
    await expect(page).toHaveURL(url(SHOWCASE, '/catalog?mariner=promo@current'))
    expect(problems()).toEqual([])
  })

  test('Alt+Shift+M opens the overlay with promo’s releases: v1 live and on the page, v2 kept', async ({ page }) => {
    const problems = problemsOf(page)
    await open(page, SHOWCASE, '/catalog')
    await page.keyboard.press('Alt+Shift+KeyM')
    const overlay = page.locator('mariner-dev-overlay')
    await expect(overlay.getByRole('dialog', { name: 'Mariner overlay' })).toBeVisible({ timeout: 15000 })
    const promo = overlay.locator('[data-app="promo"]')
    await expect(promo.locator('[data-release]')).toHaveText('release v1')
    await expect(promo.locator('[data-history]')).toHaveText('live v1')
    await promo.locator('summary', { hasText: 'Releases (2)' }).click()
    expect(
      await promo
        .locator('li[data-release-id]')
        .evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.releaseId)),
    ).toEqual(['v2', 'v1'])
    await expect(promo.locator('li[data-release-id="v1"] .tag')).toHaveText(['live', 'this page'])
    await expect(promo.locator('li[data-release-id="v2"] .tag')).toHaveCount(0)
    // The other apps: v1 alone
    await expect(overlay.locator('[data-app="catalog"] [data-history]')).toHaveText('live v1')
    await page.keyboard.press('Alt+Shift+KeyM')
    await expect(overlay.locator('.overlay')).toBeHidden()

    // The panel's button opens it too
    await hood(page, 'try').getByRole('button', { name: 'Open the overlay' }).click()
    await expect(overlay.locator('.overlay')).toBeVisible()
    expect(problems()).toEqual([])
  })

  test.describe('the screenshot', () => {
    test.use({ viewport: { width: 1440, height: 1000 } })

    /**
     * The shot's one change to the page: the panel's times of day and durations (`[data-varies]`) differ on every
     * run, so each is a blank pill of one width
     */
    const STEADY = `
      #under-the-hood [data-varies] {
        display: inline-block;
        width: 3.75em;
        height: 0.8em;
        overflow: hidden;
        border-radius: 999px;
        background: var(--harbor-sand-deep);
        color: transparent;
        vertical-align: -0.05em;
      }
    `

    test('the page with two items in the cart, the panel beside it (e2e/screenshots/harbor-page.jpeg)', async ({
      page,
    }, testInfo) => {
      await open(page, SHOWCASE, '/catalog')
      await add(page, 'Compass')
      await add(page, 'Lantern')
      await expect(badge(page)).toHaveText('2')
      await expect(fact(hood(page, 'state'), 'Value')).toContainText('2 items · €41')
      await expect(hood(page, 'state').locator('ol > li')).toHaveCount(5)
      // The toast goes after a moment; chaos stays below the fold, waiting (loading="visible")
      await expect(toast(page)).toHaveText('', { timeout: 10000 })
      await expect(loadsRow(page, 'chaos').locator('.hood-state')).toHaveText('waits to scroll into view')
      for (const name of ABOVE)
        await expect(loadsRow(page, name).locator('.hood-state')).toHaveText(started(SHOWCASE, name))
      // No hover, no focus
      await page.mouse.move(0, 999)
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await pageScreenshot(page, testInfo, 'harbor-page', { style: STEADY })
    })
  })
})
