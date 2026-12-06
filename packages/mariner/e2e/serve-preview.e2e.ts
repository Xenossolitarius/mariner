import type { Page } from '@playwright/test'
import { test, expect } from './setup'

// `sail serve --preview` against dist/ as `sail build --all` writes it (a linked build): the preview pages
// with the built navigators. playwright.config.ts starts it on port 4300 from e2e/fixtures/preview-host,
// so its mariner.host.html (and the CSS and image next to it) is the host template

const SERVE = 'http://localhost:4300'

const pageErrors = (page: Page) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

const panel = (page: Page) => page.locator('mariner-preview-panel')
const counter = (page: Page, island: string) => page.locator(island).getByRole('button', { name: /^count is/ })

test.describe('preview pages — sail serve --preview', () => {
  test.beforeAll(async ({ request }) => {
    const response = await request.get(`${SERVE}/app1/navigator.js`)
    if (!response.ok()) {
      throw new Error('No build in dist/: run `node packages/mariner/bin/index.mjs build --all` from the root first')
    }
  })

  test("the built apps in the host template, after the linked build's names-only importmap.js", async ({ page }) => {
    const errors = pageErrors(page)
    await page.goto(`${SERVE}/_preview?apps=app1,app3`)

    await expect(page).toHaveTitle('Host site')
    await expect(page.locator('#mariner-preview-app1-1').getByText('APP 1', { exact: true })).toBeVisible({
      timeout: 15000,
    })
    // A React app, built: no preamble needed, none loaded
    const react = counter(page, '#mariner-preview-app3-1')
    await expect(react).toHaveText('count is 0', { timeout: 15000 })
    await react.click()
    await expect(react).toHaveText('count is 1')
    // The map first (it inserts the importmap script after itself): navigator:<app> and ?mariner= on the page
    expect(
      await page.evaluate(() =>
        [...document.head.querySelectorAll('script')].map((script) => script.getAttribute('src') ?? script.type),
      ),
    ).toEqual(['/importmap.js', 'importmap', '/_preview/@panel.js', '/mariner-island.js'])
    expect(await page.evaluate(() => typeof (window as unknown as { $RefreshReg$?: unknown }).$RefreshReg$)).toBe(
      'undefined',
    )

    // The template's assets, from its folder
    await expect(page.locator('header.site-header')).toHaveCSS('background-color', 'rgb(15, 76, 129)')
    await expect.poll(() => page.locator('.site-logo').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(24)
    expect(
      await page.locator('main.site-main > mariner-island').evaluateAll((islands) => islands.map((i) => i.id)),
    ).toEqual(['mariner-preview-app1-1', 'mariner-preview-app3-1'])
    await expect(panel(page).locator('header .mode')).toHaveText('serve')
    expect(errors).toEqual([])
  })

  test('the panel updates props and adds instances of a built app; its cargo is in its code (build)', async ({
    page,
  }) => {
    await page.goto(`${SERVE}/_preview/app1`)
    const island = '#mariner-preview-app1-1'
    await expect(counter(page, island)).toHaveText('count is 0', { timeout: 15000 })
    await counter(page, island).click()

    const block = panel(page).locator('.instance[data-island="mariner-preview-app1-1"]')
    await block.getByRole('textbox').fill('{ "title": "Built and edited" }')
    await block.getByRole('button', { name: 'Apply props' }).click()
    await expect(page.locator(island).getByText('Built and edited', { exact: true })).toBeVisible()
    await expect(counter(page, island)).toHaveText('count is 1')

    await panel(page).getByRole('button', { name: 'Add instance' }).click()
    await expect(page.locator('#mariner-preview-app1-2').getByText('Built and edited', { exact: true })).toBeVisible({
      timeout: 15000,
    })

    const cargo = panel(page).locator('.app[data-app="app1"] .cargo-details')
    await cargo.locator('summary').click()
    await expect(cargo.locator('.state')).toHaveText('In navigator.js since the build (cargo mode build)')
  })

  test("shows each instance's last measured times of the built apps", async ({ page }) => {
    await page.goto(`${SERVE}/_preview?apps=app1,app3`)
    const timings = (id: string) => panel(page).locator(`.instance[data-island="${id}"] .timings`)
    for (const id of ['mariner-preview-app1-1', 'mariner-preview-app3-1']) {
      await expect(timings(id).locator('[data-phase="import"]')).toHaveText(/^import [\d.]+ ms$/, { timeout: 15000 })
      await expect(timings(id).locator('[data-phase="mount"]')).toHaveText(/^mount [\d.]+ ms$/)
    }
    const block = panel(page).locator('.instance[data-island="mariner-preview-app3-1"]')
    await block.getByRole('textbox').fill('{ "title": "Timed build" }')
    await block.getByRole('button', { name: 'Apply props' }).click()
    await expect(page.locator('#mariner-preview-app3-1 h1')).toHaveText('Timed build')
    await expect(timings('mariner-preview-app3-1').locator('[data-phase="update"]')).toHaveText(/^update [\d.]+ ms$/)
    await expect(timings('mariner-preview-app1-1').locator('[data-phase="update"]')).toHaveCount(0)
  })

  test("the build's own files are served as they are", async ({ request }) => {
    const navigator = await request.get(`${SERVE}/app1/navigator.js`)
    expect(navigator.headers()['cache-control']).toBe('no-cache')
    expect((await request.get(`${SERVE}/mariner-island.js`)).ok()).toBe(true)
    // Not a file of the template's folder that it does not name
    expect((await request.get(`${SERVE}/_preview/@host/mariner.host.html`)).status()).toBe(404)
  })
})
