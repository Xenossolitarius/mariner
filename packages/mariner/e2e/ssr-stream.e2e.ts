import type { Page } from '@playwright/test'
import { SSR_E2E } from './ssr-workspace'
import { test, expect } from './setup'

// Streamed pages (server rendering, experimental; step 6) in Chromium: the ssr project's pages server (e2e/ssr-entry.ts)
// writes the call's start line (each app's stylesheets and pinned module) in the head, then in any order the islands at
// once with `stream` and a fallback and each microfrontend's result (`streamedMarkup` of its call) as its call finishes,
// which the island runtime (loaded `async`) swaps in and hydrates as it arrives; or in order, each island in its place
// (`inOrderMarkup`) once its app's part came, begun by the bare marker after it

const PAGES = `http://localhost:${SSR_E2E.pages}`
const BASKET = 'mariner-lighthouse:e2e:basket'

type Recorded = { type: string; island: string | null; phase?: string; info?: string; hydrated?: boolean }
type Swap = {
  arrived?: number
  swapped?: number
  ended?: number
  mounted?: number
  lighthouse?: boolean
  color?: string
}

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${PAGES}/ssr`)
  if (!response.ok()) throw new Error(`${PAGES} is not served: build mariner-fe (pnpm build in packages/mariner)`)
})

const recorded = (page: Page) =>
  page.evaluate(() => {
    const seen = window as unknown as {
      events: Recorded[]
      swaps: Record<string, Swap>
      violations: string[]
      domContentLoaded?: number
    }
    return {
      events: seen.events,
      swaps: seen.swaps,
      violations: seen.violations,
      domContentLoaded: seen.domContentLoaded,
      // When each request started and ended (resource timing), and when the start line and each app's line came
      resources: performance.getEntriesByType('resource').map((entry) => ({
        url: entry.name,
        start: entry.startTime,
        end: (entry as PerformanceResourceTiming).responseEnd,
      })),
      timing: JSON.parse(document.getElementById('stream-timing')?.textContent ?? 'null') as {
        start?: number
        apps: Record<string, number>
      } | null,
      // Each island's first element: still the node its result brought (hydrated), or another (mounted)
      kept: Object.fromEntries(
        [...document.querySelectorAll('mariner-island')].map((island) => [
          island.id,
          (island.firstElementChild as { __server?: boolean } | null)?.__server === true,
        ]),
      ),
      left: document.querySelectorAll('template, mariner-swap').length,
    }
  })

const mounted = async (page: Page, count: number) => {
  await expect
    .poll(async () => (await recorded(page)).events.filter((event) => event.type === 'mariner-island:mount').length, {
      timeout: 20000,
    })
    .toBe(count)
}

/** Each island's mount: hydrated or mounted */
const mounts = (events: Recorded[]) =>
  Object.fromEntries(
    events
      .filter((event) => event.type === 'mariner-island:mount')
      .map((event) => [event.island, event.hydrated ? 'hydrated' : 'mounted']),
  )

/** The request of a URL matching `pattern`, which must be the only one */
const resource = (resources: { url: string; start: number; end: number }[], pattern: RegExp) => {
  const found = resources.filter((entry) => pattern.test(entry.url))
  expect(found.map((entry) => entry.url)).toHaveLength(1)
  return found[0]!
}

/** Every URL the page asked for, each once */
const once = (requests: string[]) => {
  const twice = requests.filter((url, i) => requests.indexOf(url) !== i)
  expect(twice).toEqual([])
}

/** What the console and the page's errors say of hydration and the CSP */
const problems = (page: Page) => {
  const found: string[] = []
  page.on('console', (message) => {
    if (/hydrat|mismatch|did not match|Content Security Policy|Trusted Type/i.test(message.text()))
      found.push(message.text())
  })
  page.on('pageerror', (error) => found.push(error.message))
  return found
}

test.describe('a streamed page: each microfrontend swapped in and hydrated as its result arrives', () => {
  test('the fast app hydrates before the slow one’s result arrives; both keep the server’s nodes, styled at the swap', async ({
    page,
  }) => {
    const found = problems(page)
    const requests: string[] = []
    page.on('request', (request) => requests.push(request.url()))
    const response = await page.goto(`${PAGES}/stream?slow=vue-shop&delay=1500`)
    // Headers before any island rendered: never cached, the visitor's seed drawn for the page view
    expect(response!.headers()['cache-control']).toBe('no-store, private')
    expect(await response!.headerValue('set-cookie')).toMatch(/^mariner_seed=[\w-]+; Max-Age=2592000; Path=\//)
    await mounted(page, 2)
    const { events, swaps, kept, left, domContentLoaded } = await recorded(page)

    expect(mounts(events)).toEqual({ vue: 'hydrated', react: 'hydrated' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(found).toEqual([])
    expect(kept).toEqual({ vue: true, react: true })
    // react-app interactive while vue-shop's call was still held, and before the document ended
    expect(swaps.react.mounted).toBeLessThan(swaps.vue.arrived!)
    expect(swaps.react.mounted).toBeLessThan(domContentLoaded!)
    expect(swaps.vue.arrived! - swaps.react.arrived!).toBeGreaterThan(1000)
    // vue-shop's stylesheet loaded before its HTML went in: styled at the swap
    expect(swaps.vue.color).toBe('rgb(1, 2, 3)')
    expect(left).toBe(0)
    expect(await page.locator('head link[data-mariner-css="vue-shop"]').count()).toBe(1)
    expect(await page.locator('head script[data-mariner="cargo"][data-app="vue-shop"]').count()).toBe(1)
    // The pinned releases' modules, the cargo from the page: no navigator.js, no cargo-data.js; nothing asked twice
    expect(requests.filter((url) => /\/navigator\.js|cargo-data\.js/.test(url))).toEqual([])
    once(requests)
    // The start line's stylesheet and module, in the head before any render: vue-shop's asked long before its result
    const { resources, timing } = await recorded(page)
    const css = resource(resources, /\/vue-shop\/style-[\w-]+\.css$/)
    const module = resource(resources, /\/vue-shop\/navigator-[\w-]+\.js$/)
    expect(css.end).toBeLessThan(swaps.vue.arrived!)
    expect(module.start).toBeLessThan(swaps.vue.arrived!)
    expect(timing!.start).toBeLessThanOrEqual(timing!.apps['react-app']!)
    console.log(
      `any order: start line at ${timing!.start} ms, react-app ${timing!.apps['react-app']} ms, vue-shop ${timing!.apps['vue-shop']} ms;` +
        ` vue-shop css ${Math.round(css.start)}–${Math.round(css.end)} ms, module from ${Math.round(module.start)} ms, its result at ${Math.round(swaps.vue.arrived!)} ms`,
    )
    await expect(page.locator('#vue .greeting')).toContainText('N')
    // Interactive: the counters answer
    await page.locator('#react button').first().click()
    await page.locator('#vue button').first().click()
    expect((await recorded(page)).events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  })

  test('a microfrontend with no result mounts in the browser at the end of the document', async ({ page }) => {
    const found = problems(page)
    await page.goto(`${PAGES}/stream?missing=react-app`)
    await mounted(page, 2)
    const { events, swaps, kept } = await recorded(page)
    expect(mounts(events)).toEqual({ vue: 'hydrated', react: 'mounted' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(found).toEqual([])
    expect(swaps.react.ended).toBeGreaterThan(0)
    expect(swaps.react.arrived).toBeUndefined()
    expect(kept.vue).toBe(true)
    await expect(page.locator('#react .fallback')).toHaveCount(0)
    await expect(page.locator('#react .react-box')).toBeVisible()
  })

  test('a late result’s state reaches the Lighthouse other apps installed: React Router hydrates with its data', async ({
    page,
  }) => {
    const found = problems(page)
    await page.goto(`${PAGES}/routed/orders/7?stream=1&slow=react-routes&delay=1500`)
    await mounted(page, 3)
    const { events, swaps, kept } = await recorded(page)
    expect(mounts(events)).toEqual({ 'vue-routes': 'hydrated', 'react-routes': 'hydrated', 'plain-routes': 'hydrated' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(found).toEqual([])
    // Lighthouse ran (the other apps hydrated) before react-routes' result came
    expect(swaps['react-routes'].lighthouse).toBe(true)
    expect(swaps['plain-routes'].mounted).toBeLessThan(swaps['react-routes'].arrived!)
    expect(kept['react-routes']).toBe(true)
    // Its loader's data from the result's state: no loader ran in the browser
    expect(
      await page.evaluate(() => {
        const runtime = (globalThis as Record<symbol, { serverValue(app: string, key: string): unknown }>)[
          Symbol.for('mariner.lighthouse')
        ]
        return {
          runs: (globalThis as { __reactRoutesRuns?: number }).__reactRoutesRuns ?? 0,
          data: runtime.serverValue('react-routes', 'mariner:helm:data') !== undefined,
        }
      }),
    ).toEqual({ runs: 0, data: true })
  })

  test('a late Vue result hydrates with what it rendered: the persisted basket undefined, then the visitor’s', async ({
    page,
  }) => {
    await page.addInitScript((key) => {
      if (location.port === '4902' && !sessionStorage.getItem(key)) sessionStorage.setItem(key, '["a","b"]')
    }, BASKET)
    const found = problems(page)
    await page.goto(`${PAGES}/routed/item/2?stream=1&slow=vue-routes&delay=1500`)
    await mounted(page, 3)
    const { events, swaps, kept } = await recorded(page)
    // react-routes renders nothing at an item's URL (not its route): no HTML to hydrate, it mounts
    expect(mounts(events)).toEqual({ 'vue-routes': 'hydrated', 'react-routes': 'mounted', 'plain-routes': 'hydrated' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(found).toEqual([])
    expect(swaps['vue-routes'].lighthouse).toBe(true)
    expect(kept['vue-routes']).toBe(true)
    expect(
      await page.evaluate(() => {
        const runtime = (globalThis as Record<symbol, { serverValue(app: string, key: string): unknown }>)[
          Symbol.for('mariner.lighthouse')
        ]
        return [runtime.serverValue('vue-routes', 'e2e:stock'), runtime.serverValue('vue-routes', 'e2e:basket')]
      }),
    ).toEqual([{ value: 5 }, { value: undefined }])
    await expect(page.locator('#vue-routes .stock')).toHaveText('stock 5')
    await expect(page.locator('#vue-routes .basket')).toHaveText('basket 2')
    await expect(page.locator('#plain-routes .plain-basket')).toHaveText('basket 2')
  })

  test('under a strict CSP with Trusted Types: no violation, the start line’s stylesheet applies', async ({ page }) => {
    const found = problems(page)
    await page.goto(`${PAGES}/stream?csp&slow=vue-shop&delay=300`)
    await mounted(page, 2)
    const { events, swaps, violations, kept } = await recorded(page)
    expect(mounts(events)).toEqual({ vue: 'hydrated', react: 'hydrated' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(violations).toEqual([])
    expect(found).toEqual([])
    expect(kept).toEqual({ vue: true, react: true })
    expect(swaps.vue.color).toBe('rgb(1, 2, 3)')
    await expect(page.locator('#react .react-box')).toHaveCSS('color', 'rgb(4, 5, 6)')
  })

  test('a visitor with a seed keeps it: no new cookie', async ({ page, context }) => {
    await page.goto(`${PAGES}/stream`)
    await mounted(page, 2)
    const seed = (await context.cookies()).find((cookie) => cookie.name === 'mariner_seed')?.value
    expect(seed).toBeTruthy()
    const again = await page.goto(`${PAGES}/stream`)
    expect(await again!.headerValue('set-cookie')).toBeNull()
    await mounted(page, 2)
    expect((await context.cookies()).find((cookie) => cookie.name === 'mariner_seed')?.value).toBe(seed)
  })
})

test.describe('a page streamed in order: each island in its place, hydrated as it arrives', () => {
  test('a slow island holds the ones after it while the one before it hydrates; no mismatch; Lighthouse state restored', async ({
    page,
  }) => {
    const found = problems(page)
    const requests: string[] = []
    page.on('request', (request) => requests.push(request.url()))
    const response = await page.goto(`${PAGES}/routed/orders/7?stream=1&order=in&slow=react-routes&delay=1500`)
    expect(response!.headers()['cache-control']).toBe('no-store, private')
    await mounted(page, 3)
    const { events, swaps, kept, domContentLoaded, resources, timing } = await recorded(page)
    expect(mounts(events)).toEqual({ 'vue-routes': 'hydrated', 'react-routes': 'hydrated', 'plain-routes': 'hydrated' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(found).toEqual([])
    // vue-routes renders no element at orders' URL (not its route): nothing to keep
    expect(kept).toEqual({ 'vue-routes': false, 'react-routes': true, 'plain-routes': true })
    // vue-routes hydrated (its marker began it) while react-routes held the page, before the document ended
    expect(swaps['vue-routes'].mounted).toBeLessThan(swaps['react-routes'].arrived!)
    expect(swaps['vue-routes'].mounted).toBeLessThan(domContentLoaded!)
    expect(swaps['react-routes'].arrived! - swaps['vue-routes'].arrived!).toBeGreaterThan(1000)
    // plain-routes, rendered long before, only after it
    expect(swaps['plain-routes'].arrived).toBeGreaterThanOrEqual(swaps['react-routes'].arrived!)
    expect(timing!.apps['plain-routes']).toBeLessThan(timing!.apps['react-routes']! + 1500)
    // react-routes' module asked before its HTML came; its state reached the Lighthouse vue-routes started
    expect(resource(resources, /\/react-routes\/navigator-[\w-]+\.js$/).start).toBeLessThan(
      swaps['react-routes'].arrived!,
    )
    expect(swaps['react-routes'].lighthouse).toBe(true)
    expect(
      await page.evaluate(() => {
        const runtime = (globalThis as Record<symbol, { serverValue(app: string, key: string): unknown }>)[
          Symbol.for('mariner.lighthouse')
        ]
        return {
          runs: (globalThis as { __reactRoutesRuns?: number }).__reactRoutesRuns ?? 0,
          data: runtime.serverValue('react-routes', 'mariner:helm:data') !== undefined,
        }
      }),
    ).toEqual({ runs: 0, data: true })
    once(requests)
  })

  test('the HTML in place, styled as it arrives: the stylesheet and module asked before it; interactive', async ({
    page,
  }) => {
    const found = problems(page)
    const requests: string[] = []
    page.on('request', (request) => requests.push(request.url()))
    await page.goto(`${PAGES}/stream?order=in&slow=vue-shop&delay=1500`)
    await mounted(page, 2)
    const { events, swaps, kept, left, resources, timing, domContentLoaded } = await recorded(page)
    expect(mounts(events)).toEqual({ vue: 'hydrated', react: 'hydrated' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(found).toEqual([])
    expect(kept).toEqual({ vue: true, react: true })
    // vue-shop first and slow: react-app after it
    expect(swaps.react.arrived).toBeGreaterThanOrEqual(swaps.vue.arrived!)
    // Its marker begins it before the document ends (hydrated by then only where a later island holds the page: above)
    expect(swaps.vue.arrived).toBeLessThan(domContentLoaded!)
    // Styled as it arrived: the start line's stylesheet in the head, loaded before; its module asked before too
    expect(swaps.vue.color).toBe('rgb(1, 2, 3)')
    const css = resource(resources, /\/vue-shop\/style-[\w-]+\.css$/)
    const module = resource(resources, /\/vue-shop\/navigator-[\w-]+\.js$/)
    expect(css.end).toBeLessThan(swaps.vue.arrived!)
    expect(module.start).toBeLessThan(swaps.vue.arrived!)
    expect(resource(resources, /\/react-app\/navigator-[\w-]+\.js/).start).toBeLessThan(swaps.react.arrived!)
    console.log(
      `in order: start line at ${timing!.start} ms, react-app ${timing!.apps['react-app']} ms, vue-shop ${timing!.apps['vue-shop']} ms;` +
        ` vue-shop css ${Math.round(css.start)}–${Math.round(css.end)} ms, module from ${Math.round(module.start)} ms, its HTML at ${Math.round(swaps.vue.arrived!)} ms`,
    )
    once(requests)
    expect(requests.filter((url) => /\/navigator\.js|cargo-data\.js/.test(url))).toEqual([])
    // Each head part moved to the head, its template and marker gone; each bare marker gone once it began its island
    expect(left).toBe(0)
    expect(await page.locator('head script[data-mariner="cargo"][data-app="vue-shop"]').count()).toBe(1)
    await page.locator('#react button').first().click()
    await page.locator('#vue button').first().click()
    await expect(page.locator('#vue button').first()).toHaveText('clicked 1')
  })

  test('a failed island keeps its fallback and mounts at its marker', async ({ page }) => {
    const found = problems(page)
    await page.goto(`${PAGES}/stream?order=in&broken`)
    await mounted(page, 3)
    const { events } = await recorded(page)
    expect(mounts(events)).toEqual({ vue: 'hydrated', broken: 'mounted', react: 'hydrated' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(found).toEqual([])
    await expect(page.locator('#broken .broken')).toHaveText('rendered in the browser')
    await expect(page.locator('#broken .fallback')).toHaveCount(0)
  })

  test('in a grid of islands: no marker takes a cell, before the runtime runs (no JavaScript) or after', async ({
    page,
    browser,
  }) => {
    // Each island's cell: its column and row in the three-column grid
    const cells = (target: Page) =>
      target.locator('#islands > *').evaluateAll((children) => {
        const grid = document.getElementById('islands')!.getBoundingClientRect()
        const width = grid.width / 3
        return children.map((child) => {
          const box = child.getBoundingClientRect()
          return {
            tag: child.localName,
            box: box.width > 0 || box.height > 0,
            column: Math.round((box.left - grid.left) / width),
            row: Math.round(box.top - grid.top),
          }
        })
      })

    // Without JavaScript the markers stay in the page: hidden, no box, the islands in the first two cells
    const context = await browser.newContext({ javaScriptEnabled: false })
    const still = await context.newPage()
    await still.goto(`${PAGES}/stream?order=in&grid`)
    await expect(still.locator('#react .react-box')).toBeVisible()
    const before = await cells(still)
    // A bare marker after each island (and one after each head part's template)
    expect(before.filter(({ tag }) => tag === 'mariner-swap').length).toBeGreaterThanOrEqual(2)
    expect(before.filter(({ tag }) => tag !== 'mariner-island').every(({ box }) => !box)).toBe(true)
    const islandsBefore = before.filter(({ tag }) => tag === 'mariner-island')
    expect(islandsBefore.map(({ column }) => column)).toEqual([0, 1])
    expect(islandsBefore[0].row).toBe(islandsBefore[1].row)
    await context.close()

    // With it: every marker gone once its island began, the islands side by side, hydrated
    const found = problems(page)
    await page.goto(`${PAGES}/stream?order=in&grid`)
    await mounted(page, 2)
    const { events, left } = await recorded(page)
    expect(mounts(events)).toEqual({ vue: 'hydrated', react: 'hydrated' })
    expect(found).toEqual([])
    expect(left).toBe(0)
    const after = await cells(page)
    expect(after.map(({ tag, column }) => [tag, column])).toEqual([
      ['mariner-island', 0],
      ['mariner-island', 1],
    ])
    expect(after[0].row).toBe(after[1].row)
  })

  test('without JavaScript: the HTML in place and styled', async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false })
    const page = await context.newPage()
    await page.goto(`${PAGES}/stream?order=in`)
    await expect(page.locator('#vue .greeting')).toContainText('N')
    await expect(page.locator('#vue .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
    await expect(page.locator('#react .react-box')).toHaveCSS('color', 'rgb(4, 5, 6)')
    await expect(page.locator('.fallback')).toHaveCount(0)
    await context.close()
  })

  test('under a strict CSP with Trusted Types: no violation, hydrated, styled', async ({ page }) => {
    const found = problems(page)
    await page.goto(`${PAGES}/stream?order=in&csp&slow=vue-shop&delay=300`)
    await mounted(page, 2)
    const { events, swaps, violations, kept } = await recorded(page)
    expect(mounts(events)).toEqual({ vue: 'hydrated', react: 'hydrated' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(violations).toEqual([])
    expect(found).toEqual([])
    expect(kept).toEqual({ vue: true, react: true })
    expect(swaps.vue.color).toBe('rgb(1, 2, 3)')
    await expect(page.locator('#react .react-box')).toHaveCSS('color', 'rgb(4, 5, 6)')
  })
})

test.describe('a page posted to the page endpoint: rendered whole, sent as a backend’s middleware sends it', () => {
  /** The answer without its HTML, as the page embeds it */
  const answerOf = (page: Page) =>
    page.evaluate(() => JSON.parse(document.getElementById('page-answer')!.textContent!) as Record<string, unknown>)
  /** Each island's first node before the runtime ran: still its first node */
  const keptNodes = (page: Page) =>
    page.evaluate(() =>
      Object.fromEntries(
        Object.entries((window as unknown as { serverNodes: Record<string, Element | null> }).serverNodes).map(
          ([id, node]) => [id, !!node && node.isConnected && document.getElementById(id)!.firstElementChild === node],
        ),
      ),
    )

  test('hydrated with no error, the server’s nodes kept, the page view’s cargo, the headers the answer named', async ({
    page,
  }) => {
    const found = problems(page)
    const asked: string[] = []
    page.on('request', (request) => asked.push(request.url()))
    const response = await page.goto(`${PAGES}/page-endpoint`)
    // vue-shop's runtime cargo is the request's: no-store, the page's private kept; the page's own cookie first
    expect(response!.headers()['cache-control']).toBe('no-store, private')
    expect((await response!.headerValue('set-cookie'))?.split('\n')[0]).toBe('session=page; Path=/')
    await mounted(page, 2)
    const { events } = await recorded(page)
    expect(mounts(events)).toEqual({ vue: 'hydrated', react: 'hydrated' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(found).toEqual([])
    expect(await keptNodes(page)).toEqual({ vue: true, react: true })
    await expect(page.locator('#vue .greeting')).toHaveText('runtime cargo N')
    await expect(page.locator('#react label')).toHaveText('T inline cargo')
    // The pinned modules and the embedded cargo: no navigator.js, no cargo-data.js
    expect(asked.filter((url) => /\/navigator\.js|cargo-data\.js/.test(url))).toEqual([])
    expect(await page.locator('link[data-mariner-css]').count()).toBe(2)
    expect(await answerOf(page)).toEqual({
      headers: { 'cache-control': 'no-store, private' },
      cookies: [],
      islands: [
        { app: 'vue-shop', id: 'vue' },
        { app: 'react-app', id: 'react' },
      ],
      rendered: true,
    })
    await page.locator('#vue button').click()
    await page.locator('#react button').click()
    await expect(page.locator('#vue button')).toHaveText('clicked 1')
    await expect(page.locator('#react button')).toHaveText('clicked 1')
  })

  test('an island that fails on the server loses ssr, keeps its fallback and mounts; the others hydrate', async ({
    page,
  }) => {
    const found = problems(page)
    await page.goto(`${PAGES}/page-endpoint?broken`)
    await mounted(page, 3)
    const { events } = await recorded(page)
    expect(mounts(events)).toEqual({ vue: 'hydrated', broken: 'mounted', react: 'hydrated' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(found).toEqual([])
    await expect(page.locator('#broken .broken')).toHaveText('rendered in the browser')
    const answer = await answerOf(page)
    expect(answer.islands).toEqual([
      { app: 'vue-shop', id: 'vue' },
      { app: 'vue-broken', id: 'broken', error: expect.stringContaining('vue-broken does not render on a server') },
      { app: 'react-app', id: 'react' },
    ])
  })
})

test.describe('a page piped through the page endpoint: the page raw both ways, copied to the browser as it arrives', () => {
  /** Each island's first node before the runtime ran: still its first node */
  const keptNodes = (page: Page) =>
    page.evaluate(() =>
      Object.fromEntries(
        Object.entries((window as unknown as { serverNodes: Record<string, Element | null> }).serverNodes).map(
          ([id, node]) => [id, !!node && node.isConnected && document.getElementById(id)!.firstElementChild === node],
        ),
      ),
    )

  for (const mode of ['buffered', 'in-order', 'any-order'] as const) {
    test(`${mode}: hydrated with no mismatch, the answer's headers`, async ({ page }) => {
      const found = problems(page)
      const asked: string[] = []
      page.on('request', (request) => asked.push(request.url()))
      const response = await page.goto(`${PAGES}/page-endpoint?pipe=${mode}`)
      const headers = response!.headers()
      // Buffered: vue-shop's runtime cargo is the request's (no-store, the page's private kept); streamed: always so
      expect(headers['cache-control']).toBe('no-store, private')
      expect(headers['mariner-island-errors']).toBeUndefined()
      if (mode === 'buffered') expect(headers['x-accel-buffering']).toBeUndefined()
      else expect(headers['x-accel-buffering']).toBe('no')
      // The page's own cookie first; a streamed page's seed for this new visitor after it
      const cookies = (await response!.headerValue('set-cookie'))?.split('\n') ?? []
      expect(cookies[0]).toBe('session=page; Path=/')
      if (mode !== 'buffered') expect(cookies[1]).toMatch(/^mariner_seed=/)
      await mounted(page, 2)
      const { events } = await recorded(page)
      expect(mounts(events)).toEqual({ vue: 'hydrated', react: 'hydrated' })
      expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
      expect(found).toEqual([])
      // In any order the islands' HTML arrives after them: their first node is the result's
      if (mode !== 'any-order') expect(await keptNodes(page)).toEqual({ vue: true, react: true })
      await expect(page.locator('#vue .greeting')).toHaveText('runtime cargo N')
      await expect(page.locator('#react label')).toHaveText('T inline cargo')
      expect(asked.filter((url) => /\/navigator\.js|cargo-data\.js/.test(url))).toEqual([])
      await page.locator('#vue button').click()
      await page.locator('#react button').click()
      await expect(page.locator('#vue button')).toHaveText('clicked 1')
      await expect(page.locator('#react button')).toHaveText('clicked 1')
    })
  }

  test('buffered: an island that fails is in Mariner-Island-Errors, keeps its fallback and mounts', async ({
    page,
  }) => {
    const found = problems(page)
    const response = await page.goto(`${PAGES}/page-endpoint?pipe=buffered&broken`)
    expect(JSON.parse(response!.headers()['mariner-island-errors']!)).toEqual([
      { app: 'vue-broken', id: 'broken', error: expect.stringContaining('vue-broken does not render on a server') },
    ])
    await mounted(page, 3)
    const { events } = await recorded(page)
    expect(mounts(events)).toEqual({ vue: 'hydrated', broken: 'mounted', react: 'hydrated' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(found).toEqual([])
    await expect(page.locator('#broken .broken')).toHaveText('rendered in the browser')
  })

  test('in order: an island that fails keeps its fallback and mounts; the others hydrate', async ({ page }) => {
    const found = problems(page)
    await page.goto(`${PAGES}/page-endpoint?pipe=in-order&broken`)
    await mounted(page, 3)
    const { events } = await recorded(page)
    expect(mounts(events)).toEqual({ vue: 'hydrated', broken: 'mounted', react: 'hydrated' })
    expect(events.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(found).toEqual([])
    await expect(page.locator('#broken .broken')).toHaveText('rendered in the browser')
  })
})
