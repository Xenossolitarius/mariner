import satisfies from 'semver/functions/satisfies'
import validRange from 'semver/ranges/valid'
import type { AppManifest } from '../build/navigator-output'
import type { SharedManifest } from './types'

/**
 * The semver range a declared dependency asks for, or null when it cannot be checked: pnpm's
 * `workspace:*` and `catalog:`, file, link and git URLs, dist-tags such as `latest`
 */
export const checkableRange = (declared: string | null): string | null => {
  if (!declared) return null
  let range = declared.trim()
  if (range.startsWith('workspace:')) range = range.slice('workspace:'.length)
  // npm aliases: "vue": "npm:vue@^3.5.0"
  const alias = /^npm:(?:@[^/@]+\/)?[^/@]+@(.+)$/.exec(range)
  if (alias) range = alias[1]
  // workspace:^ and workspace:~ stand for the workspace package's own version, which is not known here
  if (range === '' || range === '^' || range === '~') return null
  return validRange(range) ? range : null
}

/** An app that loads a shared build its declared range does not accept */
export type RangeMismatch = {
  app: string
  /** Shared package and line (`vue@3`) */
  key: string
  name: string
  range: string
  /** Version in the shared dir */
  version: string
}

/** Apps whose declared range does not accept the version built into the shared dir */
export const findRangeMismatches = (manifests: AppManifest[], shared: SharedManifest | null): RangeMismatch[] => {
  const built = new Map(shared?.packages.map((pkg) => [`${pkg.name}@${pkg.line}`, pkg.version]))
  const mismatches: RangeMismatch[] = []
  for (const manifest of manifests) {
    for (const [key, usage] of Object.entries(manifest.shared ?? {})) {
      const version = built.get(key)
      const range = checkableRange(usage.range)
      if (version && range && !satisfies(version, range)) {
        mismatches.push({ app: manifest.name, key, name: usage.name, range: usage.range!, version })
      }
    }
  }
  return mismatches.sort((a, b) => a.app.localeCompare(b.app) || a.key.localeCompare(b.key))
}

export const rangeMismatchMessage = (mismatch: RangeMismatch) =>
  `${mismatch.app} accepts ${mismatch.name} "${mismatch.range}", but the shared ${mismatch.key} is ` +
  `${mismatch.version}: install a version the range accepts for every app sharing it, or widen the range`
