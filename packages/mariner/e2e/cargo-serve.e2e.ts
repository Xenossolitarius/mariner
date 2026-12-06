import { test, expect } from './setup'

// E2E tests for the cargo system.
//
// Dev mode (port 3000): cargo plugin runs per-request via Vite transform,
// replaces useCargo() with the cargo's JSON in the navigator response.
//
// Serve mode (port 4200): the navigator built with runtime cargo imports /<app>/cargo-data.js,
// which the serve server answers per request by running the app's cargo function.

import { VUE_IMPORTMAP, fetchNavigatorCode } from './helpers'

const DEV = 'http://localhost:3000'
const SERVE = 'http://localhost:4200'

test.describe('cargo — dev mode (virtual module)', () => {
  test('app1 navigator.js imports from virtual cargo module', async ({ request }) => {
    const response = await request.get(`${DEV}/app1/navigator.js`)
    expect(response.ok()).toBe(true)

    const body = await response.text()
    // useCargo() is replaced with an import from the virtual cargo module
    expect(body).toContain('virtual:mariner-cargo')
    expect(body).toContain('__mariner_cargo__')
    expect(body).not.toContain('useCargo()')
  })

  test('virtual cargo module response contains cargo data', async ({ request }) => {
    // First get navigator.js to find the virtual module URL
    const navResponse = await request.get(`${DEV}/app1/navigator.js`)
    const navBody = await navResponse.text()

    const match = navBody.match(/from\s+"([^"]*virtual:mariner-cargo[^"]*)"/)
    expect(match).not.toBeNull()

    const virtualUrl = `${DEV}${match![1]}`
    const cargoResponse = await request.get(virtualUrl)
    expect(cargoResponse.ok()).toBe(true)

    const cargoBody = await cargoResponse.text()
    expect(cargoBody).toContain('"greeting"')
    expect(cargoBody).toContain('Hello from server')
    expect(cargoBody).toContain('"darkMode"')
  })

  test('navigators without cargo are unaffected', async ({ request }) => {
    const response = await request.get(`${DEV}/shared/navigator.js`)
    expect(response.ok()).toBe(true)

    const body = await response.text()
    expect(body).not.toContain('virtual:mariner-cargo')
    expect(body).not.toContain('__mariner_cargo__')
    expect(body).not.toContain('"greeting"')
  })

  test('app1 renders cargo data in the DOM', async ({ page }) => {
    await page.setContent(`
      ${VUE_IMPORTMAP}
      <div id="app1"></div>
      <script type="module">
        const { navigator } = await import('${DEV}/app1/navigator.js')
        navigator.mount('#app1')
      </script>
    `)

    await expect(page.locator('[data-testid="cargo-greeting"]')).toContainText('Hello from server', { timeout: 15000 })
    await expect(page.locator('[data-testid="cargo-features"]')).toContainText('darkMode: true')
  })
})

test.describe('cargo — serve mode (per-request cargo-data module)', () => {
  test('app1 navigator imports its cargo from /app1/cargo-data.js', async ({ request }) => {
    const code = await fetchNavigatorCode(request, `${SERVE}/app1/navigator.js`)
    expect(code).toContain('/app1/cargo-data.js')
    // The data is never in the navigator module itself
    expect(code).not.toContain('Hello from server')
  })

  test('cargo-data.js contains the expected fields', async ({ request }) => {
    const response = await request.get(`${SERVE}/app1/cargo-data.js`)
    expect(response.ok()).toBe(true)

    const body = await response.text()
    expect(body).toContain('"greeting":"Hello from server"')
    expect(body).toContain('"darkMode":true')
  })

  test('cargo-data.js is a JavaScript module that is never cached', async ({ request }) => {
    const response = await request.get(`${SERVE}/app1/cargo-data.js`)
    expect(response.headers()['content-type']).toBe('application/javascript; charset=utf-8')
    expect(response.headers()['cache-control']).toBe('no-store')
  })

  test('cargo-data.js default-exports valid JSON', async ({ request }) => {
    const body = await (await request.get(`${SERVE}/app1/cargo-data.js`)).text()

    const match = body.match(/^export default (.+);\n$/)
    expect(match).not.toBeNull()
    expect(() => JSON.parse(match![1])).not.toThrow()
  })

  test('cargo timestamp is fresh per request', async ({ request }) => {
    const body1 = await (await request.get(`${SERVE}/app1/cargo-data.js`)).text()
    const match1 = body1.match(/"timestamp":(\d+)/)

    // Small delay to ensure different timestamp
    await new Promise((r) => setTimeout(r, 50))

    const body2 = await (await request.get(`${SERVE}/app1/cargo-data.js`)).text()
    const match2 = body2.match(/"timestamp":(\d+)/)

    expect(match1).not.toBeNull()
    expect(match2).not.toBeNull()
    // Timestamps should differ — cargo runs fresh per request
    expect(match1![1]).not.toBe(match2![1])
  })

  test('navigators without cargo have no cargo-data module', async ({ request }) => {
    expect((await request.get(`${SERVE}/shared/navigator.js`)).ok()).toBe(true)
    expect((await request.get(`${SERVE}/shared/cargo-data.js`)).status()).toBe(404)
  })

  test('navigator.js, the code of a linked build, is revalidated; the hashed modules it links are cached forever', async ({
    request,
  }) => {
    const navigator = await request.get(`${SERVE}/app1/navigator.js`)
    expect(navigator.headers()['cache-control']).toBe('no-cache')
    const code = await navigator.text()
    expect(code).not.toMatch(/^export \* from "\.\//)

    // app1 imports vue by its hashed URL, which never changes
    const vue = /"(\/_shared\/vue@3\/index-[\w-]{8}\.js)"/.exec(code)![1]
    const hashed = await request.get(`${SERVE}${vue}`)
    expect(hashed.headers()['cache-control']).toBe('public, max-age=31536000, immutable')
  })

  test('static assets are served', async ({ request }) => {
    const response = await request.get(`${SERVE}/app1/vite.svg`)
    expect(response.ok()).toBe(true)
  })

  test('returns 404 for unknown apps', async ({ request }) => {
    const response = await request.get(`${SERVE}/nonexistent/navigator.js`)
    expect(response.status()).toBe(404)
  })

  test('CORS headers are set', async ({ request }) => {
    const response = await request.get(`${SERVE}/app1/navigator.js`)
    expect(response.headers()['access-control-allow-origin']).toBe('*')
  })

  test('app1 renders cargo data in the DOM (serve mode)', async ({ page }) => {
    await page.setContent(`
      ${VUE_IMPORTMAP}
      <div id="app1"></div>
      <script type="module">
        const { navigator } = await import('${SERVE}/app1/navigator.js')
        navigator.mount('#app1')
      </script>
    `)

    await expect(page.locator('[data-testid="cargo-greeting"]')).toContainText('Hello from server', { timeout: 15000 })
    await expect(page.locator('[data-testid="cargo-features"]')).toContainText('darkMode: true')
  })
})
