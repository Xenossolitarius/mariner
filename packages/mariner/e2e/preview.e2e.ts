import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect } from './setup'

// The preview pages of `sail dev` (/_preview/…): each app as a <mariner-island> in the built-in page or the
// host template, with the panel (props, instances, cargo, errors). The dev server is playwright.config.ts's
// on port 3000, started from the monorepo root

const DEV = 'http://localhost:3000'
const monorepoRoot = path.resolve(import.meta.dirname, '../../..')
const FIXTURE = path.join(import.meta.dirname, 'fixtures/preview-host')

/** The uncaught errors of a page */
const pageErrors = (page: Page) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

/** The panel's controls (in its open shadow root: Playwright's CSS locators pierce it) */
const panel = (page: Page) => page.locator('mariner-preview-panel')
const appBlock = (page: Page, app: string) => panel(page).locator(`.app[data-app="${app}"]`)
const instance = (page: Page, id: string) => panel(page).locator(`.instance[data-island="${id}"]`)
const counter = (page: Page, island: string) => page.locator(island).getByRole('button', { name: /^count is/ })

test.describe('preview pages — sail dev', () => {
  test('one app: its island mounts in the built-in page, with the panel', async ({ page }) => {
    const errors = pageErrors(page)
    await page.goto(`${DEV}/_preview/app1`)

    await expect(page).toHaveTitle('app1 · Mariner preview')
    await expect(page.locator('#mariner-preview-app1-1').getByText('APP 1', { exact: true })).toBeVisible({
      timeout: 15000,
    })
    await expect(instance(page, 'mariner-preview-app1-1').locator('.state')).toHaveText('mounted')
    // importmap.js first in <head> (it adds the import map and, with app3 running, the React refresh
    // runtimes' module after itself), then the panel, then the island runtime
    expect(
      await page.evaluate(() =>
        [...document.head.querySelectorAll('script')].map((script) => script.getAttribute('src') ?? script.type),
      ),
    ).toEqual(['/importmap.js', 'importmap', 'module', '/_preview/@panel.js', '/mariner-island.js'])
    // The panel's links: every app on one page, and each app
    await expect(panel(page).locator('nav a').first()).toHaveAttribute('href', '/_preview')
    await expect(panel(page).locator('nav a[href="/_preview/app3"]')).toHaveText('app3')
    expect(errors).toEqual([])
  })

  test('several apps on one page: a Vue and a React app (its preamble from importmap.js)', async ({ page }) => {
    const errors = pageErrors(page)
    await page.goto(`${DEV}/_preview?apps=app1,app3`)

    await expect(page.locator('#mariner-preview-app1-1').getByText('APP 1', { exact: true })).toBeVisible({
      timeout: 15000,
    })
    const react = counter(page, '#mariner-preview-app3-1')
    await expect(react).toHaveText('count is 0', { timeout: 15000 })
    await react.click()
    await expect(react).toHaveText('count is 1')
    expect(
      await panel(page)
        .locator('.app')
        .evaluateAll((apps) => apps.map((app) => app.dataset.app)),
    ).toEqual(['app1', 'app3'])
    expect(errors).toEqual([])
  })

  test('every app: the ones with a navigator to mount', async ({ page }) => {
    await page.goto(`${DEV}/_preview`)
    const names = await page
      .locator('mariner-island')
      .evaluateAll((islands) => islands.map((i) => i.getAttribute('name')))
    expect(names).toEqual(expect.arrayContaining(['app1', 'app2', 'app3', 'tailwind-vue']))
    // shared exports a store, no navigator: it has a page of its own, not a place on this one
    expect(names).not.toContain('shared')
    await expect(page.locator('#mariner-preview-app2-1').getByText('APP 2', { exact: true })).toBeVisible({
      timeout: 15000,
    })
  })

  test('the props editor updates the app without remounting it', async ({ page }) => {
    await page.goto(`${DEV}/_preview/app1`)
    const island = '#mariner-preview-app1-1'
    await expect(counter(page, island)).toHaveText('count is 0', { timeout: 15000 })
    await counter(page, island).click()
    await expect(counter(page, island)).toHaveText('count is 1')

    const block = instance(page, 'mariner-preview-app1-1')
    await block.getByRole('textbox', { name: 'Props of mariner-preview-app1-1' }).fill('{ "title": "Edited" }')
    await block.getByRole('button', { name: 'Apply props' }).click()

    await expect(page.locator(island).getByText('Edited', { exact: true })).toBeVisible()
    // The app's own state is still there: update(), not a new mount
    await expect(counter(page, island)).toHaveText('count is 1')

    // Not JSON: said in the panel, the app keeps its props
    await block.getByRole('textbox').fill('{ title: oops')
    await block.getByRole('button', { name: 'Apply props' }).click()
    await expect(block.getByRole('alert')).toContainText('Not JSON')
    await expect(page.locator(island).getByText('Edited', { exact: true })).toBeVisible()
  })

  test("shows each instance's last import, mount, update and unmount times next to its props", async ({ page }) => {
    await page.goto(`${DEV}/_preview?apps=app1,app3`)
    for (const id of ['mariner-preview-app1-1', 'mariner-preview-app3-1']) {
      const timings = instance(page, id).locator('.timings')
      await expect(timings.locator('[data-phase="import"]')).toHaveText(/^import [\d.]+ ms$/, { timeout: 15000 })
      await expect(timings.locator('[data-phase="mount"]')).toHaveText(/^mount [\d.]+ ms$/)
      await expect(timings.locator('[data-phase="update"]')).toHaveCount(0)
    }

    // An update: the app's update() measured, for this instance only
    const vue = instance(page, 'mariner-preview-app1-1')
    await vue.getByRole('textbox').fill('{ "title": "Timed" }')
    await vue.getByRole('button', { name: 'Apply props' }).click()
    await expect(page.locator('#mariner-preview-app1-1').getByText('Timed', { exact: true })).toBeVisible()
    await expect(vue.locator('[data-phase="update"]')).toHaveText(/^update [\d.]+ ms$/)
    await expect(instance(page, 'mariner-preview-app3-1').locator('[data-phase="update"]')).toHaveCount(0)

    // Unmounted, then mounted again: the last of each
    const react = instance(page, 'mariner-preview-app3-1')
    await react.getByRole('button', { name: 'Unmount' }).click()
    await expect(react.locator('[data-phase="unmount"]')).toHaveText(/^unmount [\d.]+ ms$/)
    await react.getByRole('button', { name: 'Remount' }).click()
    await expect(react.locator('.state')).toHaveText('mounted', { timeout: 15000 })
    await expect(react.locator('.timings span')).toHaveText([/^import /, /^mount /, /^unmount /])
  })

  test('adds an instance, unmounts one and remounts it', async ({ page }) => {
    await page.goto(`${DEV}/_preview/app1`)
    const first = '#mariner-preview-app1-1'
    await expect(counter(page, first)).toHaveText('count is 0', { timeout: 15000 })
    await counter(page, first).click()

    await appBlock(page, 'app1').getByRole('button', { name: 'Add instance' }).click()
    const second = '#mariner-preview-app1-2'
    await expect(counter(page, second)).toHaveText('count is 0', { timeout: 15000 })
    await expect(instance(page, 'mariner-preview-app1-2').locator('.state')).toHaveText('mounted')
    // Its own state: the first one's count stays
    await counter(page, second).click()
    await counter(page, second).click()
    await expect(counter(page, first)).toHaveText('count is 1')
    await expect(counter(page, second)).toHaveText('count is 2')

    const block = instance(page, 'mariner-preview-app1-1')
    await block.getByRole('button', { name: 'Unmount' }).click()
    await expect(page.locator(first)).toHaveCount(0)
    await expect(block.locator('.state')).toHaveText('unmounted')
    await expect(counter(page, second)).toHaveText('count is 2')

    await block.getByRole('button', { name: 'Remount' }).click()
    // A new mount, in its place before the second one: its state starts again
    await expect(counter(page, first)).toHaveText('count is 0', { timeout: 15000 })
    expect(await page.locator('mariner-island').evaluateAll((islands) => islands.map((island) => island.id))).toEqual([
      'mariner-preview-app1-1',
      'mariner-preview-app1-2',
    ])
  })

  test("shows the app's last cargo run, and the page's errors", async ({ page }) => {
    await page.goto(`${DEV}/_preview/app1`)
    await expect(instance(page, 'mariner-preview-app1-1').locator('.state')).toHaveText('mounted', {
      timeout: 15000,
    })

    const cargo = appBlock(page, 'app1').locator('.cargo-details')
    await cargo.locator('summary').click()
    await expect(cargo.locator('.state')).toHaveText(/^Ran at .+ in \d+ ms$/)
    await expect(cargo.locator('pre')).toContainText('"greeting": "Hello from server"')

    // An island that fails to load, and an uncaught error
    await page.evaluate(() => {
      const island = document.createElement('mariner-island')
      island.setAttribute('name', 'no-such-app')
      document.body.append(island)
      setTimeout(() => {
        throw new Error('boom from the test')
      })
    })
    const errors = panel(page).locator('ol.errors li')
    await expect(errors).toHaveCount(2)
    await expect(errors.filter({ hasText: 'no-such-app · import' })).toHaveCount(1)
    await expect(errors.filter({ hasText: 'boom from the test' })).toHaveCount(1)
    await expect(panel(page).locator('header .badge')).toHaveText('2 errors')

    await panel(page).getByRole('button', { name: 'Clear' }).click()
    await expect(errors).toHaveCount(0)
    await expect(panel(page).locator('header .badge')).toBeHidden()
  })

  // Here, not in csp.e2e.ts: run in order with the host template tests, whose writes reload every open preview
  test('under Trusted Types: the panel, the islands and importmap.js; trusted-types mariner vue', async ({ page }) => {
    // The policy's complaints in the console, the page's uncaught errors (a sink refusing a string throws)
    const messages: string[] = []
    page.on('console', (message) => {
      if (/Content Security Policy|Trusted ?Type/i.test(message.text())) messages.push(message.text())
    })
    page.on('pageerror', (error) => messages.push(error.message))
    await page.addInitScript(() => {
      const recorded: string[] = ((window as unknown as { violations: string[] }).violations = [])
      document.addEventListener('securitypolicyviolation', (event) =>
        recorded.push(event.violatedDirective + ' ' + (event.blockedURI || 'inline')),
      )
    })
    // Trusted Types only (the preview page's scripts carry no nonce without a template that has one)
    const url = `${DEV}/_preview?apps=app1,app3`
    // A routed page is a public one to Chromium: it asks before the HMR WebSockets reach localhost
    await page.context().grantPermissions(['local-network-access'])
    await page.route(url, async (route) => {
      const response = await route.fetch()
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          'content-security-policy': "require-trusted-types-for 'script'; trusted-types mariner vue",
        },
      })
    })
    await page.goto(url)

    await expect(page.locator('#mariner-preview-app1-1').getByText('APP 1', { exact: true })).toBeVisible({
      timeout: 15000,
    })
    await expect(counter(page, '#mariner-preview-app3-1')).toBeVisible({ timeout: 15000 })
    const block = instance(page, 'mariner-preview-app3-1')
    await block.getByRole('textbox').fill('{ "title": "Typed" }')
    await block.getByRole('button', { name: 'Apply props' }).click()
    await expect(page.locator('#mariner-preview-app3-1 h1')).toHaveText('Typed')
    await expect(block.locator('[data-phase="update"]')).toHaveText(/^update [\d.]+ ms$/)
    expect(await page.evaluate(() => (window as unknown as { violations: string[] }).violations)).toEqual([])
    expect(messages).toEqual([])
  })

  test('an unknown app: a 404 linking the apps there are', async ({ page }) => {
    const response = await page.goto(`${DEV}/_preview/no-such-app`)
    expect(response!.status()).toBe(404)
    await expect(page.locator('h1')).toHaveText('No app named no-such-app')
    await expect(page.locator('a[href="/_preview/app1"]')).toHaveText('app1')
  })

  test.describe('the host template (mariner.host.html)', () => {
    const template = path.join(monorepoRoot, 'mariner.host.html')
    // The fixture's assets, from the monorepo root where the dev server runs: a relative URL into a subfolder
    const assets = path.relative(monorepoRoot, path.join(FIXTURE, 'assets')).split(path.sep).join('/')
    const fixture = () =>
      fs.readFileSync(path.join(FIXTURE, 'mariner.host.html'), 'utf8').replaceAll('assets/', `${assets}/`)

    test.beforeAll(() => {
      if (fs.existsSync(template)) throw new Error(`${template} exists: the test writes its own, remove it first`)
    })
    test.afterAll(() => fs.rmSync(template, { force: true }))

    test('lays the apps out in it: its CSS and images load, the islands fill the placeholder', async ({ page }) => {
      const errors = pageErrors(page)
      fs.writeFileSync(template, fixture())
      await page.goto(`${DEV}/_preview?apps=app1,app3`)

      await expect(page).toHaveTitle('Host site')
      await expect(page.locator('#mariner-preview-app1-1').getByText('APP 1', { exact: true })).toBeVisible({
        timeout: 15000,
      })
      // The islands are where <!-- mariner --> was, between the template's header and footer
      expect(
        await page.locator('main.site-main > mariner-island').evaluateAll((islands) => islands.map((i) => i.id)),
      ).toEqual(['mariner-preview-app1-1', 'mariner-preview-app3-1'])
      await expect(page.locator('header.site-header')).toHaveCSS('background-color', 'rgb(15, 76, 129)')
      await expect.poll(() => page.locator('.site-logo').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(24)
      expect(await page.locator('link[rel="stylesheet"]').first().getAttribute('href')).toBe(
        `/_preview/@host/${assets}/site.css`,
      )
      // The dev scripts come before the template's own head
      expect(await page.evaluate(() => document.head.firstElementChild?.getAttribute('src'))).toBe('/importmap.js')
      await expect(panel(page).locator('.app')).toHaveCount(2)
      expect(errors).toEqual([])
    })

    test('reloads an open preview when the template changes', async ({ page }) => {
      fs.writeFileSync(template, fixture())
      await page.goto(`${DEV}/_preview/app1`)
      await expect(page.locator('#mariner-preview-app1-1').getByText('APP 1', { exact: true })).toBeVisible({
        timeout: 15000,
      })
      await page.evaluate(() => ((window as unknown as { beforeReload: boolean }).beforeReload = true))

      fs.writeFileSync(
        template,
        fixture().replace(
          '<span class="site-name">Host site</span>',
          '<span class="site-name">Host site, edited</span>',
        ),
      )

      await expect(page.locator('.site-name')).toHaveText('Host site, edited', { timeout: 10000 })
      expect(await page.evaluate(() => (window as unknown as { beforeReload?: boolean }).beforeReload)).toBeUndefined()
      await expect(page.locator('#mariner-preview-app1-1').getByText('APP 1', { exact: true })).toBeVisible({
        timeout: 15000,
      })
    })
  })
})
