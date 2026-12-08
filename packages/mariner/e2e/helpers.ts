/**
 * Shared HTML templates and helpers for E2E tests.
 *
 * Eliminates duplication of Vue importmaps, the dev import map's tag,
 * and app mount boilerplate across test files.
 */

import path from 'node:path'
import type { APIRequestContext, Page, TestInfo } from '@playwright/test'

/**
 * Code of a built navigator. A linked build's navigator.js is the code; an `--import-map` build's is a
 * stable pointer (`export * from "./navigator-<hash>.js"`), followed to the module with the code.
 * Dev-server navigators are returned as they are.
 */
export const fetchNavigatorCode = async (request: APIRequestContext, url: string) => {
  const code = await (await request.get(url)).text()
  const target = /^export \* from "\.\/(navigator-[\w-]+\.js)"/.exec(code)?.[1]
  return target ? (await request.get(url.replace(/navigator\.js$/, target))).text() : code
}

export const VUE_IMPORTMAP = `
  <script type="importmap">
    { "imports": { "vue": "https://unpkg.com/vue@3/dist/vue.esm-browser.js" } }
  </script>
`

/**
 * `sail dev`'s `importmap.js`, as a host page loads it: a classic script, first. It adds the dev import
 * map (`navigator:app1`) and React Fast Refresh's preamble, which React apps need in dev
 */
export const devClient = (devUrl: string) => `
  <script src="${devUrl}/importmap.js"></script>
`

type MountEntry = {
  id: string
  url: string
  /** 'react' adds the dev importmap.js (React's refresh preamble, in dev); default 'vue' adds the Vue import map */
  type?: 'vue' | 'react'
  /** The props passed to `mount('#id', props)` */
  props?: Record<string, unknown>
}

/**
 * Generates HTML that mounts one or more navigators (contract v2: `mount('#id', props)` returns
 * `{ update, unmount }`). Each handle is `window.mounted[id]`. Includes the Vue importmap, and for a
 * React mount the dev `importmap.js` of `devUrl` (its preamble), based on the mount types.
 */
export const mountPage = (mounts: MountEntry[], options?: { devUrl?: string }) => {
  const hasVue = mounts.some((m) => m.type !== 'react')
  const hasReact = mounts.some((m) => m.type === 'react')

  const divs = mounts.map((m) => `<div id="${m.id}"></div>`).join('\n      ')

  const imports = mounts.map((m) => `import('${m.url}')`).join(',\n          ')

  const destructure = mounts.map((_, i) => `{ navigator: nav${i} }`).join(', ')

  const mountCalls = mounts
    .map((m, i) => {
      const props = m.props ? `, ${JSON.stringify(m.props)}` : ''
      return `window.mounted['${m.id}'] = nav${i}.mount('#${m.id}'${props})`
    })
    .join('\n        ')

  return `
      ${hasVue ? VUE_IMPORTMAP : ''}
      ${hasReact && options?.devUrl ? devClient(options.devUrl) : ''}
      ${divs}
      <script type="module">
        window.mounted = {}
        const [${destructure}] = await Promise.all([
          ${imports},
        ])
        ${mountCalls}
      </script>
    `
}

/**
 * A page with `<mariner-island>` elements: the runtime from `islandUrl` (a module script), and `body`
 * (the islands and anything else) after it, in a `<main>`: the playground apps' CSS makes the body a
 * centering flex row once one mounts, and one block container keeps the islands in a column (where
 * `loading="visible"` is below the fold). With `devUrl`, the dev `importmap.js` first (React's preamble)
 */
export const islandPage = (islandUrl: string, body: string, options?: { devUrl?: string }) => `
      ${options?.devUrl ? devClient(options.devUrl) : ''}
      <script type="module" src="${islandUrl}"></script>
      <main style="width: 100%">${body}</main>
    `

/**
 * Generates HTML that imports a module and writes the result to #result.
 * Used for testing module exports without mounting.
 */
export const probePage = (preamble: string, url: string, evalFn: string) => `
      ${preamble}
      <div id="result"></div>
      <script type="module">
        try {
          const mod = await import('${url}')
          document.getElementById('result').textContent = ${evalFn}
        } catch(e) {
          document.getElementById('result').textContent = 'ERROR:' + e.message
        }
      </script>
    `

/**
 * Screenshot page layout styles. The root's background too, over the apps' `:root` light-scheme white,
 * so a full-page shot taller than the body stays dark. The apps' CSS makes the body a flex row centering
 * its sections in one viewport's height: `safe center` puts a taller section (tailwind-vue's
 * `min-h-screen` app under its label) at the top instead of pushing its label above the page, where a
 * full-page shot cannot reach it. These rules are in the head before the apps' styles, hence `html body`
 */
export const SCREENSHOT_STYLES = `
  <style>
    html:root { background: #242424; }
    html body { align-items: safe center; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #242424; color: #fff; }
    .app-section { padding: 2rem; border-bottom: 1px solid #333; }
    .app-label { font-size: 0.75rem; color: #888; text-transform: uppercase; letter-spacing: 0.1em; margin-bottom: 1rem; }
  </style>
`

/** Where the screenshots are kept: tracked in git, so a change to the page shows as a diff of its image */
export const SCREENSHOTS_DIR = path.join(import.meta.dirname, 'screenshots')

/**
 * A full-page screenshot for people to look at, written to `e2e/screenshots/{name}.jpeg` (tracked) and
 * attached to the test, so the HTML report shows it too. Never compared (no `toHaveScreenshot`): a
 * change is reviewed in the git diff. Deterministic, so a run rewrites the file only when the page
 * changed: taken once the fonts and images are loaded, with animations stopped (React's spinning logo)
 * and no caret, over the fixed background of `SCREENSHOT_STYLES`. The composited layers are drawn
 * again where they end up: a layer (the logos' `will-change: filter`) keeps the raster of where it was
 * first drawn, and on a busy machine (the whole suite in parallel) that is a layout on the way, a
 * subpixel off (app3's Vite logo sits on a half pixel), so the same page gave two images.
 * `style`: CSS applied for the shot only (in place before the layers are drawn again, removed after), to draw what
 * differs from run to run (a time, a duration) the same every time.
 */
export const pageScreenshot = async (page: Page, testInfo: TestInfo, name: string, options?: { style?: string }) => {
  await page.evaluate(async (css) => {
    if (css) {
      const shot = document.createElement('style')
      shot.dataset.screenshot = ''
      shot.textContent = css
      document.head.append(shot)
    }
    await document.fonts.ready
    await Promise.all(
      [...document.images].filter((image) => !image.complete).map((image) => image.decode().catch(() => undefined)),
    )
    const style = document.createElement('style')
    style.textContent = '* { will-change: auto !important; }'
    document.head.append(style)
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
    style.remove()
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
  }, options?.style)
  const file = path.join(SCREENSHOTS_DIR, `${name}.jpeg`)
  await page.screenshot({
    path: file,
    type: 'jpeg',
    quality: 90,
    fullPage: true,
    animations: 'disabled',
    caret: 'hide',
  })
  if (options?.style) await page.evaluate(() => document.querySelector('style[data-screenshot]')?.remove())
  await testInfo.attach(`${name}.jpeg`, { path: file, contentType: 'image/jpeg' })
}
