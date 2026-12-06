import type { Page, Request } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import http from 'node:http'
import path from 'node:path'
import { canaryBucket } from '../src/server/releases/choice'
import { EDGE_E2E } from './edge-workspace'
import { test, expect } from './setup'

// Mariner's handler at the edge, in Chromium (e2e/edge-entry.ts, started by playwright.config.ts): a static
// server holds the dist dir (the origin, 4701), the handler reads it over fetch (the edge, 4702) and makes the
// release choice there: canary-app's v1 is a canary for 50% (v2 live), lib-app shares tiny-lib (v1 built with
// 1.2.3, v2 with 1.2.4). The host page is on another origin (a server of the test's own on port 4177), loading
// the apps from the edge as a site does: with the dir's importmap.js, or with the island runtime alone

const HOST = 'http://localhost:4177/'
const EDGE = `http://localhost:${EDGE_E2E.edgePort}`
const BASE = `${EDGE}/${EDGE_E2E.rootBase}`
const cli = path.resolve(import.meta.dirname, '../bin/index.mjs')

let host: http.Server
let body = ''

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${BASE}/canary-app/navigator.js`)
  if (!response.ok()) throw new Error(`${BASE} is not served: build mariner-fe (pnpm build in packages/mariner)`)
  host = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
    res.end(body)
  })
  await new Promise<void>((resolve) => host.listen(4177, 'localhost', resolve))
})

test.afterAll(async () => {
  await new Promise((resolve) => host.close(resolve))
})

/** The host page: the edge's importmap.js (unless `map: false`), the island runtime, the islands */
const open = async (page: Page, islands: string, { map = true, query = '' } = {}) => {
  body = `<!doctype html>
    <html><head><meta charset="utf-8" /><title>edge</title>
      ${map ? `<script src="${BASE}/importmap.js"></script>` : ''}
      <script type="module" src="${BASE}/mariner-island.js"></script>
    </head><body>${islands}</body></html>`
  await page.goto(`${HOST}${query}`)
}

/** What an island's app rendered */
const rendered = async (page: Page, island: string) => {
  const out = page.locator(`${island} pre`)
  await expect(out).toBeVisible({ timeout: 15000 })
  return JSON.parse((await out.textContent())!) as { code: string; tiny?: string }
}

/** The requests of the page whose path ends with `suffix` */
const requestsEnding = (page: Page, suffix: string) => {
  const requests: Request[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith(suffix)) requests.push(request)
  })
  return requests
}

/** A seed whose bucket for the app is inside (or outside) a 50% canary */
const seedIn = (app: string, inside: boolean) => {
  for (let i = 0; ; i++) if (canaryBucket(`e2e-${i}`, app) < 50 === inside) return `e2e-${i}`
}

/** `sail …` in the edge's workspace: what changes the dir the origin serves */
const sail = (...args: string[]) => {
  const result = spawnSync(process.execPath, [cli, ...args, '--rootBase', EDGE_E2E.rootBase], {
    cwd: EDGE_E2E.workspace,
    encoding: 'utf-8',
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  })
  if (result.status !== 0) throw new Error(`sail ${args.join(' ')} failed:\n${result.stderr}`)
}

const CANARY = '<mariner-island id="canary" name="canary-app"></mariner-island>'

test.describe('the edge: a handler over a static origin', () => {
  test('gives a canary to its share by the seed cookie, and an override over it (?mariner=)', async ({
    page,
    context,
  }) => {
    for (const [inside, release] of [
      [true, 'v1'],
      [false, 'v2'],
    ] as const) {
      await context.clearCookies()
      await context.addCookies([{ name: 'mariner_seed', value: seedIn('canary-app', inside), url: `${EDGE}/` }])
      await open(page, CANARY)
      expect((await rendered(page, '#canary')).code).toBe(release)
    }
    // A browser without a seed gets one from the map (a classic script sends and keeps cookies), and keeps its side
    await context.clearCookies()
    await open(page, CANARY)
    const first = (await rendered(page, '#canary')).code
    const seed = (await context.cookies(`${BASE}/`)).find((cookie) => cookie.name === 'mariner_seed')!.value
    expect(first).toBe(canaryBucket(seed, 'canary-app') < 50 ? 'v1' : 'v2')
    await page.reload()
    expect((await rendered(page, '#canary')).code).toBe(first)

    // ?mariner= picks a release whatever the side (the map carries them: --overrides)
    const other = first === 'v1' ? 'v2' : 'v1'
    await open(page, CANARY, { query: `?mariner=canary-app@${other}` })
    expect((await rendered(page, '#canary')).code).toBe(other)
  })

  test('the override endpoint sets the cookie the edge reads for the map', async ({ page, context }) => {
    await context.clearCookies()
    await context.addCookies([{ name: 'mariner_seed', value: seedIn('canary-app', false), url: `${EDGE}/` }])
    await page.goto(`${BASE}/_mariner/override?canary-app=v1`)
    await expect(page.locator('body')).toContainText('canary-app')
    await open(page, CANARY)
    expect((await rendered(page, '#canary')).code).toBe('v1')
    await page.goto(`${BASE}/_mariner/override?clear`)
  })
})

test.describe('an island page without importmap.js', () => {
  test('asks the edge for its release choice once per load, with credentials, and keeps its canary side', async ({
    page,
    context,
  }) => {
    for (const [inside, release] of [
      [true, 'v1'],
      [false, 'v2'],
    ] as const) {
      await context.clearCookies()
      await context.addCookies([{ name: 'mariner_seed', value: seedIn('canary-app', inside), url: `${EDGE}/` }])
      const choices = requestsEnding(page, '/_mariner/choice')
      await open(page, `${CANARY}<mariner-island id="again" name="canary-app"></mariner-island>`, { map: false })
      expect((await rendered(page, '#canary')).code).toBe(release)
      expect((await rendered(page, '#again')).code).toBe(release)
      expect(choices).toHaveLength(1)
      expect((await choices[0].allHeaders()).cookie).toContain(`mariner_seed=${seedIn('canary-app', inside)}`)
      page.removeAllListeners('request')
    }

    // A first visit: the choice draws the seed (its cookie set on the credentialed response), and every load after
    // it lands on the same side
    await context.clearCookies()
    await open(page, CANARY, { map: false })
    const first = (await rendered(page, '#canary')).code
    const seed = (await context.cookies(`${BASE}/`)).find((cookie) => cookie.name === 'mariner_seed')!.value
    expect(first).toBe(canaryBucket(seed, 'canary-app') < 50 ? 'v1' : 'v2')
    for (let load = 0; load < 3; load++) {
      await page.reload()
      expect((await rendered(page, '#canary')).code).toBe(first)
    }
  })
})

test.describe('a release of a shared package', () => {
  test('sail rollback of the package changes what the page runs; sail promote puts it back', async ({ page }) => {
    const LIB = '<mariner-island id="lib" name="lib-app"></mariner-island>'
    for (const map of [true, false]) {
      await open(page, LIB, { map })
      expect(await rendered(page, '#lib')).toEqual({ code: 'v2', tiny: '1.2.4' })
    }
    sail('rollback', 'tiny-lib@1')
    try {
      for (const map of [true, false]) {
        await open(page, LIB, { map })
        expect(await rendered(page, '#lib')).toEqual({ code: 'v2', tiny: '1.2.3' })
      }
    } finally {
      sail('promote', 'tiny-lib@1', 'v2')
    }
    await open(page, LIB)
    expect(await rendered(page, '#lib')).toEqual({ code: 'v2', tiny: '1.2.4' })
  })
})
