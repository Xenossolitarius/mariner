import { CARGO_DATA_PREFIX, CARGO_INLINE_NAME } from '../../constants'
import { EMBEDDED_CARGO, RENDER_GLOBAL } from '../../constants/render'
import type { CargoMode } from '../../config/cargo'

// Server rendering (experimental): the code the builds of an `ssr` app write for its cargo and asset URLs (text only)

/** The render global, as a server module reads it: no import, `undefined` outside a renderer */
const RENDER = `globalThis[Symbol.for(${JSON.stringify(RENDER_GLOBAL)})]`

/**
 * The cargo module of an app's server module: a function, as `useCargo()` is a call there (the module runs once per
 * process, a render once per page view). `build`: the data the build's run gave (the browser build's); `runtime`,
 * `inline` and `page`: the current page view's value (`runRender`'s `scope.cargo[app]`), `null` outside one
 */
export const serverCargoModule = (app: string, mode: CargoMode, data: unknown) =>
  mode === 'build'
    ? `const data = ${JSON.stringify(data ?? null)}\nexport default () => data\n`
    : [
        `export default () => {`,
        `  const value = ${RENDER}?.scope?.()?.cargo?.[${JSON.stringify(app)}]`,
        '  return value === undefined ? null : value',
        '}',
        '',
      ].join('\n')

/**
 * The other app as a module looked up at each use (`navigator:{app}` in a server module): an object with no own names
 * but `__esModule` and `default`, whose prototype gives every other name of the app's module of the current page view
 * (the render global's `navigator(app)`: the scope's `navigators[app]`, else the first one the process loaded, for code
 * at module scope). A bundle's named import of a CommonJS module reads it as `ns.name` at each use (Rolldown's
 * `__toESM` copies the own names and keeps the prototype), as `sail dev`'s module runner reads an import, so the
 * importer's module, evaluated once per process, uses the module the page view chose
 */
const navigatorDelegate = (app: string) => [
  `const app = ${JSON.stringify(app)}`,
  'const current = (name) => {',
  `  const found = ${RENDER}?.navigator?.(app)`,
  '  if (found) return found',
  // A promise's check, a symbol's lookup: no module yet is no such name
  '  if (typeof name !== "string" || name === "then") return undefined',
  `  throw new Error(${JSON.stringify(`[mariner] navigator:${app} is not loaded here: a server module reads another app's module while a renderer renders it (the render service and sail dev load the module of the release the page view runs)`)})`,
  '}',
  'const lookup = new Proxy(Object.create(null), {',
  '  get: (_, name) => current(name)?.[name],',
  // Before any module is loaded (a module runner checking the importer's names), every name may come
  `  has: (_, name) => { const found = ${RENDER}?.navigator?.(app); return found ? name in found : typeof name === "string" },`,
  '})',
]

/**
 * `navigator:{app}` in a server build (CommonJS: the bundle's named imports of it are reads at each use,
 * {@link navigatorDelegate})
 */
export const serverNavigatorModule = (app: string) =>
  [
    `// navigator:${app} in a server module: ${app}'s module of the release the page view runs`,
    ...navigatorDelegate(app),
    'const ns = Object.create(lookup)',
    'Object.defineProperty(ns, "__esModule", { value: true })',
    'Object.defineProperty(ns, "default", { enumerable: true, get: () => current("default")?.default })',
    'module.exports = ns',
    '',
  ].join('\n')

/**
 * `navigator:{app}` in `sail dev`'s SSR environment: Vite's module runner reads an import as `module.name` at each use,
 * so the module's own exports object (`exports`, the runner's `__vite_ssr_exports__`, sealed once the module ran) takes
 * the lookup as its prototype
 */
export const devNavigatorModule = (app: string, exports: string) =>
  [
    `// navigator:${app} in sail dev's SSR environment: ${app}'s navigator module as the dev renderer loaded it`,
    ...navigatorDelegate(app),
    `Object.setPrototypeOf(${exports}, lookup)`,
    `Object.defineProperty(${exports}, "default", { enumerable: true, configurable: true, get: () => current("default")?.default })`,
    '',
  ].join('\n')

/**
 * The selector of an app's embedded cargo: `<script type="application/json" data-mariner="cargo" data-app>`, or
 * `<template data-mariner="cargo" data-app data-json>` (the JSON in an attribute: what `mariner-fe/next` sends for a
 * render React makes in the browser under Trusted Types, where React may not create a script)
 */
export const embeddedCargoSelector = (app: string) => {
  const marks = `[${EMBEDDED_CARGO.attribute}=${JSON.stringify(EMBEDDED_CARGO.value)}][${EMBEDDED_CARGO.app}=${JSON.stringify(app)}]`
  return `script[type="application/json"]${marks},template${marks}`
}

/**
 * The cargo module of an `ssr` app's browser build, and of a `page` app's: a function (`useCargo()` is a call there)
 * giving the cargo the page embeds for the app, else the mode's delivery (`runtime`: `cargo-data.js`, imported only
 * when the page had no script as the module loaded, so a server-rendered page never fetches it; `inline`: the constant
 * `navigator.js` declares; `page`: none, `null`). The page is looked at again on a call (once per run of synchronous
 * code: a microtask lets the next one look): a script added or changed since it was read is a newer page view's, as
 * after a client navigation in Next or Nuxt, whose server rendered the islands with its own cargo, so the newest
 * script wins; none new keeps the value. JSON that does not parse is `null`, as a failed cargo is. `source`: what
 * `runtime` imports (default `cargo-data.js`'s specifier; `sail dev`: a module running the cargo)
 */
export const embeddedFirstCargoModule = (
  app: string,
  mode: 'runtime' | 'inline' | 'page',
  source = `${CARGO_DATA_PREFIX}${app}`,
) =>
  [
    `const selector = ${JSON.stringify(embeddedCargoSelector(app))}`,
    'const seen = new WeakMap()',
    'let data = null',
    'let looked = false',
    'const look = () => {',
    '  if (typeof document == "undefined") return false',
    '  let fresh',
    '  for (const node of document.querySelectorAll(selector)) {',
    `    const text = (node.getAttribute(${JSON.stringify(EMBEDDED_CARGO.json)}) ?? node.textContent) || "null"`,
    '    if (seen.get(node) !== text) {',
    '      seen.set(node, text)',
    '      fresh = text',
    '    }',
    '  }',
    '  if (fresh === undefined) return false',
    '  try {',
    '    data = JSON.parse(fresh)',
    '  } catch (error) {',
    '    data = null',
    `    console.error(${JSON.stringify(`[mariner] ${app}: the page's cargo is not JSON`)}, error)`,
    '  }',
    '  return true',
    '}',
    mode === 'page'
      ? 'look()'
      : `if (!look()) data = ${mode === 'runtime' ? `(await import(${JSON.stringify(source)})).default` : CARGO_INLINE_NAME}`,
    'export default () => {',
    '  if (!looked) {',
    '    looked = true',
    '    queueMicrotask(() => {',
    '      looked = false',
    '    })',
    '    look()',
    '  }',
    '  return data',
    '}',
    '',
  ].join('\n')

/**
 * Server rendering's and the page's cargo modules, as `resolveCargo` loads them, else undefined (the plugin's own). A
 * server module (dev: the SSR environment): the page view's value, unless the build bakes `build` cargo. A browser
 * build: the embedded cargo first for a `page` app and for an `ssr` app (`rendered`) with `runtime` or `inline`
 * cargo; `run` (dev, the app has a cargo file): else that module's run, whatever the mode
 */
export const cargoModuleOf = (
  app: string,
  mode: CargoMode,
  { server, serving, rendered, run }: { server: boolean; serving: boolean; rendered: boolean; run?: string },
) => {
  if (server) return mode !== 'build' || serving ? serverCargoModule(app, 'runtime', null) : undefined
  if (run) return embeddedFirstCargoModule(app, 'runtime', run)
  if (mode === 'page' || (rendered && mode !== 'build')) return embeddedFirstCargoModule(app, mode)
}

/**
 * The URL of an asset in an app's server module (Vite's `renderBuiltUrl` runtime expression): the render global's
 * origin (read when the module is evaluated), else the build's `--public-url` (`fallback`, may be empty), then
 * `/{rootBase}/` and the file as the browser build names it (`{app}/logo-[hash].png`, `chunks/…` in a shared fleet)
 */
export const serverAssetUrl = (fallback: string, path: string) =>
  `(${RENDER}?.origin ?? ${JSON.stringify(fallback)}) + ${JSON.stringify(path)}`
