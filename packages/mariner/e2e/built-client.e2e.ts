import { test, expect } from './setup'
import { fetchNavigatorCode } from './helpers'
import { islandTests } from './island-tests'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

// E2E tests for the production-built microfrontends, in both link modes.
// Requires: 1) mariner-fe built (pnpm --filter mariner-fe build)
//           2) dist/ as `sail build --all` writes it (linked: navigator.js is the code)
//           3) dist/live as `sail build --all --import-map --rootBase live` writes it (pointers + import map)
// The static server is started automatically by playwright.config.ts webServer on port 4173.

const monorepoRoot = path.resolve(import.meta.dirname, '../../..')
const distDir = path.join(monorepoRoot, 'dist')
const fixturesDir = path.join(import.meta.dirname, 'fixtures')

/** A pointer module: what an --import-map build's navigator.js is, and what a linked build never serves */
const POINTER = /^export \* from "\.\//
/** A content-hashed module of the shared dir: `/_shared/vue@3/index-[hash].js` */
const HASHED_SHARED = /^\/_shared\/(@[^/]+\/)?[^/]+@[^/]+\/[\w.-]+-[\w-]{8}\.js$/

test.beforeAll(() => {
  // Copy test HTML fixture to dist so the static server can serve it
  fs.copyFileSync(path.join(fixturesDir, 'built-client.html'), path.join(distDir, 'index.html'))
})

test.afterAll(() => {
  // force: with `test:e2e:browsers` several browsers run this file at once, and one removes it first
  fs.rmSync(path.join(distDir, 'index.html'), { force: true })
})

test.describe('built output — static file serving', () => {
  test('each app navigator.js is served', async ({ request }) => {
    for (const app of ['shared', 'lazy', 'js-test', 'envs']) {
      const response = await request.get(`/${app}/navigator.js`)
      expect(response.ok(), `/${app}/navigator.js should be served`).toBe(true)
    }
  })

  test('manifest.json is served for each app', async ({ request }) => {
    for (const app of ['shared', 'app1', 'app3']) {
      const response = await request.get(`/${app}/.vite/manifest.json`)
      expect(response.ok(), `/${app}/.vite/manifest.json should be served`).toBe(true)

      const manifest = await response.json()
      expect(Object.keys(manifest).length).toBeGreaterThan(0)
    }
  })

  test('hashed assets are served', async ({ request }) => {
    // Read manifest to get actual asset filenames
    const manifestResp = await request.get('/app3/.vite/manifest.json')
    const manifest = await manifestResp.json()
    const entry = Object.values(manifest)[0] as { file: string }

    const response = await request.get(`/app3/${entry.file}`)
    expect(response.ok()).toBe(true)
  })
})

test.describe('built output — module loading in browser', () => {
  test('shared navigator exports are loadable', async ({ page }) => {
    await page.goto('/')

    const result = page.locator('#shared-result')
    await expect(result).not.toHaveText('', { timeout: 10000 })

    const text = await result.textContent()
    expect(text).toContain('SHARED:')
    expect(text).not.toContain('ERROR')
    // shared exports pinia, useCounter, and re-exports from pinia
    expect(text).toContain('pinia')
    expect(text).toContain('useCounter')
  })

  test('lazy navigator is loadable', async ({ page }) => {
    await page.goto('/')

    const result = page.locator('#lazy-result')
    await expect(result).not.toHaveText('', { timeout: 10000 })

    const text = await result.textContent()
    expect(text).toBe('LAZY:function')
  })

  test('js-test navigator is loadable', async ({ page }) => {
    await page.goto('/')

    const result = page.locator('#js-test-result')
    await expect(result).not.toHaveText('', { timeout: 10000 })

    const text = await result.textContent()
    expect(text).toBe('JSTEST:function')
  })
})

test.describe('built output — cross-app imports', () => {
  test('app1 built output references shared navigator path', async ({ request }) => {
    const code = await fetchNavigatorCode(request, '/app1/navigator.js')

    // Should import from /shared/navigator.js, not inline pinia
    expect(code).toContain('/shared/navigator.js')
    expect(code).not.toContain('createPinia')
  })

  test('app2 built output references shared and js-test', async ({ request }) => {
    const code = await fetchNavigatorCode(request, '/app2/navigator.js')

    expect(code).toContain('/shared/navigator.js')
    expect(code).toContain('/js-test/navigator.js')
  })

  test('leaf nodes have no cross-app imports', async ({ request }) => {
    for (const app of ['shared', 'lazy', 'js-test']) {
      const code = await fetchNavigatorCode(request, `/${app}/navigator.js`)

      // Leaf nodes should not import other navigators
      const navigatorImports = code.match(/\/\w+\/navigator\.js/g) || []
      expect(navigatorImports, `${app} should have no navigator imports`).toHaveLength(0)
    }
  })
})

test.describe('built output — asset serving', () => {
  test('hashed SVG assets are served with correct content-type', async ({ request }) => {
    // app3 imports react.svg (over Vite's inline limit): emitted as react-[hash].svg
    const svgFile = fs.readdirSync(path.join(distDir, 'app3')).find((f) => /^react-[\w-]{8}\.svg$/.test(f))
    expect(svgFile).toBeDefined()

    const response = await request.get(`/app3/${svgFile}`)
    expect(response.ok()).toBe(true)
    expect(response.headers()['content-type']).toContain('svg')
  })

  test('hashed PNG assets are served', async ({ request }) => {
    const pngFile = fs.readdirSync(path.join(distDir, 'app2')).find((f) => /^Mariner-[\w-]{8}\.png$/.test(f))
    expect(pngFile).toBeDefined()

    expect((await request.get(`/app2/${pngFile}`)).ok()).toBe(true)
  })

  test('an app on a page of another origin loads its images from its own server', async ({ page, context }) => {
    // The host page is on another port, where nothing is served: an image URL resolved against the
    // page would point there. Chromium asks before a page it sees as public (a routed one) loads from
    // localhost, so the test grants that
    const host = 'http://localhost:4174/'
    await context.grantPermissions(['local-network-access'])
    await page.route(host, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<div id="app2"></div>
          <script type="module">
            const { navigator } = await import('http://localhost:4173/app2/navigator.js')
            navigator.mount('#app2')
          </script>`,
      }),
    )
    await page.goto(host)

    const image = page.locator('#app2 img[src*="Mariner-"]')
    await expect(image).toHaveCount(1, { timeout: 15000 })
    await expect
      .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 10000 })
      .toBeGreaterThan(0)
    expect(await image.evaluate((img: HTMLImageElement) => img.currentSrc)).toMatch(
      /^http:\/\/localhost:4173\/app2\/Mariner-[\w-]{8}\.png$/,
    )
  })
})

test.describe('built output — navigator mount/unmount lifecycle', () => {
  test('shared pinia store is functional from built output', async ({ page }) => {
    await page.setContent(`
      <div id="result"></div>
      <script type="module">
        try {
          const { pinia, useCounter } = await import('http://localhost:4173/shared/navigator.js')
          // Verify pinia is a real pinia instance
          const isPinia = pinia && typeof pinia.install === 'function'
          // Verify useCounter is a store definition
          const isStore = typeof useCounter === 'function'
          document.getElementById('result').textContent = 'pinia:' + isPinia + '|store:' + isStore
        } catch(e) {
          document.getElementById('result').textContent = 'ERROR:' + e.message
        }
      </script>
    `)

    await page.waitForSelector('#result:not(:empty)', { timeout: 10000 })
    const text = await page.textContent('#result')
    expect(text).toBe('pinia:true|store:true')
  })

  test('lazy function is callable from built output', async ({ page }) => {
    await page.setContent(`
      <div id="result"></div>
      <script type="module">
        try {
          const { lazy } = await import('http://localhost:4173/lazy/navigator.js')
          lazy()
          document.getElementById('result').textContent = 'CALLED'
        } catch(e) {
          document.getElementById('result').textContent = 'ERROR:' + e.message
        }
      </script>
    `)

    await page.waitForSelector('#result:not(:empty)', { timeout: 10000 })
    expect(await page.textContent('#result')).toBe('CALLED')
  })
})

test.describe('built output — CSS injection', () => {
  test('app1 has CSS injected in JS', async ({ request }) => {
    const code = await fetchNavigatorCode(request, '/app1/navigator.js')

    expect(code).toContain('document.head')
    expect(code).toContain('appendChild')
  })

  test('shared has CSS injected in JS', async ({ request }) => {
    const code = await fetchNavigatorCode(request, '/shared/navigator.js')

    expect(code).toContain('document.head')
  })
})

test.describe('built output — linked: one script gives a page everything an app links', () => {
  const BUILD = 'http://localhost:4173'

  /** The whole host page: app1's navigator.js is its code, and one import of it loads everything it links */
  const onePage = (url: string) => `<!doctype html>
    <div id="app1"></div>
    <script type="module">
      import { navigator } from '${url}'
      navigator.mount('#app1')
    </script>`

  // Start from a document without scripts: the fixture page the test starts on loads navigators of its own
  test.beforeEach(async ({ page }) => {
    await page.goto(`${BUILD}/_shared/mariner-shared.json`)
  })

  /** Every JavaScript response of the page: its path and body (bodies of the build server only) */
  const recordScripts = (page: import('@playwright/test').Page) => {
    const scripts: { path: string; body: Promise<string> }[] = []
    page.on('response', (response) => {
      const url = new URL(response.url())
      if (url.origin !== BUILD || !url.pathname.endsWith('.js')) return
      scripts.push({ path: url.pathname, body: response.text() })
    })
    return scripts
  }

  /** Mounts app1, counts on its shared store, then runs its dynamic import of the lazy navigator */
  const useApp1 = async (page: import('@playwright/test').Page) => {
    const store = page.locator('#app1 button', { hasText: 'Shared store count is' })
    await expect(store).toContainText('Shared store count is 0', { timeout: 15000 })
    await store.click()
    await expect(store).toContainText('Shared store count is 1')
    const lazy = page.waitForResponse((response) => new URL(response.url()).pathname === '/lazy/navigator.js')
    await page.locator('#app1 button', { hasText: 'Import lazy navigator' }).click()
    await lazy
  }

  /** What a linked build serves: no pointer anywhere, navigator.js the code, `_shared` by hashed URL only */
  const expectLinked = async (scripts: { path: string; body: Promise<string> }[]) => {
    const paths = scripts.map((script) => script.path)
    for (const script of scripts) expect(await script.body, `${script.path} is a pointer`).not.toMatch(POINTER)
    const navigators = paths.filter((url) => url.endsWith('/navigator.js'))
    expect([...new Set(navigators)].sort()).toEqual([
      '/app1/navigator.js',
      '/lazy/navigator.js',
      '/shared/navigator.js',
    ])
    for (const script of scripts.filter((one) => one.path.endsWith('/navigator.js'))) {
      expect(await script.body, `${script.path} is the app's code`).toMatch(/\bexport\b/)
    }
    const shared = paths.filter((url) => url.startsWith('/_shared/'))
    expect(shared.length).toBeGreaterThan(0)
    for (const url of shared) expect(url, 'a _shared request names a hashed module').toMatch(HASHED_SHARED)
    expect(shared).not.toContain('/_shared/vue@3/index.js')
    // vue and pinia once each, though app1, shared and pinia all import vue
    expect(shared.filter((url) => url.startsWith('/_shared/vue@3/'))).toHaveLength(1)
    expect(shared.filter((url) => url.startsWith('/_shared/pinia@4/'))).toHaveLength(1)
  }

  test('a page whose only script imports /app1/navigator.js mounts app1, with its shared store and lazy navigator', async ({
    page,
  }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const scripts = recordScripts(page)
    await page.route(`${BUILD}/one-script.html`, (route) =>
      route.fulfill({ contentType: 'text/html', body: onePage('/app1/navigator.js') }),
    )
    await page.goto(`${BUILD}/one-script.html`)

    await useApp1(page)

    await expectLinked(scripts)
    expect(errors).toEqual([])
  })

  test('the same page on another origin, with the full URL of app1', async ({ page, context }) => {
    // The host page is on another port, where nothing is served. Chromium asks before a page it sees as
    // public (a routed one) loads from localhost, so the test grants that
    const host = 'http://localhost:4174/'
    await context.grantPermissions(['local-network-access'])
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const scripts = recordScripts(page)
    await page.route(host, (route) =>
      route.fulfill({ contentType: 'text/html', body: onePage(`${BUILD}/app1/navigator.js`) }),
    )
    await page.goto(host)

    await useApp1(page)

    await expectLinked(scripts)
    expect(errors).toEqual([])
  })

  test("a page on another origin loads the build's names-only importmap.js and imports navigator:app1", async ({
    page,
    context,
  }) => {
    const host = 'http://localhost:4174/'
    await context.grantPermissions(['local-network-access'])
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const scripts = recordScripts(page)
    await page.route(host, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html>
          <script src="${BUILD}/importmap.js"></script>
          <div id="app1"></div>
          <script type="module">
            import { navigator } from 'navigator:app1'
            navigator.mount('#app1')
          </script>`,
      }),
    )
    await page.goto(host)

    await useApp1(page)

    await expectLinked(scripts)
    // Names only: each app by its stable navigator.js on the build's origin (from the script's own URL); no
    // pointers, no integrity (the code pins what it imports). And Lighthouse's core by its package name: the
    // hashed module app1 pins (for the host page's own imports); Helm's alike (the routing apps pin it)
    const map = await page.evaluate(() => JSON.parse(document.querySelector('script[type="importmap"]')!.textContent!))
    expect(Object.keys(map)).toEqual(['imports'])
    expect(map.imports['navigator:app1']).toBe(`${BUILD}/app1/navigator.js`)
    const { 'mariner-fe/lighthouse': core, 'mariner-fe/helm': helm, ...names } = map.imports as Record<string, string>
    for (const [name, url] of Object.entries(names)) {
      expect(url).toBe(`${BUILD}/${name.slice('navigator:'.length)}/navigator.js`)
    }
    expect(core).toMatch(/^http:\/\/localhost:4173\/_shared\/mariner-fe@\d+\/lighthouse-[\w-]{8}\.js$/)
    expect(scripts.map((script) => `${BUILD}${script.path}`)).toContain(core)
    expect(helm).toMatch(/^http:\/\/localhost:4173\/_shared\/mariner-fe@\d+\/helm-[\w-]{8}\.js$/)
    expect(errors).toEqual([])
  })
})

test.describe('built output — shared dependencies, no import map', () => {
  const BUILD = 'http://localhost:4173'

  // Start from a document without scripts (the fixture page's own scripts would race the mounts),
  // on the server's origin (pinia needs one for localStorage)
  test.beforeEach(async ({ page }) => {
    await page.goto(`${BUILD}/_shared/mariner-shared.json`)
  })

  /** A host page with no import map at all: vue and react come from /_shared/ by URL */
  const page = (mounts: string) => `
    <div id="app1"></div>
    <div id="app2"></div>
    <div id="app3"></div>
    <script type="module">
      ${mounts}
    </script>
  `

  test('vue apps share one vue and one pinia store across navigators', async ({ page: browser }) => {
    const sharedRequests: string[] = []
    browser.on('request', (request) => {
      if (request.url().includes('/_shared/')) sharedRequests.push(new URL(request.url()).pathname)
    })

    await browser.setContent(
      page(`
        const [{ navigator: app1 }, { navigator: app2 }] = await Promise.all([
          import('${BUILD}/app1/navigator.js'),
          import('${BUILD}/app2/navigator.js'),
        ])
        app1.mount('#app1')
        app2.mount('#app2')
      `),
    )

    const app1Store = browser.locator('#app1 button', { hasText: 'Shared store count is' })
    const app2Store = browser.locator('#app2 button', { hasText: 'Shared store count is' })
    await expect(app1Store).toContainText('Shared store count is 0', { timeout: 15000 })
    await expect(app2Store).toContainText('Shared store count is 0')

    // One store, one reactivity system: a change in app1 shows in app2
    await app1Store.click()
    await expect(app2Store).toContainText('Shared store count is 1')

    // vue loaded once, by its hashed URL (linked: no pointer), even though four modules import it
    const vueModules = sharedRequests.filter((url) => url.startsWith('/_shared/vue@3/'))
    expect(vueModules).toHaveLength(1)
    expect(vueModules[0]).toMatch(/^\/_shared\/vue@3\/index-[\w-]{8}\.js$/)
    for (const url of sharedRequests) expect(url).toMatch(HASHED_SHARED)
  })

  test('the React app renders with react and react-dom from the shared dir', async ({ page: browser }) => {
    const errors: string[] = []
    browser.on('pageerror', (error) => errors.push(error.message))

    await browser.setContent(
      page(`
        const { navigator } = await import('${BUILD}/app3/navigator.js')
        navigator.mount('#app3')
      `),
    )

    await expect(browser.locator('#app3 h1')).toHaveText('Vite + React', { timeout: 15000 })
    const counter = browser.locator('#app3').getByRole('button', { name: /^count is/ })
    await counter.click()
    await expect(counter).toHaveText('count is 1')
    expect(errors).toEqual([])
  })

  test('shared modules are served as JavaScript', async ({ request }) => {
    const index = (await (await request.get('/_shared/mariner-shared.json')).json()) as {
      packages: { name: string; entries: Record<string, string> }[]
    }
    const vue = index.packages.find((pkg) => pkg.name === 'vue')!.entries.vue
    const response = await request.get(`/_shared/${vue}`)
    expect(response.ok()).toBe(true)
    expect(response.headers()['content-type']).toContain('javascript')
    // Linked: no pointer in the shared dir
    expect((await request.get('/_shared/vue@3/index.js')).status()).toBe(404)
  })
})

test.describe('built output — --import-map: pointers and the import map (dist/live)', () => {
  const BUILD = 'http://localhost:4173'
  const LIVE = `${BUILD}/live`

  test.beforeAll(() => {
    if (!fs.existsSync(path.join(distDir, 'live', 'importmap.json'))) {
      throw new Error(
        'dist/live has no import map: run `node packages/mariner/bin/index.mjs build --all --import-map --rootBase live` first',
      )
    }
  })

  // A script-free document on the server's origin: the map's root-relative URLs resolve against it
  test.beforeEach(async ({ page }) => {
    await page.goto(`${LIVE}/_shared/mariner-shared.json`)
  })

  test('navigator.js is a pointer to the hashed module, and the shared dir has pointers', async ({ request }) => {
    const pointer = await (await request.get(`${LIVE}/app1/navigator.js`)).text()
    expect(pointer).toMatch(/^export \* from "\.\/navigator-[\w-]{8}\.js"\n/)
    expect(await fetchNavigatorCode(request, `${LIVE}/app1/navigator.js`)).toContain('/live/_shared/vue@3/index.js')
    expect((await request.get(`${LIVE}/_shared/vue@3/index.js`)).ok()).toBe(true)
  })

  test('importmap.js maps the stable URLs straight to the hashed modules', async ({ page }) => {
    const requested: string[] = []
    page.on('request', (request) => requested.push(new URL(request.url()).pathname))

    await page.setContent(`
      <script src="${LIVE}/importmap.js"></script>
      <div id="app1"></div>
      <div id="app2"></div>
      <script type="module">
        const [{ navigator: app1 }, { navigator: app2 }] = await Promise.all([
          import('navigator:app1'),
          import('navigator:app2'),
        ])
        app1.mount('#app1')
        app2.mount('#app2')
      </script>
    `)

    const app1Store = page.locator('#app1 button', { hasText: 'Shared store count is' })
    const app2Store = page.locator('#app2 button', { hasText: 'Shared store count is' })
    await expect(app1Store).toContainText('Shared store count is 0', { timeout: 15000 })
    await app1Store.click()
    await expect(app2Store).toContainText('Shared store count is 1')

    // Every module came straight from its hashed URL: no pointer was fetched
    const pointers = requested.filter((url) => /\/navigator\.js$|\/_shared\/.+\/index\.js$/.test(url))
    expect(pointers).toEqual([])
    expect(requested.some((url) => /^\/live\/app1\/navigator-[\w-]+\.js$/.test(url))).toBe(true)
    expect(requested.some((url) => /^\/live\/_shared\/vue@3\/index-[\w-]+\.js$/.test(url))).toBe(true)
  })

  test('a page can mix names and plain URLs: both give the same module', async ({ page }) => {
    await page.setContent(`
      <script src="${LIVE}/importmap.js"></script>
      <div id="result"></div>
      <script type="module">
        const byName = await import('navigator:shared')
        const byUrl = await import('${LIVE}/shared/navigator.js')
        document.getElementById('result').textContent = String(byName === byUrl)
      </script>
    `)
    await expect(page.locator('#result')).toHaveText('true', { timeout: 15000 })
  })

  test('modules that do not match their integrity are refused', async ({ page }) => {
    await page.route(/\/live\/js-test\/navigator-[\w-]+\.js$/, (route) =>
      route.fulfill({ contentType: 'application/javascript', body: 'export const shout = () => "tampered"' }),
    )
    await page.setContent(`
      <script src="${LIVE}/importmap.js"></script>
      <div id="result"></div>
      <script type="module">
        const load = (name) => import(name).then(() => 'loaded', () => 'refused')
        const [untouched, tampered] = await Promise.all([load('navigator:lazy'), load('navigator:js-test')])
        document.getElementById('result').textContent = 'lazy:' + untouched + '|js-test:' + tampered
      </script>
    `)
    // The map itself works (lazy loads); only the module whose bytes changed is refused
    await expect(page.locator('#result')).toHaveText('lazy:loaded|js-test:refused', { timeout: 15000 })
  })

  // `Integrity-Policy: blocked-destinations=(script)` refuses every script without integrity: importmap.js has
  // its own on the tag, and the map gives each module its own. WebKit bug 326340 (import map integrity and
  // Safari, open when last checked) is why this runs in the opt-in browsers too; Playwright's WebKit is a
  // WebKit build, not Safari, so its outcome is recorded rather than asserted
  test('an Integrity-Policy page loads the modules by the import map’s integrity', async ({ page, browserName }) => {
    const script = fs.readFileSync(path.join(distDir, 'live', 'importmap.js'))
    const integrity = `sha384-${crypto.createHash('sha384').update(script).digest('base64')}`
    const url = `${BUILD}/__integrity-policy.html`
    await page.route(url, (route) =>
      route.fulfill({
        contentType: 'text/html',
        headers: { 'integrity-policy': 'blocked-destinations=(script)' },
        body: `<!doctype html>
          <script src="${LIVE}/importmap.js" integrity="${integrity}" crossorigin="anonymous"></script>
          <div id="result"></div>
          <script type="module">
            const load = (specifier) => import(specifier).then(() => 'loaded', () => 'refused')
            const [byMap, without] = await Promise.all([
              load('navigator:app1'),
              // Not in the map (a query): no integrity, so a page under the policy refuses it
              load('${LIVE}/js-test/navigator.js?no-integrity'),
            ])
            const map = document.querySelector('script[type="importmap"]') ? 'map' : 'no-map'
            document.getElementById('result').textContent = map + '|by-map:' + byMap + '|without:' + without
          </script>`,
      }),
    )
    await page.goto(url)
    await expect(page.locator('#result')).not.toBeEmpty({ timeout: 15000 })
    const outcome = await page.locator('#result').textContent()
    test.info().annotations.push({ type: `integrity-policy (${browserName})`, description: outcome ?? '' })
    console.log(`[${browserName}] Integrity-Policy + import map: ${outcome}`)

    if (browserName === 'chromium') expect(outcome).toBe('map|by-map:loaded|without:refused')
    else expect(outcome).toMatch(/^(no-)?map\|by-map:(loaded|refused)\|without:(loaded|refused)$/)
  })
})

test.describe('built output — the island runtime by its content-hashed name', () => {
  const BUILD = 'http://localhost:4173'
  /** The page's origin: another one, as a site loading the runtime from the build's server */
  const HOST = 'http://localhost:4174'

  type IslandRecord = { version: number; mariner: string; file: string; integrity: string; map: string | null }

  for (const { label, base } of [
    { label: 'linked (dist)', base: BUILD },
    { label: '--import-map (dist/live)', base: `${BUILD}/live` },
  ]) {
    test(`${label}: mariner-island.json names the hashed copy of mariner-island.js, minified, with its sourcemap`, async ({
      request,
    }) => {
      const record = (await (await request.get(`${base}/mariner-island.json`)).json()) as IslandRecord
      expect(record).toMatchObject({ version: 1, file: expect.stringMatching(/^mariner-island-[\w-]{8}\.js$/) })
      const stable = await (await request.get(`${base}/mariner-island.js`)).text()
      const hashed = await request.get(`${base}/${record.file}`)
      expect(hashed.headers()['content-type']).toContain('javascript')
      const code = await hashed.text()
      expect(code).toBe(stable)
      expect(code.split('\n', 1)[0]).toBe(`/*! mariner-island.js · mariner-fe ${record.mariner} */`)
      expect(record.integrity).toBe(`sha384-${crypto.createHash('sha384').update(code).digest('base64')}`)
      // Minified: a few long lines, ending with the sourcemap's comment
      expect(code.split('\n').length).toBeLessThan(10)
      expect(code.trimEnd().endsWith(`//# sourceMappingURL=${record.map}`)).toBe(true)
      const map = (await (await request.get(`${base}/${record.map}`)).json()) as { sources: string[] }
      expect(map.sources).toEqual(['mariner-fe/island/index.mjs'])
    })
  }

  test('a page on another origin imports the runtime by the name importmap.js gives it (window.__MARINER__.island)', async ({
    page,
    request,
  }) => {
    const record = (await (await request.get(`${BUILD}/mariner-island.json`)).json()) as IslandRecord
    await page.context().grantPermissions(['local-network-access'])
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const runtimes: string[] = []
    page.on('request', (one) => {
      if (/\/mariner-island[^/]*\.js$/.test(one.url())) runtimes.push(one.url())
    })
    await page.route(`${HOST}/hashed-island.html`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html>
          <script src="${BUILD}/importmap.js"></script>
          <script type="module">
            window.island = window.__MARINER__.island
            await import(window.__MARINER__.island.url)
          </script>
          <mariner-island id="vue" name="app1" props='{"title":"Hashed app1"}'></mariner-island>
          <mariner-island id="react" name="app3" props='{"title":"Hashed app3"}'></mariner-island>`,
      }),
    )
    await page.goto(`${HOST}/hashed-island.html`)

    await expect(page.locator('#vue').getByText('Hashed app1', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(page.locator('#react h1')).toHaveText('Hashed app3', { timeout: 15000 })
    expect(await page.evaluate(() => (window as unknown as { island: unknown }).island)).toEqual({
      url: `${BUILD}/${record.file}`,
      integrity: record.integrity,
      version: record.mariner,
    })
    // Only the hashed copy, and its islands' apps from its own dir
    expect(runtimes).toEqual([`${BUILD}/${record.file}`])
    expect(errors).toEqual([])
  })

  test('an --import-map page loads the hashed copy with a module script and its integrity', async ({
    page,
    request,
  }) => {
    const LIVE = `${BUILD}/live`
    const record = (await (await request.get(`${LIVE}/mariner-island.json`)).json()) as IslandRecord
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route(`${LIVE}/hashed-island.html`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html>
          <script src="${LIVE}/importmap.js"></script>
          <script type="module" src="${LIVE}/${record.file}" integrity="${record.integrity}" crossorigin></script>
          <mariner-island id="react" name="app3" props='{"title":"Live hashed app3"}'></mariner-island>`,
      }),
    )
    await page.goto(`${LIVE}/hashed-island.html`)

    await expect(page.locator('#react h1')).toHaveText('Live hashed app3', { timeout: 15000 })
    expect(
      await page.evaluate(() => (window as unknown as { __MARINER__: { island: unknown } }).__MARINER__.island),
    ).toEqual({
      url: `${LIVE}/${record.file}`,
      integrity: record.integrity,
      version: record.mariner,
    })
    expect(errors).toEqual([])
  })
})

// <mariner-island> with the runtime `sail build` writes: dist/mariner-island.js (linked) and
// dist/live/mariner-island.js (--import-map, rootBase live: its islands load /live/{name}/navigator.js)
islandTests({
  label: 'linked build (dist)',
  origin: 'http://localhost:4173',
  island: 'http://localhost:4173/mariner-island.js',
})
islandTests({
  label: '--import-map build (dist/live)',
  origin: 'http://localhost:4173',
  island: 'http://localhost:4173/live/mariner-island.js',
})
