import type { APIRequestContext, Page } from '@playwright/test'
import type { RenderIslandsResult } from '../src/server/render/call'
import { SSR_E2E } from './ssr-workspace'
import { test, expect } from './setup'

// Helm on the server (server rendering, experimental) in Chromium: the ssr project's routed apps (e2e/ssr-entry.ts):
// vue-routes (vue-router at module scope, runtime cargo, the persisted `e2e:basket`, `e2e:stock` written from the
// cargo), react-routes (React Router on createHelmRouter, a loader counting its runs, `gone` redirecting, a HelmLink
// to vue-routes:item) and plain-routes (defineRoutes with a loader, reading `e2e:basket` and
// `useHelm('react-routes:order')`), on pages under the base `/routed` whose islands the render service renders for
// the page's URL (port 4902), and in sail dev's preview pages (port 4903)

const PAGES = `http://localhost:${SSR_E2E.pages}`
const ROUTED = `${PAGES}/routed`
const PREVIEW = `http://localhost:${SSR_E2E.dev}/${SSR_E2E.rootBase}/_preview`
const BASKET = 'mariner-lighthouse:e2e:basket'

type Recorded = {
  type: string
  island: string | null
  phase?: string
  info?: string
  hydrated?: boolean
  message?: string
}

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${ROUTED}/orders/7`)
  if (!response.ok()) throw new Error(`${PAGES} is not served: build mariner-fe (pnpm build in packages/mariner)`)
})

const events = (page: Page) => page.evaluate(() => (window as unknown as { events: Recorded[] }).events)

const mounted = async (page: Page, count: number) => {
  await expect
    .poll(async () => (await events(page)).filter((event) => event.type === 'mariner-island:mount').length, {
      timeout: 20000,
    })
    .toBe(count)
}

/** Each island's mount: hydrated or mounted, by island */
const mounts = async (page: Page) =>
  Object.fromEntries(
    (await events(page))
      .filter((event) => event.type === 'mariner-island:mount')
      .map((event) => [event.island, event.hydrated ? 'hydrated' : 'mounted']),
  )

/** What the page's console and errors say of hydration (React's and Vue's warnings, a page error) */
const hydrationProblems = (page: Page) => {
  const found: string[] = []
  page.on('console', (message) => {
    if (/hydrat|mismatch|did not match/i.test(message.text())) found.push(message.text())
  })
  page.on('pageerror', (error) => found.push(error.message))
  return found
}

/** The loaders that ran in the page (their counters on `globalThis`) */
const browserRuns = (page: Page) =>
  page.evaluate(() => {
    const runs = globalThis as { __reactRoutesRuns?: number; __plainRoutesRuns?: number }
    return { 'react-routes': runs.__reactRoutesRuns ?? 0, 'plain-routes': runs.__plainRoutesRuns ?? 0 }
  })

/** How many times the routed apps' loaders ran in the server's process */
const serverRuns = async (request: APIRequestContext) =>
  (await (await request.get(`${PAGES}/runs`)).json()) as Record<'react-routes' | 'plain-routes', number>

/** The service's answers the page was assembled from */
const renderCalls = (page: Page) =>
  page.evaluate(() => JSON.parse(document.getElementById('render-calls')!.textContent!) as RenderIslandsResult[])

/** An island's HTML in a page's HTML */
const islandHtml = (html: string, id: string) =>
  new RegExp(`<mariner-island id="${id}"[^>]*>(.*?)</mariner-island>`).exec(html)?.[1]

/** An app's state script in a page's HTML */
const stateScript = (html: string, app: string) => {
  const found = new RegExp(
    `<script type="application/json" data-mariner="lighthouse" data-app="${app}">(.*?)</script>`,
  ).exec(html)?.[1]
  return found === undefined ? undefined : (JSON.parse(found) as { state?: object; seen?: unknown[][] })
}

test.describe('Helm on the server — the render service', () => {
  test("renders each URL's route in the HTML, before any script: each app alone, its state for the browser", async ({
    request,
  }) => {
    const order = await (await request.get(`${ROUTED}/orders/7`)).text()
    expect(islandHtml(order, 'react-routes')).toMatch(
      /^<div class="order"><p class="order-id">order <!-- -->7<!-- --> run <!-- -->\d+<\/p><a class="to-orders" href="\/routed\/orders"[^>]*>all orders<\/a><a class="to-item" href="\/routed\/item\/5">item 5<\/a><\/div>$/,
    )
    // vue-routes is elsewhere (its router renders nothing); plain-routes sees the order's match, not its data
    expect(islandHtml(order, 'vue-routes')).toBe('<!---->')
    expect(islandHtml(order, 'plain-routes')).toBe(
      '<div class="plain"><p class="board">no board</p><p class="watching">watching order 7</p><p class="plain-basket">basket unknown</p></div>',
    )
    // React Router's hydration data in react-routes' state script
    const data = stateScript(order, 'react-routes')!.seen!.find(([key]) => key === 'mariner:helm:data')![1] as {
      router: { loaderData: { order: { id: string } } }
    }
    expect(data.router.loaderData.order.id).toBe('7')

    const item = await (await request.get(`${ROUTED}/item/2`)).text()
    expect(islandHtml(item, 'vue-routes')).toBe(
      '<div class="item"><p class="item-id">item 2</p><p class="stock">stock 5</p><p class="basket">basket unknown</p><button type="button" class="add">add</button></div>',
    )
    expect(islandHtml(item, 'react-routes')).toBe('')
    // The beacon written from the cargo is vue-routes' state; the persisted basket is seen as undefined
    expect(stateScript(item, 'vue-routes')).toMatchObject({ state: { 'e2e:stock': 5 } })
    expect(stateScript(item, 'vue-routes')!.seen).toContainEqual(['e2e:basket'])
    expect(stateScript(item, 'plain-routes')!.seen).toContainEqual(['e2e:basket'])

    const board = await (await request.get(`${ROUTED}/board/3`)).text()
    expect(islandHtml(board, 'plain-routes')).toMatch(/<p class="board">Board 3 run \d+<\/p>/)
  })

  for (const [path, hydrated] of [
    ['orders/7', ['plain-routes', 'react-routes', 'vue-routes']],
    ['item/2', ['plain-routes', 'vue-routes']],
    ['board/3', ['plain-routes', 'vue-routes']],
  ] as const) {
    test(`hydrates /routed/${path} with no mismatch and runs no loader in the browser`, async ({ page }) => {
      const problems = hydrationProblems(page)
      await page.goto(`${ROUTED}/${path}`)
      await mounted(page, 3)
      expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
      expect(problems).toEqual([])
      const all = await mounts(page)
      expect(
        Object.keys(all)
          .filter((island) => all[island] === 'hydrated')
          .sort(),
      ).toEqual(hydrated)
      expect(await browserRuns(page)).toEqual({ 'react-routes': 0, 'plain-routes': 0 })
      // The server's nodes are the ones the apps run on
      const kept = await page.evaluate(() =>
        Object.entries((window as unknown as { serverNodes: Record<string, Element | null> }).serverNodes)
          .filter(([, node]) => node)
          .every(([id, node]) => node!.isConnected && document.getElementById(id)!.firstElementChild === node),
      )
      expect(kept).toBe(true)
      // After hydration: the page's values (no basket stored: its initial)
      await expect(page.locator('#plain-routes .plain-basket')).toHaveText('basket 0')
    })
  }

  test('keeps the loader data the server rendered: the same run in the browser', async ({ page }) => {
    await page.goto(`${ROUTED}/orders/7`)
    await mounted(page, 3)
    const html = await page.evaluate(
      () => (window as unknown as { serverNodes: Record<string, Element> }).serverNodes['react-routes']!.outerHTML,
    )
    const run = /run (?:<!-- -->)?(\d+)/.exec(html)![1]
    await expect(page.locator('#react-routes .order-id')).toHaveText(`order 7 run ${run}`)
    await page.goto(`${ROUTED}/board/3`)
    await mounted(page, 3)
    await expect(page.locator('#plain-routes .board')).toHaveText(/^Board 3 run \d+$/)
    expect(await browserRuns(page)).toEqual({ 'react-routes': 0, 'plain-routes': 0 })
  })

  test('navigates in the browser afterwards: React Router, Helm and another app’s route, no page load', async ({
    page,
  }) => {
    await page.goto(`${ROUTED}/orders/7`)
    await mounted(page, 3)
    await page.evaluate(() => Object.assign(window, { marker: 'kept' }))

    // React Router's link: its loader runs in the browser now; plain-routes follows the route
    await page.locator('#react-routes .to-orders').click()
    await expect(page).toHaveURL(`${ROUTED}/orders`)
    await expect(page.locator('#react-routes .orders-count')).toHaveText('3 orders')
    await expect(page.locator('#plain-routes .watching')).toHaveText('no order')
    await page.locator('#react-routes .to-order').click()
    await expect(page).toHaveURL(`${ROUTED}/orders/8`)
    await expect(page.locator('#react-routes .order-id')).toHaveText('order 8 run 2')
    await expect(page.locator('#plain-routes .watching')).toHaveText('watching order 8')

    // A HelmLink to vue-routes' route: vue-routes renders it, react-routes is elsewhere
    await page.locator('#react-routes .to-item').click()
    await expect(page).toHaveURL(`${ROUTED}/item/5`)
    await expect(page.locator('#vue-routes .item-id')).toHaveText('item 5')
    await expect(page.locator('#vue-routes .stock')).toHaveText('stock 8')
    await expect(page.locator('#react-routes .order')).toHaveCount(0)
    await expect(page.locator('#plain-routes .watching')).toHaveText('no order')

    await page.goBack()
    await expect(page).toHaveURL(`${ROUTED}/orders/8`)
    await expect(page.locator('#react-routes .order-id')).toHaveText(/^order 8 run \d+$/)
    await expect(page.locator('#vue-routes .item')).toHaveCount(0)
    expect(await page.evaluate(() => (window as unknown as { marker?: string }).marker)).toBe('kept')
  })

  test("renders nothing for a URL no app's route matches, and the islands start", async ({ page, request }) => {
    const html = await (await request.get(`${ROUTED}/nowhere`)).text()
    expect(islandHtml(html, 'vue-routes')).toBe('<!---->')
    expect(islandHtml(html, 'react-routes')).toBe('')
    const problems = hydrationProblems(page)
    await page.goto(`${ROUTED}/nowhere`)
    await mounted(page, 3)
    expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(problems).toEqual([])
    await expect(page.locator('#vue-routes')).toBeEmpty()
    await expect(page.locator('#react-routes')).toBeEmpty()
    await expect(page.locator('#plain-routes .board')).toHaveText('no board')
  })

  test("a loader's redirect: the island falls back with the URL in the answer, and the browser follows it", async ({
    page,
  }) => {
    const problems = hydrationProblems(page)
    const documents: string[] = []
    page.on('request', (request) => {
      if (request.isNavigationRequest()) documents.push(new URL(request.url()).pathname)
    })
    await page.goto(`${ROUTED}/gone`)
    const [call] = await renderCalls(page)
    const island = call!.islands.find((one) => one.app === 'react-routes')!
    expect(island.redirect).toBe(`${ROUTED}/orders`)
    expect(island.attributes).not.toHaveProperty('ssr')
    expect(island.error).toBeDefined()
    // The other apps render as usual
    expect(call!.islands.filter((one) => one.app !== 'react-routes').map((one) => 'ssr' in one.attributes)).toEqual([
      true,
      true,
    ])
    // The fallen-back island runs the loader in the browser, which redirects before its router is live on the page:
    // a page load, which the server renders at the new URL
    await expect(page).toHaveURL(`${ROUTED}/orders`)
    await expect(page.locator('#react-routes .orders-count')).toHaveText('3 orders')
    expect(documents).toEqual(['/routed/gone', '/routed/orders'])
    await mounted(page, 3)
    expect((await mounts(page))['react-routes']).toBe('hydrated')
    expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(problems).toEqual([])
  })

  test('renders page views at other URLs at once, each its own (module-scope routers, loaders)', async ({
    request,
  }) => {
    const paths = ['orders/7', 'orders/8', 'item/1', 'item/2', 'orders/7', 'item/1']
    const pages = await Promise.all(paths.map(async (path) => (await request.get(`${ROUTED}/${path}`)).text()))
    pages.forEach((html, i) => {
      const [kind, id] = paths[i]!.split('/')
      if (kind === 'orders') {
        expect(islandHtml(html, 'react-routes')).toContain(`order <!-- -->${id}<!-- --> run`)
        expect(islandHtml(html, 'plain-routes')).toContain(`watching order ${id}`)
        expect(islandHtml(html, 'vue-routes')).toBe('<!---->')
      } else {
        expect(islandHtml(html, 'vue-routes')).toContain(`<p class="item-id">item ${id}</p>`)
        expect(islandHtml(html, 'vue-routes')).toContain(`<p class="stock">stock ${id === '1' ? 3 : 5}</p>`)
        expect(islandHtml(html, 'react-routes')).toBe('')
      }
    })
  })

  test("a persisted basket the visitor has: hydrated as the server rendered it (undefined), then the visitor's", async ({
    page,
  }) => {
    await page.addInitScript((key) => {
      if (location.port === '4902' && !sessionStorage.getItem(key)) sessionStorage.setItem(key, '["a","b"]')
    }, BASKET)
    const problems = hydrationProblems(page)
    await page.goto(`${ROUTED}/item/2`)
    await mounted(page, 3)
    const server = await page.evaluate(() =>
      Object.fromEntries(
        Object.entries((window as unknown as { serverNodes: Record<string, Element | null> }).serverNodes).map(
          ([id, node]) => [id, node?.isConnected ?? null],
        ),
      ),
    )
    expect(server).toEqual({ 'vue-routes': true, 'react-routes': null, 'plain-routes': true })
    expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(problems).toEqual([])
    await expect(page.locator('#vue-routes .basket')).toHaveText('basket 2')
    await expect(page.locator('#plain-routes .plain-basket')).toHaveText('basket 2')
    // The owner's action from its island: every reader follows, the storage too
    await page.locator('#vue-routes .add').click()
    await expect(page.locator('#vue-routes .basket')).toHaveText('basket 3')
    await expect(page.locator('#plain-routes .plain-basket')).toHaveText('basket 3')
    expect(await page.evaluate((key) => sessionStorage.getItem(key), BASKET)).toBe('["a","b","2"]')
  })

  test('a page view in two calls runs each loader once: the second call renders with the carried data', async ({
    page,
    request,
  }) => {
    for (const [path, app, text] of [
      ['orders/7', 'react-routes', /order <!-- -->7<!-- --> run <!-- -->(\d+)/],
      ['board/3', 'plain-routes', /Board 3 run (\d+)/],
    ] as const) {
      const before = await serverRuns(request)
      const html = await (await request.get(`${ROUTED}/${path}?calls=2`)).text()
      const after = await serverRuns(request)
      expect(after[app] - before[app]).toBe(1)
      const runs = [`${app}-1`, `${app}-2`].map((id) => text.exec(islandHtml(html, id) ?? '')?.[1])
      expect(runs[0]).toBeDefined()
      expect(runs[1]).toBe(runs[0])
    }
    const problems = hydrationProblems(page)
    await page.goto(`${ROUTED}/orders/7?calls=2`)
    await mounted(page, 5)
    expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(problems).toEqual([])
    expect(await browserRuns(page)).toEqual({ 'react-routes': 0, 'plain-routes': 0 })
  })

  test('one call per microfrontend, in parallel: each app prepares alone, the page hydrates with no mismatch', async ({
    page,
    request,
  }) => {
    const before = await serverRuns(request)
    const problems = hydrationProblems(page)
    await page.goto(`${ROUTED}/orders/7?calls=app`)
    await mounted(page, 3)
    // Three calls, one per app; react-routes' loader ran once (plain-routes has no route at this URL)
    const calls = await renderCalls(page)
    expect(calls.map((call) => call.islands.map((island) => island.app))).toEqual([
      ['vue-routes'],
      ['react-routes'],
      ['plain-routes'],
    ])
    const after = await serverRuns(request)
    expect(after['react-routes'] - before['react-routes']).toBe(1)
    expect(after['plain-routes']).toBe(before['plain-routes'])
    expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(problems).toEqual([])
    expect(await browserRuns(page)).toEqual({ 'react-routes': 0, 'plain-routes': 0 })
    // plain-routes sees react-routes' match from the URL alone, in its own call as in one call for the page
    await expect(page.locator('#plain-routes .watching')).toHaveText('watching order 7')
  })
})

test.describe('Helm on the server — sail dev', () => {
  /** Records the islands' events (the preview pages have no recorder of their own) */
  const record = (page: Page) =>
    page.addInitScript(() => {
      const view = window as unknown as { events: Recorded[] }
      view.events = []
      for (const type of ['mariner:error', 'mariner-island:error', 'mariner-island:mount']) {
        addEventListener(
          type,
          (event) => {
            const detail = (event as CustomEvent<Omit<Recorded, 'type' | 'island'>>).detail
            const island = (event.target as Element).closest?.('mariner-island')
            view.events.push({ type, island: island?.id ?? null, ...detail, message: String(detail?.message ?? '') })
          },
          true,
        )
      }
    })

  for (const [path, islands, text] of [
    ['react-routes/orders/7', ['react-routes'], /order 7 run \d+/],
    ['vue-routes,plain-routes/item/2', ['vue-routes', 'plain-routes'], /item 2/],
  ] as const) {
    test(`renders /_preview/${path} on the server and hydrates it`, async ({ page, request }) => {
      const html = await (await request.get(`${PREVIEW}/${path}`)).text()
      for (const app of islands) expect(html).toContain(`name="${app}" data-mariner-preview="${app}" ssr>`)
      expect(html.replace(/<!-- -->/g, '')).toMatch(text)
      await record(page)
      // A stored basket other than the server's undefined: Vue's development build reports a mismatch, so this shows
      // the Vue binding hydrating with what the server read
      await page.addInitScript((key) => sessionStorage.setItem(key, '["a","b"]'), BASKET)
      const problems = hydrationProblems(page)
      // A fresh workspace: Vite's dependency optimizer may reload the page once on its first load
      await expect(async () => {
        await page.goto(`${PREVIEW}/${path}`)
        await mounted(page, islands.length)
      }).toPass({ timeout: 90000 })
      const recorded = await events(page)
      expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
      expect(recorded.map((event) => event.hydrated)).toEqual(islands.map(() => true))
      expect(problems).toEqual([])
      if (path.startsWith('react-routes')) {
        await expect(page.locator('.order-id')).toHaveText(/^order 7 run \d+$/)
        expect(await browserRuns(page)).toEqual({ 'react-routes': 0, 'plain-routes': 0 })
      } else {
        await expect(page.locator('.item-id')).toHaveText('item 2')
        await expect(page.locator('.basket')).toHaveText('basket 2')
        await expect(page.locator('.plain-basket')).toHaveText('basket 2')
      }
    })
  }
})
