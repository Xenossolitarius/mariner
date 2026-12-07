import type { Plugin, ResolvedConfig } from 'vite'
import path from 'node:path'
import { FILES } from '../../constants'
import { LIGHTHOUSE_PACKAGE, LIGHTHOUSE_SPECIFIER, LIGHTHOUSE_SUBPATH } from '../../lighthouse/exports'
import type { MarinerProject } from '../../setup/setup'
import { facadeApp, LIGHTHOUSE_FACADE_PREFIX, lighthouseFacade, lighthouseFacadeId } from '../lighthouse/facade'
import {
  compareVersions,
  compatibilityLine,
  declaredRange,
  findInstalledPackage,
  isModuleSubpath,
  parseSpecifier,
  requiredPeers,
  sharedUrl,
} from './packages'
import type { SharedUsage } from './types'
import { escapeRegExp, urlBase } from '../utils/paths'
import { devExternalUrl, prefixFilter } from '../utils/vite'

/** A `require()` of a shared package becomes an import of this ESM proxy, which re-exports the shared URL */
export const SHARED_REQUIRE_PREFIX = '\0mariner-shared-require:'

export type ResolveSharedOptions = {
  /** The apps in this build (none in a shared-dependency build) */
  projects: MarinerProject[]
  /**
   * Packages loaded from the shared dir → the range the config gives (null: the app's package.json says).
   * Lighthouse's core (`mariner-fe/lighthouse`) is shared without being listed; `mariner-fe` listed is ignored
   * (a warning): the rest of it stays bundled
   */
  shared: Map<string, string | null>
  rootBase?: string
  /** In a shared-dependency build: the package being built, whose imports of itself stay in the build */
  self?: string
  /** Where imports without an importer resolve from; defaults to the first app's root */
  resolveFrom?: string
  /** Called for every shared specifier resolved (the dev server learns what to build from it) */
  onResolve?: (resolution: SharedResolution) => void
}

/** One shared specifier the build resolved */
export type SharedResolution = {
  name: string
  line: string
  version: string
  specifier: string
  /** Directory the package was found from: a later build of the package resolves it from here */
  fromDir: string
  /** App whose code imported it; null when the importer is not in any app (a dependency's code) */
  mariner: string | null
}

export type ResolveSharedPlugin = Plugin & {
  /** What one app of the build loads from the shared dir, keyed `name@line` */
  usage: (mariner: string) => Record<string, SharedUsage>
  /** Every shared specifier the build resolved */
  resolutions: () => SharedResolution[]
}

const externalNames = (external: unknown): string[] => {
  const list = Array.isArray(external) ? external : [external]
  return list.filter((entry): entry is string => typeof entry === 'string')
}

/** `shared: ['mariner-fe']`: only its Lighthouse core is shared, and always */
export const MARINER_FE_LISTED = `[mariner] "${LIGHTHOUSE_PACKAGE}" in shared is ignored: ${LIGHTHOUSE_SPECIFIER} (Lighthouse) is always loaded from the shared dir, without listing it, and the rest of ${LIGHTHOUSE_PACKAGE} stays bundled. Remove it from shared.`

/** A `shared` option without `mariner-fe`, which is never shared as a whole */
export const withoutMarinerFe = (shared: Map<string, string | null>) => {
  const listed = new Map(shared)
  listed.delete(LIGHTHOUSE_PACKAGE)
  return listed
}

/**
 * Rewrites imports of shared packages to their URL in the shared dir (`vue` →
 * `/_shared/vue@3/index.js`), so every app that shares a package loads the same module, with or
 * without an import map. Packages that are not listed stay bundled, except Lighthouse's core:
 * `mariner-fe/lighthouse` is always shared (`/_shared/mariner-fe@{line}/lighthouse.js`), and an app's own
 * import of it is its facade (`\0mariner-lighthouse:{app}`, the API attributed to the app), so one store
 * serves the page whatever bundled each app.
 */
export const resolveShared = (options: ResolveSharedOptions): ResolveSharedPlugin => {
  const sharedBase = `${urlBase(options.rootBase)}/${FILES.sharedDir}/`
  const projects = [...options.projects].sort((a, b) => b.root.length - a.root.length)
  const defaultDir = options.resolveFrom ?? options.projects[0]?.root ?? process.cwd()
  const resolutions = new Map<string, SharedResolution>()
  const shared = withoutMarinerFe(options.shared)
  /** Lighthouse's core is shared by this build: every build but the core's own */
  const lighthouse = options.self !== LIGHTHOUSE_PACKAGE
  /** Each app's facade → the core's URL it imports */
  const facades = new Map<string, string>()
  /** Required peers of shared packages that are not shared themselves → the shared packages that need them */
  const unsharedPeers = new Map<string, string[]>()
  if (!options.self) {
    for (const project of options.projects) {
      for (const name of shared.keys()) {
        const installed = findInstalledPackage(name, project.root)
        for (const peer of installed ? requiredPeers(installed) : []) {
          if (!shared.has(peer)) unsharedPeers.set(peer, [...(unsharedPeers.get(peer) ?? []), name])
        }
      }
    }
  }
  /** Those of them this build bundles */
  const bundledPeers = new Set<string>()
  /** Set in dev: shared URLs are full URLs there */
  let serveConfig: ResolvedConfig | undefined

  // Hook filter: imports of shared packages and of their unshared peers, Lighthouse's core, the shared dir, the
  // require proxy, the facades
  const packageNames = [...shared.keys(), ...unsharedPeers.keys()].map(escapeRegExp)
  const idFilter = new RegExp(
    `^(?:${[
      ...(packageNames.length ? [`(?:${packageNames.join('|')})(?:/|$)`] : []),
      ...(lighthouse ? [`${escapeRegExp(LIGHTHOUSE_SPECIFIER)}$`] : []),
      escapeRegExp(sharedBase),
      escapeRegExp(SHARED_REQUIRE_PREFIX),
      escapeRegExp(LIGHTHOUSE_FACADE_PREFIX),
    ].join('|')})`,
  )

  /** A shared URL as an external import: a full URL in dev, which Vite's import analysis leaves alone */
  const externalUrl = (url: string) => ({
    id: serveConfig ? devExternalUrl(serveConfig, url) : url,
    external: true as const,
  })

  /** The app whose files contain the importer (longest root wins, for nested apps) */
  const appOf = (importer: string | undefined) => {
    if (!importer || importer.includes(`${path.sep}node_modules${path.sep}`)) return null
    return projects.find((project) => importer.startsWith(project.root + path.sep))?.mariner ?? null
  }

  const record = (resolution: SharedResolution) => {
    resolutions.set(
      `${resolution.mariner}|${resolution.specifier}|${resolution.line}|${resolution.fromDir}`,
      resolution,
    )
    options.onResolve?.(resolution)
  }

  /** The core's URL for the mariner-fe installed from `dir`, null when there is none */
  const lighthouseUrl = (dir: string) => {
    const installed =
      findInstalledPackage(LIGHTHOUSE_PACKAGE, dir) ?? findInstalledPackage(LIGHTHOUSE_PACKAGE, defaultDir)
    return (
      installed &&
      sharedUrl(options.rootBase, LIGHTHOUSE_PACKAGE, compatibilityLine(installed.version), LIGHTHOUSE_SUBPATH)
    )
  }

  /** A facade's code: the core's URL as the app resolved it (or as its install says, after a dev restart) */
  const facadeCode = (app: string) => {
    const root = options.projects.find((project) => project.mariner === app)?.root
    const url = facades.get(app) ?? (root ? lighthouseUrl(root) : null)
    return url ? lighthouseFacade(app, externalUrl(url).id) : null
  }

  /**
   * Shared specifier → its URL (or the ESM proxy, for require(); an app's own import of Lighthouse's core: its
   * facade, unless `facade` is false), recording the use; null if not shared
   */
  const resolveSharedId = (source: string, importer: string | undefined, kind: string | undefined, facade = true) => {
    const specifier = parseSpecifier(source)
    if (!specifier) return null
    const core = specifier.name === LIGHTHOUSE_PACKAGE
    if (core) {
      // Only the core is shared, by every app and without listing it: the rest of mariner-fe stays bundled
      if (!lighthouse || specifier.subpath !== LIGHTHOUSE_SUBPATH) return null
    } else if (!shared.has(specifier.name)) {
      if (unsharedPeers.has(specifier.name)) bundledPeers.add(specifier.name)
      return null
    }
    if (specifier.name === options.self) return null
    if (!isModuleSubpath(specifier.subpath)) return null // CSS, JSON, assets: bundled

    const fromDir = importer && path.isAbsolute(importer) ? path.dirname(importer) : defaultDir
    const installed = findInstalledPackage(specifier.name, fromDir) ?? findInstalledPackage(specifier.name, defaultDir)
    if (!installed) return null // not installed: let the normal resolver report it

    const line = compatibilityLine(installed.version)
    const mariner = appOf(importer)
    record({ name: specifier.name, line, version: installed.version, specifier: source, fromDir, mariner })

    const url = sharedUrl(options.rootBase, specifier.name, line, specifier.subpath)
    // CommonJS code requires it: go through an ESM proxy, as require() of an external URL cannot work
    if (kind === 'require-call') return { id: `${SHARED_REQUIRE_PREFIX}${url}` }
    // The app's own code: the core attributed to the app
    if (core && facade && mariner !== null) {
      if (!facades.has(mariner)) facades.set(mariner, url)
      return { id: lighthouseFacadeId(mariner) }
    }
    return externalUrl(url)
  }

  /** The require proxy's or a facade's code */
  const loadVirtual = (id: string) => {
    if (id.startsWith(SHARED_REQUIRE_PREFIX)) {
      return `export * from ${JSON.stringify(id.slice(SHARED_REQUIRE_PREFIX.length))}\n`
    }
    const app = facadeApp(id)
    return app === null ? null : facadeCode(app)
  }

  return {
    name: 'mariner-resolve-shared',
    enforce: 'pre',

    config(config, { command }) {
      if (command !== 'serve' || options.self) return
      // Dev: Vite must not pre-bundle a shared package (nor Lighthouse's core), and the deps it does pre-bundle
      // (vue-router → vue, mariner-fe/lighthouse/vue → mariner-fe/lighthouse) must load them by URL too
      return {
        optimizeDeps: {
          exclude: [...(config.optimizeDeps?.exclude ?? []), ...shared.keys(), LIGHTHOUSE_SPECIFIER],
          rolldownOptions: {
            plugins: [
              {
                name: 'mariner-resolve-shared-deps',
                resolveId: {
                  filter: { id: idFilter },
                  handler: (source, importer, extra) => {
                    if (source.startsWith(sharedBase)) return { id: source, external: true }
                    // A dependency's code: never a facade (an app's own code is not pre-bundled)
                    return resolveSharedId(source, importer, extra?.kind, false)
                  },
                },
                load: {
                  filter: { id: prefixFilter(SHARED_REQUIRE_PREFIX) },
                  handler: loadVirtual,
                },
              },
            ],
          },
        },
      }
    },

    configResolved(config) {
      if (config.command === 'serve' && !options.self) serveConfig = config
      if (options.self) return
      if (options.shared.has(LIGHTHOUSE_PACKAGE)) config.logger.warn(MARINER_FE_LISTED)
      const external = externalNames(config.build.rolldownOptions?.external)
      for (const name of shared.keys()) {
        if (external.includes(name)) {
          config.logger.warn(
            `[mariner] "${name}" is both external (provided by the host page) and shared; it stays external.`,
          )
        }
      }
    },

    buildStart() {
      bundledPeers.clear()
    },

    buildEnd() {
      // A shared package brings its own copy of an unshared peer: harmless, unless the app bundles another
      for (const peer of bundledPeers) {
        const owners = [...new Set(unsharedPeers.get(peer))].map((name) => `"${name}"`).join(', ')
        this.warn(
          `"${peer}" is bundled, but the shared ${owners} has it as a peer dependency, so the app and ${owners} ` +
            `use different copies of "${peer}". Add "${peer}" to shared.`,
        )
      }
    },

    resolveId: {
      filter: { id: idFilter },
      handler(source, importer, extra) {
        if (source.startsWith(sharedBase)) return externalUrl(source)
        if (source.startsWith(SHARED_REQUIRE_PREFIX) || source.startsWith(LIGHTHOUSE_FACADE_PREFIX)) return source
        return resolveSharedId(source, importer, extra?.kind)
      },
    },

    load: {
      filter: { id: prefixFilter(SHARED_REQUIRE_PREFIX, LIGHTHOUSE_FACADE_PREFIX) },
      handler: loadVirtual,
    },

    usage(mariner) {
      const usage: Record<string, SharedUsage> = {}
      for (const resolution of resolutions.values()) {
        // Imports from dependencies' code count for every app of the build
        if (resolution.mariner !== null && resolution.mariner !== mariner) continue
        const key = `${resolution.name}@${resolution.line}`
        const project = options.projects.find((p) => p.mariner === mariner)
        const entry = (usage[key] ??= {
          name: resolution.name,
          range: shared.get(resolution.name) ?? (project ? declaredRange(project.root, resolution.name) : null),
          version: resolution.version,
          line: resolution.line,
          specifiers: [],
        })
        if (compareVersions(resolution.version, entry.version) > 0) entry.version = resolution.version
        if (!entry.specifiers.includes(resolution.specifier)) entry.specifiers.push(resolution.specifier)
      }
      for (const entry of Object.values(usage)) entry.specifiers.sort()
      return usage
    },

    resolutions: () => [...resolutions.values()],
  }
}
