// Server rendering's constants (experimental). A module of its own, not re-exported by `constants/index.ts`: the CLI's
// startup code never loads it (its size is checked), only the builds, the servers and the render service do

/**
 * Server rendering (experimental): what a page carries for an app the server rendered. Its cargo, once per app in the
 * head (`<script type="application/json" data-mariner="cargo" data-app="{app}">`), which the app's browser build of an
 * `ssr` app reads before its mode's delivery. Or, where React makes it in the browser under Trusted Types (a client
 * navigation of `mariner-fe/next`: React creates a script through `innerHTML`, a sink the page's policy refuses), a
 * `<template data-mariner="cargo" data-app="{app}" data-json="…">`, its JSON in an attribute
 */
export const EMBEDDED_CARGO = { attribute: 'data-mariner', value: 'cargo', app: 'data-app', json: 'data-json' } as const

/**
 * Server rendering (experimental): an app's Lighthouse state, in the head (`<script type="application/json"
 * data-mariner="lighthouse" data-app="{app}">`, JSON `{ state?, seen? }`): the beacons its renders wrote, which the
 * page's Lighthouse starts from, and what its islands read that the page may hold at another value
 * (`lighthouse/exports.ts` `LIGHTHOUSE_STATE_SCRIPT`, the selector the core reads)
 */
export const EMBEDDED_STATE = { attribute: 'data-mariner', value: 'lighthouse', app: 'data-app' } as const

/**
 * Server rendering (experimental): an app's Pinia state, in the head (`<script type="application/json"
 * data-mariner="pinia" data-app="{app}">`, JSON: store id → its state), what its stores held after its islands rendered
 * (a pinia per page view: `navigator/vue-page-view.ts`). The Vue adapter's `hydrate` gives the app's pinia the stores
 * it does not hold yet before it mounts (`navigator/vue.ts`)
 */
export const EMBEDDED_PINIA = { attribute: 'data-mariner', value: 'pinia', app: 'data-app' } as const

/** The key of an app's Pinia state in its state a page view's `context` carries (`RenderScope.state[app]`) */
export const PINIA_STATE = 'mariner:pinia'

/**
 * Server rendering (experimental): the query an `inline` app's module URL carries on a page that embeds the app's cargo
 * (`navigator-[hash].js?mariner_cargo=page`, the render service pins the island's `src` to it): the handler serves it
 * with `null` in place of the data, without running the cargo again, since the app reads the page's
 */
export const CARGO_PAGE_PARAMETER = { name: 'mariner_cargo', value: 'page' } as const

/**
 * An island whose HTML is in the page already (`sail build --prerender`'s files, the Laravel package's
 * `Mariner::island()`): what renders a page's `ssr` islands on its way (the proxy, the page endpoint, Express, the
 * packages) leaves it as it is
 */
export const RENDERED_ATTRIBUTE = 'data-mariner-rendered'

/** The attribute of the `<link rel="stylesheet">` of an `ssr` app's CSS file (`data-mariner-css="{app}"`) */
export const CSS_LINK_ATTRIBUTE = 'data-mariner-css'

/**
 * The mark of a CSS link `sail dev` renders (`<link rel="stylesheet" data-mariner-css="{app}" data-mariner-dev>`: a
 * CSS module on the app's Vite server). The dev client (`importmap.js`) and the preview panel remove an app's once it
 * mounted, so its styles are Vite's own (CSS HMR); a build's CSS file link has none and stays
 */
export const CSS_DEV_ATTRIBUTE = 'data-mariner-dev'

/**
 * The key of the render global (`globalThis[Symbol.for('mariner.render')]`): what an app's server module reads of the
 * page view it renders (its cargo) and of the process (the origin its asset URLs are on)
 */
export const RENDER_GLOBAL = 'mariner.render'

/** An `ssr` app's server module (`server-[hash].mjs`) and CSS file (`style-[hash].css`) in its dir */
export const SERVER_MODULE = 'server'
export const STYLE_FILE = 'style'

/**
 * What an app's server module exports besides its navigator: its own URL (`import.meta.url`, the same in every module
 * of the one-file bundle), which its Lighthouse facade names as the source of the app's definitions. The render
 * service tells a page view which module renders each app by it (`RenderScope.sources`)
 */
export const SERVER_MODULE_SOURCE = '__mariner_source__'

/**
 * Server rendering (experimental): the module an `ssr` app's server module (and `sail dev`'s SSR environment) gives
 * its import of another app (`navigator:{app}`, outside its shared fleet): `\0mariner-server:navigator:{app}`, which
 * looks the other app's module up at each use (`render/code.ts` `serverNavigatorModule`), so it is the module of the
 * release the page view runs for that app
 */
export const SERVER_NAVIGATOR_PREFIX = '\0mariner-server:navigator:'
