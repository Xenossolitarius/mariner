import { defu } from 'defu'
import type { UserConfig } from 'vite'
import { FILES } from '../constants'

/**
 * The build options every app is built with: `sail build` applies them to each app's config itself (a
 * plain config builds the same), and `defineMarinerConfig()` sets them too. `preserveEntrySignatures`
 * keeps the navigator's exports (Vite's default for apps drops an entry's exports)
 */
export const marinerBuildOptions = (): NonNullable<UserConfig['build']> => ({
  modulePreload: {
    polyfill: false,
  },
  manifest: true,
  rolldownOptions: {
    input: FILES.navigator,
    preserveEntrySignatures: 'exports-only',
    output: {},
  },
})

/** An app's build options with Mariner's applied: defu keeps the first value it finds, so the app cannot override them */
export const withMarinerBuildOptions = (build: UserConfig['build'] = {}) =>
  defu(marinerBuildOptions(), build) as NonNullable<UserConfig['build']>
