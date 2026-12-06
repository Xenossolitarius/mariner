import type { Page } from '@playwright/test'
import { test, expect } from '@playwright/test'

/**
 * The dev overlay (`sail dev`'s importmap.js, Alt+Shift+M or `?mariner-overlay`) on a host page of another
 * origin, under a strict Content Security Policy: the page loads only importmap.js and the island runtime
 * from the dev server, and the overlay's module loads the first time it opens
 */
const DEV = 'http://localhost:3000'
const BUILD = 'http://localhost:4173'
/** The host page's origin: nothing serves it but the route */
const HOST = 'http://127.0.0.1:4175'
const NONCE = 'overlay-e2e-nonce'
const POLICY = `script-src 'nonce-${NONCE}' 'strict-dynamic'; style-src 'nonce-${NONCE}'; object-src 'none'; base-uri 'none'`

const ISLANDS = `<mariner-island id="cart" name="app1" props='{"title":"Overlay app1"}'></mariner-island>
  <mariner-island id="gone" name="no-such-app" timeout="5000"><p>no-such-app is unavailable</p></mariner-island>`

/** The host page at `{origin}/__overlay.html` (any query), with the policy, loading `server`'s scripts */
const open = async (page: Page, { origin = HOST, server = DEV, query = '' } = {}) => {
  const html = `<!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <meta property="csp-nonce" nonce="${NONCE}" />
        <title>host</title>
        <script nonce="${NONCE}">
          window.violations = []
          document.addEventListener('securitypolicyviolation', (event) =>
            window.violations.push(event.violatedDirective + ' ' + (event.blockedURI || 'inline')),
          )
        </script>
        <script src="${server}/importmap.js" nonce="${NONCE}"></script>
        <script type="module" src="${server}/mariner-island.js" nonce="${NONCE}"></script>
      </head>
      <body><main>${ISLANDS}</main></body>
    </html>`
  // Chromium takes a routed page for a public one: it asks before the page reaches the dev server
  await page.context().grantPermissions(['local-network-access'])
  await page.route(
    (url) => url.origin === origin && url.pathname === '/__overlay.html',
    (route) => route.fulfill({ contentType: 'text/html', headers: { 'content-security-policy': POLICY }, body: html }),
  )
  await page.goto(`${origin}/__overlay.html${query}`)
}

const violations = (page: Page) => page.evaluate(() => (window as unknown as { violations: string[] }).violations)

const overlayRequests = (page: Page) => {
  const urls: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/mariner-overlay.js')) urls.push(request.url())
  })
  return urls
}

const recordedErrors = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __MARINER__?: { dev?: { errors: unknown[] } } }).__MARINER__?.dev?.errors.length ?? 0,
  )

test.describe('the dev overlay', () => {
  test('Alt+Shift+M opens it on a page of another origin, under a strict CSP; again hides it', async ({ page }) => {
    const requests = overlayRequests(page)
    await open(page)
    await expect(page.locator('#cart').getByText('Overlay app1', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect.poll(() => recordedErrors(page), { timeout: 15000 }).toBe(1)
    // Hidden by default: its module is not even loaded
    await expect(page.locator('mariner-dev-overlay')).toHaveCount(0)
    expect(requests).toEqual([])

    await page.keyboard.press('Alt+Shift+KeyM')
    const overlay = page.locator('mariner-dev-overlay')
    await expect(overlay.locator('.overlay')).toBeVisible()
    expect(requests).toEqual([`${DEV}/mariner-overlay.js`])

    const app1 = overlay.locator('[data-app="app1"]')
    await expect(app1.locator('[data-version]')).toHaveText('0.0.0')
    await expect(app1.locator('[data-island="cart"]')).toHaveText('#cart mounted')
    await expect(app1).toContainText(/navigator\.js at \d+ ms · 1 instance mounted · last mount [\d.]+ ms/)
    await expect(overlay.locator('[data-app="no-such-app"] [data-island="gone"]')).toHaveText('#gone import failed')
    await expect(overlay.locator('.badge')).toHaveText('1 error')
    await expect(overlay.locator('.errors li')).toContainText('no-such-app · import')
    await expect(overlay.locator('[data-elsewhere]')).toContainText('app3')

    // Its cargo, from the dev server (another origin: CORS)
    await app1.locator('summary', { hasText: 'Cargo' }).click()
    await expect(app1.locator('pre')).toContainText('Hello from server')
    // The measures
    await overlay.locator('summary', { hasText: 'Measures' }).click()
    await expect(overlay.locator('.measures')).toContainText('mariner:app1:mount')
    await expect(overlay.locator('.measures')).toContainText('mariner:app1:import')

    await page.keyboard.press('Alt+Shift+KeyM')
    await expect(overlay.locator('.overlay')).toBeHidden()
    expect(await violations(page)).toEqual([])
    expect(requests).toHaveLength(1)
  })

  test('?mariner-overlay opens it as the page loads; it stays open across a reload until closed', async ({ page }) => {
    await open(page, { query: '?mariner-overlay' })
    const overlay = page.locator('mariner-dev-overlay')
    await expect(overlay.locator('[data-app="app1"] [data-island="cart"]')).toHaveText('#cart mounted', {
      timeout: 15000,
    })

    await page.goto(`${HOST}/__overlay.html`)
    await expect(overlay.locator('.overlay')).toBeVisible({ timeout: 15000 })

    await overlay.locator('[data-action="close"]').click()
    await expect(overlay.locator('.overlay')).toBeHidden()
    await page.goto(`${HOST}/__overlay.html`)
    await expect(page.locator('#cart').getByText('Overlay app1', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(page.locator('mariner-dev-overlay')).toHaveCount(0)
    expect(await violations(page)).toEqual([])
  })

  // sail build --overlay opts in (releases.e2e.ts): a build without it, as dist/ and dist/live are, has none
  test('a build has none by default: its importmap.js names no overlay, the shortcut does nothing', async ({
    page,
    request,
  }) => {
    for (const map of [`${BUILD}/importmap.js`, `${BUILD}/live/importmap.js`]) {
      const script = await (await request.get(map)).text()
      expect(script).toContain('importmap')
      expect(script).not.toContain('mariner-overlay')
    }
    const requests = overlayRequests(page)
    await open(page, { server: BUILD })
    await expect(page.locator('#cart').getByText('Overlay app1', { exact: true })).toBeVisible({ timeout: 15000 })

    await page.keyboard.press('Alt+Shift+KeyM')
    await page.waitForTimeout(300)
    await expect(page.locator('mariner-dev-overlay')).toHaveCount(0)
    expect(requests).toEqual([])
  })
})
