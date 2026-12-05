import { type UserConfig, defineConfig } from 'vite'
import { defu } from 'defu'
import { FILES } from '../constants'
import type { SharedConfig } from '../server/shared/types'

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
} & UserConfig

const getMarinerViteConfig = (): UserConfig => ({
  build: {
    modulePreload: {
      polyfill: false,
    },
    manifest: true,
    rolldownOptions: {
      input: FILES.navigator,
      preserveEntrySignatures: 'exports-only',
      output: {},
    },
  },
})

// Mariner's defaults go first: defu keeps the first value it finds, so the app cannot override them
export const defineMarinerConfig = (marinerOptions: MarinerUserConfig) =>
  defineConfig(() => defu(getMarinerViteConfig(), marinerOptions) as UserConfig)
