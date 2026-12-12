import { type UserConfig, defineConfig } from 'vite'
import { defu } from 'defu'
import { marinerBuildOptions } from './build-options'
import type { SharedConfig } from '../server/shared/types'
import type { CargoConfig } from './cargo'
import type { SsrConfig } from './ssr'

export type MarinerUserConfig = {
  /**
   * The app's name: its URL (`/{name}/navigator.js`) and import name (`navigator:{name}`), slugified
   * (`My App` → `my-app`)
   */
  mariner: string
  /** Reserved for the mount target's element id: Mariner does not read it yet */
  mountId?: string
  /**
   * Dependencies every app that lists them loads from one URL (`/_shared/vue@3/index.js`)
   * instead of bundling its own copy. Anything not listed is bundled, as by default.
   *
   * - `['vue', 'pinia']`: the range the app accepts comes from its package.json
   * - `{ vue: '^3.5.0' }`: the range is given here
   *
   * `build.rolldownOptions.external` still works for dependencies the host page provides.
   */
  shared?: SharedConfig
  /**
   * How `sail build` delivers the app's cargo (`cargo.ts`, read with `useCargo()`): `{ mode: 'build' }` (once
   * at build time, in the code), `'runtime'` (`cargo-data.js`, per request on `sail serve`) or `'inline'`
   * (in `navigator.js`, per request on `sail serve`). Set, it wins over `sail build --cargo`, which is the mode
   * of the apps that set none (default `build`). Dev runs the cargo on every page load either way
   */
  cargo?: CargoConfig
  /**
   * Server rendering (experimental): `true` makes `sail build` also build the app's server module,
   * `server-[hash].mjs` in its dir (`navigator.render(props, context)`, one self-contained ESM file for Node, Bun,
   * Deno and Workers), and write its CSS as `style-[hash].css` for the page's `<link data-mariner-css>`; its
   * manifest's `ssr` names both. An object sets what else it can do: `{ cache }` (the render service keeps its
   * renders) and `{ prerender }` (the renders `sail build --prerender` writes as HTML files).
   * Vite's own `ssr` options have no use here (`environments.ssr` sets them for the server build)
   */
  ssr?: SsrConfig
} & Omit<UserConfig, 'ssr'>

// Mariner's defaults go first: defu keeps the first value it finds, so the app cannot override them
export const defineMarinerConfig = (marinerOptions: MarinerUserConfig) =>
  defineConfig(() => defu({ build: marinerBuildOptions() }, marinerOptions) as UserConfig)
