import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { talk } from './site-websocket'
import { PROXY_DEV_E2E } from './ssr-workspace'
import { test, expect } from './setup'

// Mariner in front of the page in development (server rendering, experimental) in Chromium: the built CLI's
// `sail dev --proxy` (e2e/proxy-dev-entry.ts, port 4931) on a workspace of its own, in front of a site of its own (port
// 4932). Every path outside /e2e-dev/ is the site's; its pages' ssr islands are rendered through the apps' Vite servers
// as they pass (buffered, in order, in any order), on the same origin as Vite's client: HMR works on the site's page

const SITE = `http://localhost:${PROXY_DEV_E2E.proxy}`
const ROOT = `/${PROXY_DEV_E2E.rootBase}`
const APP_VUE = path.join(PROXY_DEV_E2E.workspace, 'dev-vue/App.vue')

test.describe.configure({ mode: 'serial' })

type Recorded = { type: string; island: string | null; hydrated?: boolean; message: string; at: number }

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${SITE}/data.json`)
  if (!response.ok()) throw new Error(`${SITE} is not served: build mariner-fe (pnpm build in packages/mariner)`)
})

/** The events the page recorded (mariner:error, mariner-island:error, mariner-island:mount) */
const events = (page: Page) => page.evaluate(() => (window as unknown as { events: Recorded[] }).events)

/** Waits for both islands' mount events: the events */
const mounted = async (page: Page) => {
  await expect
    .poll(
      async () =>
        (await events(page))
          .filter((event) => event.type === 'mariner-island:mount')
          .map((event) => event.island ?? '')
          .sort(),
      { timeout: 20000 },
    )
    .toEqual(['plain', 'vue'])
  return events(page)
}

/** The page's request URLs */
const requests = (page: Page) => {
  const urls: string[] = []
  page.on('request', (request) => urls.push(request.url()))
  return urls
}

test("renders the site's ssr islands through the apps' Vite servers: hydrated, the embedded cargo, the dev CSS", async ({
  page,
  request,
}) => {
  // The page as it leaves the proxy: the islands' HTML, their dev navigator.js, the head part (no releases, no seed)
  const answer = await request.get(`${SITE}/`)
  expect(answer.headers()['cache-control']).toBe('no-store, private')
  expect(answer.headers()['set-cookie']).toBe('site_session=abc; Path=/')
  const html = await answer.text()
  expect(html).toMatch(
    new RegExp(
      `<mariner-island name="dev-vue" id="vue" ssr props='\\{"name":"Ada"\\}' src="${SITE}${ROOT}/dev-vue/navigator.js">`,
    ),
  )
  expect(html).toContain('<p class="who">Ada &lt;site&gt;</p>')
  expect(html).toMatch(/<p class="run" data-v-\w+>dev cargo run \d+<\/p>/)
  // Each app's CSS from its Vite server, marked dev; dev-vue's cargo run embedded once, dev-plain's the page's own
  expect(html.match(/<link rel="stylesheet" [^>]*data-mariner-dev/g)?.length).toBeGreaterThanOrEqual(2)
  expect(html.match(/data-mariner="cargo" data-app="dev-vue"/g)).toHaveLength(1)
  expect(html.match(/data-mariner="cargo" data-app="dev-plain"/g)).toHaveLength(1)

  const urls = requests(page)
  await page.goto(`${SITE}/`)
  const recorded = await mounted(page)
  expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
  for (const event of recorded) expect(event.hydrated, event.island!).toBe(true)
  // The cargo the page embeds: no run module or cargo-data.js asked
  expect(urls.filter((url) => /[?&]run\b|cargo-data\.js/.test(url))).toEqual([])
  await expect(page.locator('#plain .who')).toHaveText('Ada <site>')
  await expect(page.locator('#vue .run')).toHaveText(/^dev cargo run \d+$/)
  // The dev links gone once their app mounted (Vite's own styles from then on), still styled
  await expect(page.locator('link[data-mariner-dev]')).toHaveCount(0)
  await expect(page.locator('#vue .dev-vue')).toHaveCSS('color', 'rgb(4, 5, 6)')
  await expect(page.locator('#plain .dev-plain')).toHaveCSS('color', 'rgb(7, 8, 9)')
  // Interactive
  await page.locator('#vue button').click()
  await expect(page.locator('#vue button')).toHaveText('clicked 1')
  await page.locator('#plain button').click()
  await expect(page.locator('#plain button')).toHaveText('count 1')
})

for (const order of ['any', 'in-order'] as const) {
  test(`streams a page ${order === 'any' ? 'in any order' : 'in order'}: hydrated with no mismatch, no marker left`, async ({
    page,
    context,
  }) => {
    await context.clearCookies()
    const response = (await page.goto(`${SITE}/${order}`, { waitUntil: 'commit' }))!
    const headers = await response.allHeaders()
    expect(headers['cache-control']).toBe('no-store, private')
    expect(headers['mariner-stream']).toBeUndefined()
    // No releases in dev: no seed cookie
    expect(headers['set-cookie']).toBeUndefined()
    const recorded = await mounted(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    for (const event of recorded) expect(event.hydrated, event.island!).toBe(true)
    await expect(page.locator('mariner-swap')).toHaveCount(0)
    await expect(page.locator('mariner-island[stream]')).toHaveCount(0)
    await expect(page.locator('#plain .who')).toHaveText('Ada <site>')
    await expect(page.locator('#vue .dev-vue')).toHaveCSS('color', 'rgb(4, 5, 6)')
    await expect(page.locator('main > #between')).toHaveText('the site')
  })
}

test("HMR on the site's page: a component's change applies in place, its state kept, no reload", async ({ page }) => {
  const source = fs.readFileSync(APP_VUE, 'utf-8')
  try {
    await page.goto(`${SITE}/`)
    await mounted(page)
    await page.locator('#vue button').click()
    await expect(page.locator('#vue button')).toHaveText('clicked 1')
    // A reload would lose it
    await page.evaluate(() => ((window as unknown as { kept: boolean }).kept = true))
    fs.writeFileSync(APP_VUE, source.replace('hello {{ props.name }}', 'hi {{ props.name }}'))
    await expect(page.locator('#vue .greeting')).toHaveText('hi Ada', { timeout: 15000 })
    await expect(page.locator('#vue button')).toHaveText('clicked 1')
    expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true)
    // The next page view renders the new component on the server, and hydrates with no mismatch
    await page.reload()
    const recorded = await mounted(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    await expect(page.locator('#vue .greeting')).toHaveText('hi Ada')
  } finally {
    fs.writeFileSync(APP_VUE, source)
  }
})

test("what is not a page passes through; Mariner's own paths stay its own", async ({ request }) => {
  const data = await request.get(`${SITE}/data.json`)
  expect(await data.json()).toEqual({ from: 'the site' })
  expect(data.headers()['etag']).toBe('"data-1"')
  expect((await request.get(`${SITE}/nowhere`)).status()).toBe(404)
  const map = await request.get(`${SITE}${ROOT}/importmap.js`)
  expect(map.ok()).toBe(true)
  // The apps in any order: `sail dev` lists them as it finds them (an unsorted walk of the workspace)
  const apps = /var apps = (\[[^\]]*\])/.exec(await map.text())?.[1]
  expect(apps && (JSON.parse(apps) as string[]).toSorted()).toEqual(['dev-plain', 'dev-vue'])
  expect((await request.get(`${SITE}${ROOT}/dev-plain/navigator.js`)).ok()).toBe(true)
})

test("passes a WebSocket to a path of the site's on to the site, beside Vite's own on its HMR port", async ({
  page,
}) => {
  await page.goto(`${SITE}/`)
  await mounted(page)
  const live = await talk(page, `ws://localhost:${PROXY_DEV_E2E.proxy}/live`)
  expect(live.echo).toBe('ping')
  expect(live.greeting).toMatchObject({
    host: `localhost:${PROXY_DEV_E2E.site}`,
    forwardedHost: `localhost:${PROXY_DEV_E2E.proxy}`,
    proxy: '1',
  })
  expect(live.greeting!.cookie).toContain('site_session=abc')
  expect(await talk(page, `ws://localhost:${PROXY_DEV_E2E.proxy}${ROOT}/live`)).toEqual({ closed: 1006 })
})
