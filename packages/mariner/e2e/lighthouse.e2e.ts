import type { BrowserContext, Page } from '@playwright/test'
import { test, expect } from '@playwright/test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Lighthouse in the playground: the cart app1 (Vue) owns and app3 (React) reads, on a host page of another origin
 * that loads the server's `importmap.js` and listens to `cart:add` by importing `mariner-fe/lighthouse` (no
 * bundler: the map names the apps' one copy of the core). Against `sail dev` (development: refused writes throw,
 * values are frozen, the overlay can edit a slice), the linked build `dist/` (names-only map) and the
 * `--import-map` build `dist/live` (the full map, with integrity): production
 */
const DEV = 'http://localhost:3000'
const BUILD = 'http://localhost:4173'
const LIVE = `${BUILD}/live`
/** The host page's origin: nothing serves it but the route */
const HOST = 'http://localhost:4180'

/** The core's compatibility line: mariner-fe's major */
const LINE = (
  JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../package.json'), 'utf-8')) as { version: string }
).version.split('.')[0]
const CORE = `mariner-fe@${LINE}`

type LighthouseError = { app: string | null; info: string; key?: string; message: string }

/**
 * The host page at `{HOST}/__lighthouse.html`: it records Lighthouse's `mariner:error`s, loads `server`'s
 * `importmap.js`, listens to `cart:add` through `mariner-fe/lighthouse`, and mounts app1 and app3 by name
 */
const hostPage = (server: string) => `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <title>host</title>
      <script>
        window.lighthouseErrors = []
        document.addEventListener('mariner:error', (event) => {
          const { app, phase, info, key, error } = event.detail
          if (phase === 'lighthouse') window.lighthouseErrors.push({ app, info, key, message: String(error && error.message) })
        })
      </script>
      <script src="${server}/importmap.js"></script>
    </head>
    <body>
      <p id="cart-log">nothing added</p>
      <div id="app1"></div>
      <div id="app3"></div>
      <script type="module">
        import { on } from 'mariner-fe/lighthouse'
        let added = 0
        on('cart:add', (item, { app }) => {
          document.getElementById('cart-log').textContent = app + ' added ' + item.name + ' (' + ++added + ')'
        })
      </script>
      <script type="module">
        const [{ navigator: app1 }, { navigator: app3 }] = await Promise.all([
          import('navigator:app1'),
          import('navigator:app3'),
        ])
        app1.mount('#app1')
        app3.mount('#app3')
      </script>
    </body>
  </html>`

/** Routes the host page at `{host}/__lighthouse.html` (for every page of the context) to load `server`'s map */
const routeHost = async (context: BrowserContext, server: string, host: string) => {
  // Chromium takes a routed page for a public one, and asks before it reaches localhost: granted
  await context.grantPermissions(['local-network-access'])
  await context.route(
    (url) => url.origin === host && url.pathname === '/__lighthouse.html',
    (route) => route.fulfill({ contentType: 'text/html', body: hostPage(server) }),
  )
}

/** The requests of the page for Lighthouse's core (any URL of the shared dir's `mariner-fe@{line}/`) */
const coreRequests = (page: Page) => {
  const urls: string[] = []
  page.on('request', (request) => {
    if (request.url().includes(`/_shared/${CORE}/`)) urls.push(request.url())
  })
  return urls
}

const pageErrors = (page: Page) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

/**
 * Opens the host page (with `query`) and waits for both apps. On another origin than the apps' by default; an
 * `--import-map` build's map has root-relative URLs (no `--public-url`), so its page is on the build's origin
 */
const open = async (page: Page, server: string, { query = '', host = HOST } = {}) => {
  await routeHost(page.context(), server, host)
  await page.goto(`${host}/__lighthouse.html${query}`)
  await expect(cartCount(page)).toHaveText('0', { timeout: 20000 })
  await expect(page.locator('#app1 [data-testid="app1-shop"]')).toBeVisible({ timeout: 20000 })
}

const add = (page: Page, product: 'compass' | 'spyglass' | 'lantern') =>
  page.locator(`#app1 [data-product="${product}"]`).click()
const cartCount = (page: Page) => page.locator('#app3 [data-testid="cart-count"]')
const cartTotal = (page: Page) => page.locator('#app3 [data-testid="cart-total"]')
const app1Count = (page: Page) => page.locator('#app1 [data-testid="app1-cart-count"]')
const clearCart = (page: Page) => page.locator('#app3').getByRole('button', { name: 'Clear cart' })

const lighthouseErrors = (page: Page) =>
  page.evaluate(() => (window as unknown as { lighthouseErrors: LighthouseError[] }).lighthouseErrors)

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
 * Writes `cart` as app3, through the page's runtime (`globalThis[Symbol.for('mariner.lighthouse')]`, what every copy
 * of the core shares): `written`, or what it threw
 */
const writeAsApp3 = (page: Page) =>
  page.evaluate(() => {
    const runtime = (globalThis as unknown as Record<symbol, { forApp(app: string): LighthouseApi }>)[
      Symbol.for('mariner.lighthouse')
    ]
    try {
      runtime.forApp('app3').lighthouse('cart').set([])
      return 'written'
    } catch (error) {
      return (error as Error).message
    }
  })

/** The cart as the page's runtime holds it, and whether it is frozen (development) */
const heldCart = (page: Page) =>
  page.evaluate(() => {
    const runtime = (globalThis as unknown as Record<symbol, { forApp(app: null): LighthouseApi }>)[
      Symbol.for('mariner.lighthouse')
    ]
    const cart = runtime.forApp(null).lighthouse('cart').get() as { name: string }[]
    return { names: cart.map((item) => item.name), frozen: Object.isFrozen(cart), itemFrozen: Object.isFrozen(cart[0]) }
  })

type LighthouseApi = { lighthouse(key: string): { get(): unknown; set(value: unknown): void } }

/**
 * Adds two items in app1, sees app3 and the host page follow, then empties the cart from app3: app3 asks with the
 * `cart:clear` event, app1 (the owner) writes
 */
const cartFlow = async (page: Page) => {
  await add(page, 'compass')
  await add(page, 'spyglass')
  await expect(cartCount(page)).toHaveText('2')
  await expect(cartTotal(page)).toHaveText('82')
  await expect(app1Count(page)).toHaveText('2 in the cart')
  await expect(page.locator('#cart-log')).toHaveText('app1 added Spyglass (2)')

  await clearCart(page).click()
  await expect(cartCount(page)).toHaveText('0')
  await expect(cartTotal(page)).toHaveText('0')
  await expect(app1Count(page)).toHaveText('0 in the cart')
  await expect(clearCart(page)).toBeDisabled()
}

test.describe('Lighthouse — sail dev', () => {
  test('app1 adds, app3 follows and asks app1 to clear; the host page hears cart:add by name; one core', async ({
    page,
  }) => {
    const errors = pageErrors(page)
    const cores = coreRequests(page)
    await open(page, DEV)

    await cartFlow(page)

    // One copy of the core: the URL the apps' facades import, which the dev map names mariner-fe/lighthouse, asked
    // once (a development build of the shared dir: a pointer to its hashed module, loaded once too)
    const url = `${DEV}/_shared/${CORE}/lighthouse.js`
    expect(cores).toHaveLength(2)
    expect(cores[0]).toBe(url)
    expect(cores[1]).toMatch(new RegExp(`^${DEV}/_shared/${CORE}/lighthouse-[\\w-]{8}\\.js$`))
    expect((await importMap(page)).imports['mariner-fe/lighthouse']).toBe(url)

    // The slice as the inspector sees it: app1's, last written by app1 (its listener), and the events by app
    const seen = await page.evaluate(() => {
      const runtime = (globalThis as unknown as Record<symbol, { inspect(): LighthouseInspector }>)[
        Symbol.for('mariner.lighthouse')
      ]
      const inspector = runtime.inspect()
      const cart = inspector.slices().find((slice) => slice.key === 'cart')!
      return {
        owner: cart.owner,
        writer: cart.writer,
        events: inspector
          .log()
          .filter((entry) => entry.type === 'event')
          .map((entry) => `${entry.name} ${entry.app}`),
      }
    })
    expect(seen).toEqual({
      owner: 'app1',
      writer: 'app1',
      events: ['cart:add app1', 'cart:add app1', 'cart:clear app3'],
    })
    expect(await lighthouseErrors(page)).toEqual([])
    expect(errors).toEqual([])
  })

  test('development: a write of another app throws at the writer and is a mariner:error; values are frozen', async ({
    page,
  }) => {
    await open(page, DEV)
    await add(page, 'lantern')
    await expect(cartCount(page)).toHaveText('1')

    expect(await writeAsApp3(page)).toBe('mariner lighthouse: "cart" is owned by app1, app3 may not write it')
    expect(await lighthouseErrors(page)).toEqual([
      {
        app: 'app3',
        info: 'owner',
        key: 'cart',
        message: 'mariner lighthouse: "cart" is owned by app1, app3 may not write it',
      },
    ])
    // Refused: the cart is as it was
    await expect(cartCount(page)).toHaveText('1')
    expect((await heldCart(page)).names).toEqual(['Lantern'])

    // Deep-frozen: a change in place throws (write a new value instead)
    expect(await heldCart(page)).toMatchObject({ frozen: true, itemFrozen: true })
    const pushed = await page.evaluate(() => {
      const runtime = (globalThis as unknown as Record<symbol, { forApp(app: null): LighthouseApi }>)[
        Symbol.for('mariner.lighthouse')
      ]
      try {
        ;(runtime.forApp(null).lighthouse('cart').get() as unknown[]).push({ name: 'Rope' })
        return 'pushed'
      } catch (error) {
        return (error as Error).constructor.name
      }
    })
    expect(pushed).toBe('TypeError')
    await expect(cartCount(page)).toHaveText('1')
  })

  test("the overlay's Lighthouse section: the slice, its owner, value and writer, the log, and a dev edit", async ({
    page,
  }) => {
    await open(page, DEV)
    await add(page, 'compass')
    await expect(cartCount(page)).toHaveText('1')

    // Opened after the add (it covers the page's corner): the log is the page's since it started
    await page.keyboard.press('Alt+Shift+KeyM')
    const overlay = page.locator('mariner-dev-overlay')
    const slice = overlay.locator('li[data-slice="cart"]')
    await expect(slice.locator('[data-owner]')).toHaveText('owner app1', { timeout: 15000 })
    await expect(slice.locator('pre[data-value]')).toContainText('"name":"Compass"')
    await expect(slice.locator('[data-writer]')).toContainText('set by app1 at')
    // Read by both apps: app1's ref and its persist and sync, app3's two selections
    await expect(slice.locator('[data-writer]')).toContainText(/read by app1 ×\d+, app3 ×2/)

    // The log: the writes (the init, the add) and the event, newest first
    const log = overlay.locator('details[data-key="lighthouse-log"]')
    await log.locator('summary').click()
    await expect(log.locator('li[data-entry="event"]').first()).toContainText('event cart:add · app1')
    await expect(log.locator('li[data-entry="write"]').first()).toContainText('cart · app1')

    // Dev: the slice's JSON set from the overlay (the page's write, which ownership allows): app3 follows
    const edit = slice.locator('details[data-key="edit:cart"]')
    await edit.locator('summary').click()
    await edit.locator('textarea').fill(JSON.stringify([{ id: 'lantern', name: 'Lantern', price: 17 }]))
    await edit.locator('button[data-action="set"]').click()
    await expect(cartTotal(page)).toHaveText('17')
    await expect(app1Count(page)).toHaveText('1 in the cart')
    await expect(slice.locator('[data-writer]')).toContainText('set by page at')
    expect(await lighthouseErrors(page)).toEqual([])
  })

  test('persist: a reload keeps the cart (sessionStorage)', async ({ page }) => {
    await open(page, DEV)
    await add(page, 'compass')
    await add(page, 'lantern')
    await expect(cartCount(page)).toHaveText('2')
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('mariner-lighthouse:cart')!).length)).toBe(2)

    await page.reload()
    await expect(cartCount(page)).toHaveText('2', { timeout: 20000 })
    await expect(cartTotal(page)).toHaveText('41')
    await expect(app1Count(page)).toHaveText('2 in the cart')
    // The host page's log is its own: nothing was added on this load
    await expect(page.locator('#cart-log')).toHaveText('nothing added')
  })

  test('sync: two tabs of one browser stay in step, both ways', async ({ context }) => {
    const first = await context.newPage()
    const second = await context.newPage()
    await open(first, DEV)
    await open(second, DEV)

    await add(first, 'spyglass')
    await expect(cartCount(second)).toHaveText('1')
    await expect(cartTotal(second)).toHaveText('58')

    await add(second, 'compass')
    await expect(cartCount(first)).toHaveText('2')

    // app3 in the second tab asks, app1 there clears, and the first tab follows
    await clearCart(second).click()
    await expect(cartCount(first)).toHaveText('0')
    await expect(app1Count(first)).toHaveText('0 in the cart')
    expect(await lighthouseErrors(first)).toEqual([])
    expect(await lighthouseErrors(second)).toEqual([])
  })
})

type LighthouseInspector = {
  slices(): { key: string; owner: string | null; writer?: string | null }[]
  log(): ({ type: 'write'; key: string; app: string | null } | { type: 'event'; name: string; app: string | null })[]
}

for (const { label, server, root, host } of [
  { label: 'linked build (dist), names-only map', server: BUILD, root: '', host: HOST },
  { label: '--import-map build (dist/live), full map', server: LIVE, root: '/live', host: BUILD },
]) {
  test.describe(`Lighthouse — ${label}`, () => {
    test('the cart flow; one request for the core, at its hashed URL, which the map names', async ({
      page,
      request,
    }) => {
      const errors = pageErrors(page)
      const cores = coreRequests(page)
      await open(page, server, { host })

      await cartFlow(page)

      const hashed = new RegExp(`^${BUILD}${root}/_shared/${CORE}/lighthouse-[\\w-]{8}\\.js$`)
      expect(cores).toHaveLength(1)
      expect(cores[0]).toMatch(hashed)
      const map = await importMap(page)
      expect(new URL(map.imports['mariner-fe/lighthouse'], host).href).toBe(cores[0])
      if (root) {
        // The full map: the core's integrity, the hash of what was served
        const code = await (await request.get(cores[0])).body()
        const integrity = `sha384-${crypto.createHash('sha384').update(code).digest('base64')}`
        expect(map.integrity?.[map.imports['mariner-fe/lighthouse']]).toBe(integrity)
      }
      expect(await lighthouseErrors(page)).toEqual([])
      expect(errors).toEqual([])
    })

    test('production: a write of another app is reported as a mariner:error, not thrown, and changes nothing; no freeze', async ({
      page,
    }) => {
      await open(page, server, { host })
      await add(page, 'lantern')
      await expect(cartCount(page)).toHaveText('1')

      expect(await writeAsApp3(page)).toBe('written')
      expect(await lighthouseErrors(page)).toEqual([
        {
          app: 'app3',
          info: 'owner',
          key: 'cart',
          message: 'mariner lighthouse: "cart" is owned by app1, app3 may not write it',
        },
      ])
      await expect(cartCount(page)).toHaveText('1')
      expect(await heldCart(page)).toEqual({ names: ['Lantern'], frozen: false, itemFrozen: false })
    })
  })
}
