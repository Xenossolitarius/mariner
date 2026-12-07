import { LIGHTHOUSE_PACKAGE, LIGHTHOUSE_SPECIFIER, LIGHTHOUSE_SUBPATH } from '../../lighthouse/exports'
import { HELM_SPECIFIER, HELM_SUBPATH } from '../../helm/exports'

// The parts of mariner-fe every app loads from the shared dir without listing it (no Node): Lighthouse's core and
// Helm's, which imports Lighthouse's by its bare name, so a page has one graph

/** The package the cores are in */
export const MARINER_FE = LIGHTHOUSE_PACKAGE

/** The cores' subpaths: `/_shared/mariner-fe@{line}/{subpath}.js` */
export const CORE_SUBPATHS: readonly string[] = [LIGHTHOUSE_SUBPATH, HELM_SUBPATH]

/** A specifier of mariner-fe that is shared: one of the cores (any other path of it stays bundled) */
export const isCoreSpecifier = (specifier: string) => specifier === LIGHTHOUSE_SPECIFIER || specifier === HELM_SPECIFIER

/** The cores an installed mariner-fe has (its package.json's `exports`), as specifiers */
export const installedCores = (packageJson: Record<string, unknown>): string[] => {
  const exports = packageJson.exports
  if (!exports || typeof exports !== 'object') return []
  return CORE_SUBPATHS.filter((subpath) => `./${subpath}` in exports).map((subpath) => `${MARINER_FE}/${subpath}`)
}

/**
 * The specifiers a build of a shared package makes entries of: mariner-fe's Helm comes with Lighthouse's entry, which
 * Helm imports, so the page's Lighthouse is the one module both load (and a host page's map can name it)
 */
export const withCompanions = (name: string, specifiers: string[]) =>
  name === MARINER_FE && specifiers.includes(HELM_SPECIFIER) && !specifiers.includes(LIGHTHOUSE_SPECIFIER)
    ? [...specifiers, LIGHTHOUSE_SPECIFIER]
    : specifiers
