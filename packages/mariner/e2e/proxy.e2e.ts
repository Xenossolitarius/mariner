import type { Page } from '@playwright/test'
import { talk } from './site-websocket'
import { PROXY_E2E, SSR_E2E } from './ssr-workspace'
import { test, expect } from './setup'

// Mariner in front of the page (server rendering, experimental) in Chromium: the built CLI's `sail serve --proxy`
// (e2e/proxy-entry.ts, port 4911) over the ssr project's build, in front of a Laravel-like site (port 4912) whose pages
// hold `<mariner-island … ssr>` tags with their fallbacks. Mariner renders them in the page as it passes: buffered, or
// streamed in order or in any order when the site's `Mariner-Stream` header says so, at the base its `Mariner-Base`
// header gives; what is not a 200 HTML page passes through untouched

const SITE = `http://localhost:${PROXY_E2E.proxy}`
const ROOT = `/${SSR_E2E.rootBase}`

type Recorded = {
  type: string
  island: string | null
  phase?: string
  info?: string
  hydrated?: boolean
  message: string
  at: number
}

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${SITE}/data.json`)
  if (!response.ok()) throw new Error(`${SITE} is not served: build mariner-fe (pnpm build in packages/mariner)`)
})

/** The events the page recorded (mariner:error, mariner-island:error, mariner-island:mount), each with its time */
const events = (page: Page) => page.evaluate(() => (window as unknown as { events: Recorded[] }).events)

/** Waits for these islands' mount events; the events */
const mounted = async (page: Page, ids: string[]) => {
  await expect
    .poll(
      async () =>
        (await events(page))
          .filter((event) => event.type === 'mariner-island:mount')
          .map((event) => event.island ?? '')
          .sort(),
      { timeout: 15000 },
    )
    .toEqual([...ids].sort())
  return events(page)
}

/** The page's requests whose path ends with `suffix` */
const requestsEnding = (page: Page, suffix: string) => {
  const urls: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith(suffix)) urls.push(request.url())
  })
  return urls
}

test('renders the islands of a page as it passes: hydrated with no error, the CSS linked, the cargo embedded once', async ({
  page,
}) => {
  const cargoData = requestsEnding(page, '/cargo-data.js')
  const response = (await page.goto(`${SITE}/`))!
  expect(response.status()).toBe(200)
  // allHeaders(): headers() leaves the cookies out
  const headers = await response.allHeaders()
  // The strictest of the site's and the render's (vue-shop's cargo runs per request); the site's cookie kept
  expect(headers['cache-control']).toBe('no-store, private')
  expect(headers['set-cookie']).toContain('site_session=abc')
  expect(headers.etag).toBeUndefined()
  // The rewritten page's own length, never the site's
  expect(Number(headers['content-length'])).toBe((await response.body()).byteLength)

  const recorded = await mounted(page, ['react', 'shop'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(recorded.every((event) => event.hydrated === true)).toBe(true)

  // In place, around the site's own markup; each island pinned to its release from Mariner's root
  await expect(page.locator('#shop .greeting')).toHaveText('runtime cargo Ada')
  await expect(page.locator('#react label')).toContainText('Hello inline cargo')
  await expect(page.locator('main > #between')).toHaveText('the site')
  expect(await page.locator('#shop').getAttribute('src')).toMatch(
    new RegExp(`^${ROOT}/vue-shop/navigator-[\\w-]+\\.js$`),
  )
  expect(await page.locator('.fallback').count()).toBe(0)

  // The head part before </head>: the CSS file (no injected style) and one cargo script per app
  await expect(page.locator('head link[data-mariner-css="vue-shop"]')).toHaveCount(1)
  await expect(page.locator('#shop .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
  await expect(page.locator('script[data-mariner="cargo"][data-app="vue-shop"]')).toHaveCount(1)
  expect(cargoData).toEqual([])

  // Interactive
  await page.locator('#shop button').click()
  await expect(page.locator('#shop button')).toHaveText('clicked 1')
})

test("the page's cargo scripts are the call's cargo: no run, no second script", async ({ page }) => {
  const cargoData = requestsEnding(page, '/cargo-data.js')
  await page.goto(`${SITE}/page-cargo`)
  const recorded = await mounted(page, ['shop', 'who'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])

  // Rendered with it on the server, read by the browser from the same script
  await expect(page.locator('#who .who')).toHaveText('Ada <the backend>')
  await expect(page.locator('#who .who')).toHaveAttribute('data-browser', 'Ada <the backend>')
  await expect(page.locator('#shop .greeting')).toHaveText('cargo from the page Ada')
  await expect(page.locator('#shop .run')).toHaveText('run 0')
  for (const app of ['page-ssr', 'vue-shop']) {
    await expect(page.locator(`script[data-mariner="cargo"][data-app="${app}"]`)).toHaveCount(1)
  }
  expect(cargoData).toEqual([])
})

test('an island whose render fails keeps its fallback without ssr and mounts in the browser', async ({ page }) => {
  await page.goto(`${SITE}/broken`)
  const recorded = await mounted(page, ['broken', 'react', 'shop'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(recorded.find((event) => event.island === 'broken')?.hydrated).toBeFalsy()
  expect(recorded.filter((event) => event.island !== 'broken').every((event) => event.hydrated)).toBe(true)
  await expect(page.locator('#broken')).not.toHaveAttribute('ssr')
  await expect(page.locator('#broken .broken')).toHaveText('rendered in the browser')
})

test('a new visitor gets the seed cookie after the site’s own; a returning one keeps theirs', async ({ page }) => {
  const first = (await page.goto(`${SITE}/canary`))!
  const cookies = (await first.headersArray()).filter(({ name }) => name.toLowerCase() === 'set-cookie')
  expect(cookies.map(({ value }) => value.split('=')[0])).toEqual(['site_session', 'mariner_seed'])
  expect(cookies[1]!.value).toMatch(/; Path=\/; SameSite=Lax; HttpOnly$/)
  await mounted(page, ['canary'])

  const again = (await page.reload())!
  const seeds = (await again.headersArray()).filter(
    ({ name, value }) => name.toLowerCase() === 'set-cookie' && value.startsWith('mariner_seed='),
  )
  expect(seeds).toEqual([])
})

test('Mariner-Stream: in-order streams the page: each island in place once rendered, hydrated before the page ends', async ({
  page,
  context,
}) => {
  await context.clearCookies()
  const response = (await page.goto(`${SITE}/stream`, { waitUntil: 'commit' }))!
  const headers = await response.allHeaders()
  expect(headers['cache-control']).toBe('no-store, private')
  expect(headers['x-accel-buffering']).toBe('no')
  expect(headers['mariner-stream']).toBeUndefined()
  expect(headers['set-cookie']).toMatch(/^mariner_seed=/)

  const recorded = await mounted(page, ['broken', 'react', 'shop'])
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  const domReady = await page.evaluate(() => (window as unknown as { domReady: number }).domReady)
  // The site held the rest of its page 1.2 s: vue-shop hydrated at its marker long before
  const shop = recorded.find((event) => event.island === 'shop')!
  expect(shop.hydrated).toBe(true)
  expect(shop.at).toBeLessThan(domReady - 500)
  expect(recorded.find((event) => event.island === 'react')?.hydrated).toBe(true)

  // The failed island: its fallback, no ssr, mounted in the browser at its marker
  expect(recorded.find((event) => event.island === 'broken')?.hydrated).toBeFalsy()
  await expect(page.locator('#broken .broken')).toHaveText('rendered in the browser')
  // Every marker gone, the site's markup in its order. The early head (each app's stylesheet and module) is in the
  // body, before the island still waiting when it came: the page's </head> went out before any island was read
  await expect(page.locator('mariner-swap')).toHaveCount(0)
  const children = await page
    .locator('main > *')
    .evaluateAll((nodes) => nodes.map((node) => node.id || `${node.tagName.toLowerCase()} ${node.getAttribute('rel')}`))
  expect(children.filter((child) => !child.startsWith('link '))).toEqual(['shop', 'held', 'broken', 'react'])
  expect(children.slice(0, 3)).toEqual(['link stylesheet', 'link modulepreload', 'shop'])
  expect(children.filter((child) => child.startsWith('link ')).sort()).toEqual([
    'link modulepreload',
    'link modulepreload',
    'link modulepreload',
    'link stylesheet',
    'link stylesheet',
  ])
  await expect(page.locator('#shop .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
})

test("in order, React's HTML in parts: the shell hydrates, the Suspense part follows, then the rest of the page", async ({
  page,
}) => {
  await page.goto(`${SITE}/parts`, { waitUntil: 'commit' })
  const recorded = await mounted(page, ['react'])
  await expect(page.locator('#react .later')).toHaveText('resolved later')
  await expect(page.locator('#after')).toHaveText('after')
  const parts = await page.evaluate(
    () => (window as unknown as { parts: { fallback: number; part: number; after: number } }).parts,
  )
  // The shell first (the Suspense fallback in the island), hydrated at its marker before the part came 1.8 s later;
  // what follows the island held until the part
  const mount = recorded.find((event) => event.island === 'react')!
  expect(mount.hydrated).toBe(true)
  expect(parts.fallback).toBeLessThan(mount.at)
  expect(mount.at).toBeLessThan(parts.part)
  expect(parts.part - parts.fallback).toBeGreaterThan(1000)
  expect(parts.after).toBeGreaterThanOrEqual(parts.part)
  // No error or mismatch, no CSP violation (React's scripts carry the page's nonce), nothing left of the parts
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  expect(await page.evaluate(() => (window as unknown as { violations: string[] }).violations)).toEqual([])
  await expect(page.locator('mariner-swap')).toHaveCount(0)
  await expect(page.locator('main > div[hidden]')).toHaveCount(0)
  const children = await page.locator('main > :not(link, script)').evaluateAll((nodes) => nodes.map((node) => node.id))
  expect(children).toEqual(['react', 'after'])
  // Interactive, the part's content kept
  await page.locator('#react button').click()
  await expect(page.locator('#react button')).toHaveText('clicked 1')
  await expect(page.locator('#react .later')).toHaveText('resolved later')
})

test('Mariner-Stream: any-order sends every island at once, each result before </body> as its render ends', async ({
  page,
  context,
}) => {
  await context.clearCookies()
  const response = (await page.goto(`${SITE}/any`, { waitUntil: 'commit' }))!
  const headers = await response.allHeaders()
  expect(headers['cache-control']).toBe('no-store, private')
  expect(headers['x-accel-buffering']).toBe('no')
  expect(headers['mariner-stream']).toBeUndefined()
  expect(headers['set-cookie']).toMatch(/^mariner_seed=/)

  const recorded = await mounted(page, ['react', 'shop', 'slow'])
  // Hydrated, no error or mismatch
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  for (const event of recorded) expect(event.hydrated, event.island!).toBe(true)
  const { arrived, colors } = await page.evaluate(() => {
    const own = window as unknown as {
      arrived: Record<string, { at: number; stream: boolean }>
      colors: Record<string, string>
    }
    return { arrived: own.arrived, colors: own.colors }
  })
  // Each island came at once, waiting with its fallback; the site's tail 800 ms later
  for (const id of ['slow', 'shop', 'react']) expect(arrived[id]?.stream, id).toBe(true)
  expect(arrived.tail!.at - arrived.slow!.at).toBeGreaterThan(500)
  // The fast apps' results once the site's page ended (never mid-page); the slow one's later
  const at = (id: string) => recorded.find((event) => event.island === id)!.at
  expect(at('shop')).toBeGreaterThan(arrived.tail!.at)
  expect(at('slow')).toBeGreaterThan(at('shop') + 300)
  // Styled when its HTML came: the early head (stylesheet and module) went before each island
  expect(colors).toEqual({ shop: 'rgb(1, 2, 3)', react: 'rgb(4, 5, 6)', slow: 'rgb(7, 8, 9)' })
  await expect(page.locator('#slow h2')).toHaveText('Slow')
  // Every result and marker gone; the islands where the site put them (a table cell, a list item)
  await expect(page.locator('mariner-swap')).toHaveCount(0)
  await expect(page.locator('template[data-mariner-result]')).toHaveCount(0)
  await expect(page.locator('td > mariner-island#shop .shop')).toHaveCount(1)
  await expect(page.locator('li > mariner-island#react')).toHaveCount(1)
  await expect(page.locator('mariner-island[stream]')).toHaveCount(0)
  await expect(page.locator('#tail')).toHaveText('tail')
  // Interactive
  await page.locator('#slow button').click()
  await expect(page.locator('#slow button')).toHaveText('count 1')
})

test("Mariner-Base gives the page base: a routed app rendered at its route, Helm's base in the browser", async ({
  page,
}) => {
  const response = (await page.goto(`${SITE}/routed/item/1`))!
  expect(response.headers()['mariner-base']).toBeUndefined()
  const recorded = await mounted(page, ['routes'])
  expect(recorded).toEqual([expect.objectContaining({ type: 'mariner-island:mount', hydrated: true })])
  await expect(page.locator('#routes .item-id')).toHaveText('item 1')
  await expect(page.locator('#routes .stock')).toHaveText('stock 3')
})

test("an island's redirect is the page's where the page says so: a 302, the target rendered, no other document", async ({
  page,
  request,
}) => {
  const answer = await request.get(`${SITE}/routed/gone`, { maxRedirects: 0 })
  expect(answer.status()).toBe(302)
  expect(answer.headers().location).toBe('/routed/orders')
  expect(answer.headers()['cache-control']).toBe('no-store')
  expect(answer.headers()['set-cookie']).toContain('site_session=abc')
  expect(answer.headers()['mariner-island-redirects']).toBeUndefined()
  expect(answer.headers()['content-type']).toBeUndefined()
  expect(await answer.text()).toBe('')

  const documents: string[] = []
  page.on('request', (one) => {
    if (one.isNavigationRequest()) documents.push(new URL(one.url()).pathname)
  })
  const response = (await page.goto(`${SITE}/routed/gone`))!
  expect(response.url()).toBe(`${SITE}/routed/orders`)
  const recorded = await mounted(page, ['orders'])
  expect(recorded).toEqual([expect.objectContaining({ type: 'mariner-island:mount', hydrated: true })])
  await expect(page.locator('#orders .orders-count')).toHaveText('3 orders')
  expect(documents).toEqual(['/routed/gone', '/routed/orders'])

  // Not asked for: the page goes out, the app redirects once it runs in the browser
  const off = await request.get(`${SITE}/routed/gone?redirects=0`, { maxRedirects: 0 })
  expect(off.status()).toBe(200)
  expect(await off.text()).toContain('loading react-routes')
  await page.goto(`${SITE}/routed/gone?redirects=0`)
  await expect(page).toHaveURL(`${SITE}/routed/orders`)
  await expect(page.locator('#orders .orders-count')).toHaveText('3 orders')
})

test.describe('a form of an app’s, answered by its route’s action on the server (--island-actions)', () => {
  test.describe('without JavaScript', () => {
    test.use({ javaScriptEnabled: false })

    test('the page comes back with the action’s data, or the visitor goes where it redirects; its cookies set', async ({
      page,
    }) => {
      await page.goto(`${SITE}/contact`)
      await expect(page.locator('#contact .sent')).toHaveText('nothing sent')
      await page.getByLabel('message').fill('ahoy & welcome')
      const answered = page.waitForResponse((one) => one.request().method() === 'POST')
      await page.locator('#contact .send').click()
      const response = await answered
      expect(response.status()).toBe(200)
      expect((await response.allHeaders())['cache-control']).toBe('no-store')
      await expect(page.locator('#contact .sent')).toHaveText('got "ahoy & welcome" in the server')
      // The site had the form first
      await expect(page.locator('#site')).toHaveText('the site got POST message=ahoy+%26+welcome&then=stay')
      const cookies = async () =>
        (await page.context().cookies())
          .map(({ name, value }) => `${name}=${value}`)
          .filter((one) => /^(contact|site)/.test(one))
      expect((await cookies()).sort()).toEqual(['contact=sent', 'site_session=abc'])

      const moved = page.waitForResponse((one) => one.request().method() === 'POST')
      await page.locator('#contact .send-away').click()
      expect((await moved).status()).toBe(303)
      await expect(page).toHaveURL(`${SITE}/orders`)
      await expect(page.locator('#contact .orders-count')).toHaveText('3 orders')
      await expect(page.locator('#site')).toHaveText('the site got GET')
    })
  })

  test('the answered page hydrates with the action’s data, the action not run again; then the browser’s router takes the form', async ({
    page,
  }) => {
    await page.goto(`${SITE}/contact`)
    await mounted(page, ['contact'])
    await page.getByLabel('message').fill('early')
    // As the browser sends it before the app runs: past React Router's handler
    const loaded = page.waitForEvent('load')
    await page.locator('#contact form').evaluate((form: HTMLFormElement) => HTMLFormElement.prototype.submit.call(form))
    await loaded
    const recorded = await mounted(page, ['contact'])
    expect(recorded).toEqual([expect.objectContaining({ type: 'mariner-island:mount', hydrated: true })])
    await expect(page.locator('#contact .sent')).toHaveText('got "early" in the server')

    const documents: string[] = []
    page.on('request', (one) => {
      if (one.isNavigationRequest()) documents.push(one.url())
    })
    await page.getByLabel('message').fill('later')
    await page.locator('#contact .send').click()
    await expect(page.locator('#contact .sent')).toHaveText('got "later" in the browser')
    await page.locator('#contact .send-away').click()
    await expect(page).toHaveURL(`${SITE}/orders`)
    await expect(page.locator('#contact .orders-count')).toHaveText('3 orders')
    expect(documents).toEqual([])
    expect(await events(page)).toHaveLength(1)
  })

  test('no action for another site’s form, nor where the page says the form is its own', async ({ request }) => {
    const send = async (path: string, headers: Record<string, string> = {}) =>
      (await request.post(`${SITE}${path}`, { form: { message: 'hi' }, headers })).text()
    expect(await send('/contact')).toContain('got &quot;hi&quot; in the server')
    const evil = await send('/contact', { Origin: 'https://evil.test' })
    expect(evil).toContain('nothing sent')
    expect(evil).toContain('the site got POST message=hi')
    expect(await send('/contact?own')).toContain('loading react-routes')
  })
})

test('a page the site lets shared caches keep, whose apps keep their renders, is kept whole: the site asked once', async ({
  page,
  request,
}) => {
  const hits = async () =>
    ((await (await request.get(`http://localhost:${PROXY_E2E.site}/kept-hits`)).json()) as { hits: number }).hits
  const before = await hits()
  const first = (await page.goto(`${SITE}/kept`))!
  const firstText = await first.text()
  expect(first.headers().age).toBeUndefined()
  expect(await hits()).toBe(before + 1)
  const recorded = await mounted(page, ['kept'])
  expect(recorded).toEqual([expect.objectContaining({ type: 'mariner-island:mount', hydrated: true })])
  await expect(page.locator('#kept .kept-plain')).toHaveText('Kept <whole>')

  // From the cache: the same page, its Age, the site not asked; hydrated again, interactive
  const second = (await page.reload())!
  expect(second.headers().age).toMatch(/^\d+$/)
  expect(second.headers()['cache-control']).toBe(first.headers()['cache-control'])
  expect(await second.text()).toBe(firstText)
  expect(await hits()).toBe(before + 1)
  const again = await mounted(page, ['kept'])
  expect(again).toEqual([expect.objectContaining({ type: 'mariner-island:mount', hydrated: true })])
  await page.locator('#kept button').click()
  await expect(page.locator('#kept button')).toHaveText('kept 1')

  // A request asking for a fresh page goes to the site
  await request.get(`${SITE}/kept`, { headers: { 'Cache-Control': 'no-cache' } })
  expect(await hits()).toBe(before + 2)
})

for (const order of ['in-order', 'any-order']) {
  test(`a page streamed ${order} is kept whole once it went out: the next visitor gets it at once, hydrated`, async ({
    page,
    request,
  }) => {
    const hits = async () =>
      ((await (await request.get(`http://localhost:${PROXY_E2E.site}/kept-hits`)).json()) as { hits: number }).hits
    const before = await hits()
    const first = (await page.goto(`${SITE}/kept/${order}`))!
    expect(first.headers()['cache-control']).toBe('no-store, private')
    expect(await mounted(page, ['kept'])).toEqual([
      expect.objectContaining({ type: 'mariner-island:mount', hydrated: true }),
    ])
    expect(await first.text()).toContain('<mariner-swap hidden>')
    await expect(page.locator('#tail')).toHaveText('tail')
    // It is kept once its last byte went out (a few ms): a reload right behind it may still go to the site
    await page.waitForTimeout(300)

    // Whole: its HTML in place, nothing streamed, no seed of the first visitor's; hydrated, interactive
    const second = (await page.reload())!
    const headers = await second.allHeaders()
    expect(headers.age).toMatch(/^\d+$/)
    expect(headers['cache-control']).toBe('no-cache')
    expect(headers['set-cookie']).toBeUndefined()
    expect(headers['x-accel-buffering']).toBeUndefined()
    const text = await second.text()
    expect(text).not.toContain('mariner-swap')
    expect(text).toContain('Kept &lt;whole&gt;')
    expect(await hits()).toBe(before + 1)
    expect(await mounted(page, ['kept'])).toEqual([
      expect.objectContaining({ type: 'mariner-island:mount', hydrated: true }),
    ])
    await expect(page.locator('#kept .kept-plain')).toHaveText('Kept <whole>')
    await page.locator('#kept button').click()
    await expect(page.locator('#kept button')).toHaveText('kept 1')
    await expect(page.locator('main > #tail')).toHaveText('tail')
  })
}

test('what is not a 200 HTML page passes through untouched: JSON, a redirect, a 404, a POST with its body', async ({
  request,
}) => {
  const json = await request.get(`${SITE}/data.json`)
  expect(json.headers()['content-type']).toBe('application/json')
  expect(json.headers().etag).toBe('"data-1"')
  expect(await json.json()).toEqual({ island: '<mariner-island name="vue-shop" ssr></mariner-island>' })

  const redirect = await request.get(`${SITE}/old`, { maxRedirects: 0 })
  expect(redirect.status()).toBe(302)
  expect(redirect.headers().location).toBe('/')

  const missing = await request.get(`${SITE}/missing`)
  expect(missing.status()).toBe(404)
  expect(await missing.text()).toContain(
    '<mariner-island name="vue-shop" id="shop" ssr><p class="fallback">loading vue-shop</p></mariner-island>',
  )

  const echo = await request.post(`${SITE}/echo?x=1`, { data: 'a body', headers: { 'Content-Type': 'text/plain' } })
  const { method, body, headers } = (await echo.json()) as {
    method: string
    body: string
    headers: Record<string, string>
  }
  expect({ method, body }).toEqual({ method: 'POST', body: 'a body' })
  expect(headers).toMatchObject({
    'mariner-proxy': '1',
    'x-forwarded-host': `localhost:${PROXY_E2E.proxy}`,
    'x-forwarded-proto': 'http',
    'accept-encoding': 'identity',
    'content-type': 'text/plain',
  })
  expect(headers['x-forwarded-for']).toMatch(/\S/)

  // Mariner's own root is Mariner's
  const runtime = await request.get(`${SITE}${ROOT}/mariner-island.js`)
  expect(runtime.headers()['content-type']).toContain('javascript')
})

test("passes a WebSocket to a path of the site's on to the site, both ways, with the page's cookie", async ({
  page,
}) => {
  await page.goto(`${SITE}/`)
  const live = await talk(page, `ws://localhost:${PROXY_E2E.proxy}/live`)
  expect(live.echo).toBe('ping')
  expect(live.greeting).toMatchObject({
    host: `localhost:${PROXY_E2E.site}`,
    forwardedHost: `localhost:${PROXY_E2E.proxy}`,
    proxy: '1',
  })
  expect(live.greeting!.cookie).toContain('site_session=abc')
  // Neither opens: the site refuses another path (its 404 passed on), and Mariner's root has no WebSocket
  expect(await talk(page, `ws://localhost:${PROXY_E2E.proxy}/nowhere`)).toEqual({ closed: 1006 })
  expect(await talk(page, `ws://localhost:${PROXY_E2E.proxy}${ROOT}/live`)).toEqual({ closed: 1006 })
})
