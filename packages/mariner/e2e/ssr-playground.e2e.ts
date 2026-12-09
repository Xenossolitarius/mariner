import type { Page } from '@playwright/test'
import { test, expect } from './setup'

// The playground's server-rendered apps (the ssr fleet: tides, Vue with runtime cargo; logbook, React with inline cargo,
// a lazy panel in Suspense, useId; buoy, plain JavaScript with runtime cargo, its HTML a string), as a drift guard:
// rendered on the server and hydrated with no mismatch and no error, in sail dev's preview pages (the playground's sail
// dev on port 3000, Vue's development build: it reports its mismatches) and in the production build
// (playground/client/ssr/server.mjs on port 4904: built, rendered by the render service, read from the page's own
// inspector table)

const DEV = 'http://localhost:3000'
const BUILT = 'http://localhost:4904'
const APPS = ['tides', 'logbook', 'buoy']

/** Every error the page reports: uncaught ones, console errors (a 404 favicon aside) and the islands' */
const pageErrors = (page: Page) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.location().url.endsWith('/favicon.ico')) errors.push(message.text())
  })
  return errors
}

test.describe('the playground ssr fleet', () => {
  test('sail dev: the preview page arrives server-rendered and every app hydrates without a mismatch', async ({
    page,
    request,
  }) => {
    const html = await (await request.get(`${DEV}/_preview/tides,logbook,buoy`)).text()
    // The islands hold the apps' HTML, the head embeds each app's cargo once and links the CSS (the lazy panel's too)
    expect(html).toMatch(/<mariner-island [^>]*name="tides"[^>]*ssr[^>]*><article class="tides"/)
    expect(html).toMatch(/<mariner-island [^>]*name="logbook"[^>]*ssr[^>]*><article class="logbook"/)
    expect(html).toMatch(/<mariner-island [^>]*name="buoy"[^>]*ssr[^>]*><article class="buoy">/)
    // buoy's station, escaped by the app (escapeHtml): its apostrophe a reference in the server's HTML
    expect(html).toContain('<h2>Ouessant · Créac&#39;h</h2>')
    expect(html).toContain('<dl class="conditions">')
    expect(html.match(/data-mariner="cargo" data-app="tides"/g)).toHaveLength(1)
    expect(html.match(/data-mariner="cargo" data-app="logbook"/g)).toHaveLength(1)
    expect(html.match(/data-mariner="cargo" data-app="buoy"/g)).toHaveLength(1)
    expect(html).toMatch(/data-mariner-css="logbook"[^>]*>|href="[^"]*conditions\.css"[^>]*data-mariner-css/)

    const errors = pageErrors(page)
    // Vite's dependency optimizer may reload the page the first time it serves these apps
    await expect(async () => {
      await page.goto(`${DEV}/_preview/tides,logbook,buoy`)
      for (const app of APPS)
        await expect(page.getByTestId(`${app}-status`)).toHaveText('Interactive', { timeout: 10000 })
    }).toPass({ timeout: 60000 })
    errors.length = 0
    await page.reload()
    for (const app of APPS) await expect(page.getByTestId(`${app}-status`)).toHaveText('Interactive')

    const panel = page.locator('mariner-preview-panel')
    for (const island of APPS.map((app) => `mariner-preview-${app}-1`)) {
      await expect(panel.locator(`.instance[data-island="${island}"]`)).toContainText('hydrated')
    }
    await expect(panel.locator('ol.errors li')).toHaveCount(0)

    // Hydrated, not only painted: both apps answer
    const tides = page.locator('#mariner-preview-tides-1')
    await tides.getByRole('button', { name: 'Saint-Malo' }).click()
    await expect(tides.getByRole('heading', { name: 'Saint-Malo' })).toBeVisible()
    const logbook = page.locator('#mariner-preview-logbook-1')
    await logbook.getByLabel('New entry').fill('Dropped anchor')
    await logbook.getByRole('button', { name: 'Log it' }).click()
    await expect(logbook.locator('.logbook-entries li').first()).toContainText('Dropped anchor')
    const buoy = page.locator('#mariner-preview-buoy-1')
    await buoy.getByRole('button', { name: 'Ring the bell' }).click()
    await expect(buoy.locator('output')).toHaveText('rung 1 time')
    expect(errors).toEqual([])
  })

  test("the production build: rendered by the render service, hydrated, the server nodes kept, the release's code", async ({
    page,
  }) => {
    const errors = pageErrors(page)
    const requested: string[] = []
    page.on('request', (request) => requested.push(new URL(request.url()).pathname))
    await page.goto(`${BUILT}/`)
    const rows = page.locator('#inspector-rows tr')
    await expect(rows).toHaveCount(3)
    /** Each app's cargo run, as the page embedded it */
    const runs = async () =>
      Promise.all(
        APPS.map(async (_, index) =>
          Number(/run (\d+)$/.exec((await rows.nth(index).locator('td').nth(4).textContent()) ?? '')?.[1]),
        ),
      )
    for (const [index, app] of APPS.entries()) {
      const cells = rows.nth(index).locator('td')
      await expect(cells.nth(0)).toHaveText(app)
      // The module of the release that rendered it, not navigator.js
      await expect(cells.nth(3)).toHaveText(/^navigator-[\w-]{8}\.js · pinned$/)
      await expect(cells.nth(4)).toHaveText(/^embedded · run \d+$/)
      await expect(cells.nth(5)).toHaveText('hydrated')
      await expect(cells.nth(6)).toHaveText('yes')
      await expect(cells.nth(9)).toHaveText('0')
      await expect(cells.nth(10)).toHaveText('none')
    }
    expect(requested.filter((path) => /\/(navigator|cargo-data)\.js$/.test(path))).toEqual([])
    // One cargo run per app per page view: logbook's module (inline cargo) asked with the page's flag runs none
    const first = await runs()
    await page.reload()
    for (const index of [1, 2]) await expect(rows.nth(index).locator('td').nth(5)).toHaveText('hydrated')
    expect(await runs()).toEqual(first.map((run) => run + 1))
    await expect(page.getByTestId('tides-status')).toHaveText('Interactive')
    await page.getByRole('button', { name: 'Plymouth' }).click()
    await expect(page.getByRole('heading', { name: 'Plymouth' })).toBeVisible()
    // buoy (no framework): the server's card, its station escaped, wired up as it came
    await expect(page.getByTestId('buoy-status')).toHaveText('Interactive')
    await expect(page.locator('.buoy h2')).toHaveText("Ouessant · Créac'h")
    await page.getByRole('button', { name: 'Ring the bell' }).click()
    await expect(page.locator('.buoy-bell output')).toHaveText('rung 1 time')
    expect(errors).toEqual([])

    // The same page with client-only islands: mounted, each app's cargo from its own delivery
    await page.goto(`${BUILT}/?ssr=0`)
    for (const index of [0, 1, 2]) {
      await expect(rows.nth(index).locator('td').nth(5)).toHaveText('mounted')
      await expect(rows.nth(index).locator('td').nth(4)).toHaveText('fetched by the app')
      await expect(rows.nth(index).locator('td').nth(3)).toHaveText('navigator.js')
    }
    await expect(page.locator('.tides .foot')).toContainText(/cargo run \d+/)
    await expect(page.locator('.logbook-foot')).toContainText(/cargo run \d+/)
    await expect(page.locator('.buoy-foot')).toContainText(/cargo run \d+/)
    await expect(page.getByTestId('buoy-status')).toHaveText('Interactive')
    expect(errors).toEqual([])
  })

  test("the production build, streamed: the page first, each app's HTML as it finishes, hydrated as it arrives", async ({
    page,
  }) => {
    const errors = pageErrors(page)
    const response = await page.goto(`${BUILT}/?stream=1&slow=logbook:1200`)
    expect(response?.headers()['cache-control']).toBe('no-store, private')
    expect(await response?.headerValue('set-cookie')).toMatch(/^mariner_seed=[\w-]+;/)
    const rows = page.locator('#inspector-rows tr')
    await expect(rows).toHaveCount(3)
    for (const index of [0, 1, 2]) {
      const cells = rows.nth(index).locator('td')
      await expect(cells.nth(1)).toHaveText(/ kB · arrived at \d+ ms$/)
      await expect(cells.nth(3)).toHaveText(/^navigator-[\w-]{8}\.js · pinned$/)
      await expect(cells.nth(4)).toHaveText(/^embedded · run \d+$/)
      await expect(cells.nth(5)).toHaveText('hydrated')
      await expect(cells.nth(6)).toHaveText('yes')
      await expect(cells.nth(9)).toHaveText('0')
    }
    // tides arrived and hydrated while logbook's result was held back
    const arrived = await Promise.all(
      [0, 1].map(async (index) =>
        Number(/arrived at (\d+) ms/.exec((await rows.nth(index).locator('td').nth(1).textContent()) ?? '')?.[1]),
      ),
    )
    expect(arrived[1] - arrived[0]).toBeGreaterThan(800)
    const hydrated = await page.evaluate(() =>
      performance.getEntriesByType('measure').flatMap((entry) => {
        const app = /^mariner:(tides|logbook):hydrate$/.exec(entry.name)?.[1]
        return app ? [[app, entry.startTime + entry.duration] as const] : []
      }),
    )
    expect(Object.fromEntries(hydrated).tides).toBeLessThan(arrived[1])
    // Each app's stylesheet loaded and module asked for before its HTML came: the start part, in the head
    for (const index of [0, 1, 2]) await expect(rows.nth(index).locator('td').nth(2)).toHaveText(/^yes /)
    await page.getByRole('button', { name: 'Plymouth' }).click()
    await expect(page.getByRole('heading', { name: 'Plymouth' })).toBeVisible()
    expect(errors).toEqual([])
  })

  test('the production build, in order: each island in its place as it comes, tides hydrated while logbook holds the page', async ({
    page,
  }) => {
    const errors = pageErrors(page)
    const response = await page.goto(`${BUILT}/?stream=1&order=in&slow=logbook:1200`)
    expect(response?.headers()['cache-control']).toBe('no-store, private')
    const rows = page.locator('#inspector-rows tr')
    await expect(rows).toHaveCount(3)
    for (const index of [0, 1, 2]) {
      const cells = rows.nth(index).locator('td')
      await expect(cells.nth(1)).toHaveText(/ kB · arrived at \d+ ms$/)
      await expect(cells.nth(2)).toHaveText(/^yes /)
      await expect(cells.nth(3)).toHaveText(/^navigator-[\w-]{8}\.js · pinned$/)
      await expect(cells.nth(4)).toHaveText(/^embedded · run \d+$/)
      await expect(cells.nth(5)).toHaveText('hydrated')
      await expect(cells.nth(6)).toHaveText('yes')
      await expect(cells.nth(9)).toHaveText('0')
    }
    const arrived = await Promise.all(
      [0, 1].map(async (index) =>
        Number(/arrived at (\d+) ms/.exec((await rows.nth(index).locator('td').nth(1).textContent()) ?? '')?.[1]),
      ),
    )
    expect(arrived[1] - arrived[0]).toBeGreaterThan(800)
    const hydrated = await page.evaluate(() =>
      performance.getEntriesByType('measure').flatMap((entry) => {
        const app = /^mariner:(tides|logbook):hydrate$/.exec(entry.name)?.[1]
        return app ? [[app, entry.startTime + entry.duration] as const] : []
      }),
    )
    expect(Object.fromEntries(hydrated).tides).toBeLessThan(arrived[1])
    await page.getByRole('button', { name: 'Plymouth' }).click()
    await expect(page.getByRole('heading', { name: 'Plymouth' })).toBeVisible()
    expect(errors).toEqual([])
  })
})
