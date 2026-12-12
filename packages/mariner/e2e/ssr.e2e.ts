import fs from 'node:fs'
import path from 'node:path'
import type { APIRequestContext, Page } from '@playwright/test'
import type { RenderIslandsResult } from '../src/server/render/call'
import { canaryBucket } from '../src/server/releases/choice'
import type { ReleaseRecord } from '../src/server/releases/types'
import { SSR_E2E } from './ssr-workspace'
import { test, expect } from './setup'

// Server rendering (experimental) in Chromium: apps built with `ssr: true` (vue-shop: Vue, runtime cargo, an image,
// scoped CSS; react-app: React, inline cargo, Suspense, useId; canary-app: React, runtime cargo, v1 live and v2 a 50%
// canary), served by sail serve's server, on test pages of another origin whose islands e2e/ssr-entry.ts renders
// through the render service (`createMarinerRenderer`): the head links each app's CSS file (`data-mariner-css`) and
// embeds its cargo once, the body has `<mariner-island ssr>` with the server's HTML and the release's pinned `src`.
// The mixed page puts client-only islands (client-app, built without ssr, and vue-shop again) beside rendered ones;
// the nested page puts one of client-app inside each of three rendered holders (Vue, React, plain JavaScript)

const PAGES = `http://localhost:${SSR_E2E.pages}`
const BASE = `http://localhost:${SSR_E2E.port}/${SSR_E2E.rootBase}`
const RELEASES = path.join(SSR_E2E.workspace, 'dist', SSR_E2E.rootBase, '_releases')

type Recorded = {
  type: string
  island: string | null
  phase?: string
  info?: string
  hydrated?: boolean
  message: string
}

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${PAGES}/ssr`)
  if (!response.ok()) throw new Error(`${PAGES} is not served: build mariner-fe (pnpm build in packages/mariner)`)
})

/** The events the page recorded (mariner:error, mariner-island:error, mariner-island:mount) */
const events = (page: Page) => page.evaluate(() => (window as unknown as { events: Recorded[] }).events)

/** Waits for both islands' mount events */
const mounted = async (page: Page, count = 2) => {
  await expect
    .poll(async () => (await events(page)).filter((event) => event.type === 'mariner-island:mount').length, {
      timeout: 15000,
    })
    .toBe(count)
}

/** The page's requests whose path ends with `suffix` */
const requestsEnding = (page: Page, suffix: string) => {
  const urls: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith(suffix)) urls.push(request.url())
  })
  return urls
}

/** The service's answers the page was assembled from (each call's result, without the islands' HTML) */
const renderCalls = (page: Page) =>
  page.evaluate(() => JSON.parse(document.getElementById('render-calls')!.textContent!) as RenderIslandsResult[])

/** The cargo the page embedded for an app */
const embeddedCargo = (page: Page, app: string) =>
  page.evaluate(
    (name) => JSON.parse(document.querySelector(`script[data-mariner="cargo"][data-app="${name}"]`)!.textContent!),
    app,
  )

/** A release's module, as its record names it (`navigator-[hash].js`) */
const releaseEntry = (app: string, id: string) =>
  (JSON.parse(fs.readFileSync(path.join(RELEASES, app, id, 'release.json'), 'utf-8')) as ReleaseRecord).manifest.entry

/** How many times vue-shop's and react-app's cargo ran in the server's process (`/runs` counts the routed apps' too) */
const cargoRuns = async (request: APIRequestContext) => {
  const runs = (await (await request.get(`${PAGES}/runs`)).json()) as Record<'vue-shop' | 'react-app', number>
  return { 'vue-shop': runs['vue-shop'], 'react-app': runs['react-app'] }
}

/** Every request of the page to the dir sail serve answers */
const dirRequests = (page: Page) => {
  const urls: string[] = []
  page.on('request', (request) => {
    if (request.url().startsWith(`${BASE}/`)) urls.push(request.url())
  })
  return urls
}

/** The text of the page's own `<style>` elements (what a build injects) */
const injectedStyles = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll('style')].map((style) => style.textContent ?? ''))

test.describe('server rendering — hydration', () => {
  test("hydrates the server's HTML: its nodes kept, no error, interactive, the page view's cargo", async ({ page }) => {
    const cargoData = requestsEnding(page, '/cargo-data.js')
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.goto(`${PAGES}/ssr`)
    await mounted(page)

    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(
      recorded.map(({ island, hydrated }) => ({ island, hydrated })).sort((a, b) => a.island!.localeCompare(b.island!)),
    ).toEqual([
      { island: 'react', hydrated: true },
      { island: 'vue', hydrated: true },
    ])
    expect(pageErrors).toEqual([])
    // The nodes the server sent, marked before the island runtime ran, are the ones the apps run on
    const kept = await page.evaluate(() => {
      const marked = (window as unknown as { serverNodes: Record<string, Element> }).serverNodes
      return Object.entries(marked).map(
        ([id, node]) => node.isConnected && document.getElementById(id)!.firstElementChild === node,
      )
    })
    expect(kept).toEqual([true, true])

    // The cargo the page embedded (the page view's, as the server rendered it): no cargo-data.js
    const cargo = (await embeddedCargo(page, 'vue-shop')) as { run: number }
    await expect(page.locator('#vue .greeting')).toHaveText('runtime cargo N')
    await expect(page.locator('#vue .run')).toHaveText(`run ${cargo.run}`)
    await expect(page.locator('#react label')).toHaveText('T inline cargo')
    expect(cargoData).toEqual([])

    // React's useId matched (the label still names the input), Suspense's content kept
    const id = await page.locator('#react input').getAttribute('id')
    expect(id).toMatch(/^_r-react-/)
    await expect(page.locator('#react label')).toHaveAttribute('for', id!)
    await expect(page.locator('#react .later')).toHaveText('resolved later')

    // Interactive
    await page.locator('#vue button').click()
    await page.locator('#react button').click()
    await expect(page.locator('#vue button')).toHaveText('clicked 1')
    await expect(page.locator('#react button')).toHaveText('clicked 1')
    expect(await events(page)).toHaveLength(2)
  })

  test('styles the apps from the linked CSS files only: their code injects no <style> on such a page', async ({
    page,
  }) => {
    await page.goto(`${PAGES}/ssr`)
    await mounted(page)
    await expect(page.locator('#vue .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
    await expect(page.locator('#react .react-box')).toHaveCSS('color', 'rgb(4, 5, 6)')
    expect(await injectedStyles(page)).toEqual([])
    const linked = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLLinkElement>('link[data-mariner-css]')].map((link) => [
        link.dataset.marinerCss,
        !!link.sheet,
      ]),
    )
    expect(linked).toEqual([
      ['vue-shop', true],
      ['react-app', true],
    ])
    // The asset URL the server rendered is the browser's
    const logo = await page.locator('#vue img').getAttribute('src')
    expect(logo).toMatch(new RegExp(`^${BASE}/vue-shop/logo-[\\w-]{8}\\.svg$`))
    expect(await page.locator('#vue img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(
      10,
    )
  })

  test('a client-only page of the same apps: styled by the injected CSS, its cargo fetched as before', async ({
    page,
  }) => {
    const cargoData = requestsEnding(page, '/vue-shop/cargo-data.js')
    await page.goto(`${PAGES}/client`)
    await mounted(page)

    expect((await events(page)).map(({ hydrated }) => hydrated)).toEqual([undefined, undefined])
    await expect(page.locator('#vue .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
    await expect(page.locator('#react .react-box')).toHaveCSS('color', 'rgb(4, 5, 6)')
    const styles = await injectedStyles(page)
    expect(styles.filter((css) => css.includes('.shop['))).toHaveLength(1)
    expect(styles.filter((css) => css.includes('.react-box'))).toHaveLength(1)
    // runtime: cargo-data.js (once: the island's preload, then the import); inline: navigator.js carried it
    await expect(page.locator('#vue .greeting')).toHaveText('runtime cargo N')
    await expect(page.locator('#react label')).toHaveText('T inline cargo')
    expect(cargoData).toEqual([`${BASE}/vue-shop/cargo-data.js`])
  })

  test("reports HTML the app does not render the same as phase 'hydrate' (a mismatch): the app runs on", async ({
    page,
  }) => {
    await page.goto(`${PAGES}/mismatch`)
    await mounted(page, 1)

    const recorded = await events(page)
    const errors = recorded.filter((event) => event.type !== 'mariner-island:mount')
    expect(errors.map(({ type, island, phase, info }) => ({ type, island, phase, info }))).toEqual([
      { type: 'mariner:error', island: 'react', phase: 'hydrate', info: 'mismatch' },
      { type: 'mariner-island:error', island: 'react', phase: 'hydrate', info: 'mismatch' },
    ])
    expect(errors[0].message).toContain('418')
    // React rendered the island's props over the server's HTML, and it works
    await expect(page.locator('#react label')).toHaveText('client inline cargo')
    await page.locator('#react button').click()
    await expect(page.locator('#react button')).toHaveText('clicked 1')
  })
})

test.describe('server rendering — the render service', () => {
  test("pins each island's src to its release's module: the browser loads it, and an inline app's cargo runs once", async ({
    page,
    request,
  }) => {
    const before = await cargoRuns(request)
    const requested = dirRequests(page)
    const inlineModule = page.waitForResponse((response) => response.url().includes('/react-app/navigator-'))
    const response = await page.goto(`${PAGES}/ssr`)
    await mounted(page)
    expect(response!.headers()['cache-control']).toBe('no-store')

    // The release each island rendered, its module pinned in `src`: an inline app's with the page's cargo flag
    const [call] = await renderCalls(page)
    const shopSrc = `${BASE}/vue-shop/${releaseEntry('vue-shop', 'v1')}`
    const reactSrc = `${BASE}/react-app/${releaseEntry('react-app', 'v1')}?mariner_cargo=page`
    expect(shopSrc).toMatch(/\/navigator-[\w-]{8}\.js$/)
    expect(call.islands.map(({ app, release, attributes }) => ({ app, release, attributes }))).toEqual([
      { app: 'vue-shop', release: 'v1', attributes: { src: shopSrc, ssr: '' } },
      { app: 'react-app', release: 'v1', attributes: { src: reactSrc, ssr: '' } },
    ])
    expect(await page.locator('#vue').getAttribute('src')).toBe(shopSrc)
    expect(await page.locator('#react').getAttribute('src')).toBe(reactSrc)

    // The browser ran those modules: never navigator.js, never cargo-data.js
    expect(requested).toContain(shopSrc)
    expect(requested).toContain(reactSrc)
    expect(requested.filter((url) => /\/(navigator|cargo-data)\.js(\?|$)/.test(url))).toEqual([])
    expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])

    // The inline app's module came without its cargo (the page has it): no run for it, one for the page view
    expect(await (await inlineModule).text()).toMatch(/^const __MARINER_CARGO__=null;\n/)
    const after = await cargoRuns(request)
    expect(after).toEqual({ 'vue-shop': before['vue-shop'] + 1, 'react-app': before['react-app'] + 1 })
    expect(await embeddedCargo(page, 'react-app')).toEqual({ greeting: 'inline cargo', run: after['react-app'] })
  })

  test("a canary's two sides: each page view's HTML, code and cargo are one release, hydrated with no mismatch", async ({
    page,
  }) => {
    // A seed on each side of canary-app's 50% canary (v2 below 50)
    const seeds = Array.from({ length: 40 }, (_, i) => `e2e-seed-${i}`)
    const sides = [
      { id: 'v1', edition: 'one', seed: seeds.find((seed) => canaryBucket(seed, 'canary-app') >= 50)! },
      { id: 'v2', edition: 'two', seed: seeds.find((seed) => canaryBucket(seed, 'canary-app') < 50)! },
    ]
    const entries = sides.map(({ id }) => releaseEntry('canary-app', id))
    expect(entries[0]).not.toBe(entries[1])

    for (const [i, { id, edition, seed }] of sides.entries()) {
      const requested = dirRequests(page)
      const response = await page.goto(`${PAGES}/canary?seed=${seed}`)
      const html = await response!.text()
      await mounted(page, 1)

      // The service chose the seed's side, rendered its HTML with its cargo, and pinned its code
      const [call] = await renderCalls(page)
      expect(call.islands[0].release).toBe(id)
      const src = `${BASE}/canary-app/${entries[i]}`
      expect(call.islands[0].attributes).toEqual({ src, ssr: '' })
      expect(html).toContain(`<p class="edition">edition ${edition}</p><p class="cargo">cargo ${edition}</p>`)
      expect(html).toContain(
        `<script type="application/json" data-mariner="cargo" data-app="canary-app">{"edition":"cargo ${edition}"}</script>`,
      )
      // A canary chose: not for a shared cache. The seed was the request's: no cookie
      expect(response!.headers()['cache-control']).toBe('no-store')
      expect((await response!.allHeaders())['set-cookie']).toBeUndefined()

      // The browser ran that release's code over that HTML with that cargo: no mismatch, nothing fetched again
      expect(await events(page)).toEqual([
        { type: 'mariner-island:mount', island: 'canary', hydrated: true, message: '' },
      ])
      await expect(page.locator('#canary .code')).toHaveText(`code ${edition}`)
      await expect(page.locator('#canary .edition')).toHaveText(`edition ${edition}`)
      await expect(page.locator('#canary .cargo')).toHaveText(`cargo ${edition}`)
      expect(requested).toContain(src)
      expect(requested.filter((url) => /\/(navigator|cargo-data)\.js(\?|$)/.test(url))).toEqual([])
      page.removeAllListeners('request')
    }
  })

  test('a visitor without a seed gets one with the page, and stays on its side', async ({ page }) => {
    const response = await page.goto(`${PAGES}/canary`)
    await mounted(page, 1)
    expect((await response!.allHeaders())['set-cookie']).toMatch(
      /^mariner_seed=[\w-]+; Max-Age=2592000; Path=\/; SameSite=Lax; HttpOnly$/,
    )
    const seed = (await page.context().cookies(PAGES)).find((cookie) => cookie.name === 'mariner_seed')!.value
    const [{ islands }] = await renderCalls(page)
    const side = islands[0].release
    expect(side).toBe(canaryBucket(seed, 'canary-app') < 50 ? 'v2' : 'v1')
    expect(['v1', 'v2']).toContain(side)

    for (let view = 0; view < 2; view++) {
      const again = await page.reload()
      await mounted(page, 1)
      expect((await again!.allHeaders())['set-cookie']).toBeUndefined()
      expect((await renderCalls(page))[0].islands[0].release).toBe(side)
      await expect(page.locator('#canary .code')).toHaveText(side === 'v1' ? 'code one' : 'code two')
    }
  })

  test('one page view in two calls: the context keeps the releases and the cargo, the head part comes once', async ({
    page,
    request,
  }) => {
    const before = await cargoRuns(request)
    await page.goto(`${PAGES}/context`)
    await mounted(page, 3)

    const [first, second] = await renderCalls(page)
    // The second call reused the first's release of vue-shop and gave the head part of react-app alone
    expect(second.islands[0].release).toBe(first.islands[0].release)
    expect(second.islands[0].attributes.src).toBe(first.islands[0].attributes.src)
    expect(first.head).toContain('data-mariner-css="vue-shop"')
    expect(second.head).not.toContain('vue-shop')
    expect(second.head).toContain('data-mariner-css="react-app"')
    expect(second.head).toContain('data-app="react-app"')
    for (const app of ['vue-shop', 'react-app']) {
      await expect(page.locator(`link[data-mariner-css="${app}"]`)).toHaveCount(1)
      await expect(page.locator(`script[data-mariner="cargo"][data-app="${app}"]`)).toHaveCount(1)
    }

    // One cargo run per app for the page view: both of vue-shop's islands rendered (and run) with it
    const after = await cargoRuns(request)
    expect(after).toEqual({ 'vue-shop': before['vue-shop'] + 1, 'react-app': before['react-app'] + 1 })
    await expect(page.locator('#shop-1 .run')).toHaveText(`run ${after['vue-shop']}`)
    await expect(page.locator('#shop-2 .run')).toHaveText(`run ${after['vue-shop']}`)
    await expect(page.locator('#shop-1 .greeting')).toHaveText('runtime cargo A')
    await expect(page.locator('#shop-2 .greeting')).toHaveText('runtime cargo B')

    // One page: every island hydrated, no error
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => `${island} ${hydrated}`).sort()).toEqual([
      'box-1 true',
      'shop-1 true',
      'shop-2 true',
    ])
    await page.locator('#shop-2 button').click()
    await expect(page.locator('#shop-2 button')).toHaveText('clicked 1')
    await expect(page.locator('#shop-1 button')).toHaveText('clicked 0')
  })
})

test.describe('server rendering — calls per microfrontend', () => {
  test('one call per app, in parallel: the page hydrates as from one call, each head part once', async ({ page }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.goto(`${PAGES}/ssr?calls=app`)
    await mounted(page)

    // One call per app, each with its own islands and head part
    const calls = await renderCalls(page)
    expect(calls.map((call) => call.islands.map((island) => island.app))).toEqual([['vue-shop'], ['react-app']])
    expect(calls[0].head).toContain('data-mariner-css="vue-shop"')
    expect(calls[0].head).not.toContain('react-app')
    expect(calls[1].head).toContain('data-mariner-css="react-app"')
    for (const app of ['vue-shop', 'react-app']) {
      await expect(page.locator(`link[data-mariner-css="${app}"]`)).toHaveCount(1)
      await expect(page.locator(`script[data-mariner="cargo"][data-app="${app}"]`)).toHaveCount(1)
    }

    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => `${island} ${hydrated}`).sort()).toEqual(['react true', 'vue true'])
    expect(pageErrors).toEqual([])
    await expect(page.locator('#vue .greeting')).toHaveText('runtime cargo N')
    await expect(page.locator('#react label')).toHaveText('T inline cargo')
    await page.locator('#react button').click()
    await expect(page.locator('#react button')).toHaveText('clicked 1')
  })

  test("a first visit: the backend's one seed for every call, one cookie, and the canary's side kept", async ({
    page,
  }) => {
    const response = await page.goto(`${PAGES}/canary?calls=app`)
    await mounted(page, 3)
    // One Set-Cookie: canary-app's call took the backend's seed, the others had no canary
    const cookies = (await response!.headersArray()).filter(({ name }) => name.toLowerCase() === 'set-cookie')
    expect(cookies.map(({ value }) => value)).toEqual([
      expect.stringMatching(/^mariner_seed=[\w-]+; Max-Age=2592000; Path=\/; SameSite=Lax; HttpOnly$/),
    ])
    const seed = (await page.context().cookies(PAGES)).find((cookie) => cookie.name === 'mariner_seed')!.value
    const calls = await renderCalls(page)
    expect(calls.map((call) => [call.islands[0].app, call.cookies.length])).toEqual([
      ['canary-app', 1],
      ['vue-shop', 0],
      ['react-app', 0],
    ])
    const side = calls[0].islands[0].release
    expect(side).toBe(canaryBucket(seed, 'canary-app') < 50 ? 'v2' : 'v1')
    expect(response!.headers()['cache-control']).toBe('no-store')
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.every((event) => event.hydrated)).toBe(true)

    // The browser keeps it: the next page views send it, draw none, and stay on the side
    for (let view = 0; view < 2; view++) {
      const again = await page.reload()
      await mounted(page, 3)
      expect((await again!.allHeaders())['set-cookie']).toBeUndefined()
      expect((await renderCalls(page))[0].islands[0].release).toBe(side)
      await expect(page.locator('#canary .code')).toHaveText(side === 'v1' ? 'code one' : 'code two')
    }
  })
})

test.describe('server rendering — a plain JavaScript app (no framework)', () => {
  test("hydrates its own HTML: the server's nodes wired, not rendered again; its embedded cargo; escaped", async ({
    page,
    request,
  }) => {
    const plainRuns = async () =>
      ((await (await request.get(`${PAGES}/runs`)).json()) as { 'plain-ssr': number })['plain-ssr']
    const cargoData = requestsEnding(page, '/cargo-data.js')
    const requested = dirRequests(page)
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const before = await plainRuns()
    await page.goto(`${PAGES}/plain`)
    await mounted(page)

    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'plain-1', hydrated: true },
        { island: 'plain-2', hydrated: true },
      ]),
    )
    expect(pageErrors).toEqual([])
    // The nodes the server sent are the ones the app runs on
    const kept = () =>
      page.evaluate(() => {
        const marked = (window as unknown as { serverNodes: Record<string, Element> }).serverNodes
        return Object.entries(marked).map(
          ([id, node]) => node.isConnected && document.getElementById(id)!.firstElementChild === node,
        )
      })
    expect(await kept()).toEqual([true, true])

    // escapeHtml: the title is text, not markup
    await expect(page.locator('#plain-1 h2')).toHaveText('One <b> & "x"')
    await expect(page.locator('#plain-1 h2 b')).toHaveCount(0)
    // One cargo run for the page view, embedded once, read by both islands: no cargo-data.js
    expect(await plainRuns()).toBe(before + 1)
    const cargo = (await embeddedCargo(page, 'plain-ssr')) as { note: string; run: number }
    expect(cargo).toEqual({ note: 'plain <cargo> & co', run: before + 1 })
    await expect(page.locator('.plain-ssr .note')).toHaveText([
      `plain <cargo> & co run ${cargo.run}`,
      `plain <cargo> & co run ${cargo.run}`,
    ])
    expect(cargoData).toEqual([])
    // Its release's module, pinned; its CSS file linked
    expect(requested.filter((url) => /\/plain-ssr\/(navigator|cargo-data)\.js(\?|$)/.test(url))).toEqual([])
    await expect(page.locator('#plain-1')).toHaveAttribute(
      'src',
      `${BASE}/plain-ssr/${releaseEntry('plain-ssr', 'v1')}`,
    )
    await expect(page.locator('#plain-1 section')).toHaveCSS('color', 'rgb(7, 8, 9)')

    // Interactive, each island its own count; new props update the title and keep the count and the nodes
    await page.locator('#plain-1 button').click()
    await page.locator('#plain-1 button').click()
    await expect(page.locator('#plain-1 button')).toHaveText('count 2')
    await expect(page.locator('#plain-2 button')).toHaveText('count 0')
    await page.locator('#plain-1').evaluate((island) => island.setAttribute('props', '{"title":"Renamed"}'))
    await expect(page.locator('#plain-1 h2')).toHaveText('Renamed')
    await expect(page.locator('#plain-1 button')).toHaveText('count 2')
    expect(await kept()).toEqual([true, true])
    expect(await events(page)).toHaveLength(2)
  })
})

test.describe('server rendering — a Preact app', () => {
  test("hydrates Preact's HTML: its nodes kept, no mismatch, ids per island, its cargo and beacon, interactive", async ({
    page,
    request,
  }) => {
    const preactRuns = async () =>
      ((await (await request.get(`${PAGES}/runs`)).json()) as { 'preact-ssr': number })['preact-ssr']
    const cargoData = requestsEnding(page, '/cargo-data.js')
    const requested = dirRequests(page)
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') consoleErrors.push(message.text())
    })
    const before = await preactRuns()
    await page.goto(`${PAGES}/preact`)
    await mounted(page)

    // Hydrated, no error and no mismatch (a mismatch would be a mariner:error with info 'mismatch')
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'preact-1', hydrated: true },
        { island: 'preact-2', hydrated: true },
      ]),
    )
    expect(pageErrors).toEqual([])
    expect(consoleErrors).toEqual([])
    const kept = () =>
      page.evaluate(() => {
        const marked = (window as unknown as { serverNodes: Record<string, Element> }).serverNodes
        return Object.entries(marked).map(
          ([id, node]) => node.isConnected && document.getElementById(id)!.firstElementChild === node,
        )
      })
    expect(await kept()).toEqual([true, true])

    // useId with each island's id, the same on the server and in the browser: each label names its own input
    await expect(page.locator('#preact-1 input')).toHaveAttribute('id', 'P-preact-1-0')
    await expect(page.locator('#preact-2 input')).toHaveAttribute('id', 'P-preact-2-0')
    await expect(page.locator('#preact-1 label')).toHaveAttribute('for', 'P-preact-1-0')
    // One cargo run for the page view, embedded, read by both islands: no cargo-data.js
    expect(await preactRuns()).toBe(before + 1)
    expect(await embeddedCargo(page, 'preact-ssr')).toEqual({ greeting: 'preact cargo', run: before + 1 })
    await expect(page.locator('.preact-ssr .cargo')).toHaveText([
      `preact cargo run ${before + 1}`,
      `preact cargo run ${before + 1}`,
    ])
    expect(cargoData).toEqual([])
    // Its release's module, pinned; its CSS file linked
    expect(requested.filter((url) => /\/preact-ssr\/(navigator|cargo-data)\.js(\?|$)/.test(url))).toEqual([])
    await expect(page.locator('#preact-1')).toHaveAttribute(
      'src',
      `${BASE}/preact-ssr/${releaseEntry('preact-ssr', 'v1')}`,
    )
    await expect(page.locator('#preact-1 section')).toHaveCSS('color', 'rgb(10, 11, 12)')
    expect(await injectedStyles(page)).toEqual([])

    // Interactive, each island its own state; the beacon the render read, then the page's after a write
    await expect(page.locator('.preact-ssr .glow')).toHaveText(['dim', 'dim'])
    await page.locator('#preact-1 .count').click()
    await page.locator('#preact-1 .count').click()
    await expect(page.locator('#preact-1 .count')).toHaveText('count 2')
    await expect(page.locator('#preact-2 .count')).toHaveText('count 0')
    await page.locator('#preact-2 .light').click()
    await expect(page.locator('.preact-ssr .glow')).toHaveText(['bright', 'bright'])
    expect(await kept()).toEqual([true, true])
    expect(await events(page)).toHaveLength(2)
  })
})

test.describe('server rendering — a Svelte app', () => {
  test("hydrates Svelte's HTML: its nodes kept, no mismatch, ids per island, its cargo and beacon, interactive", async ({
    page,
    request,
  }) => {
    const svelteRuns = async () =>
      ((await (await request.get(`${PAGES}/runs`)).json()) as { 'svelte-ssr': number })['svelte-ssr']
    const cargoData = requestsEnding(page, '/cargo-data.js')
    const requested = dirRequests(page)
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') consoleErrors.push(message.text())
    })
    const before = await svelteRuns()
    await page.goto(`${PAGES}/svelte`)
    await mounted(page)

    // Hydrated, no error and no mismatch (a mismatch would be a mariner:error with info 'mismatch')
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'svelte-1', hydrated: true },
        { island: 'svelte-2', hydrated: true },
      ]),
    )
    expect(pageErrors).toEqual([])
    expect(consoleErrors).toEqual([])
    const kept = () =>
      page.evaluate(() => {
        const marked = (window as unknown as { serverNodes: Record<string, Element> }).serverNodes
        return Object.entries(marked).map(
          ([id, node]) => node.isConnected && document.getElementById(id)!.firstElementChild === node,
        )
      })
    expect(await kept()).toEqual([true, true])

    // $props.id() with each island's id, the same on the server and in the browser: each label names its own input
    await expect(page.locator('#svelte-1 input')).toHaveAttribute('id', 'S-svelte-1-s1')
    await expect(page.locator('#svelte-2 input')).toHaveAttribute('id', 'S-svelte-2-s1')
    await expect(page.locator('#svelte-1 label')).toHaveAttribute('for', 'S-svelte-1-s1')
    // One cargo run for the page view, embedded, read by both islands: no cargo-data.js
    expect(await svelteRuns()).toBe(before + 1)
    expect(await embeddedCargo(page, 'svelte-ssr')).toEqual({ greeting: 'svelte cargo', run: before + 1 })
    await expect(page.locator('.svelte-ssr .cargo')).toHaveText([
      `svelte cargo run ${before + 1}`,
      `svelte cargo run ${before + 1}`,
    ])
    expect(cargoData).toEqual([])
    // Its release's module, pinned; its scoped CSS in the CSS file, linked (the server's class the browser's)
    expect(requested.filter((url) => /\/svelte-ssr\/(navigator|cargo-data)\.js(\?|$)/.test(url))).toEqual([])
    await expect(page.locator('#svelte-1')).toHaveAttribute(
      'src',
      `${BASE}/svelte-ssr/${releaseEntry('svelte-ssr', 'v1')}`,
    )
    await expect(page.locator('#svelte-1 section')).toHaveCSS('color', 'rgb(13, 14, 15)')
    expect(await injectedStyles(page)).toEqual([])

    // Interactive, each island its own state; the beacon the render read, then the page's after a write
    await expect(page.locator('.svelte-ssr .spark')).toHaveText(['dim', 'dim'])
    await page.locator('#svelte-1 .count').click()
    await page.locator('#svelte-1 .count').click()
    await expect(page.locator('#svelte-1 .count')).toHaveText('count 2')
    await expect(page.locator('#svelte-2 .count')).toHaveText('count 0')
    await page.locator('#svelte-2 .light').click()
    await expect(page.locator('.svelte-ssr .spark')).toHaveText(['bright', 'bright'])
    expect(await kept()).toEqual([true, true])
    expect(await events(page)).toHaveLength(2)
  })
})

test.describe('server rendering — a Solid app', () => {
  test("hydrates Solid's HTML: its nodes kept, no mismatch, keys and ids per island, its cargo and beacon, interactive", async ({
    page,
    request,
  }) => {
    const solidRuns = async () =>
      ((await (await request.get(`${PAGES}/runs`)).json()) as { 'solid-ssr': number })['solid-ssr']
    const cargoData = requestsEnding(page, '/cargo-data.js')
    const requested = dirRequests(page)
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') consoleErrors.push(message.text())
    })
    const before = await solidRuns()
    await page.goto(`${PAGES}/solid`)
    await mounted(page)

    // Hydrated, no error and no mismatch (a mismatch would be a mariner:error with info 'mismatch')
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'solid-1', hydrated: true },
        { island: 'solid-2', hydrated: true },
      ]),
    )
    expect(pageErrors).toEqual([])
    expect(consoleErrors).toEqual([])
    const kept = () =>
      page.evaluate(() => {
        const marked = (window as unknown as { serverNodes: Record<string, Element> }).serverNodes
        return Object.entries(marked).map(
          ([id, node]) => node.isConnected && document.getElementById(id)!.firstElementChild === node,
        )
      })
    expect(await kept()).toEqual([true, true])

    // Solid's hydration keys and createUniqueId() with each island's id (its renderId), the same on the server and in
    // the browser: each label names its own input
    for (const id of ['solid-1', 'solid-2']) {
      await expect(page.locator(`#${id} section`)).toHaveAttribute('_hk', new RegExp(`^solid-${id}-\\d+$`))
      const input = await page.locator(`#${id} input`).getAttribute('id')
      expect(input).toMatch(new RegExp(`^solid-${id}-\\d+$`))
      await expect(page.locator(`#${id} label`)).toHaveAttribute('for', input!)
    }
    // One cargo run for the page view, embedded, read by both islands: no cargo-data.js
    expect(await solidRuns()).toBe(before + 1)
    expect(await embeddedCargo(page, 'solid-ssr')).toEqual({ greeting: 'solid cargo', run: before + 1 })
    await expect(page.locator('.solid-ssr .cargo')).toHaveText([
      `solid cargo run ${before + 1}`,
      `solid cargo run ${before + 1}`,
    ])
    expect(cargoData).toEqual([])
    // Its release's module, pinned; its CSS in the CSS file, linked
    expect(requested.filter((url) => /\/solid-ssr\/(navigator|cargo-data)\.js(\?|$)/.test(url))).toEqual([])
    await expect(page.locator('#solid-1')).toHaveAttribute(
      'src',
      `${BASE}/solid-ssr/${releaseEntry('solid-ssr', 'v1')}`,
    )
    await expect(page.locator('#solid-1 section')).toHaveCSS('color', 'rgb(16, 17, 18)')
    expect(await injectedStyles(page)).toEqual([])

    // Interactive, each island its own state; the beacon the render read, then the page's after a write
    await expect(page.locator('.solid-ssr .flame')).toHaveText(['low', 'low'])
    await page.locator('#solid-1 .count').click()
    await page.locator('#solid-1 .count').click()
    await expect(page.locator('#solid-1 .count')).toHaveText('count 2')
    await expect(page.locator('#solid-2 .count')).toHaveText('count 0')
    await page.locator('#solid-2 .light').click()
    await expect(page.locator('.solid-ssr .flame')).toHaveText(['high', 'high'])
    expect(await kept()).toEqual([true, true])
    expect(await events(page)).toHaveLength(2)
  })
})

test.describe('server rendering — a Lit app', () => {
  test("hydrates Lit's HTML: its element and declarative shadow root kept, no mismatch, its cargo and beacon, interactive", async ({
    page,
    request,
  }) => {
    const litRuns = async () =>
      ((await (await request.get(`${PAGES}/runs`)).json()) as { 'lit-ssr': number })['lit-ssr']
    const cargoData = requestsEnding(page, '/cargo-data.js')
    const requested = dirRequests(page)
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') consoleErrors.push(message.text())
    })
    // Each island's server shadow root and its section, before the island runtime runs (a declarative shadow root
    // is attached as the parser meets it)
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        const view = window as unknown as { litNodes: Record<string, Node | null> }
        view.litNodes = {}
        for (const id of ['lit-1', 'lit-2'])
          view.litNodes[id] =
            document.querySelector(`#${id} mariner-lit-ssr`)?.shadowRoot?.querySelector('section') ?? null
      })
    })
    const before = await litRuns()
    await page.goto(`${PAGES}/lit`)
    await mounted(page)

    // Hydrated, no error and no mismatch (a structural mismatch would be a mariner:error with info 'mismatch')
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'lit-1', hydrated: true },
        { island: 'lit-2', hydrated: true },
      ]),
    )
    expect(pageErrors).toEqual([])
    expect(consoleErrors).toEqual([])
    // The element the server wrote (the app's tag, `mariner-lit-ssr`) and the nodes of its declarative shadow root:
    // adopted, not rendered again
    const kept = () =>
      page.evaluate(() => {
        const view = window as unknown as {
          serverNodes: Record<string, Element>
          litNodes: Record<string, Node | null>
        }
        return ['lit-1', 'lit-2'].map((id) => {
          const element = view.serverNodes[id]!
          return (
            element.isConnected &&
            element.localName === 'mariner-lit-ssr' &&
            element.shadowRoot?.querySelector('section') === view.litNodes[id]
          )
        })
      })
    expect(await kept()).toEqual([true, true])
    await expect(page.locator('.lit-ssr h2')).toHaveText(['One', 'Two'])

    // One cargo run for the page view, embedded, read by both islands: no cargo-data.js
    expect(await litRuns()).toBe(before + 1)
    expect(await embeddedCargo(page, 'lit-ssr')).toEqual({ greeting: 'lit cargo', run: before + 1 })
    await expect(page.locator('.lit-ssr .cargo')).toHaveText([
      `lit cargo run ${before + 1}`,
      `lit cargo run ${before + 1}`,
    ])
    expect(cargoData).toEqual([])
    // Its release's module, pinned; its styles in its shadow roots (`static styles`), none in the page
    expect(requested.filter((url) => /\/lit-ssr\/(navigator|cargo-data)\.js(\?|$)/.test(url))).toEqual([])
    await expect(page.locator('#lit-1')).toHaveAttribute('src', `${BASE}/lit-ssr/${releaseEntry('lit-ssr', 'v1')}`)
    await expect(page.locator('#lit-1 section')).toHaveCSS('color', 'rgb(19, 20, 21)')
    expect(await injectedStyles(page)).toEqual([])

    // Interactive, each island its own state; the beacon the render read, then the page's after a write
    await expect(page.locator('.lit-ssr .flare')).toHaveText(['low', 'low'])
    await page.locator('#lit-1 .count').click()
    await page.locator('#lit-1 .count').click()
    await expect(page.locator('#lit-1 .count')).toHaveText('count 2')
    await expect(page.locator('#lit-2 .count')).toHaveText('count 0')
    await page.locator('#lit-2 .light').click()
    await expect(page.locator('.lit-ssr .flare')).toHaveText(['high', 'high'])
    expect(await kept()).toEqual([true, true])
    expect(await events(page)).toHaveLength(2)
  })
})

test.describe('server rendering — the render cache (ssr: { cache })', () => {
  test('a kept render, replayed for the next page view: the same HTML and head, hydrated with no mismatch', async ({
    page,
  }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const server = async () => ({
      html: await page.evaluate(() => ['kept-1', 'kept-2'].map((id) => document.getElementById(id)!.innerHTML)),
      state: await page
        .locator('script[data-mariner="lighthouse"][data-app="kept-react"]')
        .evaluate((script) => script.textContent),
    })
    // The first page view renders (or, run again, replays what an earlier one kept), the next replays it
    await page.goto(`${PAGES}/kept`)
    const first = await server()
    await mounted(page)
    await page.goto(`${PAGES}/kept`)
    const second = await server()
    const [call] = await renderCalls(page)
    expect(call!.islands.map((island) => island.cached)).toEqual([true, true])
    expect(call!.islands.every((island) => island.error === undefined)).toBe(true)
    expect(second).toEqual(first)
    expect(second.html[0]).toContain('kept cargo</label>')
    expect(second.html[0]).toContain('<p class="tide">tide calm</p>')
    // client-app's beacon at its noted initial, as the render read it: replayed with the render
    expect(JSON.parse(second.state!)).toEqual({ seen: [['e2e:tide', 'calm']] })

    await mounted(page)
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'kept-1', hydrated: true },
        { island: 'kept-2', hydrated: true },
      ]),
    )
    expect(pageErrors).toEqual([])
    await page.locator('#kept-1 button').click()
    await expect(page.locator('#kept-1 button')).toHaveText('kept 1')
    await expect(page.locator('#kept-2 button')).toHaveText('kept 0')
  })
})

test.describe("server rendering — a call's cargo", () => {
  test("the call's cargo in place of a run: a page app and a runtime app hydrate with it, a build app refuses it", async ({
    page,
    request,
  }) => {
    const runs = async () => (await (await request.get(`${PAGES}/runs`)).json()) as Record<string, number>
    const requested = dirRequests(page)
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const before = await runs()
    const response = await page.goto(`${PAGES}/cargo`)
    await mounted(page, 3)

    // The call's values, embedded (the page's own script, escaped): no run, no cargo-data.js
    expect(await embeddedCargo(page, 'page-ssr')).toEqual({ user: 'Ada <from the call>' })
    expect(await embeddedCargo(page, 'vue-shop')).toEqual({ greeting: 'call cargo', run: 0 })
    const after = await runs()
    expect(after['vue-shop']).toBe(before['vue-shop'])
    // page-ssr's cargo.js is sail dev's sample: never built, never run
    expect(after['page-ssr']).toBe(0)
    expect(requested.filter((url) => /cargo-data\.js/.test(url))).toEqual([])
    expect(response!.headers()['cache-control']).toBe('no-store')

    // Hydrated with no error: the server's nodes, the browser reading the same value
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'page', hydrated: true },
        { island: 'shop', hydrated: true },
        { island: 'built', hydrated: undefined },
      ]),
    )
    expect(pageErrors).toEqual([])
    await expect(page.locator('#page .who')).toHaveText('Ada <from the call>')
    await expect(page.locator('#page .who')).toHaveAttribute('data-browser', 'Ada <from the call>')
    await expect(page.locator('#shop .greeting')).toHaveText('call cargo C')
    await expect(page.locator('#shop .run')).toHaveText('run 0')

    // Build cargo is in its code: the call's is refused, named; nothing embedded; it mounts with its own data
    const [call] = await renderCalls(page)
    expect(call.islands[2].error).toMatch(/^build-ssr cannot take the call's cargo: its cargo is built into its code/)
    expect(call.islands[2].attributes).toEqual({ src: `${BASE}/build-ssr/${releaseEntry('build-ssr', 'v1')}` })
    expect(await page.locator('script[data-mariner="cargo"][data-app="build-ssr"]').count()).toBe(0)
    await expect(page.locator('#built .who')).toHaveText('built in')
    await expect(page.locator('#built .who')).toHaveAttribute('data-browser', 'built in')
  })
})

test.describe('server rendering — rendered and client-only islands on one page', () => {
  /** Each island of the mixed page: the rendered ones hydrate, the client-only ones mount */
  const HYDRATED = { 'shop-ssr': true, client: undefined, 'shop-client': undefined, reader: true }
  const hydration = async (page: Page) =>
    Object.fromEntries((await events(page)).map(({ island, hydrated }) => [island, hydrated]))

  for (const calls of ['page', 'app'] as const) {
    test(`vue-shop rendered and client-only, a client-only app, a reader of its beacon and route (${calls === 'app' ? 'one call per app' : 'one call'})`, async ({
      page,
    }) => {
      const url = `${PAGES}/mixed${calls === 'app' ? '?calls=app' : ''}`
      const cargoData = requestsEnding(page, '/cargo-data.js')
      const requested = dirRequests(page)
      const pageErrors: string[] = []
      page.on('pageerror', (error) => pageErrors.push(error.message))
      const response = await page.goto(url)
      await mounted(page, 4)

      expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
      expect(await hydration(page)).toEqual(HYDRATED)
      expect(pageErrors).toEqual([])

      // Only the rendered islands were in the calls; the client-only ones are as the page wrote them (no src, no ssr)
      const results = await renderCalls(page)
      expect(results.map((result) => result.islands.map(({ id }) => id))).toEqual(
        calls === 'app' ? [['shop-ssr'], ['reader']] : [['shop-ssr', 'reader']],
      )
      expect(results.flatMap((result) => result.islands.map(({ error }) => error))).toEqual([undefined, undefined])
      for (const id of ['shop-ssr', 'reader']) await expect(page.locator(`#${id}`)).toHaveAttribute('ssr', '')
      for (const id of ['client', 'shop-client']) {
        expect(await page.locator(`#${id}`).getAttribute('ssr')).toBeNull()
        expect(await page.locator(`#${id}`).getAttribute('src')).toBeNull()
      }
      const kept = await page.evaluate(() => {
        const marked = (window as unknown as { serverNodes: Record<string, Element | null> }).serverNodes
        return ['shop-ssr', 'reader'].map(
          (id) => !!marked[id]?.isConnected && document.getElementById(id)!.firstElementChild === marked[id],
        )
      })
      expect(kept).toEqual([true, true])
      // One module for vue-shop's two islands: the map sail serve answers points its navigator.js at the release's
      // module the rendered island's src pins
      const pinned = `${BASE}/vue-shop/${releaseEntry('vue-shop', 'v1')}`
      await expect(page.locator('#shop-ssr')).toHaveAttribute('src', pinned)
      expect(requested.filter((one) => /\/vue-shop\/navigator/.test(one))).toEqual([pinned])

      // vue-shop both ways: one CSS file linked, nothing injected by either island's code, both styled
      expect(
        await page
          .locator('link[data-mariner-css]')
          .evaluateAll((links) => links.map((link) => (link as HTMLLinkElement).dataset.marinerCss)),
      ).toEqual(['vue-shop'])
      expect(await injectedStyles(page)).toEqual([])
      await expect(page.locator('#shop-ssr .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
      await expect(page.locator('#shop-client .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')

      // One cargo script for vue-shop, read by both its islands: no cargo-data.js for it. client-app fetches its own
      expect(await page.locator('script[data-mariner="cargo"][data-app="vue-shop"]').count()).toBe(1)
      const cargo = (await embeddedCargo(page, 'vue-shop')) as { run: number }
      await expect(page.locator('#shop-ssr .greeting')).toHaveText('runtime cargo S')
      await expect(page.locator('#shop-client .greeting')).toHaveText('runtime cargo K')
      await expect(page.locator('#shop-ssr .run')).toHaveText(`run ${cargo.run}`)
      await expect(page.locator('#shop-client .run')).toHaveText(`run ${cargo.run}`)
      await expect(page.locator('#client .client-note')).toHaveText('C client cargo')
      expect(cargoData).toEqual([`${BASE}/client-app/cargo-data.js`])

      // tide-reader on the server: client-app's beacon at the initial its build noted, its route's URL; in the
      // browser the link stays and the tide follows what client-app sets once it runs
      const served = await response!.text()
      expect(served).toContain('<p class="tide">tide calm</p>')
      expect(served).toContain('<a class="to-chart" href="/chart/7">chart 7</a>')
      const state = await page.evaluate(
        () =>
          JSON.parse(
            document.querySelector('script[data-mariner="lighthouse"][data-app="tide-reader"]')!.textContent!,
          ) as { seen: unknown[] },
      )
      expect(state.seen).toContainEqual(['e2e:tide', 'calm'])
      await expect(page.locator('#reader .tide')).toHaveText('tide rising')
      await expect(page.locator('#reader .to-chart')).toHaveAttribute('href', '/chart/7')
      expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    })
  }

  test('a call that names the client-only app: its island alone falls back (no server module), the others render', async ({
    page,
  }) => {
    const cargoData = requestsEnding(page, '/cargo-data.js')
    await page.goto(`${PAGES}/mixed?ask-client`)
    await mounted(page, 4)

    expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(await hydration(page)).toEqual(HYDRATED)
    const [call] = await renderCalls(page)
    expect(call.islands.map(({ id, attributes }) => ({ id, ssr: attributes.ssr }))).toEqual([
      { id: 'shop-ssr', ssr: '' },
      { id: 'client', ssr: undefined },
      { id: 'reader', ssr: '' },
    ])
    expect(call.islands.map(({ error }) => error)).toEqual([
      undefined,
      expect.stringMatching(/^client-app has no server module/),
      undefined,
    ])
    expect(call.islands[1].attributes).toEqual({})

    // It mounts in the browser with the cargo it fetches; the rendered islands are as before
    expect(await page.locator('#client').getAttribute('ssr')).toBeNull()
    await expect(page.locator('#client .client-note')).toHaveText('C client cargo')
    expect(cargoData).toEqual([`${BASE}/client-app/cargo-data.js`])
    await expect(page.locator('#shop-ssr .greeting')).toHaveText('runtime cargo S')
    await expect(page.locator('#reader .tide')).toHaveText('tide rising')
  })
})

test.describe('server rendering — islands inside an app (client-only)', () => {
  /** Each holder (an ssr app) and the island of client-app it renders: Vue's and React's MarinerIsland, islandHtml */
  const HOLDERS = [
    { holder: 'vue-holder', inner: 'inner-vue', label: 'V' },
    { holder: 'react-holder', inner: 'inner-react', label: 'R' },
    { holder: 'plain-holder', inner: 'inner-plain', label: 'P' },
  ]
  const hydration = async (page: Page) =>
    Object.fromEntries((await events(page)).map(({ island, hydrated }) => [island, hydrated]))
  /** The inner apps' paragraphs, marked to tell later whether they are the same nodes */
  const markInner = (page: Page) =>
    page.evaluate(
      (ids) => {
        ;(window as unknown as { inner: Element[] }).inner = ids.map((id) =>
          document.querySelector(`#${id} .client-note`)!,
        )
      },
      HOLDERS.map(({ inner }) => inner),
    )
  const innerKept = (page: Page) =>
    page.evaluate(
      (ids) =>
        ids.map(
          (id, i) =>
            document.querySelector(`#${id} .client-note`) === (window as unknown as { inner: Element[] }).inner[i],
        ),
      HOLDERS.map(({ inner }) => inner),
    )

  test('the server sends each holder with the island inside it and its fallback; the app inside mounts, the holder hydrates around it', async ({
    page,
    request,
  }) => {
    // The server's HTML: the inner island as the helpers write it (its props escaped JSON, its fallback), no ssr, no src
    const served = await (await request.get(`${PAGES}/nested`)).text()
    for (const { inner, label } of HOLDERS) {
      expect(served).toContain(
        `<mariner-island id="${inner}" name="client-app" props="{&quot;label&quot;:&quot;${label}&quot;}">loading client</mariner-island>`,
      )
    }

    const cargoData = requestsEnding(page, '/cargo-data.js')
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const hydrationLogs: string[] = []
    page.on('console', (message) => {
      if (/hydrat|mismatch|didn.t match/i.test(message.text())) hydrationLogs.push(message.text())
    })
    await page.goto(`${PAGES}/nested`)
    await mounted(page, 6)

    // The holders hydrated with no error or mismatch, the islands inside them mounted
    expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(await hydration(page)).toEqual({
      'vue-holder': true,
      'react-holder': true,
      'plain-holder': true,
      'inner-vue': undefined,
      'inner-react': undefined,
      'inner-plain': undefined,
    })
    expect(pageErrors).toEqual([])
    expect(hydrationLogs).toEqual([])
    const kept = await page.evaluate(
      (ids) =>
        ids.map((id) => {
          const marked = (window as unknown as { serverNodes: Record<string, Element | null> }).serverNodes[id]
          return !!marked?.isConnected && document.getElementById(id)!.firstElementChild === marked
        }),
      HOLDERS.map(({ holder }) => holder),
    )
    expect(kept).toEqual([true, true, true])
    for (const { inner, label } of HOLDERS) {
      await expect(page.locator(`#${inner} .client-note`)).toHaveText(`${label} client cargo`)
      await expect(page.locator(`#${inner}`)).not.toContainText('loading client')
      expect(await page.locator(`#${inner}`).getAttribute('ssr')).toBeNull()
      expect(await page.locator(`#${inner}`).getAttribute('src')).toBeNull()
    }
    // Only the holders were rendered: client-app's three islands share one module and fetch its cargo once
    const [call] = await renderCalls(page)
    expect(call.islands.map(({ id, error }) => ({ id, error }))).toEqual(
      HOLDERS.map(({ holder }) => ({ id: holder, error: undefined })),
    )
    expect(cargoData).toEqual([`${BASE}/client-app/cargo-data.js`])
  })

  test("the app inside survives the holder's state changes, and the holder's new props reach it", async ({ page }) => {
    await page.goto(`${PAGES}/nested`)
    await mounted(page, 6)
    await markInner(page)

    // The holder re-renders for its own state: the island and the app in it are untouched
    for (const { holder } of HOLDERS) await page.locator(`#${holder} button`).click()
    for (const { holder, inner, label } of HOLDERS) {
      await expect(page.locator(`#${holder} button`)).toHaveText('clicked 1')
      await expect(page.locator(`#${inner} .client-note`)).toHaveText(`${label} client cargo`)
    }
    expect(await innerKept(page)).toEqual([true, true, true])

    // New props for the holder: it renders the island's new props, which update the app in it (no new mount)
    await page.evaluate((holders) => {
      for (const { holder, label } of holders) {
        document.getElementById(holder)!.setAttribute('props', JSON.stringify({ label: `${label}2` }))
      }
    }, HOLDERS)
    for (const { holder, inner, label } of HOLDERS) {
      await expect(page.locator(`#${inner} .client-note`)).toHaveText(`${label}2 client cargo`)
      await expect(page.locator(`#${holder} button`)).toHaveText('clicked 1')
    }
    expect(await innerKept(page)).toEqual([true, true, true])
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded).toHaveLength(6)
  })

  test('under Trusted Types, the islands an app creates in the browser take their fallback as text and mount', async ({
    page,
  }) => {
    const complaints: string[] = []
    page.on('pageerror', (error) => complaints.push(error.message))
    page.on('console', (message) => {
      if (/Content Security Policy|Trusted ?Type/i.test(message.text())) complaints.push(message.text())
    })
    const response = (await page.goto(`${PAGES}/nested?trusted`))!
    expect((await response.allHeaders())['content-security-policy']).toContain("require-trusted-types-for 'script'")
    await mounted(page, 4)
    expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    for (const { holder, inner, label } of HOLDERS.slice(0, 2)) {
      await expect(page.locator(`#${inner} .client-note`)).toHaveText(`${label} client cargo`)
      await expect(page.locator(`#${inner}`)).not.toContainText('loading client')
      // The holder's own re-render leaves the app in it alone
      await page.locator(`#${holder} button`).click()
      await expect(page.locator(`#${holder} button`)).toHaveText('clicked 1')
      await expect(page.locator(`#${inner} .client-note`)).toHaveText(`${label} client cargo`)
    }
    expect(complaints).toEqual([])
  })
})
