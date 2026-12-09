import { CARGO_DATA_PREFIX, CARGO_INLINE_NAME } from '../../constants'
import { EMBEDDED_CARGO, RENDER_GLOBAL } from '../../constants/render'
import type { CargoMode } from '../../config/cargo'

// Server rendering (experimental): the code the builds of an `ssr` app write for its cargo and asset URLs (text only)

/** The render global, as a server module reads it: no import, `undefined` outside a renderer */
const RENDER = `globalThis[Symbol.for(${JSON.stringify(RENDER_GLOBAL)})]`

/**
 * The cargo module of an app's server module: a function, as `useCargo()` is a call there (the module runs once per
 * process, a render once per page view). `build`: the data the build's run gave (the browser build's); `runtime` and
 * `inline`: the current page view's value (`runRender`'s `scope.cargo[app]`), `null` outside one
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

/** The selector of an app's embedded cargo (`<script type="application/json" data-mariner="cargo" data-app>`) */
export const embeddedCargoSelector = (app: string) =>
  `script[type="application/json"][${EMBEDDED_CARGO.attribute}=${JSON.stringify(EMBEDDED_CARGO.value)}][${EMBEDDED_CARGO.app}=${JSON.stringify(app)}]`

/**
 * The cargo module of an `ssr` app's browser build: the cargo the page embeds for the app, read once, else the mode's
 * delivery (`runtime`: `cargo-data.js`, imported only then, so a server-rendered page never fetches it; `inline`: the
 * constant `navigator.js` declares). JSON that does not parse is `null`, as a failed cargo is. `source`: what `runtime`
 * imports (default `cargo-data.js`'s specifier; `sail dev`: a module running the cargo)
 */
export const embeddedFirstCargoModule = (
  app: string,
  mode: 'runtime' | 'inline',
  source = `${CARGO_DATA_PREFIX}${app}`,
) =>
  [
    `const script = typeof document == "undefined" ? null : document.querySelector(${JSON.stringify(embeddedCargoSelector(app))})`,
    'let data = null',
    'if (script) {',
    '  try {',
    '    data = JSON.parse(script.textContent || "null")',
    '  } catch (error) {',
    `    console.error(${JSON.stringify(`[mariner] ${app}: the page's cargo is not JSON`)}, error)`,
    '  }',
    `} else data = ${mode === 'runtime' ? `(await import(${JSON.stringify(source)})).default` : CARGO_INLINE_NAME}`,
    'export default data',
    '',
  ].join('\n')

/**
 * The URL of an asset in an app's server module (Vite's `renderBuiltUrl` runtime expression): the render global's
 * origin (read when the module is evaluated), else the build's `--public-url` (`fallback`, may be empty), then
 * `/{rootBase}/` and the file as the browser build names it (`{app}/logo-[hash].png`, `chunks/…` in a shared fleet)
 */
export const serverAssetUrl = (fallback: string, path: string) =>
  `(${RENDER}?.origin ?? ${JSON.stringify(fallback)}) + ${JSON.stringify(path)}`
