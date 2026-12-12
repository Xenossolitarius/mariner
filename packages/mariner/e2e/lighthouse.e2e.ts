import type { BrowserContext, Page } from '@playwright/test'
import { test, expect } from '@playwright/test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Lighthouse in the playground: the cart beacon app1 (Vue) defines and owns, with its actions `add` and `clear`,
 * which app3 (React) reads and empties through `clear` (an action: app1's code, called by app3), on a host page of
 * another origin that loads the server's `importmap.js` and listens to `cart:add` by importing
 * `mariner-fe/lighthouse` (no bundler: the map names the apps' one copy of the core). Against `sail dev`
 * (development: refused writes throw, values are frozen, the overlay can edit a beacon), the linked build `dist/`
 * (names-only map) and the `--import-map` build `dist/live` (the full map, with integrity): production. Tasks (async
 * changes) on a page of modules alone, which define and call them through the same core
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

/**
 * A page of modules without an app, at `{HOST}/__tasks.html`: the pilot defines the beacon `e2e:tide` with two tasks
 * that ask `/tide/{port}`, `read` and `follow` (the newest call wins), the chart (another app) reads and calls them
 */
const tasksPage = (server: string) => `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <title>tasks</title>
      <script>
        window.lighthouseErrors = []
        document.addEventListener('mariner:error', (event) => {
          const { app, info, key, action, error } = event.detail
          window.lighthouseErrors.push({ app, info, key, action, message: String(error && error.message) })
        })
      </script>
      <script src="${server}/importmap.js"></script>
    </head>
    <body>
      <p><span id="level"></span> <span id="busy"></span></p>
      <script type="module">
        import { forApp, inspect } from 'mariner-fe/lighthouse'
        const ask = async (port, signal) => {
          const answer = await fetch('/tide/' + port, { signal })
          if (!answer.ok) throw new Error('no tide at ' + port)
          const level = await answer.text()
          return () => level
        }
        inspect()
        forApp('pilot').defineBeacon('e2e:tide', {
          initial: 'unread',
          owner: 'pilot',
          tasks: {
            read: ({ signal }, port) => ask(port, signal),
            follow: { latest: true, run: ({ signal }, port) => ask(port, signal) },
          },
        })
        const tide = forApp('chart').lighthouse('e2e:tide')
        tide.subscribe((level) => (document.getElementById('level').textContent = level))
        tide.pending.subscribe((busy) => (document.getElementById('busy').textContent = busy ? 'asking' : 'idle'))
        window.tide = tide
      </script>
    </body>
  </html>`

/**
 * Opens the page of tasks; `/tide/{port}` answers once the test says so (`answer(port, level)`, null: a 404), and
 * `gone` names the ports whose request the page gave up
 */
const openTasks = async (page: Page, server: string, host: string) => {
  await page.context().grantPermissions(['local-network-access'])
  const held = new Map<string, (level: string | null) => Promise<void>>()
  const gone: string[] = []
  const portOf = (url: string) => new URL(url).pathname.slice('/tide/'.length)
  page.on('requestfailed', (request) => {
    if (request.url().startsWith(`${host}/tide/`)) gone.push(portOf(request.url()))
  })
  await page.route(`${host}/tide/*`, (route) => {
    held.set(portOf(route.request().url()), (level) =>
      route.fulfill(level === null ? { status: 404, body: '' } : { contentType: 'text/plain', body: level }),
    )
  })
  await page.route(`${host}/__tasks.html`, (route) =>
    route.fulfill({ contentType: 'text/html', body: tasksPage(server) }),
  )
  await page.goto(`${host}/__tasks.html`)
  await expect(page.locator('#busy')).toHaveText('idle', { timeout: 20000 })
  return {
    gone,
    answer: async (port: string, level: string | null) => {
      await expect.poll(() => held.has(port)).toBe(true)
      await held.get(port)!(level)
    },
  }
}

/** Calls a task of `e2e:tide` as the chart, its answer kept as `window.calls[port]` */
const callTide = (page: Page, task: 'read' | 'follow', port: string) =>
  page.evaluate(
    ([task, port]) => {
      const page = window as unknown as {
        tide: Record<string, (port: string) => Promise<boolean>>
        calls?: Record<string, Promise<boolean>>
      }
      page.calls = { ...page.calls, [port]: page.tide[task](port) }
    },
    [task, port] as const,
  )
const answerOf = (page: Page, port: string) =>
  page.evaluate((port) => (window as unknown as { calls: Record<string, Promise<boolean>> }).calls[port], port)

/** A task's call: the old value and `pending` while it asks, then the answer, the caller its writer; two at once both
 * run; the newest of a `latest` one aborts the request of the one before; a failure is a `mariner:error` */
const tasksFlow = async (page: Page, server: string, host: string) => {
  const errors = pageErrors(page)
  const { answer, gone } = await openTasks(page, server, host)
  const level = page.locator('#level')
  const busy = page.locator('#busy')

  await callTide(page, 'read', 'north')
  await expect(busy).toHaveText('asking')
  await expect(level).toHaveText('unread')
  await answer('north', '3.2 m')
  expect(await answerOf(page, 'north')).toBe(true)
  await expect(level).toHaveText('3.2 m')
  await expect(busy).toHaveText('idle')

  await callTide(page, 'read', 'east')
  await callTide(page, 'read', 'west')
  await answer('west', '1.1 m')
  expect(await answerOf(page, 'west')).toBe(true)
  await expect(level).toHaveText('1.1 m')
  await expect(busy).toHaveText('asking')
  await answer('east', '2.4 m')
  expect(await answerOf(page, 'east')).toBe(true)
  await expect(level).toHaveText('2.4 m')
  await expect(busy).toHaveText('idle')
  expect(gone).toEqual([])

  await callTide(page, 'follow', 'south')
  await callTide(page, 'follow', 'harbor')
  expect(await answerOf(page, 'south')).toBe(false)
  await expect.poll(() => gone).toEqual(['south'])
  await answer('harbor', '0.4 m')
  expect(await answerOf(page, 'harbor')).toBe(true)
  await expect(level).toHaveText('0.4 m')
  expect(await lighthouseErrors(page)).toEqual([])

  await callTide(page, 'read', 'nowhere')
  await answer('nowhere', null)
  expect(await answerOf(page, 'nowhere')).toBe(false)
  await expect(busy).toHaveText('idle')
  await expect(level).toHaveText('0.4 m')
  expect(await lighthouseErrors(page)).toEqual([
    { app: 'chart', info: 'action', key: 'e2e:tide', action: 'read', message: 'no tide at nowhere' },
  ])
  expect(errors).toEqual([])
}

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
 * Sets `cart` as app3, through the page's runtime (`globalThis[Symbol.for('mariner.lighthouse')]`, what every copy
 * of the core shares): `written`, or what it threw. app3 may call the cart's actions, never `set` it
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

/** The refusal of app3's `set` (the cart is app1's) */
const REFUSED = 'mariner lighthouse: "cart" is owned by app1: app3 may not set it (its actions it may call)'

/** What the page's map noted for the beacons (`window.__MARINER__.lighthouse`): each literal `initial`, the actions */
const mapNotes = (page: Page) =>
  page.evaluate(() => {
    const notes = (window as unknown as { __MARINER__?: { lighthouse?: Record<string, unknown> } }).__MARINER__
      ?.lighthouse
    return { initial: notes?.initial, actions: notes?.actions }
  })

/**
 * The notes of every map of the playground: the beacons its apps define, app1's `cart` and Harbor's `harbor:cart`
 * (the catalog's), whether or not those apps are on the page
 */
const NOTES = {
  initial: { cart: [], 'harbor:cart': [] },
  actions: { cart: ['add', 'clear'], 'harbor:cart': ['add', 'clear', 'remove'] },
}

/**
 * Adds two items in app1 (`cart.add`), sees app3 and the host page follow, then empties the cart from app3: its
 * `lighthouse('cart').clear()` runs app1's action, written as app3's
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
  test('app1 adds, app3 follows and clears through the action; the host page hears cart:add by name; one core', async ({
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

    // The dev map carries the definitions, read from the sources: app1's cart's initial value and its actions (and
    // Harbor's cart, the catalog's)
    expect(await mapNotes(page)).toEqual(NOTES)

    // The beacon as the inspector sees it: app1's definition, last written by app3 through clear(); the log has
    // the action calls by the app that called them, and the events
    const seen = await page.evaluate(() => {
      const runtime = (globalThis as unknown as Record<symbol, { inspect(): LighthouseInspector }>)[
        Symbol.for('mariner.lighthouse')
      ]
      const inspector = runtime.inspect()
      const cart = inspector.beacons().find((beacon) => beacon.key === 'cart')!
      return {
        definer: cart.definer,
        owners: cart.owners,
        actions: cart.actions,
        writer: cart.writer,
        action: cart.action,
        // The action calls and the events (not the definition's own write of its initial value)
        log: inspector
          .log()
          .filter((entry) => entry.type === 'event' || entry.action)
          .map((entry) =>
            entry.type === 'event' ? `${entry.name} ${entry.app}` : `${entry.key}.${entry.action ?? '-'} ${entry.app}`,
          ),
      }
    })
    expect(seen).toEqual({
      definer: 'app1',
      owners: ['app1'],
      actions: ['add', 'clear'],
      writer: 'app3',
      action: 'clear',
      log: ['cart.add app1', 'cart:add app1', 'cart.add app1', 'cart:add app1', 'cart.clear app3'],
    })
    expect(await lighthouseErrors(page)).toEqual([])
    expect(errors).toEqual([])
  })

  test('development: a set by another app than the owner throws at the writer and is a mariner:error; values are frozen', async ({
    page,
  }) => {
    await open(page, DEV)
    await add(page, 'lantern')
    await expect(cartCount(page)).toHaveText('1')

    expect(await writeAsApp3(page)).toBe(REFUSED)
    expect(await lighthouseErrors(page)).toEqual([{ app: 'app3', info: 'owner', key: 'cart', message: REFUSED }])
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

  test("the overlay's Lighthouse section: the beacon, its owners, actions, value and writer, the log, and a dev edit", async ({
    page,
  }) => {
    await open(page, DEV)
    await add(page, 'compass')
    await expect(cartCount(page)).toHaveText('1')

    // Opened after the add (it covers the page's corner): the log is the page's since it started
    await page.keyboard.press('Alt+Shift+KeyM')
    const overlay = page.locator('mariner-dev-overlay')
    const beacon = overlay.locator('li[data-beacon="cart"]')
    await expect(beacon.locator('[data-owners]')).toHaveText('owned by app1', { timeout: 15000 })
    await expect(beacon.locator('[data-actions]')).toHaveText('add() clear()')
    await expect(beacon.locator('pre[data-value]')).toContainText('"name":"Compass"')
    await expect(beacon.locator('[data-writer]')).toContainText('set by app1 via add() at')
    // Read by both apps: app1's selection and its persist and sync, app3's two selections
    await expect(beacon.locator('[data-writer]')).toContainText(/read by app1 ×\d+, app3 ×2/)

    // The log: the writes (the init, the add() call) and the event, newest first
    const log = overlay.locator('details[data-key="lighthouse-log"]')
    await log.locator('summary').click()
    await expect(log.locator('li[data-entry="event"]').first()).toContainText('event cart:add · app1')
    await expect(log.locator('li[data-entry="write"]').first()).toContainText('cart · app1 · add()')

    // app3 empties the cart through the action: the writer is app3, by clear()
    await clearCart(page).click()
    await expect(beacon.locator('[data-writer]')).toContainText('set by app3 via clear() at')
    await expect(log.locator('li[data-entry="write"]').first()).toContainText('cart · app3 · clear()')

    // Dev: the beacon's JSON set from the overlay (the page's write, which ownership allows): app3 follows
    const edit = beacon.locator('details[data-key="edit:cart"]')
    await edit.locator('summary').click()
    await edit.locator('textarea').fill(JSON.stringify([{ id: 'lantern', name: 'Lantern', price: 17 }]))
    await edit.locator('button[data-action="set"]').click()
    await expect(cartTotal(page)).toHaveText('17')
    await expect(app1Count(page)).toHaveText('1 in the cart')
    await expect(beacon.locator('[data-writer]')).toContainText('set by page at')
    expect(await lighthouseErrors(page)).toEqual([])
  })

  test("tasks: pending beside the old value, calls at once, the newest of a latest task, a failure; the overlay's lines", async ({
    page,
  }) => {
    await tasksFlow(page, DEV, HOST)

    await page.keyboard.press('Alt+Shift+KeyM')
    const overlay = page.locator('mariner-dev-overlay')
    const beacon = overlay.locator('li[data-beacon="e2e:tide"]')
    await expect(beacon.locator('[data-tasks]')).toHaveText('async read() async follow()', { timeout: 15000 })
    await expect(beacon.locator('[data-pending]')).toHaveCount(0)
    await expect(beacon.locator('[data-writer]')).toContainText('set by chart via follow() at')
    await callTide(page, 'read', 'bay')
    await expect(beacon.locator('[data-pending]')).toHaveText('1 running')
    const log = overlay.locator('details[data-key="lighthouse-log"]')
    await log.locator('summary').click()
    await expect(log.locator('li[data-entry="write"]').first()).toContainText('e2e:tide · chart · follow()')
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

    // app3 in the second tab clears (app1's action, called by app3), and the first tab follows
    await clearCart(second).click()
    await expect(cartCount(first)).toHaveText('0')
    await expect(app1Count(first)).toHaveText('0 in the cart')
    expect(await lighthouseErrors(first)).toEqual([])
    expect(await lighthouseErrors(second)).toEqual([])
  })
})

type LighthouseInspector = {
  beacons(): {
    key: string
    definer?: string | null
    owners: string[] | null
    actions: string[]
    writer?: string | null
    action?: string
  }[]
  log(): (
    | { type: 'write'; key: string; app: string | null; action?: string }
    | { type: 'event'; name: string; app: string | null }
  )[]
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
      // The map carries the definitions from the manifests: app1's cart's initial value and its actions (and
      // Harbor's cart, the catalog's)
      expect(await mapNotes(page)).toEqual(NOTES)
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

    test('tasks: pending beside the old value, calls at once, the newest of a latest task, a failure', async ({
      page,
    }) => {
      await tasksFlow(page, server, host)
    })

    test('production: a set by another app than the owner is reported as a mariner:error, not thrown, and changes nothing; no freeze', async ({
      page,
    }) => {
      await open(page, server, { host })
      await add(page, 'lantern')
      await expect(cartCount(page)).toHaveText('1')

      expect(await writeAsApp3(page)).toBe('written')
      expect(await lighthouseErrors(page)).toEqual([{ app: 'app3', info: 'owner', key: 'cart', message: REFUSED }])
      await expect(cartCount(page)).toHaveText('1')
      expect(await heldCart(page)).toEqual({ names: ['Lantern'], frozen: false, itemFrozen: false })
    })
  })
}
