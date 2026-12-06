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
 * A page served with the policy (as a header) at `{origin}/__csp.html`: the nonce meta tag, a recorder of
 * policy violations, then `head` and `body`. No inline style attribute anywhere: the policy blocks those
 */
const open = async (page: Page, origin: string, head: string, body: string) => {
  const url = `${origin}/__csp.html`
  const html = `<!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <meta property="csp-nonce" nonce="${NONCE}" />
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
    route.fulfill({ contentType: 'text/html', headers: { 'content-security-policy': POLICY }, body: html }),
  )
  await page.goto(url)
}

const violations = (page: Page) => page.evaluate(() => (window as unknown as { violations: string[] }).violations)

/** The console's CSP complaints (a refused inline script or style is reported there too) */
const cspMessages = (page: Page) => {
  const messages: string[] = []
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) messages.push(message.text())
  })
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

test.describe('a strict Content Security Policy (nonce, strict-dynamic)', () => {
  test('a linked build: importmap.js (names only) and the apps with their CSS', async ({ page }) => {
    const messages = cspMessages(page)
    await open(page, BUILD, `<script src="${BUILD}/importmap.js" nonce="${NONCE}"></script>${MOUNT_APPS}`, APP_DIVS)

    await expect(page.locator('#app1').getByText('Strict app1', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(page.locator('#app3 h1')).toHaveText('Strict app3', { timeout: 15000 })
    expect(await logoPadding(page, '#app1')).toBe('24px')
    expect(await logoPadding(page, '#app3')).toBe('24px')
    // The map and the apps' styles went in with the nonce
    expect(await page.locator('script[type="importmap"]').evaluate((map) => (map as HTMLScriptElement).nonce)).toBe(
      NONCE,
    )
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
