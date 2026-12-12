import fs from 'node:fs'
import path from 'node:path'
import type { APIRequestContext, Page } from '@playwright/test'
import type { RenderIslandsResult } from '../src/server/render/call'
import type { PageAnswer } from '../src/server/proxy/page-endpoint'
import { SSR_E2E } from './ssr-workspace'
import { test, expect } from './setup'

// Server rendering in sail dev (experimental), in Chromium: sail dev on the ssr project's workspace (e2e/ssr-entry.ts,
// port 4903), its preview pages and its render endpoint. vue-shop's cargo counts its runs, react-app renders
// differently on a page whose query names `mismatch`, vue-broken throws on the server

const DEV = `http://localhost:${SSR_E2E.dev}/${SSR_E2E.rootBase}`
const PREVIEW = `${DEV}/_preview`
const RENDER = `${DEV}/_mariner/render`
const PAGE = `${DEV}/_mariner/page`
/** A backend's page, on an origin of its own (routed: no server answers it) */
const HOST = 'http://localhost:4905'

type Recorded = { type: string; island: string | null; phase?: string; info?: string; hydrated?: boolean }

// One cargo counter, one dev server: one test at a time
test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ request, browser }) => {
  const response = await request.get(`${PREVIEW}/vue-shop`)
  if (!response.ok()) throw new Error(`${PREVIEW} is not served: build mariner-fe (pnpm build in packages/mariner)`)
  // A fresh workspace: Vite's dependency optimizer finds more on the first page load and answers its stale requests
  // 504 (the page reloads). Every app loaded once in the browser, until all three mount
  const page = await browser.newPage()
  await expect(async () => {
    await page.goto(`${PREVIEW}/@all?ssr=0`)
    await expect(page.locator('#mariner-preview-vue-shop-1 .shop')).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#mariner-preview-react-app-1 .react-box')).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#mariner-preview-vue-broken-1 .broken')).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#mariner-preview-preact-ssr-1 .preact-ssr')).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#mariner-preview-preact-lamp-1 .preact-lamp')).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#mariner-preview-svelte-ssr-1 .svelte-ssr')).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#mariner-preview-svelte-lantern-1 .svelte-lantern')).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#mariner-preview-solid-ssr-1 .solid-ssr')).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#mariner-preview-solid-lamp-1 .solid-lamp')).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#mariner-preview-lit-ssr-1 .lit-ssr')).toBeVisible({ timeout: 5000 })
    await expect(page.locator('#mariner-preview-lit-lamp-1 .lit-lamp')).toBeVisible({ timeout: 5000 })
  }).toPass({ timeout: 60000 })
  await page.close()
})

/** Records the islands' events, and each island's first node before the island runtime runs (parsed, not yet run) */
const record = (page: Page) =>
  page.addInitScript(() => {
    const view = window as unknown as { events: Recorded[]; serverNodes: Record<string, Element | null> }
    view.events = []
    view.serverNodes = {}
    for (const type of ['mariner:error', 'mariner-island:error', 'mariner-island:mount']) {
      addEventListener(
        type,
        (event) => {
          const detail = (event as CustomEvent<Omit<Recorded, 'type' | 'island'>>).detail
          const island = (event.target as Element).closest?.('mariner-island')
          view.events.push({ type, island: island?.id ?? null, ...detail })
        },
        true,
      )
    }
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive') return
      for (const island of document.querySelectorAll('mariner-island')) {
        view.serverNodes[island.id] = island.firstElementChild
      }
    })
  })

const events = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { events: Recorded[] }).events.map(({ type, island, phase, info, hydrated }) => ({
      type,
      island,
      phase,
      info,
      hydrated,
    })),
  )

const mounted = async (page: Page, count: number) => {
  await expect
    .poll(async () => (await events(page)).filter((event) => event.type === 'mariner-island:mount').length, {
      timeout: 20000,
    })
    .toBe(count)
}

/** The panel's error list (its shadow root is open) */
const panelErrors = (page: Page) => page.locator('mariner-preview-panel ol.errors li')

/** Replaces text in a workspace file; returns its first content, to put back */
const edit = (file: string, from: string, to: string) => {
  const full = path.join(SSR_E2E.workspace, file)
  const before = fs.readFileSync(full, 'utf-8')
  if (!before.includes(from)) throw new Error(`${file} has no ${from}`)
  fs.writeFileSync(full, before.replace(from, to))
  return () => fs.writeFileSync(full, before)
}

test.describe('server rendering in sail dev — a Preact app', () => {
  test("hydrates Preact's HTML with the island's ids; two apps' Preact updates in place, each keeping its state", async ({
    page,
  }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await record(page)
    await page.goto(`${PREVIEW}/preact-ssr,preact-lamp`)
    await mounted(page, 2)
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'mariner-preview-preact-ssr-1', hydrated: true },
        { island: 'mariner-preview-preact-lamp-1', hydrated: undefined },
      ]),
    )
    const ssr = page.locator('#mariner-preview-preact-ssr-1')
    const lamp = page.locator('#mariner-preview-preact-lamp-1')
    // useId with the island's id, as the server rendered it
    await expect(ssr.locator('input')).toHaveAttribute('id', 'P-mariner-preview-preact-ssr-1-0')
    await expect(page.locator('mariner-preview-panel .state').first()).toContainText('hydrated')

    await ssr.locator('.count').click()
    await lamp.locator('.count').click()
    await lamp.locator('.count').click()
    await expect(ssr.locator('.count')).toHaveText('count 1')
    await expect(lamp.locator('.count')).toHaveText('count 2')
    // No page load from here on: each edit is a hot update of its app's component, its state kept
    await page.evaluate(() => ((window as unknown as { stayed: boolean }).stayed = true))
    const putBack = [
      edit('preact-ssr/App.tsx', 'count {count}', 'counted {count}'),
      edit('preact-lamp/Lamp.tsx', 'count {count}', 'lit {count}'),
    ]
    try {
      await expect(ssr.locator('.count')).toHaveText('counted 1', { timeout: 15000 })
      await expect(lamp.locator('.count')).toHaveText('lit 2', { timeout: 15000 })
      expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true)
    } finally {
      for (const put of putBack) put()
    }
    await expect(ssr.locator('.count')).toHaveText('count 1', { timeout: 15000 })
    await expect(lamp.locator('.count')).toHaveText('count 2', { timeout: 15000 })
    expect(pageErrors).toEqual([])
  })
})

test.describe('server rendering in sail dev — a Svelte app', () => {
  test("hydrates Svelte's HTML with the island's ids; two apps' Svelte updates in place, with no page load", async ({
    page,
  }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await record(page)
    await page.goto(`${PREVIEW}/svelte-ssr,svelte-lantern`)
    await mounted(page, 2)
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'mariner-preview-svelte-ssr-1', hydrated: true },
        { island: 'mariner-preview-svelte-lantern-1', hydrated: undefined },
      ]),
    )
    const ssr = page.locator('#mariner-preview-svelte-ssr-1')
    const lantern = page.locator('#mariner-preview-svelte-lantern-1')
    // $props.id() with the island's id, as the server rendered it; the scoped style from the app's Vite server
    await expect(ssr.locator('input')).toHaveAttribute('id', 'S-mariner-preview-svelte-ssr-1-s1')
    await expect(ssr.locator('section')).toHaveCSS('color', 'rgb(13, 14, 15)')
    await expect(page.locator('mariner-preview-panel .state').first()).toContainText('hydrated')

    await ssr.locator('.count').click()
    await lantern.locator('.count').click()
    await expect(ssr.locator('.count')).toHaveText('count 1')
    await expect(lantern.locator('.count')).toHaveText('count 1')
    // No page load from here on: each edit is a hot update of its app's component. Svelte 5's makes the component
    // again: its own state starts over (Preact's and React's keep it), the props the adapter gives it stay
    await page.evaluate(() => ((window as unknown as { stayed: boolean }).stayed = true))
    const putBack = [
      edit('svelte-ssr/App.svelte', 'count {count}', 'counted {count}'),
      edit('svelte-lantern/Lantern.svelte', 'count {count}', 'lit {count}'),
    ]
    try {
      await expect(ssr.locator('.count')).toHaveText('counted 0', { timeout: 15000 })
      await expect(lantern.locator('.count')).toHaveText('lit 0', { timeout: 15000 })
      // The preview's props ({}): the default title
      await expect(ssr.locator('label')).toHaveText('Svelte')
      expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true)
    } finally {
      for (const put of putBack) put()
    }
    await expect(ssr.locator('.count')).toHaveText('count 0', { timeout: 15000 })
    await expect(lantern.locator('.count')).toHaveText('count 0', { timeout: 15000 })
    // Interactive after the updates, each app on its own
    await ssr.locator('.count').click()
    await expect(ssr.locator('.count')).toHaveText('count 1')
    await expect(lantern.locator('.count')).toHaveText('count 0')
    expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true)
    expect(pageErrors).toEqual([])
  })
})

test.describe('server rendering in sail dev — a Solid app', () => {
  test("hydrates Solid's HTML with the island's keys; two apps' Solid, each its own clicks, updated in place", async ({
    page,
  }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await record(page)
    await page.goto(`${PREVIEW}/solid-ssr,solid-lamp`)
    await mounted(page, 2)
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'mariner-preview-solid-ssr-1', hydrated: true },
        { island: 'mariner-preview-solid-lamp-1', hydrated: undefined },
      ]),
    )
    const ssr = page.locator('#mariner-preview-solid-ssr-1')
    const lamp = page.locator('#mariner-preview-solid-lamp-1')
    // Its keys and createUniqueId() with the island's id, as the server rendered them; the CSS from its Vite server
    await expect(ssr.locator('input')).toHaveAttribute('id', /^solid-mariner-preview-solid-ssr-1-\d+$/)
    await expect(ssr.locator('section')).toHaveCSS('color', 'rgb(16, 17, 18)')
    await expect(page.locator('mariner-preview-panel .state').first()).toContainText('hydrated')

    // Two copies of Solid on the page (each app's own): each click handled once, by its own
    await ssr.locator('.count').click()
    await lamp.locator('.count').click()
    await lamp.locator('.count').click()
    await expect(ssr.locator('.count')).toHaveText('count 1')
    await expect(lamp.locator('.count')).toHaveText('count 2')
    // No page load from here on: each edit is a hot update of its app's component
    await page.evaluate(() => ((window as unknown as { stayed: boolean }).stayed = true))
    const putBack = [
      edit('solid-ssr/App.tsx', 'count {count()}', 'counted {count()}'),
      edit('solid-lamp/Lamp.tsx', 'count {count()}', 'lit {count()}'),
    ]
    try {
      // solid-refresh runs the edited component again: its own signals start again, the island is not mounted again
      await expect(ssr.locator('.count')).toHaveText('counted 0', { timeout: 15000 })
      await expect(lamp.locator('.count')).toHaveText('lit 0', { timeout: 15000 })
      expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true)
    } finally {
      for (const put of putBack) put()
    }
    await expect(ssr.locator('.count')).toHaveText('count 0', { timeout: 15000 })
    await expect(lamp.locator('.count')).toHaveText('count 0', { timeout: 15000 })
    // Each app's component still its own: a click handled once, by its own
    await ssr.locator('.count').click()
    await expect(ssr.locator('.count')).toHaveText('count 1')
    await expect(lamp.locator('.count')).toHaveText('count 0')
    expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true)
    expect((await events(page)).filter((event) => event.type === 'mariner-island:mount')).toHaveLength(2)
    expect(pageErrors).toEqual([])
  })
})

test.describe('server rendering in sail dev — a Lit app', () => {
  test("hydrates Lit's HTML; two apps' Lit, each its own element and clicks; an edit loads the page again", async ({
    page,
  }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await record(page)
    await page.goto(`${PREVIEW}/lit-ssr,lit-lamp`)
    await mounted(page, 2)
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'mariner-preview-lit-ssr-1', hydrated: true },
        { island: 'mariner-preview-lit-lamp-1', hydrated: undefined },
      ]),
    )
    const ssr = page.locator('#mariner-preview-lit-ssr-1')
    const lamp = page.locator('#mariner-preview-lit-lamp-1')
    // The element under the app's tag, its styles in its shadow root; its cargo, run once for the page view
    await expect(ssr.locator('mariner-lit-ssr')).toHaveCount(1)
    await expect(lamp.locator('mariner-lit-lamp')).toHaveCount(1)
    await expect(ssr.locator('section')).toHaveCSS('color', 'rgb(19, 20, 21)')
    await expect(ssr.locator('.cargo')).toHaveText(/^lit cargo run \d+$/)
    await expect(page.locator('mariner-preview-panel .state').first()).toContainText('hydrated')

    // Two copies of Lit on the page (each app's Vite server its own): each element defined by its own, each click
    // handled once
    await ssr.locator('.count').click()
    await lamp.locator('.count').click()
    await lamp.locator('.count').click()
    await expect(ssr.locator('.count')).toHaveText('count 1')
    await expect(lamp.locator('.count')).toHaveText('count 2')

    // Lit has no hot update: an edit loads the page again, rendered on the server with the new code and hydrated
    const putBack = edit('lit-ssr/App.ts', 'count ${this.count}', 'counted ${this.count}')
    try {
      await expect(ssr.locator('.count')).toHaveText('counted 0', { timeout: 15000 })
      await mounted(page, 2)
      const again = await events(page)
      expect(again.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
      expect(again.find((event) => event.island === 'mariner-preview-lit-ssr-1')?.hydrated).toBe(true)
      await ssr.locator('.count').click()
      await expect(ssr.locator('.count')).toHaveText('counted 1')
    } finally {
      putBack()
    }
    await expect(ssr.locator('.count')).toHaveText('count 0', { timeout: 15000 })
    expect(pageErrors).toEqual([])
  })
})

test.describe('server rendering in sail dev — preview pages', () => {
  test('the first response holds the server HTML in the islands, the CSS and the cargo in the head', async ({
    request,
  }) => {
    const html = await (await request.get(`${PREVIEW}/vue-shop,react-app`)).text()
    const head = html.slice(0, html.indexOf('</head>'))
    expect(head).toMatch(
      /<link rel="stylesheet" href="http:\/\/localhost:4903\/e2e-ssr\/vue-shop\/App\.vue\?vue[^"]*lang\.css" data-mariner-css="vue-shop" data-mariner-dev>/,
    )
    expect(head).toContain(
      '<link rel="stylesheet" href="http://localhost:4903/e2e-ssr/react-app/style.css" data-mariner-css="react-app" data-mariner-dev>',
    )
    expect(head).toMatch(
      /<script type="application\/json" data-mariner="cargo" data-app="vue-shop">\{"greeting":"runtime cargo","run":\d+\}<\/script>/,
    )
    expect(head).toMatch(
      /<script type="application\/json" data-mariner="cargo" data-app="react-app">\{"greeting":"inline cargo","run":\d+\}<\/script>/,
    )
    expect(html).toMatch(
      /<mariner-island id="mariner-preview-vue-shop-1" name="vue-shop" data-mariner-preview="vue-shop" ssr><div class="shop"[^>]*><img src="http:\/\/localhost:4903\/e2e-ssr\/vue-shop\/logo\.svg"/,
    )
    expect(html).toMatch(
      /<mariner-island id="mariner-preview-react-app-1" [^>]* ssr><div class="react-box"><i class="where">server<\/i>/,
    )
    // Suspense resolved on the server: the page holds the content, not the fallback
    expect(html).toContain('<span class="later">resolved later</span>')
  })

  test('hydrates: no error, the server nodes kept, styled before and after, interactive', async ({ page }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await record(page)
    await page.goto(`${PREVIEW}/vue-shop,react-app`)
    await mounted(page, 2)

    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'mariner-preview-vue-shop-1', hydrated: true },
        { island: 'mariner-preview-react-app-1', hydrated: true },
      ]),
    )
    expect(pageErrors).toEqual([])
    const kept = await page.evaluate(() =>
      Object.entries((window as unknown as { serverNodes: Record<string, Element | null> }).serverNodes).map(
        ([id, node]) => !!node && node.isConnected && document.getElementById(id)!.firstElementChild === node,
      ),
    )
    expect(kept).toEqual([true, true])

    // The server render's CSS links go once the apps run (their own styles are Vite's then): still styled
    await expect(page.locator('link[data-mariner-css]')).toHaveCount(0)
    await expect(page.locator('#mariner-preview-vue-shop-1 .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
    await expect(page.locator('#mariner-preview-react-app-1 .react-box')).toHaveCSS('color', 'rgb(4, 5, 6)')

    await page.locator('#mariner-preview-vue-shop-1 button').click()
    await expect(page.locator('#mariner-preview-vue-shop-1 button')).toHaveText('clicked 1')
    await page.locator('#mariner-preview-react-app-1 button').click()
    await expect(page.locator('#mariner-preview-react-app-1 button')).toHaveText('clicked 1')

    // The panel: each instance hydrated, with its server render's time and its hydrate measure
    const panel = page.locator('mariner-preview-panel')
    await expect(panel.locator('[data-island="mariner-preview-vue-shop-1"] .state')).toHaveText(
      /^hydrated · server \d+ ms$/,
    )
    await expect(panel.locator('[data-island="mariner-preview-react-app-1"] [data-phase="hydrate"]')).toHaveText(
      /^hydrate [\d.]+ ms$/,
    )
    await expect(panel.locator('.ssr')).toContainText('Server rendering on')
    await expect(panelErrors(page)).toHaveCount(0)
  })

  test('?ssr=0 mounts in the browser instead; the panel toggles it', async ({ page, request }) => {
    const html = await (await request.get(`${PREVIEW}/vue-shop?ssr=0`)).text()
    expect(html).toContain(
      '<mariner-island id="mariner-preview-vue-shop-1" name="vue-shop" data-mariner-preview="vue-shop"><p>Loading vue-shop…</p></mariner-island>',
    )
    expect(html).not.toContain('data-mariner="cargo"')

    await record(page)
    await page.goto(`${PREVIEW}/vue-shop?ssr=0`)
    await mounted(page, 1)
    expect((await events(page))[0]).toMatchObject({ type: 'mariner-island:mount', hydrated: undefined })
    const panel = page.locator('mariner-preview-panel')
    await expect(panel.locator('[data-island="mariner-preview-vue-shop-1"] .state')).toHaveText('mounted')
    await expect(panel.locator('.ssr')).toContainText('Server rendering off')
    // The cargo ran in the browser's module (none embedded)
    await expect(page.locator('#mariner-preview-vue-shop-1 .greeting')).toHaveText('runtime cargo')

    await panel.locator('button[data-action="ssr"]').click()
    await expect(page).toHaveURL(/\?ssr=1$/)
    await mounted(page, 1)
    expect((await events(page))[0]).toMatchObject({ type: 'mariner-island:mount', hydrated: true })
    await expect(panel.locator('.ssr')).toContainText('Server rendering on')
  })

  test('one cargo run for a page view: two islands of one app, and none in the browser', async ({ page, request }) => {
    const runsOf = async (html: string) =>
      [...html.matchAll(/<p class="run"[^>]*>run (\d+)<\/p>/g)].map((m) => Number(m[1]))
    const first = await runsOf(await (await request.get(`${PREVIEW}/vue-shop?instances=2`)).text())
    expect(first).toHaveLength(2)
    expect(first[1]).toBe(first[0])

    await record(page)
    await page.goto(`${PREVIEW}/vue-shop?instances=2`)
    await mounted(page, 2)
    // The page view's run, the same in both islands after hydration: the browser read the embedded cargo
    await expect(page.locator('.run')).toHaveText([`run ${first[0] + 1}`, `run ${first[0] + 1}`])
    expect((await events(page)).filter((event) => event.type !== 'mariner-island:mount')).toEqual([])

    const next = await runsOf(await (await request.get(`${PREVIEW}/vue-shop?instances=2`)).text())
    expect(next).toEqual([first[0] + 2, first[0] + 2])
  })

  test('a hydration mismatch is listed in the panel as one; the app runs on', async ({ page }) => {
    await record(page)
    await page.goto(`${PREVIEW}/react-app?mismatch`)
    await mounted(page, 1)
    const recorded = await events(page)
    expect(recorded).toContainEqual(
      expect.objectContaining({ type: 'mariner:error', phase: 'hydrate', info: 'mismatch' }),
    )
    await expect(panelErrors(page).first()).toContainText('react-app · hydration mismatch')
    await expect(page.locator('mariner-preview-panel [data-island="mariner-preview-react-app-1"] .state')).toHaveText(
      /^hydrated with a mismatch/,
    )
    // React rendered the browser's version, and it is interactive
    await expect(page.locator('#mariner-preview-react-app-1 .where')).toHaveText('browser')
    await page.locator('#mariner-preview-react-app-1 button').click()
    await expect(page.locator('#mariner-preview-react-app-1 button')).toHaveText('clicked 1')
  })

  test('a server render that fails leaves the fallback, the app mounts in the browser, the panel says why', async ({
    page,
    request,
  }) => {
    const html = await (await request.get(`${PREVIEW}/vue-broken`)).text()
    expect(html).toContain(
      '<mariner-island id="mariner-preview-vue-broken-1" name="vue-broken" data-mariner-preview="vue-broken"><p>Loading vue-broken…</p></mariner-island>',
    )

    await record(page)
    await page.goto(`${PREVIEW}/vue-broken`)
    await mounted(page, 1)
    await expect(page.locator('#mariner-preview-vue-broken-1 .broken')).toHaveText('rendered in the browser')
    await expect(panelErrors(page)).toHaveText([
      'vue-broken · server render vue-broken does not render on a server. The island fell back to rendering in the browser',
    ])
    await expect(page.locator('mariner-preview-panel [data-island="mariner-preview-vue-broken-1"] .state')).toHaveText(
      'mounted in the browser (server render failed)',
    )
  })

  test('the dev server still answers after a failed render', async ({ request }) => {
    expect((await request.get(`${PREVIEW}/vue-broken`)).status()).toBe(200)
    expect((await request.get(`http://localhost:${SSR_E2E.dev}/${SSR_E2E.rootBase}/importmap.js`)).status()).toBe(200)
    expect(await (await request.get(`${PREVIEW}/vue-shop`)).text()).toContain('ssr><div class="shop"')
  })
})

const attribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

/**
 * The page a backend writes from the endpoint's answer, as its helper would: sail dev's importmap.js and the island
 * runtime, the answer's head part before `</head>`, each island with its attributes and its HTML (else a fallback)
 */
const hostPage = (answer: RenderIslandsResult) => `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <script src="${DEV}/importmap.js"></script>
    <script type="module" src="${DEV}/mariner-island.js"></script>
    ${answer.head}
  </head>
  <body>
    ${answer.islands
      .map((island) => {
        const attributes = Object.entries(island.attributes)
          .map(([name, value]) => (value === '' ? ` ${name}` : ` ${name}="${attribute(value)}"`))
          .join('')
        return `<mariner-island id="${island.id}" name="${island.app}"${attributes}>${island.html ?? `<p>Loading ${island.app}…</p>`}</mariner-island>`
      })
      .join('\n    ')}
  </body>
</html>`

const renderCall = async (request: APIRequestContext, data: unknown) => {
  const response = await request.post(RENDER, { data })
  expect(response.status(), await response.text()).toBe(200)
  return (await response.json()) as RenderIslandsResult
}

const runOf = (html: string | undefined) => Number(/<p class="run"[^>]*>run (\d+)<\/p>/.exec(html ?? '')?.[1])

test.describe('server rendering in sail dev — the render endpoint', () => {
  test("runs the action of an app's React Router route for the page's form (request.method, request.body)", async ({
    request,
  }) => {
    const call = async (body: string) => {
      const response = await request.post(RENDER, {
        data: {
          islands: [{ app: 'react-routes', id: 'contact' }],
          request: {
            url: 'http://localhost:4905/contact',
            method: 'POST',
            body,
            headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://localhost:4905' },
          },
        },
      })
      expect(response.status(), await response.text()).toBe(200)
      return (await response.json()) as {
        islands: { html?: string; redirect?: string; submitted?: boolean }[]
        cookies: string[]
      }
    }
    const sent = await call('message=ahoy&then=stay')
    expect(sent.islands[0]).toMatchObject({ submitted: true })
    expect(sent.islands[0]!.html).toContain('got &quot;ahoy&quot; in the server')
    expect(sent.cookies).toEqual(['contact=sent; Path=/'])
    const moved = await call('then=orders')
    expect(moved.islands[0]).toMatchObject({ submitted: true, redirect: 'http://localhost:4905/orders' })
  })

  test("answers a backend's call with sail serve --render's JSON: the dev navigator.js, the head part marked dev", async ({
    request,
  }) => {
    const response = await request.post(RENDER, {
      data: {
        islands: [
          { app: 'vue-shop', id: 'shop-1', props: { name: 'Ada' } },
          { app: 'react-app', id: 'box-1', props: { title: 'Box' } },
          { app: 'vue-broken', id: 'broken-1' },
          { app: 'nope' },
        ],
        request: { url: `${HOST}/page`, headers: { 'accept-language': 'de' } },
      },
    })
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toContain('application/json')
    expect(response.headers()['cache-control']).toBe('no-store')
    // Server to server: no CORS
    expect(response.headers()['access-control-allow-origin']).toBeUndefined()
    const answer = (await response.json()) as RenderIslandsResult
    expect(answer.cacheControl).toBe('no-store')
    expect(answer.cookies).toEqual([])

    const [shop, box, broken, nope] = answer.islands
    expect(shop).toMatchObject({
      app: 'vue-shop',
      id: 'shop-1',
      attributes: { src: `${DEV}/vue-shop/navigator.js`, ssr: '' },
    })
    expect(shop.release).toBeUndefined()
    expect(shop.html).toMatch(
      /^<div class="shop"[^>]*><img src="http:\/\/localhost:4903\/e2e-ssr\/vue-shop\/logo\.svg"/,
    )
    expect(shop.html).toContain('runtime cargo Ada')
    expect(box).toMatchObject({ app: 'react-app', attributes: { src: `${DEV}/react-app/navigator.js`, ssr: '' } })
    // useId with the island's id, Suspense resolved on the server
    expect(box.html).toContain('r-box-1-')
    expect(box.html).toContain('<span class="later">resolved later</span>')
    // A render that fails: the island mounts in the browser from the dev server
    expect(broken).toMatchObject({
      app: 'vue-broken',
      attributes: { src: `${DEV}/vue-broken/navigator.js` },
      error: 'vue-broken does not render on a server',
    })
    expect(broken.html).toBeUndefined()
    expect(nope).toEqual({ app: 'nope', attributes: {}, ms: 0, error: 'nope is not running' })

    expect(answer.head).toMatch(
      /<link rel="stylesheet" href="http:\/\/localhost:4903\/e2e-ssr\/vue-shop\/App\.vue\?vue[^"]*lang\.css" data-mariner-css="vue-shop" data-mariner-dev>/,
    )
    expect(answer.head).toContain(
      '<link rel="stylesheet" href="http://localhost:4903/e2e-ssr/react-app/style.css" data-mariner-css="react-app" data-mariner-dev>',
    )
    expect(answer.head).toContain(
      `<script type="application/json" data-mariner="cargo" data-app="vue-shop">{"greeting":"runtime cargo","run":${runOf(shop.html)}}</script>`,
    )
    expect(answer.head).toMatch(
      /<script type="application\/json" data-mariner="cargo" data-app="react-app">\{"greeting":"inline cargo","run":\d+\}<\/script>/,
    )
  })

  test('a page assembled from the answer hydrates: no error, the server nodes kept, the dev CSS links gone, styled', async ({
    page,
    request,
  }) => {
    const answer = await renderCall(request, {
      islands: [
        { app: 'vue-shop', id: 'shop-1' },
        { app: 'react-app', id: 'box-1' },
      ],
    })
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await record(page)
    // Chromium takes a routed page for a public one: it asks before the page reaches the dev server
    await page.context().grantPermissions(['local-network-access'])
    await page.route(`${HOST}/page`, (route) => route.fulfill({ contentType: 'text/html', body: hostPage(answer) }))
    await page.goto(`${HOST}/page`)
    await mounted(page, 2)

    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'shop-1', hydrated: true },
        { island: 'box-1', hydrated: true },
      ]),
    )
    expect(pageErrors).toEqual([])
    const kept = await page.evaluate(() =>
      Object.entries((window as unknown as { serverNodes: Record<string, Element | null> }).serverNodes).map(
        ([id, node]) => !!node && node.isConnected && document.getElementById(id)!.firstElementChild === node,
      ),
    )
    expect(kept).toEqual([true, true])
    // The browser read the embedded cargo: no run of its own
    await expect(page.locator('#shop-1 .run')).toHaveText(`run ${runOf(answer.islands[0].html)}`)

    // importmap.js removed the dev links once each app mounted (its styles are Vite's then): still styled
    await expect(page.locator('link[data-mariner-css]')).toHaveCount(0)
    await expect(page.locator('#shop-1 .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
    await expect(page.locator('#box-1 .react-box')).toHaveCSS('color', 'rgb(4, 5, 6)')
    await page.locator('#shop-1 button').click()
    await expect(page.locator('#shop-1 button')).toHaveText('clicked 1')
    await page.locator('#box-1 button').click()
    await expect(page.locator('#box-1 button')).toHaveText('clicked 1')
  })

  test('a page that includes the files of sail build --prerender by URL: rendered when asked for, it hydrates', async ({
    page,
    request,
  }) => {
    const file = async (path: string) => {
      const response = await request.get(`${DEV}/${path}`)
      expect(response.status(), await response.text()).toBe(200)
      expect(response.headers()).toMatchObject({ 'cache-control': 'no-store', 'access-control-allow-origin': '*' })
      return response.text()
    }
    // vue-shop lists none: its `default`; react-app's list is a function's
    const shop = await file('vue-shop/prerendered/default.html')
    const box = await file('react-app/prerendered/boxed.html')
    expect(box).toContain('name="react-app" props="{&quot;title&quot;:&quot;Boxed&quot;}" loading="visible"')
    expect(JSON.parse(await file('react-app/prerendered/boxed.json'))).toMatchObject({
      islands: [{ app: 'react-app', id: 'box-1', attributes: { 'data-mariner-rendered': '' } }],
    })
    const missing = await request.get(`${DEV}/react-app/prerendered/default.html`)
    expect(missing.status()).toBe(404)
    expect(await missing.text()).toContain('react-app has no prerendered default')

    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await record(page)
    await page.context().grantPermissions(['local-network-access'])
    await page.route(`${HOST}/included`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><head><meta charset="utf-8"><script src="${DEV}/importmap.js"></script><script type="module" src="${DEV}/mariner-island.js"></script></head><body>${shop}${box}</body></html>`,
      }),
    )
    await page.goto(`${HOST}/included`)
    await mounted(page, 2)
    expect((await events(page)).map(({ type, island, hydrated }) => ({ type, island, hydrated }))).toEqual(
      expect.arrayContaining([
        { type: 'mariner-island:mount', island: 'vue-shop-default', hydrated: true },
        { type: 'mariner-island:mount', island: 'box-1', hydrated: true },
      ]),
    )
    expect(pageErrors).toEqual([])
    await expect(page.locator('#box-1 label')).toHaveText('Boxed inline cargo')
    await page.locator('#box-1 button').click()
    await expect(page.locator('#box-1 button')).toHaveText('clicked 1')
    await expect(page.locator('#vue-shop-default .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
  })

  test('a second call with the context runs no cargo and leaves out the head part it gave', async ({ request }) => {
    const first = await renderCall(request, { islands: [{ app: 'vue-shop', id: 's-1' }] })
    const second = await renderCall(request, {
      islands: [
        { app: 'vue-shop', id: 's-2' },
        { app: 'react-app', id: 'b-1' },
      ],
      context: first.context,
    })
    expect(runOf(second.islands[0].html)).toBe(runOf(first.islands[0].html))
    expect(second.head).not.toContain('data-mariner-css="vue-shop"')
    expect(second.head).not.toContain('data-app="vue-shop"')
    expect(second.head).toContain('data-mariner-css="react-app" data-mariner-dev')
    expect(second.head).toContain('data-app="react-app"')
    // Without it, a page view of its own: the cargo runs
    const third = await renderCall(request, { islands: [{ app: 'vue-shop' }] })
    expect(runOf(third.islands[0].html)).toBe(runOf(first.islands[0].html) + 1)
  })

  test("takes a call's cargo in place of a run, carries it in the context, refuses it for an app with no cargo", async ({
    request,
  }) => {
    const ran = runOf((await renderCall(request, { islands: [{ app: 'vue-shop' }] })).islands[0].html)
    const given = await renderCall(request, {
      islands: [
        { app: 'vue-shop', id: 'c-1', props: { name: 'Ada' } },
        { app: 'vue-broken', id: 'c-2' },
      ],
      cargo: { 'vue-shop': { greeting: 'call cargo', run: 0 }, 'vue-broken': { any: 1 } },
    })
    const [shop, broken] = given.islands
    expect(shop.html).toContain('call cargo Ada')
    expect(runOf(shop.html)).toBe(0)
    expect(given.head).toContain(
      '<script type="application/json" data-mariner="cargo" data-app="vue-shop">{"greeting":"call cargo","run":0}</script>',
    )
    // vue-broken has no cargo.ts: the island mounts in the browser, nothing embedded
    expect(broken).toMatchObject({ app: 'vue-broken', attributes: { src: `${DEV}/vue-broken/navigator.js` } })
    expect(broken.error).toMatch(/^vue-broken cannot take the call's cargo: it has no cargo; /)
    expect(broken.html).toBeUndefined()
    expect(given.head).not.toContain('data-app="vue-broken"')
    // The next call of the page view: the carried value, no run
    const next = await renderCall(request, { islands: [{ app: 'vue-shop', id: 'c-3' }], context: given.context })
    expect(next.islands[0].html).toContain('call cargo')

    // Streamed: the same value in the app's line
    const streamed = await request.post(RENDER, {
      headers: { accept: 'application/x-ndjson' },
      data: {
        islands: [{ app: 'vue-shop', id: 'c-s', props: { name: 'Bo' } }],
        cargo: { 'vue-shop': { greeting: 'streamed cargo', run: 0 } },
      },
    })
    const line = (await streamed.text())
      .split('\n')
      .filter(Boolean)
      .map((text) => JSON.parse(text) as { type: string; markup?: string })
      .find((part) => part.type === 'app')!
    expect(line.markup).toContain('streamed cargo Bo')
    expect(line.markup).toContain('data-app="vue-shop">{"greeting":"streamed cargo","run":0}</script>')

    // None of these ran the cargo: the next page view's run is the one after
    expect(runOf((await renderCall(request, { islands: [{ app: 'vue-shop' }] })).islands[0].html)).toBe(ran + 1)
  })

  test('answers as sail serve --render does: 405 for another method, 400 for a body it cannot take', async ({
    request,
  }) => {
    const get = await request.get(RENDER)
    expect(get.status()).toBe(405)
    expect(get.headers().allow).toBe('POST')
    // A Buffer: Playwright sends a string as JSON
    const notJson = await request.post(RENDER, {
      data: Buffer.from('{'),
      headers: { 'content-type': 'application/json' },
    })
    expect(notJson.status()).toBe(400)
    expect(((await notJson.json()) as { error: string }).error).toMatch(/^the body is not JSON/)
    const bad = await request.post(RENDER, { data: { islands: [{ props: {} }] } })
    expect(bad.status()).toBe(400)
    expect(await bad.json()).toEqual({ error: "islands[0]: { app, props?, id? } with the app's name" })
  })

  test('streams the call as NDJSON when asked: the start line, a line per app with its markup as it finishes, the end line', async ({
    request,
  }) => {
    const headers = { accept: 'application/x-ndjson' }
    const response = await request.post(RENDER, {
      headers,
      data: {
        islands: [
          { app: 'vue-shop', id: 'shop-s', props: { name: 'Ada' } },
          { app: 'react-app', id: 'box-s', props: { title: 'Box' } },
        ],
      },
    })
    expect(response.status(), await response.text()).toBe(200)
    expect(response.headers()['content-type']).toBe('application/x-ndjson; charset=utf-8')
    expect(response.headers()['cache-control']).toBe('no-store')
    const lines = (await response.text())
      .split('\n')
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as { type: string; app?: string; markup?: string; head: string } & RenderIslandsResult,
      )
    expect(lines.map((line) => line.type)).toEqual(['start', 'app', 'app', 'end'])
    // First, before any render: each app's CSS modules on its Vite server (dev-marked) and its navigator.js, in island
    // order; the app lines without them
    const start = lines.shift()!
    expect(start.head).toMatch(
      new RegExp(
        `^<link rel="stylesheet" href="${DEV}/vue-shop/App\\.vue\\?vue[^"]*lang\\.css" data-mariner-css="vue-shop" data-mariner-dev>\n` +
          `<link rel="modulepreload" href="${DEV}/vue-shop/navigator\\.js">\n` +
          `<link rel="stylesheet" href="${DEV}/react-app/style\\.css" data-mariner-css="react-app" data-mariner-dev>\n` +
          `<link rel="modulepreload" href="${DEV}/react-app/navigator\\.js">$`,
      ),
    )
    for (const line of lines.slice(0, 2)) expect(line.head).not.toContain('stylesheet')
    // In the order they finish: either
    expect(new Set(lines.slice(0, 2).map((line) => line.app))).toEqual(new Set(['react-app', 'vue-shop']))
    const shop = lines.find((line) => line.app === 'vue-shop')!
    expect(shop.islands[0]).toMatchObject({
      id: 'shop-s',
      attributes: { src: `${DEV}/vue-shop/navigator.js`, ssr: '' },
    })
    expect(shop.markup).toMatch(
      new RegExp(
        `^<template data-mariner-result="vue-shop">.*<template data-mariner-island="shop-s" src="${DEV}/vue-shop/navigator\\.js" ssr><div class="shop"`,
        's',
      ),
    )
    expect(shop.markup).toContain('runtime cargo Ada')
    expect(shop.markup).not.toContain('data-mariner-css')
    expect(shop.markup).toMatch(/<\/template><mariner-swap hidden><\/mariner-swap>$/)
    expect(lines.find((line) => line.app === 'react-app')!.markup).toContain('r-box-s-')
    const end = lines[2]
    expect(end).toMatchObject({ cacheControl: 'no-store', cookies: [] })
    expect(typeof end.context).toBe('string')

    // A streamed call names each island: the page's <mariner-island id stream>
    const nameless = await request.post(RENDER, { headers, data: { islands: [{ app: 'vue-shop' }] } })
    expect(nameless.status()).toBe(400)
    expect(nameless.headers()['content-type']).toContain('application/json')
    expect(((await nameless.json()) as { error: string }).error).toMatch(/^islands\[0\]\.id: a streamed call needs/)
  })
})

test.describe('server rendering in sail dev — the page endpoint', () => {
  /** A backend's page as its template writes it: the islands with `ssr`, their props, a fallback */
  const POSTED = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <script src="${DEV}/importmap.js"></script>
    <script type="module" src="${DEV}/mariner-island.js"></script>
  </head>
  <body>
    <mariner-island ssr id="shop-p" name="vue-shop" props='{"name":"Posted"}'><p>Loading vue-shop…</p></mariner-island>
    <mariner-island ssr id="box-p" name="react-app" props='{"title":"Box"}'><p>Loading react-app…</p></mariner-island>
    <mariner-island ssr id="broken-p" name="vue-broken"><p class="fallback">Loading vue-broken…</p></mariner-island>
  </body>
</html>`

  test('answers a posted page rendered whole, as sail serve --render does: it hydrates, the broken island mounts', async ({
    page,
    request,
  }) => {
    const response = await request.post(PAGE, {
      data: { html: POSTED, request: { url: `${HOST}/posted`, headers: {} }, headers: { vary: 'Accept-Encoding' } },
    })
    expect(response.status(), await response.text()).toBe(200)
    expect(response.headers()['cache-control']).toBe('no-store')
    expect(response.headers()['access-control-allow-origin']).toBeUndefined()
    const answer = (await response.json()) as PageAnswer
    // Runtime cargo: no-store, nothing to vary by
    expect(answer.headers).toEqual({ 'cache-control': 'no-store' })
    expect(answer.cookies).toEqual([])
    expect(answer.rendered).toBe(true)
    expect(answer.islands).toEqual([
      { app: 'vue-shop', id: 'shop-p' },
      { app: 'react-app', id: 'box-p' },
      { app: 'vue-broken', id: 'broken-p', error: 'vue-broken does not render on a server' },
    ])
    expect(answer.html).toContain(
      `<mariner-island ssr id="shop-p" name="vue-shop" props='{"name":"Posted"}' src="${DEV}/vue-shop/navigator.js"><div class="shop"`,
    )
    expect(answer.html).toContain(
      `<mariner-island id="broken-p" name="vue-broken" src="${DEV}/vue-broken/navigator.js"><p class="fallback">`,
    )
    expect(answer.html.indexOf('data-mariner-css="vue-shop" data-mariner-dev')).toBeLessThan(
      answer.html.indexOf('</head>'),
    )

    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await record(page)
    await page.context().grantPermissions(['local-network-access'])
    await page.route(`${HOST}/posted`, (route) => route.fulfill({ contentType: 'text/html', body: answer.html }))
    await page.goto(`${HOST}/posted`)
    await mounted(page, 3)
    const recorded = await events(page)
    expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
    expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
      expect.arrayContaining([
        { island: 'shop-p', hydrated: true },
        { island: 'box-p', hydrated: true },
        { island: 'broken-p', hydrated: undefined },
      ]),
    )
    expect(pageErrors).toEqual([])
    await expect(page.locator('#shop-p .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
    await expect(page.locator('#broken-p .broken')).toBeVisible()
    await page.locator('#shop-p button').click()
    await expect(page.locator('#shop-p button')).toHaveText('clicked 1')
  })

  for (const mode of ['buffered', 'in-order', 'any-order'] as const) {
    test(`answers a piped page ${mode}, the page raw both ways: it hydrates, the broken island mounts`, async ({
      page,
      request,
    }) => {
      const response = await request.post(PAGE, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Mariner-Url': `${HOST}/piped`,
          'Mariner-Stream': mode,
          'Mariner-Page-Vary': 'Accept-Encoding',
        },
        data: POSTED,
      })
      expect(response.status(), await response.text()).toBe(200)
      const headers = response.headers()
      expect(headers['content-type']).toBe('text/html; charset=utf-8')
      expect(headers['access-control-allow-origin']).toBeUndefined()
      // No releases in dev: no seed drawn
      expect(headers['set-cookie']).toBeUndefined()
      if (mode === 'buffered') {
        // Runtime cargo: no-store, the page's own Vary; the broken island named
        expect(headers['cache-control']).toBe('no-store')
        expect(headers.vary).toBe('Accept-Encoding')
        expect(JSON.parse(headers['mariner-island-errors']!)).toEqual([
          { app: 'vue-broken', id: 'broken-p', error: 'vue-broken does not render on a server' },
        ])
      } else {
        expect(headers['cache-control']).toBe('no-store, private')
        expect(headers['x-accel-buffering']).toBe('no')
        expect(headers['mariner-island-errors']).toBeUndefined()
      }
      const html = await response.text()
      expect(html.indexOf('data-mariner-css="vue-shop" data-mariner-dev')).toBeLessThan(html.indexOf('</body>'))

      const pageErrors: string[] = []
      page.on('pageerror', (error) => pageErrors.push(error.message))
      await record(page)
      await page.context().grantPermissions(['local-network-access'])
      await page.route(`${HOST}/piped`, (route) => route.fulfill({ contentType: 'text/html', body: html }))
      await page.goto(`${HOST}/piped`)
      await mounted(page, 3)
      const recorded = await events(page)
      expect(recorded.filter((event) => event.type !== 'mariner-island:mount')).toEqual([])
      expect(recorded.map(({ island, hydrated }) => ({ island, hydrated }))).toEqual(
        expect.arrayContaining([
          { island: 'shop-p', hydrated: true },
          { island: 'box-p', hydrated: true },
          { island: 'broken-p', hydrated: undefined },
        ]),
      )
      expect(pageErrors).toEqual([])
      await expect(page.locator('#shop-p .shop')).toHaveCSS('color', 'rgb(1, 2, 3)')
      await page.locator('#box-p button').click()
      await expect(page.locator('#box-p button')).toHaveText('clicked 1')
    })
  }

  test('its checks: 405 for another method, 400 for a page without a request', async ({ request }) => {
    const get = await request.get(PAGE)
    expect(get.status()).toBe(405)
    expect(get.headers().allow).toBe('POST')
    const bad = await request.post(PAGE, { data: { html: '<p></p>' } })
    expect(bad.status()).toBe(400)
    expect(((await bad.json()) as { error: string }).error).toMatch(/^request/)
    const piped = await request.post(PAGE, { headers: { 'Content-Type': 'text/html' }, data: '<p></p>' })
    expect(piped.status()).toBe(400)
    expect(((await piped.json()) as { error: string }).error).toMatch(/^Mariner-Url/)
  })
})
