import type { BrowserContext, Page } from '@playwright/test'
import { test, expect } from '@playwright/test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Helm, the page router, in the playground: catalog (Vue, vue-router on `createHelmHistory`; a route handle to help's
 * topic), orders (React, React Router's `createHelmRouter`, a loader) and help (Vue, `defineRoutes` with the bindings,
 * a loader, a leave guard, and `useHelm('orders:order')`: one line at orders' order), each mounted once on a host page of another origin that loads the server's `importmap.js` and mounts them
 * by their `navigator:` names: the URL decides what each renders. Against `sail dev`, the linked build `dist/`
 * (names-only map) and the `--import-map` build `dist/live` (the full map, with integrity)
 */
const DEV = 'http://localhost:3000'
const BUILD = 'http://localhost:4173'
const LIVE = `${BUILD}/live`
/** The host page's origin: nothing serves it but the route */
const HOST = 'http://localhost:4181'

const PACKAGE = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../package.json'), 'utf-8')) as {
  version: string
}
/** The core's compatibility line: mariner-fe's major */
const CORE = `mariner-fe@${PACKAGE.version.split('.')[0]}`

const APPS = ['catalog', 'help', 'orders']

type Navigation = { from: string; to: string; type: string; app: string | null; ms: number; text: string }
type HelmError = { app: string | null; info: string; message: string }
type NavigationEntry = { from: string; to: string; app: string | null; status: string; refusedBy?: string | null }
type RouteHandle = {
  key: string
  app: string
  name: string
  pattern: string | undefined
  href(params?: Record<string, string>): string
  navigate(params?: Record<string, string>): unknown
  get(): { params: Record<string, string>; data?: unknown } | null
}
type HelmRuntime = {
  forApp(app: string | null): {
    navigate(to: string, options?: { params?: Record<string, string> }): unknown
    helm(key: string): RouteHandle
  }
  inspect(): {
    tables(): { app: string | null; live: boolean }[]
    matches(): { app: string | null; name: string; params: Record<string, string> }[]
    log(): NavigationEntry[]
  }
}

/**
 * The host page, for every path of its origin (as a server's fallback page would be): it records Helm's
 * `mariner:error`s and each `mariner-helm:navigate` with what `<main>` showed then, loads `server`'s `importmap.js`,
 * has links of its own, and mounts the apps of `?apps=` (all three by default) by name. No `<h1>` of its own: Helm
 * announces an app's
 */
const hostPage = (server: string) => `<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <title>host</title>
      <link rel="icon" href="data:," />
      <script>
        window.helmErrors = []
        window.navigations = []
        document.addEventListener('mariner:error', (event) => {
          const { app, phase, info, error } = event.detail
          if (phase === 'helm') window.helmErrors.push({ app, info, message: String(error && error.message) })
        })
        document.addEventListener('mariner-helm:navigate', (event) => {
          window.navigations.push({ ...event.detail, text: document.querySelector('main').innerText })
        })
      </script>
      <script src="${server}/importmap.js"></script>
    </head>
    <body>
      <nav>
        <a href="/catalog">Catalog</a>
        <a href="/orders">Orders</a>
        <a href="/help">Help</a>
      </nav>
      <main>
        <div id="catalog"></div>
        <div id="orders"></div>
        <div id="help"></div>
      </main>
      <script type="module">
        const apps = (new URLSearchParams(location.search).get('apps') || 'catalog,orders,help').split(',')
        const navigators = await Promise.all(apps.map((app) => import('navigator:' + app)))
        navigators.forEach(({ navigator }, index) => navigator.mount('#' + apps[index]))
      </script>
    </body>
  </html>`

/**
 * Routes the host page for every document request of `host` (another origin's paths fall through: the build's
 * files when the page is on the build's origin) to load `server`'s map
 */
const routeHost = async (context: BrowserContext, server: string, host: string) => {
  // Chromium takes a routed page for a public one, and asks before it reaches localhost: granted
  await context.grantPermissions(['local-network-access'])
  await context.route(
    (url) => url.origin === host,
    (route) =>
      route.request().resourceType() === 'document'
        ? route.fulfill({ contentType: 'text/html', body: hostPage(server) })
        : route.fallback(),
  )
}

/** The apps whose tables are live (subscribed): the apps on the page, once each has started */
const liveApps = (page: Page) =>
  page.evaluate(() => {
    const runtime = (globalThis as unknown as Record<symbol, HelmRuntime | undefined>)[Symbol.for('mariner.helm')]
    const tables = runtime?.inspect().tables() ?? []
    return [...new Set(tables.filter((table) => table.live).map((table) => table.app ?? 'page'))].sort()
  })

/** Opens `{host}{url}` and waits until every app of the page is live on Helm (`apps`: all three by default) */
const open = async (page: Page, server: string, url: string, { host = HOST, apps = APPS } = {}) => {
  await routeHost(page.context(), server, host)
  await page.goto(`${host}${url}`)
  await expect.poll(() => liveApps(page), { timeout: 20000 }).toEqual(apps)
}

const app = (page: Page, name: string) => page.locator(`#${name}`)
/** What an app rendered: nothing at another app's URL (help: its line at orders' order, nothing elsewhere) */
const rendered = (page: Page, name: string) => page.locator(`#${name} > *`)
/** help's line at orders' order route (`useHelm('orders:order', …)`) */
const orderHelp = (page: Page) => page.locator('#help [data-testid="order-help"]')
const heading = (page: Page, name: string) => page.locator(`#${name} h1`)
const historyLength = (page: Page) => page.evaluate(() => history.length)
const navigations = (page: Page) =>
  page.evaluate(() => (window as unknown as { navigations: Navigation[] }).navigations)
const helmErrors = (page: Page) => page.evaluate(() => (window as unknown as { helmErrors: HelmError[] }).helmErrors)

/** Helm's log, each navigation as `{path} → {path} {status}[ by {app}]` */
const helmLog = (page: Page) =>
  page.evaluate(() => {
    const runtime = (globalThis as unknown as Record<symbol, HelmRuntime>)[Symbol.for('mariner.helm')]
    const pathOf = (url: string) => new URL(url).pathname
    return runtime
      .inspect()
      .log()
      .map(
        (entry) =>
          `${pathOf(entry.from)} → ${pathOf(entry.to)} ${entry.status}${entry.refusedBy !== undefined ? ` by ${entry.refusedBy ?? 'page'}` : ''}`,
      )
  })

const pageErrors = (page: Page) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

/** The requests of the page for the shared core (any URL of the shared dir's `mariner-fe@{line}/`) */
const coreRequests = (page: Page) => {
  const urls: string[] = []
  page.on('request', (request) => {
    if (request.url().includes(`/_shared/${CORE}/`)) urls.push(request.url())
  })
  return urls
}

/** The import map `importmap.js` inserted */
const importMap = (page: Page) =>
  page.evaluate(
    () =>
      JSON.parse(document.querySelector('script[type="importmap"]')!.textContent!) as {
        imports: Record<string, string>
        integrity?: Record<string, string>
      },
  )

/**
 * From the catalog to the orders by a link of catalog's: orders renders its page, catalog nothing, in one history
 * entry; back and forward; React Router's link to an order (its loader; help's line about it, rendered in the commit),
 * a link back to catalog by name
 */
const acrossApps = async (page: Page, host: string) => {
  await expect(heading(page, 'catalog')).toHaveText('Catalog')
  await expect(rendered(page, 'orders')).toHaveCount(0)
  await expect(rendered(page, 'help')).toHaveCount(0)
  const length = await historyLength(page)

  await app(page, 'catalog').getByRole('link', { name: 'Your orders' }).click()
  await expect(heading(page, 'orders')).toHaveText('Your orders')
  await expect(page).toHaveURL(`${host}/orders`)
  await expect(rendered(page, 'catalog')).toHaveCount(0)
  await expect(rendered(page, 'help')).toHaveCount(0)
  expect(await historyLength(page)).toBe(length + 1)
  await expect.poll(() => navigations(page)).toHaveLength(1)
  const [first] = await navigations(page)
  // A plain link (HelmLink without replace or state) of an app mounted outside an island: that app's. React Router
  // had rendered orders' page when the navigation ended: the commit waits for it
  expect(first).toMatchObject({ from: `${host}/catalog`, to: `${host}/orders`, type: 'push', app: 'catalog' })
  expect(first.text).toContain('Your orders')
  expect(first.ms).toBeGreaterThan(0)

  // Back and forward: the browser's traversals, handled the same way
  await page.goBack()
  await expect(heading(page, 'catalog')).toHaveText('Catalog')
  await expect(rendered(page, 'orders')).toHaveCount(0)
  await page.goForward()
  await expect(heading(page, 'orders')).toHaveText('Your orders')
  await expect(rendered(page, 'catalog')).toHaveCount(0)
  await expect.poll(() => navigations(page)).toHaveLength(3)
  // vue-router had rendered catalog's page when the traversal ended
  expect((await navigations(page))[1].text).toContain('Catalog')
  expect((await navigations(page)).slice(1).map(({ type, app }) => `${type} ${app ?? 'page'}`)).toEqual([
    'traverse page',
    'traverse page',
  ])

  // Within orders: React Router's link (its navigation, through the history: orders'), its loader; then catalog's
  // item by name (HelmLink)
  await app(page, 'orders').getByRole('link', { name: 'Order 1' }).click()
  await expect(page.locator('#orders [data-testid="order-status"]')).toHaveText('Delivered')
  await expect
    .poll(async () => (await navigations(page)).at(-1))
    .toMatchObject({ to: `${host}/orders/1`, app: 'orders' })
  // help follows orders' route by its name: its line was rendered when the navigation ended (the commit waits for it)
  await expect(orderHelp(page)).toHaveText('Waiting for order 1? Delivery times')
  await expect(heading(page, 'help')).toHaveCount(0)
  expect((await navigations(page)).at(-1)?.text).toContain('Waiting for order 1?')
  await app(page, 'orders').getByRole('link', { name: 'Compass' }).click()
  await expect(heading(page, 'catalog')).toHaveText('Compass')
  await expect(page).toHaveURL(`${host}/catalog/compass`)
  await expect(rendered(page, 'orders')).toHaveCount(0)
  await expect(rendered(page, 'help')).toHaveCount(0)
  expect(await historyLength(page)).toBe(length + 3)
}

/**
 * A page of typed params and query keys, over `server`'s core (its map names it): `shop` types its product's id as a
 * number and owns the query keys `page` and `color`; `cart` links to a product by name, and has two links in shadow
 * roots of elements it mounted. Every path of the host is this page; `window.page` names the document, to tell a load
 */
const typedPage = (server: string) => `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <title>typed</title>
      <link rel="icon" href="data:," />
      <style>
        main { padding-top: 1500px; min-height: 4000px; }
      </style>
      <script src="${server}/importmap.js"></script>
    </head>
    <body>
      <main>
        <p id="shop"></p>
        <button id="next">Next page</button>
        <a id="misfit" href="/shop/lamp">Lamp</a>
        <div id="cart"></div>
      </main>
      <script type="module">
        import { forApp, inspect } from 'mariner-fe/helm'
        const shop = forApp('shop')
        const routes = shop.defineRoutes({ product: { path: '/shop/:id', params: { id: Number } } })
        const query = shop.defineQuery({ page: Number, color: ['red', 'blue'] })
        const show = () => {
          const match = routes.current()
          document.getElementById('shop').textContent = JSON.stringify({ id: match && match.params.id, ...query.get() })
        }
        routes.subscribe(show)
        query.subscribe(show)
        document.getElementById('next').onclick = () => query.set({ page: (query.peek().page || 1) + 1 })

        const cart = document.getElementById('cart')
        cart[Symbol.for('mariner.app')] = 'cart'
        const product = forApp('cart').helm('shop:product')
        window.roots = ['open', 'closed'].map((mode, index) => {
          const root = cart.appendChild(document.createElement('div')).attachShadow({ mode })
          root.innerHTML = '<a href="' + product.href({ id: index + 2 }) + '">Product</a>'
          return root
        })
        window.helm = { product, query, inspect }
        window.page = {}
      </script>
    </body>
  </html>`

/** Typed params, query keys and links in shadow roots, in the browser's own navigation (`server`'s core) */
const typedParams = async (page: Page, server: string, host: string) => {
  type Typed = {
    roots: ShadowRoot[]
    page?: { kept?: true }
    helm: { product: RouteHandle; query: { href(values: object): string }; inspect: HelmRuntime['inspect'] }
  }
  await page.context().grantPermissions(['local-network-access'])
  await page.route(
    (url) => url.origin === host,
    (route) =>
      route.request().resourceType() === 'document'
        ? route.fulfill({ contentType: 'text/html', body: typedPage(server) })
        : route.fallback(),
  )
  await page.goto(`${host}/shop/1?page=1&color=green&utm=x`)
  // A number, and a color the list does not have left out
  const shown = page.locator('#shop')
  await expect(shown).toHaveText('{"id":1,"page":1}', { timeout: 20000 })
  await page.evaluate(() => void ((window as unknown as Typed).page!.kept = true))

  // A query key: an entry of its own, the page where it was (its scroll, its focus), the other keys left
  const length = await historyLength(page)
  const button = page.getByRole('button', { name: 'Next page' })
  await button.scrollIntoViewIfNeeded()
  const scrolled = await page.evaluate(() => scrollY)
  expect(scrolled).toBeGreaterThan(0)
  await button.click()
  await expect(shown).toHaveText('{"id":1,"page":2}')
  await expect(page).toHaveURL(`${host}/shop/1?page=2&color=green&utm=x`)
  expect(await historyLength(page)).toBe(length + 1)
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
  await expect(button).toBeFocused()
  await expect(page.locator('[data-mariner-announcer]')).toHaveText('')
  await page.goBack()
  await expect(shown).toHaveText('{"id":1,"page":1}')

  // Links in an app's shadow roots, open and closed: the app's
  for (const index of [0, 1]) {
    await page.evaluate((at) => (window as unknown as Typed).roots[at].querySelector('a')!.click(), index)
    await expect(shown).toHaveText(`{"id":${index + 2}}`)
  }
  const log = () =>
    page.evaluate(() =>
      (window as unknown as Typed).helm
        .inspect()
        .log()
        .map(({ to, app, status }) => `${new URL(to).pathname} ${app ?? 'page'} ${status}`),
    )
  expect((await log()).slice(-2)).toEqual(['/shop/2 cart committed', '/shop/3 cart committed'])

  // What the types refuse: href throws, and a URL that does not fit is no route: the browser loads it
  expect(
    await page.evaluate(() => {
      const { product, query } = (window as unknown as Typed).helm
      const refused = (run: () => unknown) => {
        try {
          return run()
        } catch (error) {
          return (error as Error).message
        }
      }
      return [refused(() => product.href({ id: 'lamp' })), refused(() => query.href({ color: 'green' }))]
    }),
  ).toEqual([
    expect.stringContaining('"/shop/:id" does not take "lamp" for the param id'),
    expect.stringContaining('the query key color does not take "green"'),
  ])
  expect(await page.evaluate(() => (window as unknown as Typed).page?.kept)).toBe(true)
  await page.locator('#misfit').click()
  await expect(page).toHaveURL(`${host}/shop/lamp`)
  await expect(shown).toHaveText('{"id":null}')
  expect(await page.evaluate(() => (window as unknown as Typed).page?.kept)).toBeUndefined()
}

test.describe('Helm — sail dev', () => {
  test('a link to another app: it renders, the first renders nothing, one entry; back and forward; one core', async ({
    page,
  }) => {
    const errors = pageErrors(page)
    const cores = coreRequests(page)
    await open(page, DEV, '/catalog')

    await acrossApps(page, HOST)

    // One copy of the core: the Helm the apps' facades import, which the map names mariner-fe/helm (a pointer to
    // its hashed module), and Lighthouse's module it imports, each asked once. catalog and orders import Lighthouse
    // too (Harbor's cart): its pointer, which the map names mariner-fe/lighthouse, to that same module
    const url = `${DEV}/_shared/${CORE}/helm.js`
    const map = await importMap(page)
    expect(map.imports['mariner-fe/helm']).toBe(url)
    expect(map.imports['mariner-fe/lighthouse']).toBe(`${DEV}/_shared/${CORE}/lighthouse.js`)
    expect(cores.map((core) => core.replace(/-[\w-]{8}\.js$/, '-[hash].js')).sort()).toEqual([
      `${DEV}/_shared/${CORE}/helm-[hash].js`,
      url,
      `${DEV}/_shared/${CORE}/lighthouse-[hash].js`,
      `${DEV}/_shared/${CORE}/lighthouse.js`,
    ])
    expect(await helmErrors(page)).toEqual([])
    expect(errors).toEqual([])
  })

  test('a deep URL: the app whose route it is renders it (its loader first), the others nothing (help a line at an order)', async ({
    page,
  }) => {
    const errors = pageErrors(page)
    await open(page, DEV, '/help/shipping')
    await expect(page.locator('#help [data-testid="article"]')).toHaveText(/leaves port within two days/)
    await expect(rendered(page, 'catalog')).toHaveCount(0)
    await expect(rendered(page, 'orders')).toHaveCount(0)
    expect(
      await page.evaluate(() =>
        (globalThis as unknown as Record<symbol, HelmRuntime>)[Symbol.for('mariner.helm')].inspect().matches(),
      ),
    ).toEqual([{ app: 'help', name: 'topic', params: { topic: 'shipping' } }])

    await page.goto(`${HOST}/orders/2`)
    await expect(page.locator('#orders [data-testid="order-status"]')).toHaveText('At sea', { timeout: 20000 })
    // help's line about orders' order: from its first render, whichever app loaded first (the map's tables)
    await expect(orderHelp(page)).toHaveText('Waiting for order 2? Delivery times')
    await expect(rendered(page, 'help')).toHaveCount(1)

    await page.goto(`${HOST}/catalog/lantern`)
    await expect(heading(page, 'catalog')).toHaveText('Lantern', { timeout: 20000 })
    await expect(page.locator('#catalog [data-testid="price"]')).toHaveText('€17')
    await expect(rendered(page, 'orders')).toHaveCount(0)
    expect(await helmErrors(page)).toEqual([])
    expect(errors).toEqual([])
  })

  test('a loader’s data is there when the page commits; the announcement and the focus follow', async ({ page }) => {
    await open(page, DEV, '/help')
    await expect(heading(page, 'help')).toHaveText('Help')

    await app(page, 'help').getByRole('link', { name: 'Shipping' }).click()
    await expect.poll(() => navigations(page)).toHaveLength(1)
    const [shipping] = await navigations(page)
    expect(shipping).toMatchObject({ from: `${HOST}/help`, to: `${HOST}/help/shipping`, type: 'push', app: 'help' })
    // Loaded before the commit (150 ms), rendered in it: the article was on the page when the navigation ended
    expect(shipping.text).toContain('Every order leaves port within two days')
    expect(shipping.ms).toBeGreaterThan(100)
    // Announced by the page's first heading (the title did not change); the focus reset to the body
    await expect(page.locator('[data-mariner-announcer]')).toHaveText('Shipping')
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)

    // The contact page's textarea has autofocus: the focus goes there
    await app(page, 'help').getByRole('link', { name: 'Still stuck? Write to us' }).click()
    await expect(page.locator('#help textarea')).toBeFocused()
    await expect(page.locator('[data-mariner-announcer]')).toHaveText('Write to us')
  })

  test('the leave guard: refused links and back stay with the message; Send leaves; an accepted question leaves', async ({
    page,
  }) => {
    const answers: boolean[] = []
    const asked: string[] = []
    page.on('dialog', (dialog) => {
      asked.push(dialog.message())
      void (answers.shift() ? dialog.accept() : dialog.dismiss())
    })
    await open(page, DEV, '/help')
    await app(page, 'help').getByRole('link', { name: 'Write to us' }).click()
    const message = page.locator('#help textarea')
    await message.fill('Where is my spyglass?')

    // A link of the host page: help's guard asks, the answer is no
    answers.push(false)
    await page.locator('nav').getByRole('link', { name: 'Catalog' }).click()
    await expect.poll(() => helmLog(page)).toContain('/help/contact → /catalog refused by help')
    await expect(page).toHaveURL(`${HOST}/help/contact`)
    await expect(message).toHaveValue('Where is my spyglass?')
    await expect(rendered(page, 'catalog')).toHaveCount(0)

    // Back: refused too, the page stays (or comes back to) the contact form
    answers.push(false)
    await page.evaluate(() => history.back())
    await expect.poll(() => helmLog(page)).toContain('/help/contact → /help refused by help')
    await expect(page).toHaveURL(`${HOST}/help/contact`)
    await expect(message).toHaveValue('Where is my spyglass?')

    // Send clears the message, then navigates: nothing to ask about
    await app(page, 'help').getByRole('button', { name: 'Send' }).click()
    await expect(heading(page, 'help')).toHaveText('Help')

    // Yes: it leaves
    await app(page, 'help').getByRole('link', { name: 'Write to us' }).click()
    await message.fill('Never mind')
    answers.push(true)
    await page.locator('nav').getByRole('link', { name: 'Catalog' }).click()
    await expect(heading(page, 'catalog')).toHaveText('Catalog')
    await expect(rendered(page, 'help')).toHaveCount(0)
    expect(asked).toEqual(Array(3).fill('Leave without sending your message?'))
    expect(await helmErrors(page)).toEqual([])
  })

  test('navigations in one task are one: one history entry, at the last URL', async ({ page }) => {
    await open(page, DEV, '/catalog')
    await expect(heading(page, 'catalog')).toHaveText('Catalog')
    const length = await historyLength(page)

    await page.evaluate(() => {
      const helm = (globalThis as unknown as Record<symbol, HelmRuntime>)[Symbol.for('mariner.helm')].forApp(null)
      helm.navigate('/orders/1')
      helm.navigate('help:topic', { params: { topic: 'care' } })
    })
    await expect(heading(page, 'help')).toHaveText('Care')
    await expect(page).toHaveURL(`${HOST}/help/care`)
    await expect(rendered(page, 'orders')).toHaveCount(0)
    expect(await historyLength(page)).toBe(length + 1)
    await expect.poll(() => navigations(page)).toHaveLength(1)
    expect((await navigations(page))[0]).toMatchObject({ to: `${HOST}/help/care`, type: 'push', app: null })

    // /orders/1 was never an entry: back is the catalog
    await page.goBack()
    await expect(heading(page, 'catalog')).toHaveText('Catalog')
    expect(await helmErrors(page)).toEqual([])
  })

  test('a route handle from another app: its URL and pattern, a navigation as that app, its match', async ({
    page,
  }) => {
    const errors = pageErrors(page)
    await open(page, DEV, '/catalog')
    await expect(heading(page, 'catalog')).toHaveText('Catalog')
    expect(
      await page.evaluate(() => {
        const runtime = (globalThis as unknown as Record<symbol, HelmRuntime>)[Symbol.for('mariner.helm')]
        const { key, app, name, pattern, href, get } = runtime.forApp('catalog').helm('help:topic')
        return { key, app, name, pattern, href: href({ topic: 'care' }), match: get() }
      }),
    ).toEqual({
      key: 'help:topic',
      app: 'help',
      name: 'topic',
      pattern: '/help/:topic',
      href: '/help/care',
      match: null,
    })

    // navigate(params): the page's navigation, started by catalog; help's loader before the commit
    await page.evaluate(() => {
      const runtime = (globalThis as unknown as Record<symbol, HelmRuntime>)[Symbol.for('mariner.helm')]
      void runtime.forApp('catalog').helm('help:topic').navigate({ topic: 'care' })
    })
    await expect(heading(page, 'help')).toHaveText('Care')
    await expect(page).toHaveURL(`${HOST}/help/care`)
    await expect(rendered(page, 'catalog')).toHaveCount(0)
    await expect.poll(() => navigations(page)).toHaveLength(1)
    expect((await navigations(page))[0]).toMatchObject({ to: `${HOST}/help/care`, type: 'push', app: 'catalog' })
    // Its match now: help's params and what help's loader gave
    expect(
      await page.evaluate(() =>
        (globalThis as unknown as Record<symbol, HelmRuntime>)[Symbol.for('mariner.helm')]
          .forApp('orders')
          .helm('help:topic')
          .get(),
      ),
    ).toEqual({ params: { topic: 'care' }, data: expect.objectContaining({ title: 'Care' }) })

    // help's handle to orders' order: orders renders it, help its line, whose link is help's topic
    await page.evaluate(() => {
      const runtime = (globalThis as unknown as Record<symbol, HelmRuntime>)[Symbol.for('mariner.helm')]
      void runtime.forApp('help').helm('orders:order').navigate({ id: '2' })
    })
    await expect(page.locator('#orders [data-testid="order-status"]')).toHaveText('At sea')
    await expect(orderHelp(page)).toHaveText('Waiting for order 2? Delivery times')
    await expect(rendered(page, 'help')).toHaveCount(1)
    await expect
      .poll(async () => (await navigations(page)).at(-1))
      .toMatchObject({ to: `${HOST}/orders/2`, app: 'help' })
    await orderHelp(page).getByRole('link', { name: 'Delivery times' }).click()
    await expect(page.locator('#help [data-testid="article"]')).toHaveText(/leaves port/)
    await expect(orderHelp(page)).toHaveCount(0)
    await expect(rendered(page, 'orders')).toHaveCount(0)
    expect(await helmErrors(page)).toEqual([])
    expect(errors).toEqual([])
  })

  test('a link to an app not on the page is a page load, which the map’s tables built', async ({ page }) => {
    await open(page, DEV, '/catalog/compass?apps=catalog,orders', { apps: ['catalog', 'orders'] })
    await expect(heading(page, 'catalog')).toHaveText('Compass')
    const shipping = app(page, 'catalog').getByRole('link', { name: 'How we ship' })
    // help's route by its handle (helm('help:topic').href), from the table importmap.js noted: help never loaded
    await expect(shipping).toHaveAttribute('href', '/help/shipping')
    await page.evaluate(() => Object.assign(window, { before: true }))

    await shipping.click()
    // A new page (all three apps): help renders its article from the URL
    await expect(page.locator('#help [data-testid="article"]')).toHaveText(/leaves port/, { timeout: 20000 })
    expect(await page.evaluate(() => 'before' in window)).toBe(false)
    await expect(rendered(page, 'catalog')).toHaveCount(0)
  })

  test('typed params, query keys, and links in shadow roots', async ({ page }) => {
    const errors = pageErrors(page)
    await typedParams(page, DEV, HOST)
    expect(errors).toEqual([])
  })

  test('the overlay’s Helm section: the tables by app, live, each app’s match and the navigations', async ({
    page,
  }) => {
    await open(page, DEV, '/catalog/compass')
    await expect(heading(page, 'catalog')).toHaveText('Compass')
    await app(page, 'catalog').getByRole('link', { name: 'Order 1' }).click()
    await expect(page.locator('#orders [data-testid="order-status"]')).toHaveText('Delivered')

    // Opened after the navigation (it covers the page's corner): the log is the page's since it started
    await page.keyboard.press('Alt+Shift+KeyM')
    const helm = page.locator('mariner-dev-overlay').locator('[data-helm]')
    await expect(helm).toContainText(`Helm${PACKAGE.version}`, { timeout: 15000 })
    const catalog = helm.locator('[data-routes="catalog"]')
    await expect(catalog.locator('.tag')).toHaveText('live')
    await expect(catalog.locator('li')).toHaveText(['list /catalog', 'item /catalog/:id'])
    await expect(catalog.locator('[data-match]')).toHaveCount(0)
    const orders = helm.locator('[data-routes="orders"]')
    await expect(orders.locator('li')).toHaveText([
      'list /orders',
      'cart /orders/cart',
      'checkout /orders/checkout',
      'order /orders/:id',
    ])
    await expect(orders.locator('[data-match]')).toHaveText('matches order {"id":"1"}')
    await expect(helm.locator('[data-routes="help"] li')).toHaveText([
      'index /help',
      'contact /help/contact',
      'topic /help/:topic',
    ])

    const log = helm.locator('details[data-key="helm-log"]')
    await expect(log.locator('summary')).toHaveText('Navigations (1)')
    await log.locator('summary').click()
    await expect(log.locator('li[data-navigation="committed"]')).toContainText(
      /^\/catalog\/compass → \/orders\/1 · catalog · committed · \d+ ms/,
    )
  })

  test('a preview page deeper than its base: the route renders, a link navigates under the base, a reload keeps it', async ({
    page,
  }) => {
    const errors = pageErrors(page)
    const base = `${DEV}/_preview/catalog,orders,help`
    await page.goto(`${base}/catalog/compass`)
    const island = (name: string) => page.locator(`mariner-island[name="${name}"]`)
    await expect(island('catalog').locator('h1')).toHaveText('Compass', { timeout: 20000 })
    await expect(island('orders').locator('h1')).toHaveCount(0)
    // The page comes rendered: until the apps run, a link is a plain one, which loads a page
    await expect.poll(() => liveApps(page), { timeout: 20000 }).toEqual(APPS)

    const order = island('catalog').getByRole('link', { name: 'Order 1' })
    await expect(order).toHaveAttribute('href', '/_preview/catalog,orders,help/orders/1')
    await order.click()
    await expect(island('orders').locator('[data-testid="order-status"]')).toHaveText('Delivered')
    await expect(page).toHaveURL(`${base}/orders/1`)
    // A plain link in an island: that island's app started it
    expect(
      await page.evaluate(() =>
        (globalThis as unknown as Record<symbol, HelmRuntime>)[Symbol.for('mariner.helm')].inspect().log().at(-1),
      ),
    ).toMatchObject({ app: 'catalog', status: 'committed' })
    await expect(island('catalog').locator('h1')).toHaveCount(0)

    await page.reload()
    await expect(island('orders').locator('[data-testid="order-status"]')).toHaveText('Delivered', { timeout: 20000 })
    await expect(island('catalog').locator('h1')).toHaveCount(0)
    expect(errors).toEqual([])
  })
})

test.describe('Helm — sail dev, without the Navigation API (the History API)', () => {
  test('links across apps, back and forward, and a refused leave', async ({ page }) => {
    const errors = pageErrors(page)
    await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }))
    await open(page, DEV, '/catalog')
    expect(await page.evaluate(() => (window as { navigation?: unknown }).navigation)).toBeUndefined()

    await acrossApps(page, HOST)

    // A link of the host page to help, then its contact form: the guard refuses a link of the page
    await page.locator('nav').getByRole('link', { name: 'Help' }).click()
    await app(page, 'help').getByRole('link', { name: 'Write to us' }).click()
    await page.locator('#help textarea').fill('Ahoy')
    page.once('dialog', (dialog) => void dialog.dismiss())
    await page.locator('nav').getByRole('link', { name: 'Orders' }).click()
    await expect.poll(() => helmLog(page)).toContain('/help/contact → /orders refused by help')
    await expect(page).toHaveURL(`${HOST}/help/contact`)
    await expect(page.locator('#help textarea')).toHaveValue('Ahoy')
    await expect(rendered(page, 'orders')).toHaveCount(0)
    expect(await helmErrors(page)).toEqual([])
    expect(errors).toEqual([])
  })
})

for (const { label, server, root, host } of [
  { label: 'linked build (dist), names-only map', server: BUILD, root: '', host: HOST },
  { label: '--import-map build (dist/live), full map', server: LIVE, root: '/live', host: BUILD },
]) {
  test.describe(`Helm — ${label}`, () => {
    test('links across apps, back and forward, loaders; one request for each module of the core', async ({
      page,
      request,
    }) => {
      const errors = pageErrors(page)
      const cores = coreRequests(page)
      await open(page, server, '/catalog', { host })

      await acrossApps(page, host)

      // Helm's hashed module, which the map names mariner-fe/helm, and Lighthouse's, which it imports
      const shared = `${BUILD}${root}/_shared/${CORE}`
      expect(cores.map((core) => core.replace(/-[\w-]{8}\.js$/, '-[hash].js')).sort()).toEqual([
        `${shared}/helm-[hash].js`,
        `${shared}/lighthouse-[hash].js`,
      ])
      const helmUrl = cores.find((core) => core.includes('/helm-'))!
      const map = await importMap(page)
      expect(new URL(map.imports['mariner-fe/helm'], host).href).toBe(helmUrl)
      if (root) {
        // The full map: the core's integrity, the hash of what was served
        const code = await (await request.get(helmUrl)).body()
        const integrity = `sha384-${crypto.createHash('sha384').update(code).digest('base64')}`
        expect(map.integrity?.[map.imports['mariner-fe/helm']]).toBe(integrity)
      }

      // A loader in production: help's article, there when the navigation ended
      await page.locator('nav').getByRole('link', { name: 'Help' }).click()
      await app(page, 'help').getByRole('link', { name: 'Care' }).click()
      await expect(page.locator('#help [data-testid="article"]')).toHaveText(/Wipe brass/)
      expect((await navigations(page)).at(-1)?.text).toContain('Wipe brass with a dry cloth')
      expect(await helmErrors(page)).toEqual([])
      expect(errors).toEqual([])
    })

    test('typed params, query keys, and links in shadow roots', async ({ page }) => {
      const errors = pageErrors(page)
      await typedParams(page, server, host)
      expect(errors).toEqual([])
    })
  })
}
