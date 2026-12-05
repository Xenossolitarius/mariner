import type { Plugin, ResolvedConfig } from 'vite'
import path from 'node:path'
import { FILES } from '../../constants'
import type { MarinerProject } from '../../setup/setup'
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
  /** Packages loaded from the shared dir → the range the config gives (null: the app's package.json says) */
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

/**
 * Rewrites imports of shared packages to their URL in the shared dir (`vue` →
 * `/_shared/vue@3/index.js`), so every app that shares a package loads the same module, with or
 * without an import map. Packages that are not listed stay bundled.
 */
export const resolveShared = (options: ResolveSharedOptions): ResolveSharedPlugin => {
  const sharedBase = `${urlBase(options.rootBase)}/${FILES.sharedDir}/`
  const projects = [...options.projects].sort((a, b) => b.root.length - a.root.length)
  const defaultDir = options.resolveFrom ?? options.projects[0]?.root ?? process.cwd()
  const resolutions = new Map<string, SharedResolution>()
  /** Required peers of shared packages that are not shared themselves → the shared packages that need them */
  const unsharedPeers = new Map<string, string[]>()
  if (!options.self) {
    for (const project of options.projects) {
      for (const name of options.shared.keys()) {
        const installed = findInstalledPackage(name, project.root)
        for (const peer of installed ? requiredPeers(installed) : []) {
          if (!options.shared.has(peer)) unsharedPeers.set(peer, [...(unsharedPeers.get(peer) ?? []), name])
        }
      }
    }
  }
  /** Those of them this build bundles */
  const bundledPeers = new Set<string>()
  /** Set in dev: shared URLs are full URLs there */
  let serveConfig: ResolvedConfig | undefined

  // Hook filter: imports of shared packages and of their unshared peers, the shared dir, the require proxy
  const packageNames = [...options.shared.keys(), ...unsharedPeers.keys()].map(escapeRegExp)
  const idFilter = new RegExp(
    `^(?:${[
      ...(packageNames.length ? [`(?:${packageNames.join('|')})(?:/|$)`] : []),
      escapeRegExp(sharedBase),
      escapeRegExp(SHARED_REQUIRE_PREFIX),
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

  /** Shared specifier → its URL (or the ESM proxy, for require()), recording the use; null if not shared */
  const resolveSharedId = (source: string, importer: string | undefined, kind: string | undefined) => {
    const specifier = parseSpecifier(source)
    if (!specifier) return null
    if (!options.shared.has(specifier.name)) {
      if (unsharedPeers.has(specifier.name)) bundledPeers.add(specifier.name)
      return null
    }
    if (specifier.name === options.self) return null
    if (!isModuleSubpath(specifier.subpath)) return null // CSS, JSON, assets: bundled

    const fromDir = importer && path.isAbsolute(importer) ? path.dirname(importer) : defaultDir
    const installed = findInstalledPackage(specifier.name, fromDir) ?? findInstalledPackage(specifier.name, defaultDir)
    if (!installed) return null // not installed: let the normal resolver report it

    const line = compatibilityLine(installed.version)
    record({
      name: specifier.name,
      line,
      version: installed.version,
      specifier: source,
      fromDir,
      mariner: appOf(importer),
    })

    const url = sharedUrl(options.rootBase, specifier.name, line, specifier.subpath)
    // CommonJS code requires it: go through an ESM proxy, as require() of an external URL cannot work
    if (kind === 'require-call') return { id: `${SHARED_REQUIRE_PREFIX}${url}` }
    return externalUrl(url)
  }

  return {
    name: 'mariner-resolve-shared',
    enforce: 'pre',

    config(config, { command }) {
      if (command !== 'serve' || options.self || options.shared.size === 0) return
      // Dev: Vite must not pre-bundle a shared package, and the deps it does pre-bundle (vue-router
      // → vue) must load shared packages by URL too
      return {
        optimizeDeps: {
          exclude: [...(config.optimizeDeps?.exclude ?? []), ...options.shared.keys()],
          rolldownOptions: {
            plugins: [
              {
                name: 'mariner-resolve-shared-deps',
                resolveId: (source, importer, extra) => {
                  if (source.startsWith(sharedBase)) return { id: source, external: true }
                  return resolveSharedId(source, importer, extra?.kind)
                },
                load: (id) =>
                  id.startsWith(SHARED_REQUIRE_PREFIX)
                    ? `export * from ${JSON.stringify(id.slice(SHARED_REQUIRE_PREFIX.length))}\n`
                    : null,
              },
            ],
          },
        },
      }
    },

    configResolved(config) {
      if (config.command === 'serve' && !options.self) serveConfig = config
      if (options.self) return
      const external = externalNames(config.build.rolldownOptions?.external)
      for (const name of options.shared.keys()) {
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
        if (source.startsWith(SHARED_REQUIRE_PREFIX)) return source
        return resolveSharedId(source, importer, extra?.kind)
      },
    },

    load: {
      filter: { id: prefixFilter(SHARED_REQUIRE_PREFIX) },
      handler(id) {
        if (!id.startsWith(SHARED_REQUIRE_PREFIX)) return null
        return `export * from ${JSON.stringify(id.slice(SHARED_REQUIRE_PREFIX.length))}\n`
      },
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
          range: options.shared.get(resolution.name) ?? (project ? declaredRange(project.root, resolution.name) : null),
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
