import fs from 'node:fs'
import { createRequire } from 'node:module'
import type { Page } from '@playwright/test'
import { test, expect } from '@playwright/test'

/**
 * es-module-shims (the pinned devDependency) on pages of the builds: in shim mode `importmap.js` inserts an
 * `importmap-shim`, which es-module-shims resolves `module-shim` scripts and `importShim()` with, the
 * `integrity` of an `--import-map` build's map included; as a polyfill (Chromium needs none) the page keeps
 * the native map. Chromium only: it shows what Mariner's scripts do, not which browsers need the shim
 */
const BUILD = 'http://localhost:4173'
const SHIMS = fs.readFileSync(createRequire(import.meta.url).resolve('es-module-shims'), 'utf8')
const NONCE = 'esms-e2e-nonce'
const POLICY = `script-src 'nonce-${NONCE}' 'strict-dynamic'; style-src 'nonce-${NONCE}'; object-src 'none'; base-uri 'none'`

/** Mounts app1 (Vue) and app3 (React) by their navigator:* names, in `type` (module-shim or module) */
const mountApps = (type: string) => `<script type="${type}" nonce="${NONCE}">
  try {
    const [{ navigator: app1 }, { navigator: app3 }] = await Promise.all([import('navigator:app1'), import('navigator:app3')])
    app1.mount('#app1', { title: 'Shimmed app1' })
    app3.mount('#app3', { title: 'Shimmed app3' })
  } catch (error) {
    window.mountError = String(error && error.message || error)
  }
</script>`

/**
 * A page on the build's origin: es-module-shims' options (none: polyfill mode), the build's importmap.js, then
 * es-module-shims itself (as its README puts it, async), then the apps
 */
const open = async (page: Page, map: string, options: { shimMode: boolean; policy?: boolean }) => {
  const url = `${BUILD}/__esms.html`
  const html = `<!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <meta property="csp-nonce" nonce="${NONCE}" />
        <title>es-module-shims</title>
        <script nonce="${NONCE}">
          window.violations = []
          document.addEventListener('securitypolicyviolation', (event) =>
            window.violations.push(event.violatedDirective + ' ' + (event.blockedURI || 'inline')),
          )
          ${options.shimMode ? 'window.esmsInitOptions = { shimMode: true }' : ''}
        </script>
        <script src="${BUILD}${map}" nonce="${NONCE}"></script>
        <script async src="${BUILD}/__esms/es-module-shims.js" nonce="${NONCE}"></script>
        ${mountApps(options.shimMode ? 'module-shim' : 'module')}
      </head>
      <body><div id="app1"></div><div id="app3"></div></body>
    </html>`
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      headers: options.policy ? { 'content-security-policy': POLICY } : {},
      body: html,
    }),
  )
  await page.route(`${BUILD}/__esms/es-module-shims.js`, (route) =>
    route.fulfill({ contentType: 'application/javascript', body: SHIMS }),
  )
  await page.goto(url)
}

/** The import map scripts on the page, by type */
const mapTypes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('script[type^="importmap"]')].map((script) => script.getAttribute('type')),
  )

const shimMap = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { importShim: { getImportMap: () => { imports: Record<string, string> } } }
      ).importShim.getImportMap().imports,
  )

const mountError = (page: Page) =>
  page.evaluate(() => (window as unknown as { mountError?: string }).mountError ?? null)

const expectApps = async (page: Page) => {
  await expect(page.locator('#app1').getByText('Shimmed app1', { exact: true })).toBeVisible({ timeout: 15000 })
  await expect(page.locator('#app3 h1')).toHaveText('Shimmed app3', { timeout: 15000 })
}

test.describe('es-module-shims', () => {
  test('shim mode, an --import-map build: importmap.js inserts an importmap-shim, the shim resolves with it', async ({
    page,
  }) => {
    await open(page, '/live/importmap.js', { shimMode: true })
    await expectApps(page)
    expect(await mapTypes(page)).toEqual(['importmap-shim'])
    const imports = await shimMap(page)
    expect(imports['navigator:app1']).toMatch(/^http:\/\/localhost:4173\/live\/app1\/navigator-[\w-]{8}\.js$/)
    expect(await mountError(page)).toBeNull()
  })

  test("shim mode checks the map's integrity: a changed module does not load", async ({ page, request }) => {
    const { imports } = (await (await request.get(`${BUILD}/live/importmap.json`)).json()) as {
      imports: Record<string, string>
    }
    const hashed = `${BUILD}${imports['navigator:app1']}`
    const original = await (await request.get(hashed)).text()
    await page.route(hashed, (route) =>
      route.fulfill({ contentType: 'application/javascript', body: `${original}\n// changed on the way` }),
    )
    const messages: string[] = []
    page.on('console', (message) => messages.push(message.text()))
    await open(page, '/live/importmap.js', { shimMode: true })

    await expect.poll(() => mountError(page), { timeout: 15000 }).not.toBeNull()
    expect(await page.locator('#app1').innerHTML()).toBe('')
    // es-module-shims fetched it with the map's integrity: the browser refused the changed bytes
    expect(messages.some((text) => text.includes('integrity') && text.includes(imports['navigator:app1']))).toBe(true)
  })

  test('shim mode, a linked build: the names-only importmap.js is an importmap-shim too', async ({ page }) => {
    await open(page, '/importmap.js', { shimMode: true })
    await expectApps(page)
    expect(await mapTypes(page)).toEqual(['importmap-shim'])
    expect((await shimMap(page))['navigator:app3']).toBe('http://localhost:4173/app3/navigator.js')
  })

  test('as a polyfill (no shimMode): the native map stays, and es-module-shims stays out of shim mode', async ({
    page,
  }) => {
    await open(page, '/live/importmap.js', { shimMode: false })
    await expectApps(page)
    expect(await mapTypes(page)).toEqual(['importmap'])
  })

  test('shim mode under a strict CSP (nonce, strict-dynamic)', async ({ page }) => {
    await open(page, '/live/importmap.js', { shimMode: true, policy: true })
    await expectApps(page)
    expect(await page.evaluate(() => (window as unknown as { violations: string[] }).violations)).toEqual([])
  })
})
