import type { BuildWarning } from '../build/events'
import type { AppManifest } from '../build/manifest'

// `sail build`'s warnings about what an app does with Lighthouse, from what its manifest records (no Node)

/**
 * `sail build`'s `lighthouse-initial`: a beacon the app defines whose `initial` is no JSON literal, so the import
 * maps cannot carry it for the page (from the app's manifest)
 */
export const initialWarnings = (manifest: Pick<AppManifest, 'lighthouse'> | null | undefined): BuildWarning[] =>
  (manifest?.lighthouse?.defines ?? [])
    .filter((definition) => !definition.literal)
    .map(({ key }) => ({
      code: 'lighthouse-initial',
      message: `defines the Lighthouse beacon "${key}" with an initial value that is no JSON literal: the import maps cannot carry it, so until the app has loaded, the page reads undefined`,
    }))
