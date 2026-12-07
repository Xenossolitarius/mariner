import type { Page } from '@playwright/test'
import { test, expect } from '@playwright/test'

/**
 * A strict Content Security Policy: scripts only with the page's nonce (and what they load, with
 * `'strict-dynamic'`), styles only with the nonce. Everything Mariner adds to a page carries the nonce it
 * reads from `<meta property="csp-nonce" nonce="…">`: the import map `importmap.js` inserts (names-only,
 * full, dev), React's refresh preamble in dev, and the `<style>` each built app adds for its CSS
 */
const NONCE = 'mariner-e2e-nonce'
const POLICY = `script-src 'nonce-${NONCE}' 'strict-dynamic'; style-src 'nonce-${NONCE}'; object-src 'none'; base-uri 'none'`

const BUILD = 'http://localhost:4173'
const DEV = 'http://localhost:3000'

/**
 * A page served with the policy (as a header) at `{origin}{path}` (`/__csp.html` by default): the nonce meta tag
 * (unless `meta` is false), a recorder of policy violations, then `head` and `body`. No inline style attribute
 * anywhere: the policy blocks those
 */
const open = async (
  page: Page,
  origin: string,
  head: string,
  body: string,
  { meta = true, policy = POLICY, path = '/__csp.html' }: { meta?: boolean; policy?: string; path?: string } = {},
) => {
  const url = `${origin}${path}`
  const html = `<!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        ${meta ? `<meta property="csp-nonce" nonce="${NONCE}" />` : ''}
        <title>csp</title>
        <script nonce="${NONCE}">
          window.violations = []
          document.addEventListener('securitypolicyviolation', (event) =>
            window.violations.push(event.violatedDirective + ' ' + (event.blockedURI || 'inline')),
          )
        </script>
        ${head}
      </head>
      <body>${body}</body>
    </html>`
  await page.context().grantPermissions(['local-network-access'])
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', headers: { 'content-security-policy': policy }, body: html }),
  )
  await page.goto(url)
}

const violations = (page: Page) => page.evaluate(() => (window as unknown as { violations: string[] }).violations)

/**
 * The console's CSP and Trusted Types complaints (a refused inline script or style is reported there too, and
 * Mariner's own warning when it gets no policy), and the page's uncaught errors (a sink refusing a string throws)
 */
const cspMessages = (page: Page) => {
  const messages: string[] = []
  page.on('console', (message) => {
    if (/Content Security Policy|Trusted ?Type/i.test(message.text())) messages.push(message.text())
  })
  page.on('pageerror', (error) => messages.push(error.message))
  return messages
}

/** The padding the apps' CSS gives their logos (`.logo { padding: 1.5em }`): 0px when their style is refused */
const logoPadding = (page: Page, selector: string) =>
  page
    .locator(`${selector} .logo`)
    .first()
    .evaluate((logo) => getComputedStyle(logo).paddingTop)

/** Mounts app1 (Vue) and app3 (React) by their `navigator:*` names, from a nonced inline module */
const MOUNT_APPS = `<script type="module" nonce="${NONCE}">
  const [{ navigator: app1 }, { navigator: app3 }] = await Promise.all([import('navigator:app1'), import('navigator:app3')])
  app1.mount('#app1', { title: 'Strict app1' })
  app3.mount('#app3', { title: 'Strict app3' })
</script>`

const APP_DIVS = '<div id="app1"></div><div id="app3"></div>'

/** The page's Lighthouse runtime, as far as the test sets a beacon through it */
type LighthouseRuntime = { forApp(app: string): { lighthouse(key: string): { set(value: unknown): void } } }

/** The host page on Lighthouse: a nonced module importing `mariner-fe/lighthouse` by the map's name */
const CART_LOG = `<p id="cart-log"></p>
<script type="module" nonce="${NONCE}">
  import { on } from 'mariner-fe/lighthouse'
  on('cart:add', (item, { app }) => (document.getElementById('cart-log').textContent = app + ' added ' + item.name))
</script>`

test.describe('a strict Content Security Policy (nonce, strict-dynamic)', () => {
  test('a linked build: importmap.js (names only) and the apps with their CSS; the cart through Lighthouse', async ({
    page,
  }) => {
    const messages = cspMessages(page)
    await open(
      page,
      BUILD,
      `<script src="${BUILD}/importmap.js" nonce="${NONCE}"></script>${MOUNT_APPS}`,
      `${CART_LOG}${APP_DIVS}`,
    )

    await expect(page.locator('#app1').getByText('Strict app1', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(page.locator('#app3 h1')).toHaveText('Strict app3', { timeout: 15000 })
    expect(await logoPadding(page, '#app1')).toBe('24px')
    expect(await logoPadding(page, '#app3')).toBe('24px')
    // Lighthouse under the policy: app1 adds, app3 follows, the page's module hears it by name
    const count = page.locator('#app3 [data-testid="cart-count"]')
    await page.locator('#app1 [data-product="compass"]').click()
    await expect(count).toHaveText('1')
    await expect(page.locator('#cart-log')).toHaveText('app1 added Compass')
    // app3 empties the cart through app1's action (`clear`)
    await page.locator('#app3').getByRole('button', { name: 'Clear cart' }).click()
    await expect(count).toHaveText('0')
    await page.locator('#app1 [data-product="lantern"]').click()
    await expect(count).toHaveText('1')
    // A set by app3 stays refused: reported (production: not thrown), the cart as it was
    const refused = await page.evaluate(() => {
      const infos: unknown[] = []
      const listen = (event: Event) => infos.push((event as CustomEvent<{ info?: string }>).detail.info)
      document.addEventListener('mariner:error', listen)
      const runtime = (globalThis as unknown as Record<symbol, LighthouseRuntime>)[Symbol.for('mariner.lighthouse')]
      runtime.forApp('app3').lighthouse('cart').set([])
      document.removeEventListener('mariner:error', listen)
      return infos
    })
    expect(refused).toEqual(['owner'])
    await expect(count).toHaveText('1')
    // The map and the apps' styles went in with the nonce
    expect(await page.locator('script[type="importmap"]').evaluate((map) => (map as HTMLScriptElement).nonce)).toBe(
      NONCE,
    )
    expect(await violations(page)).toEqual([])
    expect(messages).toEqual([])
  })

  test('a linked build: Helm (its View Transition, the focus, the announcer) across two apps', async ({ page }) => {
    const messages = cspMessages(page)
    await open(
      page,
      BUILD,
      `<script src="${BUILD}/importmap.js" nonce="${NONCE}"></script>
      <script type="module" nonce="${NONCE}">
        const [{ navigator: catalog }, { navigator: orders }] = await Promise.all([
          import('navigator:catalog'),
          import('navigator:orders'),
        ])
        catalog.mount('#catalog')
        orders.mount('#orders')
      </script>`,
      '<div id="catalog"></div><div id="orders"></div>',
      { path: '/catalog' },
    )

    await expect(page.locator('#catalog h1')).toHaveText('Catalog', { timeout: 15000 })
    await page.locator('#catalog').getByRole('link', { name: 'Your orders' }).click()
    await expect(page.locator('#orders h1')).toHaveText('Your orders')
    await expect(page.locator('#catalog > *')).toHaveCount(0)
    expect(new URL(page.url()).pathname).toBe('/orders')
    // The announcer's region, styled through the CSSOM (a style attribute would be refused)
    await expect(page.locator('[data-mariner-announcer]')).toHaveCSS('position', 'absolute')
    expect(await violations(page)).toEqual([])
    expect(messages).toEqual([])
  })

  test('an --import-map build: the full importmap.js and the apps with their CSS', async ({ page }) => {
    const messages = cspMessages(page)
    await open(
      page,
      BUILD,
      `<script src="${BUILD}/live/importmap.js" nonce="${NONCE}"></script>${MOUNT_APPS}`,
      APP_DIVS,
    )

    await expect(page.locator('#app1').getByText('Strict app1', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(page.locator('#app3 h1')).toHaveText('Strict app3', { timeout: 15000 })
    expect(await logoPadding(page, '#app1')).toBe('24px')
    expect(await violations(page)).toEqual([])
    expect(messages).toEqual([])
  })

  test('islands: the runtime, a Vue and a React island, with their CSS', async ({ page }) => {
    const messages = cspMessages(page)
    await open(
      page,
      BUILD,
      `<script type="module" src="${BUILD}/mariner-island.js" nonce="${NONCE}"></script>`,
      `<mariner-island id="vue" name="app1" props='{"title":"Island app1"}'><p>Loading</p></mariner-island>
       <mariner-island id="react" name="app3" props='{"title":"Island app3"}'><p>Loading</p></mariner-island>`,
    )

    await expect(page.locator('#vue').getByText('Island app1', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(page.locator('#react h1')).toHaveText('Island app3', { timeout: 15000 })
    expect(await logoPadding(page, '#react')).toBe('24px')
    expect(await violations(page)).toEqual([])
    expect(messages).toEqual([])
  })

  test('sail dev: its importmap.js (the map and React’s refresh preamble) and the apps', async ({ page }) => {
    const messages = cspMessages(page)
    await open(page, DEV, `<script src="${DEV}/importmap.js" nonce="${NONCE}"></script>${MOUNT_APPS}`, APP_DIVS)

    await expect(page.locator('#app1').getByText('Strict app1', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(page.locator('#app3 h1')).toHaveText('Strict app3', { timeout: 15000 })
    expect(await logoPadding(page, '#app3')).toBe('24px')
    expect(await violations(page)).toEqual([])
    expect(messages).toEqual([])
  })
})

/**
 * Trusted Types on top of the policy: every script text Mariner inserts (the import map, `sail dev`'s React
 * refresh module) goes through its `mariner` policy, and nothing else of Mariner's reaches a sink. Vue makes a
 * policy of its own (`vue`, for the static HTML it inserts), so a page with a Vue app allows both names
 */
const TRUSTED_TYPES = `${POLICY}; require-trusted-types-for 'script'; trusted-types mariner`
const TRUSTED_TYPES_VUE = `${TRUSTED_TYPES} vue`

test.describe('no nonce meta tag, and Trusted Types', () => {
  test('a linked build: a page module imports the island runtime and a React app; trusted-types mariner', async ({
    page,
  }) => {
    const messages = cspMessages(page)
    await open(
      page,
      BUILD,
      // The island runtime by import(): no script element of its own (no document.currentScript, no src to
      // match), no meta tag, no window.__MARINER__.nonce: the nonce comes from the page's first nonced script
      `<script src="${BUILD}/importmap.js" nonce="${NONCE}"></script>
       <script type="module" nonce="${NONCE}">
         await import('${BUILD}/mariner-island.js')
         const { navigator } = await import('navigator:app3')
         navigator.mount('#app3', { title: 'Strict app3' })
       </script>`,
      `<div id="app3"></div>
       <mariner-island id="react" name="app3" props-from="react-props"></mariner-island>
       <script type="application/json" id="react-props">{"title":"Island app3"}</script>`,
      { meta: false, policy: TRUSTED_TYPES },
    )

    await expect(page.locator('#app3 h1')).toHaveText('Strict app3', { timeout: 15000 })
    await expect(page.locator('#react h1')).toHaveText('Island app3', { timeout: 15000 })
    // The apps' CSS went in with the nonce, and the map (through the mariner policy)
    expect(await logoPadding(page, '#app3')).toBe('24px')
    expect(await logoPadding(page, '#react')).toBe('24px')
    expect(await page.locator('script[type="importmap"]').evaluate((map) => (map as HTMLScriptElement).nonce)).toBe(
      NONCE,
    )
    expect(
      await page.evaluate(() => (window as unknown as { __MARINER__: { nonce?: string } }).__MARINER__.nonce),
    ).toBe(undefined)
    // The island follows its script under the policy too. Its text changes through its text node: a script's
    // textContent wants a TrustedScript, and new children are reported (Chromium)
    await page.evaluate(() => {
      ;(document.getElementById('react-props')!.firstChild as Text).data = JSON.stringify({ title: 'Changed app3' })
    })
    await expect(page.locator('#react h1')).toHaveText('Changed app3')
    expect(await violations(page)).toEqual([])
    expect(messages).toEqual([])
  })

  test('an --import-map build: Vue and React apps, the nonce from window.__MARINER__.nonce; trusted-types mariner vue', async ({
    page,
  }) => {
    const messages = cspMessages(page)
    await open(
      page,
      BUILD,
      `<script nonce="${NONCE}">window.__MARINER__ = { nonce: '${NONCE}' }</script>
       <script src="${BUILD}/live/importmap.js" nonce="${NONCE}"></script>
       ${MOUNT_APPS}`,
      APP_DIVS,
      { meta: false, policy: TRUSTED_TYPES_VUE },
    )

    await expect(page.locator('#app1').getByText('Strict app1', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(page.locator('#app3 h1')).toHaveText('Strict app3', { timeout: 15000 })
    expect(await logoPadding(page, '#app1')).toBe('24px')
    expect(await logoPadding(page, '#app3')).toBe('24px')
    expect(await violations(page)).toEqual([])
    expect(messages).toEqual([])
  })

  test('sail dev: importmap.js (the map, React’s refresh module) and the overlay; trusted-types mariner vue', async ({
    page,
  }) => {
    const messages = cspMessages(page)
    await open(page, DEV, `<script src="${DEV}/importmap.js" nonce="${NONCE}"></script>${MOUNT_APPS}`, APP_DIVS, {
      meta: false,
      policy: TRUSTED_TYPES_VUE,
    })

    await expect(page.locator('#app1').getByText('Strict app1', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(page.locator('#app3 h1')).toHaveText('Strict app3', { timeout: 15000 })
    expect(await logoPadding(page, '#app3')).toBe('24px')
    // React's refresh module went in through the policy: Fast Refresh is set up
    expect(await page.evaluate(() => typeof (window as unknown as { $RefreshReg$?: unknown }).$RefreshReg$)).toBe(
      'function',
    )

    // The overlay loads with import() (no script URL to trust), its styles with the nonce
    await page.keyboard.press('Alt+Shift+KeyM')
    const overlay = page.locator('mariner-dev-overlay')
    await expect(overlay.locator('.overlay')).toBeVisible({ timeout: 15000 })
    await expect(overlay.locator('[data-app="app3"]')).toContainText(/navigator\.js at \d+ ms/)
    expect(await overlay.locator('.overlay').evaluate((section) => getComputedStyle(section).width)).toBe('380px')
    expect(await violations(page)).toEqual([])
    expect(messages).toEqual([])
  })

  // The preview pages under Trusted Types: preview.e2e.ts (its host template tests reload every open preview)
})
