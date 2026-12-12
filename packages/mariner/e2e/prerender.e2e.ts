import type { Page } from '@playwright/test'
import { PRERENDER_E2E } from './prerender-workspace'
import { expect, test } from './setup'

// `sail build --prerender` (server rendering, experimental) in Chromium: a static site whose pages include each app's
// prerendered HTML as it was written (e2e/prerender-entry.ts), on a server that only has files. Every app is there
// before any script runs, and hydrates with the data in the page: nothing is asked for that a static host lacks

const SITE = `http://localhost:${PRERENDER_E2E.port}`

type Recorded = { type: string; island?: string; hydrated?: boolean; info?: string; error?: string }
const events = (page: Page) => page.evaluate(() => (window as unknown as { events: Recorded[] }).events)
const mounted = async (page: Page, islands: string[]) => {
  await expect
    .poll(async () => (await events(page)).filter(({ type }) => type.endsWith(':mount')).map(({ island }) => island))
    .toEqual(expect.arrayContaining(islands))
}
/** Whether an island's first element is the one the page came with */
const keptNodes = (page: Page, ids: string[]) =>
  page.evaluate(
    (names) =>
      names.map(
        (id) =>
          document.getElementById(id)!.firstElementChild ===
          (window as unknown as { serverNodes: Record<string, Element> }).serverNodes[id],
      ),
    ids,
  )

test('every app hydrates on a static host with the cargo in its HTML, whatever its cargo mode', async ({ page }) => {
  const asked: string[] = []
  const missing: string[] = []
  const complaints: string[] = []
  page.on('response', (response) => {
    asked.push(new URL(response.url()).pathname)
    if (response.status() >= 400 && !response.url().endsWith('/favicon.ico')) missing.push(response.url())
  })
  page.on('pageerror', (error) => complaints.push(error.message))
  page.on('console', (message) => {
    if (message.type() !== 'log' && !message.text().includes('404')) complaints.push(message.text())
  })
  await page.goto(`${SITE}/`)
  await mounted(page, ['tide-table-north', 'log-book-default', 'notice-harbour'])

  expect(await events(page)).toEqual(
    expect.arrayContaining(
      ['tide-table-north', 'log-book-default', 'notice-harbour'].map((island) =>
        expect.objectContaining({ type: 'mariner-island:mount', island, hydrated: true }),
      ),
    ),
  )
  expect((await events(page)).filter(({ type }) => type.endsWith(':error'))).toEqual([])
  expect(complaints).toEqual([])
  expect(await keptNodes(page, ['tide-table-north', 'log-book-default', 'notice-harbour'])).toEqual([true, true, true])
  expect(missing).toEqual([])
  expect(asked.filter((file) => /cargo-data|server-/.test(file))).toEqual([])

  // The apps run: the Vue one's counter, the React one's state and its beacon's value from the HTML
  const north = page.locator('#tide-table-north')
  await expect(north.locator('h2')).toHaveText('North coast')
  await expect(north.locator('.note')).toContainText('high at 0.')
  await north.locator('button').click()
  await expect(north.locator('button')).toHaveText('checked 1')
  const log = page.locator('#log-book-default')
  await expect(log.locator('label')).toHaveText('7 entries')
  await log.locator('button').click()
  await expect(log.locator('button')).toHaveText('close')
  await expect(page.locator('#notice-harbour')).toHaveAttribute('data-read', 'Closed <today>')
  // Their CSS from the files the HTML links, none injected again
  await expect(north.locator('.tides')).toHaveCSS('color', 'rgb(1, 2, 3)')
  await expect(log.locator('.log')).toHaveCSS('color', 'rgb(4, 5, 6)')
  expect(await page.locator('style').count()).toBe(0)

  // `loading: 'visible'`: there as HTML, an app once it is seen; the same cargo as the app's other render
  const south = page.locator('#tide-table-south')
  await expect(south.locator('h2')).toHaveText('South coast')
  expect((await events(page)).some(({ island }) => island === 'tide-table-south')).toBe(false)
  expect(await south.locator('.note').textContent()).toBe(await north.locator('.note').textContent())
  await south.scrollIntoViewIfNeeded()
  await mounted(page, ['tide-table-south'])
  await south.locator('button').click()
  await expect(south.locator('button')).toHaveText('checked 1')
})

test('the pages are whole without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false })
  const page = await context.newPage()
  await page.goto(`${SITE}/`)
  await expect(page.locator('#tide-table-north h2')).toHaveText('North coast')
  await expect(page.locator('#tide-table-north .tides')).toHaveCSS('color', 'rgb(1, 2, 3)')
  await expect(page.locator('#log-book-default label')).toHaveText('7 entries')
  await expect(page.locator('#notice-harbour .notice')).toHaveText('Closed <today>')
  // A page per path: the links work as any link
  await page.goto(`${SITE}/pages/item/1/`)
  await expect(page.locator('#shop h2')).toHaveText('Item 1')
  await context.close()
})

test("an app with routes hydrates on each path's page with its loader's data, then navigates in the page", async ({
  page,
}) => {
  await page.goto(`${SITE}/pages/item/1/`)
  await mounted(page, ['shop'])
  expect(await events(page)).toMatchObject([{ type: 'mariner-island:mount', island: 'shop', hydrated: true }])
  expect(await keptNodes(page, ['shop'])).toEqual([true])
  await expect(page.locator('#shop h2')).toHaveText('Item 1')
  const loads = () => page.evaluate(() => (window as unknown as { loads?: string[] }).loads ?? [])
  expect(await loads()).toEqual([])

  await page.evaluate(() => ((window as unknown as { same: boolean }).same = true))
  await page.locator('#shop a', { hasText: 'two' }).click()
  await expect(page.locator('#shop h2')).toHaveText('Item 2')
  expect(new URL(page.url()).pathname).toBe('/pages/item/2')
  expect(await loads()).toEqual(['2'])
  expect(await page.evaluate(() => (window as unknown as { same?: boolean }).same)).toBe(true)
})
