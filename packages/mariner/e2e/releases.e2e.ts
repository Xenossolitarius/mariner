import type { BrowserContext, Page } from '@playwright/test'
import http from 'node:http'
import { canaryBucket } from '../src/server/releases/choice'
import { signOverride } from '../src/server/releases/signing'
import { test, expect } from './setup'

// Releases, canaries and overrides in Chromium, against sail serve's server (e2e/releases-entry.ts, started by
// playwright.config.ts): the envs app built three times (v1, v2 live, v3 a canary for 50%), linked on port
// 4400 and with --import-map on 4401. envs exports its MARINER_GLOBAL_MODE (`release-v1`, …), and the host
// page writes what it imported into `data-ran`: that is the code that ran. The host page is on another origin,
// a server of the test's own on port 4175 (a real one: the override endpoint redirects back to it, and
// Playwright does not route a redirect's target), as a site loading the apps from their server. The builds
// are removed when Playwright stops the server.

const HOST = 'http://localhost:4175/'

const SERVERS = [
  { label: 'linked', origin: 'http://localhost:4400', root: '/e2e-releases' },
  { label: '--import-map', origin: 'http://localhost:4401', root: '/e2e-releases-map' },
]

/** The host server's pages, by path (any query): what the test is about to open */
const pages = new Map<string, string>()
let host: http.Server

test.beforeAll(async () => {
  host = http.createServer((req, res) => {
    const body = pages.get(new URL(req.url ?? '/', HOST).pathname)
    res.writeHead(body === undefined ? 404 : 200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
    res.end(body)
  })
  await new Promise<void>((resolve) => host.listen(4175, 'localhost', resolve))
})

test.afterAll(async () => {
  await new Promise((resolve) => host.close(resolve))
})

/** A seed whose bucket for envs is inside (or outside) the canary's 50% */
const seedIn = (inside: boolean) => {
  for (let i = 0; ; i++) if (canaryBucket(`e2e-${i}`, 'envs') < 50 === inside) return `e2e-${i}`
}

for (const { label, origin, root } of SERVERS) {
  const base = `${origin}${root}`

  /** The host page: the server's importmap.js, then `navigator:envs`; and a link to the override endpoint */
  const hostPage = (overrides = 'envs=v1') => `<!doctype html>
    <script src="${base}/importmap.js"></script>
    <script type="module">
      import { MARINER_GLOBAL_VARIABLE } from 'navigator:envs'
      document.body.dataset.ran = MARINER_GLOBAL_VARIABLE
    </script>
    <a id="override" href="${base}/_mariner/override?${overrides}&return=${encodeURIComponent(HOST)}">override</a>`

  /** Opens a page of the host server (its path with any query), whose HTML is `body` */
  const open = async (page: Page, url: string, body: string) => {
    pages.set(new URL(url).pathname, body)
    await page.goto(url)
  }

  /** The release whose code ran on the page */
  const ran = (page: Page) => expect(page.locator('body'))
  const seed = (context: BrowserContext, value: string) =>
    context.addCookies([{ name: 'mariner_seed', value, url: `${origin}/` }])

  test.describe(`releases — sail serve, ${label}`, () => {
    test.beforeAll(async ({ request }) => {
      const response = await request.get(`${base}/envs/navigator.js`)
      if (!response.ok()) throw new Error(`${base} is not served: build mariner-fe (pnpm build in packages/mariner)`)
    })

    test('the canary goes to its share of browsers, each kept on its side by the seed cookie', async ({
      page,
      context,
    }) => {
      await seed(context, seedIn(false))
      await open(page, HOST, hostPage())
      await ran(page).toHaveAttribute('data-ran', 'release-v2', { timeout: 15000 })
      await page.reload()
      await ran(page).toHaveAttribute('data-ran', 'release-v2', { timeout: 15000 })

      await context.clearCookies()
      await seed(context, seedIn(true))
      await page.reload()
      await ran(page).toHaveAttribute('data-ran', 'release-v3', { timeout: 15000 })
    })

    test('a browser without a seed gets one, and stays on the side it drew', async ({ page, context }) => {
      await open(page, HOST, hostPage())
      await expect(page.locator('body')).toHaveAttribute('data-ran', /^release-v[23]$/, { timeout: 15000 })
      const first = await page.locator('body').getAttribute('data-ran')
      const cookie = (await context.cookies(`${base}/`)).find((one) => one.name === 'mariner_seed')
      expect(cookie, 'the importmap.js response set the seed').toBeDefined()
      expect(cookie).toMatchObject({ httpOnly: true, path: `${root}/`, sameSite: 'Lax' })
      expect(first).toBe(canaryBucket(cookie!.value, 'envs') < 50 ? 'release-v3' : 'release-v2')
      for (let i = 0; i < 3; i++) {
        await page.reload()
        await ran(page).toHaveAttribute('data-ran', first!, { timeout: 15000 })
      }
    })

    test('the Mariner-Release header forces either side of the canary, or any release', async ({ page, context }) => {
      await seed(context, seedIn(false))
      await context.setExtraHTTPHeaders({ 'Mariner-Release': 'envs@v3' })
      await open(page, HOST, hostPage())
      await ran(page).toHaveAttribute('data-ran', 'release-v3', { timeout: 15000 })

      await context.clearCookies()
      await seed(context, seedIn(true))
      await context.setExtraHTTPHeaders({ 'Mariner-Release': 'envs@v2' })
      await page.reload()
      await ran(page).toHaveAttribute('data-ran', 'release-v2', { timeout: 15000 })

      // From the page itself: a preflight for the header, answered for this origin with credentials
      await context.setExtraHTTPHeaders({})
      const code = await page.evaluate(async (url) => {
        const text = await fetch(url, { headers: { 'Mariner-Release': 'envs@v1' }, credentials: 'include' }).then(
          (response) => response.text(),
        )
        // --import-map: navigator.js is the release's pointer
        const pointer = /^export \* from "(\.\/[^"]+)"/.exec(text)
        return pointer ? fetch(new URL(pointer[1], url)).then((response) => response.text()) : text
      }, `${base}/envs/navigator.js`)
      expect(code).toContain('release-v1')
    })

    test('the override endpoint sets the cookie and sends the browser back to the page; current drops it', async ({
      page,
      context,
    }) => {
      await seed(context, seedIn(true))
      await open(page, HOST, hostPage('envs=v2'))
      await ran(page).toHaveAttribute('data-ran', 'release-v3', { timeout: 15000 })

      await page.locator('#override').click()
      await page.waitForURL(HOST)
      await ran(page).toHaveAttribute('data-ran', 'release-v2', { timeout: 15000 })
      const cookie = (await context.cookies(`${base}/`)).find((one) => one.name === 'mariner_release')
      expect(cookie).toMatchObject({ value: 'envs%40v2', httpOnly: true, path: `${root}/`, sameSite: 'Lax' })
      expect(cookie!.expires).toBe(-1) // for the browser's session

      // Back on the canary's side: the seed decides again
      await page.goto(`${base}/_mariner/override?envs=current&return=${encodeURIComponent(HOST)}`, { referer: HOST })
      await page.waitForURL(HOST)
      await ran(page).toHaveAttribute('data-ran', 'release-v3', { timeout: 15000 })
      expect((await context.cookies(`${base}/`)).some((one) => one.name === 'mariner_release')).toBe(false)
    })

    test('?mariner=envs@v1 on the page picks a release for the tab, without the server', async ({ page, context }) => {
      await seed(context, seedIn(false))
      const messages: string[] = []
      page.on('console', (message) => messages.push(message.text()))
      await open(page, `${HOST}?mariner=envs@v1`, hostPage())
      await ran(page).toHaveAttribute('data-ran', 'release-v1', { timeout: 15000 })
      expect(messages.some((text) => text.includes('Mariner: envs runs release v1'))).toBe(true)

      // Kept for the tab, until ?mariner=envs@current
      await page.goto(HOST)
      await ran(page).toHaveAttribute('data-ran', 'release-v1', { timeout: 15000 })
      await page.goto(`${HOST}?mariner=envs@current`)
      await ran(page).toHaveAttribute('data-ran', 'release-v2', { timeout: 15000 })
    })

    test('a module script with crossorigin="use-credentials" gets navigator.js of the chosen release', async ({
      page,
      context,
    }) => {
      await context.addCookies([{ name: 'mariner_release', value: 'envs%40v1', url: `${origin}/` }])
      const direct = (crossorigin: string) => `<!doctype html>
        <script type="module" ${crossorigin}>
          import { MARINER_GLOBAL_VARIABLE } from '${base}/envs/navigator.js'
          document.body.dataset.ran = MARINER_GLOBAL_VARIABLE
        </script>`
      await open(page, HOST, direct('crossorigin="use-credentials"'))
      await ran(page).toHaveAttribute('data-ran', 'release-v1', { timeout: 15000 })

      // Without credentials the browser sends no cookie: no override (the live release or the canary)
      await open(page, `${HOST}anonymous`, direct(''))
      await expect(page.locator('body')).toHaveAttribute('data-ran', /^release-v[23]$/, { timeout: 15000 })
    })
  })
}

// The overlay of a build: the --import-map dir was built with --overlay (and a canary promoted since: the map
// keeps it), the linked one without (the default). On a build it lists the releases in place of the cargo
test.describe('releases — the overlay of a build (sail build --overlay)', () => {
  const MAP = 'http://localhost:4401/e2e-releases-map'
  const LINKED = 'http://localhost:4400/e2e-releases'
  const overlayPage = (base: string) => `<!doctype html>
    <script src="${base}/importmap.js"></script>
    <script type="module">
      import { MARINER_GLOBAL_VARIABLE } from 'navigator:envs'
      document.body.dataset.ran = MARINER_GLOBAL_VARIABLE
    </script>`
  const overlayRequests = (page: Page) => {
    const urls: string[] = []
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('/mariner-overlay.js')) urls.push(request.url())
    })
    return urls
  }
  const releaseIds = (page: Page) =>
    page
      .locator('mariner-dev-overlay [data-app="envs"] li[data-release-id]')
      .evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.releaseId))

  test('Alt+Shift+M opens it: the live release, the canary, the newest ones, the one the page runs', async ({
    page,
    context,
  }) => {
    await context.addCookies([{ name: 'mariner_seed', value: seedIn(false), url: 'http://localhost:4401/' }])
    const requests = overlayRequests(page)
    pages.set('/overlay', overlayPage(MAP))
    await page.goto(`${HOST}overlay`)
    await expect(page.locator('body')).toHaveAttribute('data-ran', 'release-v2', { timeout: 15000 })
    // Hidden by default: its module is not even loaded
    await expect(page.locator('mariner-dev-overlay')).toHaveCount(0)
    expect(requests).toEqual([])

    await page.keyboard.press('Alt+Shift+KeyM')
    const overlay = page.locator('mariner-dev-overlay')
    await expect(overlay.getByRole('dialog', { name: 'Mariner overlay' })).toBeVisible({ timeout: 15000 })
    expect(requests).toEqual([`${MAP}/mariner-overlay.js`])
    const envs = overlay.locator('[data-app="envs"]')
    await expect(envs.locator('[data-release]')).toHaveText('release v2')
    await expect(envs.locator('[data-history]')).toHaveText('live v2 · canary v3 (50%)')
    await envs.locator('summary', { hasText: 'Releases (3)' }).click()
    expect(await releaseIds(page)).toEqual(['v3', 'v2', 'v1'])
    await expect(envs.locator('li[data-running]')).toHaveAttribute('data-release-id', 'v2')
    await expect(envs.locator('li[data-release-id="v2"] .tag')).toHaveText(['live', 'this page'])
    await expect(envs.locator('li[data-release-id="v3"] .tag')).toHaveText(['canary 50%'])
    await expect(envs.locator('li[data-release-id="v1"] .tag')).toHaveCount(0)
    // No cargo on a build's overlay
    await expect(envs.locator('summary', { hasText: 'Cargo' })).toHaveCount(0)

    await page.keyboard.press('Alt+Shift+KeyM')
    await expect(overlay.locator('.overlay')).toBeHidden()
  })

  test("?mariner-overlay opens it as the page loads; on the canary's side the page runs the canary", async ({
    page,
    context,
  }) => {
    await context.addCookies([{ name: 'mariner_seed', value: seedIn(true), url: 'http://localhost:4401/' }])
    pages.set('/overlay', overlayPage(MAP))
    await page.goto(`${HOST}overlay?mariner-overlay`)
    await expect(page.locator('body')).toHaveAttribute('data-ran', 'release-v3', { timeout: 15000 })
    const envs = page.locator('mariner-dev-overlay [data-app="envs"]')
    await expect(envs.locator('[data-release]')).toHaveText('release v3', { timeout: 15000 })
    await envs.locator('summary', { hasText: 'Releases (3)' }).click()
    await expect(envs.locator('li[data-running]')).toHaveAttribute('data-release-id', 'v3')
    await expect(envs.locator('li[data-release-id="v3"] .tag')).toHaveText(['canary 50%', 'this page'])
  })

  test('off by default: a build without --overlay has no overlay, and the shortcut does nothing', async ({
    page,
    request,
  }) => {
    expect(await (await request.get(`${MAP}/importmap.js`)).text()).toContain('// mariner-overlay: on')
    expect(await (await request.get(`${LINKED}/importmap.js`)).text()).not.toContain('mariner-overlay')
    expect((await request.get(`${LINKED}/mariner-overlay.js`)).status()).toBe(404)

    const requests = overlayRequests(page)
    pages.set('/no-overlay', overlayPage(LINKED))
    await page.goto(`${HOST}no-overlay?mariner-overlay`)
    await expect(page.locator('body')).toHaveAttribute('data-ran', /^release-v[23]$/, { timeout: 15000 })
    await page.keyboard.press('Alt+Shift+KeyM')
    await page.waitForTimeout(300)
    await expect(page.locator('mariner-dev-overlay')).toHaveCount(0)
    expect(requests).toEqual([])
  })
})

// The linked dir again, served without --overrides (4402: the default) and with a secret (4403: signed only)
test.describe('releases — sail serve, overrides off by default; signed with a secret', () => {
  const ROOT = '/e2e-releases'
  const page = (origin: string) => `<!doctype html>
    <script src="${origin}${ROOT}/importmap.js"></script>
    <script type="module">
      import { MARINER_GLOBAL_VARIABLE } from 'navigator:envs'
      document.body.dataset.ran = MARINER_GLOBAL_VARIABLE
    </script>`
  const open = async (browserPage: Page, url: string, body: string) => {
    pages.set(new URL(url).pathname, body)
    await browserPage.goto(url)
  }
  const ran = (browserPage: Page) => expect(browserPage.locator('body'))
  /** A browser outside the canary: the live release (v2) unless an override applies */
  const live = (context: BrowserContext, origin: string) =>
    context.addCookies([{ name: 'mariner_seed', value: seedIn(false), url: `${origin}/` }])

  test('without --overrides: ?mariner=, the header, the cookie and the endpoint pick nothing', async ({
    page: browserPage,
    context,
    request,
  }) => {
    const origin = 'http://localhost:4402'
    await live(context, origin)
    await context.addCookies([{ name: 'mariner_release', value: 'envs%40v1', url: `${origin}/` }])
    await context.setExtraHTTPHeaders({ 'Mariner-Release': 'envs@v1' })
    await open(browserPage, `${HOST}off?mariner=envs@v1`, page(origin))
    await ran(browserPage).toHaveAttribute('data-ran', 'release-v2', { timeout: 15000 })
    // The map it answers has no release list and never reads ?mariner=
    const map = await (await request.get(`${origin}${ROOT}/importmap.js`)).text()
    expect(map).not.toContain('var releases')
    expect(map).not.toContain('sessionStorage')
    expect((await request.get(`${origin}${ROOT}/_mariner/override?envs=v1`)).status()).toBe(404)
    // The built importmap.js (sail build --overrides) has them: a static host would take ?mariner=
    expect(await (await request.get(`http://localhost:4400${ROOT}/importmap.js`)).text()).toContain('var releases')
  })

  test('with SAIL_OVERRIDE_SECRET: only a signed override picks a release, and ?mariner= is off', async ({
    page: browserPage,
    context,
  }) => {
    const origin = 'http://localhost:4403'
    await live(context, origin)
    const signed = signOverride('e2e-override-secret', 'envs', 'v1', Math.floor(Date.now() / 1000) + 600)
    // Unsigned: ignored, in the header and on the page's URL
    await context.setExtraHTTPHeaders({ 'Mariner-Release': 'envs@v1' })
    await open(browserPage, `${HOST}signed?mariner=envs@v1`, page(origin))
    await ran(browserPage).toHaveAttribute('data-ran', 'release-v2', { timeout: 15000 })
    // Signed: the header picks it
    await context.setExtraHTTPHeaders({ 'Mariner-Release': `envs@${signed}` })
    await open(browserPage, `${HOST}signed`, page(origin))
    await ran(browserPage).toHaveAttribute('data-ran', 'release-v1', { timeout: 15000 })
    // The endpoint sets the cookie with the signed value, and refuses an unsigned one
    await context.setExtraHTTPHeaders({})
    const refused = await browserPage.goto(`${origin}${ROOT}/_mariner/override?envs=v1`)
    expect(refused!.status()).toBe(404)
    await browserPage.goto(
      `${origin}${ROOT}/_mariner/override?envs=${encodeURIComponent(signed)}&return=${encodeURIComponent(`${HOST}signed`)}`,
      { referer: HOST },
    )
    await browserPage.waitForURL(`${HOST}signed`)
    await ran(browserPage).toHaveAttribute('data-ran', 'release-v1', { timeout: 15000 })
  })
})
