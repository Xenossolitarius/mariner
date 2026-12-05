import { type UserConfig, defineConfig } from 'vite'
import { defu } from 'defu'
import { FILES } from '../constants'
import type { SharedConfig } from '../server/shared/types'

export type MarinerUserConfig = {
  /**
   * Mariner project actual name, most of the naming is permissive because will be slugified
   */
  mariner: string
  /**
   * Force mount id
   * @default 'some unusable template'
   */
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

export const defineMarinerConfig = (marinerOptions: MarinerUserConfig) => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return defineConfig(({ command, mode }) => {
    // console.log({ command, mode })
    // Mariner default config goes first because we don't want to overwrite it
    return defu(getMarinerViteConfig(), marinerOptions) as UserConfig
  })
}
