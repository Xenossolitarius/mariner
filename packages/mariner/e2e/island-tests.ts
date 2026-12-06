import type { Page } from '@playwright/test'
import { test, expect } from './setup'
import { islandPage } from './helpers'

/**
 * The `<mariner-island>` tests, run against each server that serves the runtime: the dev server
 * (`dev-server.e2e.ts`), a linked build (`dist/`) and an `--import-map` build (`dist/live`)
 * (`built-client.e2e.ts`). Every page loads the runtime from `island` with one module script; an
 * island's `name` resolves next to it (`{dir of island}/{name}/navigator.js`)
 */
export type IslandTarget = {
  /** What the tests are named after */
  label: string
  /** The server's origin: each test page is routed there, so it is a same-origin page */
  origin: string
  /** The runtime's URL: `{origin}/{rootBase}/mariner-island.js` */
  island: string
  /** The dev server's URL: its importmap.js (React's refresh preamble) loads first, before a React app does */
  devUrl?: string
}

/** A host page on another origin, where nothing is served (as the cross-origin navigator tests) */
const OTHER_ORIGIN = 'http://localhost:4174'

/**
 * Where the page records what the islands dispatch, what the adapters report (`mariner:error`) and the
 * performance measures, before any island loads (a classic script runs at once)
 */
const RECORDER = `<script>
  window.islandEvents = []
  for (const type of ['mariner-island:mount', 'mariner-island:error']) {
    document.addEventListener(type, (event) =>
      window.islandEvents.push({ type, name: event.detail.name, src: event.detail.src, phase: event.detail.phase }),
    )
  }
  window.appErrors = []
  document.addEventListener('mariner:error', (event) =>
    window.appErrors.push(event.detail.app + ' ' + event.detail.phase + ' #' + event.detail.instance),
  )
  window.measures = []
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) window.measures.push(entry.name)
  }).observe({ type: 'measure', buffered: true })
</script>`

type RecordedEvent = { type: string; name: string; src: string; phase?: string }

const islandEvents = (page: Page) =>
  page.evaluate(() => (window as unknown as { islandEvents: RecordedEvent[] }).islandEvents)

/** What the adapters reported: `{app} {phase} #{instance}` */
const appErrors = (page: Page) => page.evaluate(() => (window as unknown as { appErrors: string[] }).appErrors)

/** The names of the performance measures a PerformanceObserver saw */
const measureNames = (page: Page) => page.evaluate(() => (window as unknown as { measures: string[] }).measures)

/** The uncaught errors of a page */
const pageErrors = (page: Page) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

/** The requests of a page whose path ends with `suffix` */
const requestsEnding = (page: Page, suffix: string) => {
  const urls: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith(suffix)) urls.push(request.url())
  })
  return urls
}

/** The app's local counter (app1's HelloWorld and app3 both have one: `count is N`) */
const counter = (page: Page, island: string) => page.locator(island).getByRole('button', { name: /^count is/ })

export const islandTests = (target: IslandTarget) => {
  const open = async (page: Page, body: string, origin = target.origin) => {
    const url = `${origin}/__islands.html`
    const html = `<!doctype html>
      <html>
        <head><meta charset="utf-8" /><title>islands</title></head>
        <body>
          ${RECORDER}
          ${islandPage(target.island, body, { devUrl: target.devUrl })}
        </body>
      </html>`
    // Chromium takes a routed page for a public one, and asks before it reaches localhost by another
    // origin (the dev server's HMR WebSocket, or every request of a page on OTHER_ORIGIN): granted
    await page.context().grantPermissions(['local-network-access'])
    await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body: html }))
    await page.goto(url)
  }

  test.describe(`<mariner-island> — ${target.label}`, () => {
    test.beforeAll(async ({ request }) => {
      const response = await request.get(target.island)
      if (!response.ok()) {
        throw new Error(
          `${target.island} is not served (${response.status()}): build mariner-fe (pnpm build in packages/mariner), and for a build run sail build first`,
        )
      }
      expect(response.headers()['content-type']).toContain('javascript')
    })

    test('Vue and React islands mount their apps in place of the fallback', async ({ page }) => {
      const errors = pageErrors(page)
      await open(
        page,
        `<mariner-island id="vue" name="app1" props='{"title":"Island app1"}'><p class="fallback">Loading app1</p></mariner-island>
         <mariner-island id="react" name="app3" props='{"title":"Island app3"}'><p class="fallback">Loading app3</p></mariner-island>`,
      )

      await expect(page.locator('#vue').getByText('Island app1', { exact: true })).toBeVisible({ timeout: 15000 })
      await expect(page.locator('#react h1')).toHaveText('Island app3', { timeout: 15000 })
      await expect(page.locator('.fallback')).toHaveCount(0)

      const events = await islandEvents(page)
      expect(events.map(({ type, name }) => `${type} ${name}`).sort()).toEqual([
        'mariner-island:mount app1',
        'mariner-island:mount app3',
      ])
      expect(events.find((event) => event.name === 'app1')?.src).toBe(new URL('app1/navigator.js', target.island).href)
      expect(errors).toEqual([])
    })

    test('props from a JSON script child (as a template writes them), unless a props attribute gives them', async ({
      page,
    }) => {
      const errors = pageErrors(page)
      await open(
        page,
        `<mariner-island id="vue" name="app1"><script type="application/json">{"title":"Script \\u003C/b\\u003E app1"}</script><p class="fallback">Loading app1</p></mariner-island>
         <mariner-island id="react" name="app3" props='{"title":"Attribute app3"}'><script type="application/json">{"title":"Script app3"}</script></mariner-island>`,
      )

      await expect(page.locator('#vue').getByText('Script </b> app1', { exact: true })).toBeVisible({ timeout: 15000 })
      await expect(page.locator('#react h1')).toHaveText('Attribute app3', { timeout: 15000 })
      expect(
        await page.locator('#vue').evaluate((island) => (island as HTMLElement & { props: object }).props),
      ).toEqual({
        title: 'Script </b> app1',
      })
      expect(errors).toEqual([])
    })

    test('props-from: islands share a JSON script elsewhere on the page, and follow its text', async ({ page }) => {
      const errors = pageErrors(page)
      await open(
        page,
        `<mariner-island id="vue" name="app1" props-from="shared-props"><p class="fallback">Loading app1</p></mariner-island>
         <mariner-island id="react" name="app3" props-from="shared-props"></mariner-island>
         <mariner-island id="own" name="app3" props-from="shared-props" props='{"title":"Own app3"}'></mariner-island>
         <mariner-island id="missing" name="app1" props-from="later-props"><p class="fallback">No props for app1</p></mariner-island>
         <script type="application/json" id="shared-props">{"title":"Shared"}</script>`,
      )

      // The script comes after the islands in the document: read once it is parsed
      await expect(page.locator('#vue').getByText('Shared', { exact: true })).toBeVisible({ timeout: 15000 })
      await expect(page.locator('#react h1')).toHaveText('Shared', { timeout: 15000 })
      // The props attribute wins over props-from
      await expect(page.locator('#own h1')).toHaveText('Own app3', { timeout: 15000 })
      // No such script: a props error, the fallback stays, nothing loads
      await expect(page.locator('#missing .fallback')).toBeVisible()
      await expect
        .poll(async () =>
          (await islandEvents(page))
            .filter((event) => event.type === 'mariner-island:error')
            .map(({ name, phase }) => `${name} ${phase}`),
        )
        .toEqual(['app1 props'])

      await counter(page, '#vue').click()
      await counter(page, '#react').click()
      await page.evaluate(() => {
        for (const button of document.querySelectorAll('mariner-island button')) button.setAttribute('data-kept', '')
      })

      // A change to the script's text updates every island that reads it, and keeps their state
      await page.evaluate(() => {
        document.getElementById('shared-props')!.textContent = JSON.stringify({ title: 'Changed' })
      })
      await expect(page.locator('#vue').getByText('Changed', { exact: true })).toBeVisible()
      await expect(page.locator('#react h1')).toHaveText('Changed')
      await expect(page.locator('#own h1')).toHaveText('Own app3')
      await expect(counter(page, '#vue')).toHaveText('count is 1')
      await expect(counter(page, '#react')).toHaveText('count is 1')
      await expect(counter(page, '#vue')).toHaveAttribute('data-kept', '')
      await expect(counter(page, '#react')).toHaveAttribute('data-kept', '')

      // Not JSON: a props error for each, and the apps keep what they had
      await page.evaluate(() => {
        document.getElementById('shared-props')!.textContent = '{ "title": '
      })
      await expect
        .poll(async () =>
          (await islandEvents(page))
            .filter((event) => event.type === 'mariner-island:error')
            .map(({ name, phase }) => `${name} ${phase}`)
            .sort(),
        )
        .toEqual(['app1 props', 'app1 props', 'app3 props'])
      await expect(page.locator('#react h1')).toHaveText('Changed')

      // The missing script added later: setting props-from again reads it and mounts the app
      await page.evaluate(() => {
        const script = document.createElement('script')
        script.type = 'application/json'
        script.id = 'later-props'
        script.textContent = JSON.stringify({ title: 'Found later' })
        document.body.append(script)
        document.querySelector('#missing')!.setAttribute('props-from', 'later-props')
      })
      await expect(page.locator('#missing').getByText('Found later', { exact: true })).toBeVisible({ timeout: 15000 })
      expect((await islandEvents(page)).filter((event) => event.type === 'mariner-island:mount')).toHaveLength(4)
      expect(errors).toEqual([])
    })

    test('two islands of one app are two instances, each with its own state, from one import', async ({ page }) => {
      const errors = pageErrors(page)
      const app1Navigators = requestsEnding(page, '/app1/navigator.js')
      await open(
        page,
        `<mariner-island id="one" name="app1" props='{"title":"First"}'></mariner-island>
         <mariner-island id="two" name="app1" props='{"title":"Second"}'></mariner-island>
         <mariner-island id="r1" name="app3"></mariner-island>
         <mariner-island id="r2" name="app3"></mariner-island>`,
      )

      await expect(page.locator('#one').getByText('First', { exact: true })).toBeVisible({ timeout: 15000 })
      await expect(page.locator('#two').getByText('Second', { exact: true })).toBeVisible()
      await expect(counter(page, '#r2')).toHaveText('count is 0', { timeout: 15000 })

      await counter(page, '#one').click()
      await counter(page, '#one').click()
      await counter(page, '#r2').click()

      await expect(counter(page, '#one')).toHaveText('count is 2')
      await expect(counter(page, '#two')).toHaveText('count is 0')
      await expect(counter(page, '#r1')).toHaveText('count is 0')
      await expect(counter(page, '#r2')).toHaveText('count is 1')
      expect(app1Navigators).toHaveLength(1)
      expect(errors).toEqual([])
    })

    test('a props change (attribute or property) re-renders the app and keeps its state', async ({ page }) => {
      const errors = pageErrors(page)
      await open(
        page,
        `<mariner-island id="vue" name="app1" props='{"title":"Before"}'></mariner-island>
         <mariner-island id="react" name="app3" props='{"title":"Before"}'></mariner-island>`,
      )
      await expect(page.locator('#vue').getByText('Before', { exact: true })).toBeVisible({ timeout: 15000 })
      await expect(page.locator('#react h1')).toHaveText('Before', { timeout: 15000 })

      await counter(page, '#vue').click()
      await counter(page, '#react').click()
      // A mark on each button: a remount would render new buttons without it
      await page.evaluate(() => {
        for (const button of document.querySelectorAll('mariner-island button')) button.setAttribute('data-kept', '')
      })

      await page.evaluate(() => {
        document.querySelector('#vue')!.setAttribute('props', JSON.stringify({ title: 'After' }))
        document.querySelector('#react')!.setAttribute('props', JSON.stringify({ title: 'After' }))
      })
      await expect(page.locator('#vue').getByText('After', { exact: true })).toBeVisible()
      await expect(page.locator('#react h1')).toHaveText('After')
      await expect(counter(page, '#vue')).toHaveText('count is 1')
      await expect(counter(page, '#react')).toHaveText('count is 1')

      // The property takes any object; props replace the old ones as a whole (no title: the app's own)
      await page.evaluate(() => {
        ;(document.querySelector('#react') as HTMLElement & { props: object }).props = {}
      })
      await expect(page.locator('#react h1')).toHaveText('Vite + React')
      await expect(counter(page, '#react')).toHaveText('count is 1')

      await expect(counter(page, '#vue')).toHaveAttribute('data-kept', '')
      await expect(counter(page, '#react')).toHaveAttribute('data-kept', '')
      expect((await islandEvents(page)).filter((event) => event.type === 'mariner-island:mount')).toHaveLength(2)
      expect(errors).toEqual([])
    })

    test('removing an island unmounts its app; a move does not, and putting it back mounts it again', async ({
      page,
    }) => {
      const errors = pageErrors(page)
      await open(
        page,
        `<div id="first"><mariner-island id="vue" name="app1"><p class="fallback">Loading app1</p></mariner-island></div>
         <div id="second"></div>
         <mariner-island id="react" name="app3"></mariner-island>`,
      )
      await expect(counter(page, '#vue')).toBeVisible({ timeout: 15000 })
      await expect(counter(page, '#react')).toBeVisible({ timeout: 15000 })
      await counter(page, '#vue').click()

      // Moved within one task: the same app, with its state
      await page.evaluate(() => document.querySelector('#second')!.append(document.querySelector('#vue')!))
      await expect(page.locator('#second #vue')).toHaveCount(1)
      await expect(counter(page, '#vue')).toHaveText('count is 1')

      // Removed: the apps unmount, so the detached elements are empty
      await page.evaluate(() => {
        const removed = [document.querySelector('#vue')!, document.querySelector('#react')!]
        ;(window as unknown as { removed: Element[] }).removed = removed
        for (const island of removed) island.remove()
      })
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as unknown as { removed: Element[] }).removed.map((island) => island.childElementCount),
          ),
        )
        .toEqual([0, 0])

      // Put back: the fallback shows again, then a new app, with new state
      await page.evaluate(() => document.body.append((window as unknown as { removed: Element[] }).removed[0]))
      await expect(counter(page, '#vue')).toHaveText('count is 0', { timeout: 15000 })
      await expect(page.locator('.fallback')).toHaveCount(0)
      expect((await islandEvents(page)).filter((event) => event.type === 'mariner-island:mount')).toHaveLength(3)
      expect(errors).toEqual([])
    })

    test('loading="visible" imports and mounts the app only once it scrolls into view', async ({ page }) => {
      const errors = pageErrors(page)
      const app2Navigators = requestsEnding(page, '/app2/navigator.js')
      await open(
        page,
        `<mariner-island id="near" name="app1"></mariner-island>
         <div style="height: 3000px"></div>
         <mariner-island id="far" name="app2" loading="visible"><p class="fallback">app2 loads in view</p></mariner-island>`,
      )
      await expect(counter(page, '#near')).toBeVisible({ timeout: 15000 })
      // Two frames: an IntersectionObserver reports its first entries with the next rendering
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))),
      )
      expect(app2Navigators).toEqual([])
      await expect(page.locator('#far .fallback')).toHaveCount(1)

      await page.locator('#far').scrollIntoViewIfNeeded()
      await expect(page.locator('#far').getByText('APP 2', { exact: true })).toBeVisible({ timeout: 15000 })
      await expect(page.locator('#far .fallback')).toHaveCount(0)
      expect(app2Navigators).toHaveLength(1)
      expect(errors).toEqual([])
    })

    test('an app that fails to render shows its fallback, reports it, and the page goes on', async ({ page }) => {
      const errors = pageErrors(page)
      // An object is no React child: app3 fails its first render with it as its title
      await open(
        page,
        `<mariner-island id="broken" name="app3" props='{"title":{}}'><p class="fallback">app3 is unavailable</p></mariner-island>
         <mariner-island id="vue" name="app1"></mariner-island>
         <div id="vue-slot"><p class="fallback">app1 is unavailable</p></div>
         <div id="react-slot"><p class="fallback">app3 is unavailable</p></div>`,
      )
      await expect(counter(page, '#vue')).toBeVisible({ timeout: 15000 })
      await expect
        .poll(() => islandEvents(page))
        .toContainEqual(expect.objectContaining({ type: 'mariner-island:error', name: 'app3', phase: 'mount' }))
      await expect(page.locator('#broken .fallback')).toHaveText('app3 is unavailable')
      expect(await appErrors(page)).toContain('app3 mount #1')
      // React renders after mount() returned: the island waited for its first commit, so app3 never mounted
      expect((await islandEvents(page)).filter((event) => event.name === 'app3').map((event) => event.type)).toEqual([
        'mariner-island:error',
      ])

      // The same from JavaScript: ready says the React app did not mount, and the fallback is back
      const react = await page.evaluate(async (island) => {
        const { mountIsland } = (await import(island)) as typeof import('../src/island')
        const result = await mountIsland('#react-slot', { name: 'app3', props: { title: {} } }).ready
        return result.mounted ? 'mounted' : result.phase
      }, target.island)
      expect(react).toBe('mount')
      await expect(page.locator('#react-slot .fallback')).toHaveText('app3 is unavailable')
      expect(await appErrors(page)).toContain('app3 mount #2')

      // Vue: a title whose toString throws fails the render (mountIsland: from JavaScript, never throwing)
      const result = await page.evaluate(async (island) => {
        const { mountIsland } = (await import(island)) as typeof import('../src/island')
        const title = {
          toString() {
            throw new Error('no title')
          },
        }
        return (await mountIsland('#vue-slot', { name: 'app1', props: { title } }).ready).mounted
      }, target.island)
      expect(result).toBe(false)
      await expect(page.locator('#vue-slot .fallback')).toHaveText('app1 is unavailable')
      expect(await appErrors(page)).toContain('app1 mount #2')

      // The other app on the page works on
      await counter(page, '#vue').click()
      await expect(counter(page, '#vue')).toHaveText('count is 1')
      expect(errors).toEqual([])
    })

    test('mountIsland never throws: no target, a missing app, a mounted one', async ({ page }) => {
      const errors = pageErrors(page)
      await open(page, `<div id="missing"><p>no such app</p></div><div id="slot"></div>`)

      const results = await page.evaluate(async (island) => {
        const { mountIsland } = (await import(island)) as typeof import('../src/island')
        const nowhere = mountIsland('#nowhere', { name: 'app1' })
        const missing = mountIsland('#missing', { name: 'no-such-app', timeout: 10000 })
        const mounted = mountIsland('#slot', { name: 'app1', props: { title: 'Programmatic' }, fallback: 'Loading' })
        const outcome = await Promise.all([nowhere.ready, missing.ready, mounted.ready])
        mounted.update({ title: 'Updated' })
        return outcome.map((result) => (result.mounted ? 'mounted' : result.phase))
      }, target.island)

      expect(results).toEqual(['target', 'import', 'mounted'])
      await expect(page.locator('#missing')).toHaveText('no such app')
      await expect(page.locator('#slot').getByText('Updated', { exact: true })).toBeVisible()
      expect(errors).toEqual([])
    })

    test('measures each app: import, mount and update, as a PerformanceObserver sees them', async ({ page }) => {
      const errors = pageErrors(page)
      await open(
        page,
        `<mariner-island id="vue" name="app1"></mariner-island>
         <mariner-island id="react" name="app3"></mariner-island>`,
      )
      await expect(counter(page, '#vue')).toBeVisible({ timeout: 15000 })
      await expect(counter(page, '#react')).toBeVisible({ timeout: 15000 })
      await page.evaluate(() => {
        document.querySelector('#vue')!.setAttribute('props', JSON.stringify({ title: 'Measured' }))
        document.querySelector('#react')!.setAttribute('props', JSON.stringify({ title: 'Measured' }))
      })
      await expect(page.locator('#react h1')).toHaveText('Measured')

      // Mariner's own (React's development build measures its components too)
      await expect
        .poll(async () => [...new Set(await measureNames(page))].filter((name) => name.startsWith('mariner:')).sort())
        .toEqual([
          'mariner:app1:import',
          'mariner:app1:mount',
          'mariner:app1:update',
          'mariner:app3:import',
          'mariner:app3:mount',
          'mariner:app3:update',
        ])
      const detail = await page.evaluate(
        () => (performance.getEntriesByName('mariner:app3:mount')[0] as PerformanceMeasure).detail as unknown,
      )
      // The island's id: the preview panel finds the instance's times by it
      expect(detail).toEqual({ app: 'app3', instance: 1, id: 'react' })
      const imported = await page.evaluate(
        () => (performance.getEntriesByName('mariner:app3:import')[0] as PerformanceMeasure).detail as unknown,
      )
      expect(imported).toMatchObject({ id: 'react' })
      expect(errors).toEqual([])
    })

    test('a page on another origin loads the runtime and its islands by full URL', async ({ page }) => {
      const errors = pageErrors(page)
      await open(
        page,
        `<mariner-island id="vue" name="app1" props='{"title":"Cross-origin"}'><p class="fallback">Loading</p></mariner-island>`,
        OTHER_ORIGIN,
      )

      await expect(page.locator('#vue').getByText('Cross-origin', { exact: true })).toBeVisible({ timeout: 15000 })
      await expect(page.locator('.fallback')).toHaveCount(0)
      expect(page.url()).toBe(`${OTHER_ORIGIN}/__islands.html`)
      expect(errors).toEqual([])
    })
  })
}
