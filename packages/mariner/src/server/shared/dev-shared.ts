import fs from 'node:fs'
import path from 'node:path'
import type http from 'node:http'
import type { Logger } from 'vite'
import { FILES } from '../../constants'
import type { MarinerProject } from '../../setup/setup'
import { MIME_TYPES } from '../utils/mime'
import { buildSharedPackage, pickSource, type PackageSource } from './build-shared'
import { installedCores, isCoreSpecifier, MARINER_FE } from './mariner-cores'
import { compatibilityLine, findInstalledPackage, mergeShared, normalizeShared, parseSpecifier } from './packages'
import { resolveShared, type ResolveSharedPlugin, type SharedResolution, withoutMarinerFe } from './resolve-shared'
import { urlBase } from '../utils/paths'

type DevPackage = {
  name: string
  line: string
  specifiers: Set<string>
  sources: PackageSource[]
  /** Specifiers of the build on disk (null: not built yet) */
  built: Set<string> | null
  building: Promise<void> | null
  /** A page has loaded the build on disk: replacing it needs a reload */
  served: boolean
}

export type SharedDevOptions = {
  /** The apps of the dev session */
  projects: MarinerProject[]
  rootBase?: string
  mode: string
  /** Where development builds and the list of known specifiers are kept (`node_modules/.mariner/shared`) */
  cacheDir: string
  /**
   * The builds' own dir under `{cacheDir}/build/` (`sail dev`: its port). A session builds what it serves when it
   * starts, so the dir is no cache between sessions: two dev servers started in one directory (another root base,
   * other apps) each keep their own, and neither serves a build of the other's, whose URLs name its root base
   */
  buildKey?: string
  /** Receives each build, and each failure (printed to stderr without it) */
  onEvent?: (event: SharedDevEvent) => void
  /** Vite's logger for the builds */
  logger?: Logger
}

/** A package was built (`added`: its new entry points; `reload`: pages had the old build), or could not be */
export type SharedDevEvent =
  | { type: 'shared-build'; package: string; added: string[]; ms: number; reload: boolean }
  | { type: 'shared-error'; package: string; message: string }

export type SharedDev = {
  /** The resolve plugin for a dev server serving these apps, with their merged `shared` options */
  plugin: (projects: MarinerProject[], shared: Map<string, string | null>) => ResolveSharedPlugin
  /** Whether the request is for the shared dir */
  matches: (url: string) => boolean
  /** Serves a shared module, building the package first when needed */
  handle: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>
  /** How to reload every page, after a package a page has loaded was rebuilt */
  setReload: (reload: () => void) => void
  /** Builds the packages known from earlier sessions, so first requests are fast */
  warm: () => Promise<void>
  /**
   * The packages served, as `name@line` (`vue@3`): the ones the apps' `shared` lists, at the line
   * installed for them, and any other line an app has imported so far
   */
  packages: () => string[]
}

const parseKey = (key: string) => {
  const at = key.lastIndexOf('@')
  return at > 0 ? { name: key.slice(0, at), line: key.slice(at + 1) } : null
}

/** Only the cores are shared of mariner-fe (Lighthouse's, Helm's): any other specifier of it is never built here */
const servedSpecifier = (name: string, specifier: string) => name !== MARINER_FE || isCoreSpecifier(specifier)

/**
 * Shared dependencies in dev: every app's dev server resolves them to `/{rootBase}/_shared/…`
 * (as in a build), and this serves development builds of them from that one URL, so all apps on a
 * page use one copy. Packages are built when first requested, with the specifiers the apps have
 * imported so far; when an app imports a new one (`react/jsx-dev-runtime`), the package is rebuilt
 * and pages reload, as with Vite's own dependency optimizer. Known specifiers are kept for the
 * next session. mariner-fe's cores (`mariner-fe/lighthouse`, `mariner-fe/helm`) are shared without being listed:
 * served once an app imports one (`/_shared/mariner-fe@{line}/lighthouse.js`, `helm.js`; Helm's build has
 * Lighthouse's entry too)
 */
export const createSharedDev = (options: SharedDevOptions): SharedDev => {
  const shared = withoutMarinerFe(
    mergeShared(options.projects.map((project) => project.configFile?.config?.shared)),
  ).set(MARINER_FE, null)
  const sharedBase = `${urlBase(options.rootBase)}/${FILES.sharedDir}/`
  const buildDir = path.join(options.cacheDir, 'build', ...(options.buildKey ? [options.buildKey] : []))
  const specifiersFile = path.join(options.cacheDir, 'specifiers.json')
  const packages = new Map<string, DevPackage>()
  let reload = () => {}

  const failed = (key: string, error: Error) => {
    if (options.onEvent) options.onEvent({ type: 'shared-error', package: key, message: error.message })
    else console.error(`[mariner] shared ${key}: ${error.message}`)
  }

  // What the apps' `shared` lists, at the version installed for each app
  const declared = new Set<string>()
  for (const project of options.projects) {
    for (const name of withoutMarinerFe(normalizeShared(project.configFile?.config?.shared)).keys()) {
      const installed = findInstalledPackage(name, project.root)
      if (installed) declared.add(`${name}@${compatibilityLine(installed.version)}`)
    }
  }

  const packageFor = (name: string, line: string) => {
    const key = `${name}@${line}`
    let pkg = packages.get(key)
    if (!pkg) {
      pkg = { name, line, specifiers: new Set(), sources: [], built: null, building: null, served: false }
      packages.set(key, pkg)
      for (const project of options.projects) {
        // mariner-fe's cores: from any app's install (no app lists them)
        const lists = name === MARINER_FE || normalizeShared(project.configFile?.config?.shared).has(name)
        if (lists) addSource(pkg, project.root, project)
      }
      // mariner-fe's cores in one build: a core learned after the other was served would rebuild the package and
      // reload every page (the first session after an upgrade, every fresh checkout)
      const source = name === MARINER_FE ? pickSource(pkg.sources) : undefined
      const installed = source && findInstalledPackage(MARINER_FE, source.dir)
      for (const specifier of installed ? installedCores(installed.packageJson) : []) pkg.specifiers.add(specifier)
    }
    return pkg
  }

  const addSource = (pkg: DevPackage, dir: string, project?: MarinerProject) => {
    if (pkg.sources.some((source) => source.dir === dir)) return
    const installed = findInstalledPackage(pkg.name, dir)
    if (installed && compatibilityLine(installed.version) === pkg.line) {
      pkg.sources.push({ dir, version: installed.version, project })
    }
  }

  const persist = () => {
    const known = Object.fromEntries(
      [...packages.keys()].sort().map((key) => [key, [...packages.get(key)!.specifiers].sort()]),
    )
    try {
      fs.mkdirSync(options.cacheDir, { recursive: true })
      fs.writeFileSync(specifiersFile, JSON.stringify(known, null, 2) + '\n')
    } catch {
      // The cache only saves a reload next time
    }
  }

  const rebuild = async (key: string, pkg: DevPackage) => {
    const source = pickSource(pkg.sources)
    if (!source) throw new Error(`Cannot build shared "${key}": no app has it installed`)
    const specifiers = [...pkg.specifiers]
    const replacesServed = pkg.served
    const added = specifiers.filter((specifier) => !pkg.built?.has(specifier)).sort()
    const started = performance.now()
    const { build, resolutions } = await buildSharedPackage({
      name: pkg.name,
      line: pkg.line,
      specifiers,
      source,
      shared,
      rootBase: options.rootBase,
      mode: options.mode,
      sharedDir: buildDir,
      minify: false,
      customLogger: options.logger,
    })
    // With the entries a build adds (Helm's Lighthouse): learning one later needs no new build
    pkg.built = new Set([...specifiers, ...Object.keys(build.entries)])
    pkg.served = false
    options.onEvent?.({
      type: 'shared-build',
      package: key,
      added,
      ms: Math.round(performance.now() - started),
      reload: replacesServed,
    })
    for (const resolution of resolutions) learn(resolution)
    if (replacesServed) reload()
  }

  const ensureBuilt = async (key: string, pkg: DevPackage) => {
    while (!pkg.built || [...pkg.specifiers].some((specifier) => !pkg.built!.has(specifier))) {
      if (!pkg.building) pkg.building = rebuild(key, pkg).finally(() => (pkg.building = null))
      await pkg.building
    }
  }

  const learn = (resolution: Pick<SharedResolution, 'name' | 'line' | 'specifier' | 'fromDir'>) => {
    if (!servedSpecifier(resolution.name, resolution.specifier)) return
    const known = packages.has(`${resolution.name}@${resolution.line}`)
    const pkg = packageFor(resolution.name, resolution.line)
    addSource(pkg, resolution.fromDir)
    if (pkg.specifiers.has(resolution.specifier)) {
      // A new package that already had it (mariner-fe's cores): remembered, so the next session warms it
      if (!known) persist()
      return
    }
    pkg.specifiers.add(resolution.specifier)
    persist()
    // Already built without it: rebuild now, before a page asks for it
    if (pkg.built) {
      const key = `${pkg.name}@${pkg.line}`
      ensureBuilt(key, pkg).catch((error: Error) => failed(key, error))
    }
  }

  // Specifiers earlier sessions learned
  try {
    const known = JSON.parse(fs.readFileSync(specifiersFile, 'utf-8')) as Record<string, string[]>
    for (const [key, specifiers] of Object.entries(known)) {
      const parsed = parseKey(key)
      if (!parsed || !shared.has(parsed.name)) continue
      const pkg = packageFor(parsed.name, parsed.line)
      for (const specifier of specifiers) if (servedSpecifier(parsed.name, specifier)) pkg.specifiers.add(specifier)
    }
  } catch {
    // First session
  }

  return {
    plugin: (projects, sharedConfig) =>
      resolveShared({ projects, shared: sharedConfig, rootBase: options.rootBase, onResolve: learn }),

    matches: (url) => url.startsWith(sharedBase),

    handle: async (req, res) => {
      const pathname = decodeURIComponent((req.url ?? '/').split('?')[0])
      const match = /^((?:@[^/@]+\/)?[^/@]+@[^/]+)\/(.+)$/.exec(pathname.slice(sharedBase.length))
      const parsed = match && parseKey(match[1])
      if (!match || !parsed || !shared.has(parsed.name)) {
        res.writeHead(404).end()
        return
      }

      const key = match[1]
      let pkg = packages.get(key)
      if (!pkg) {
        // Not resolved in this session yet (a page kept from before a restart): the URL names it
        pkg = packageFor(parsed.name, parsed.line)
        const entry = match[2].replace(/\.js$/, '')
        const specifier = entry === 'index' ? parsed.name : `${parsed.name}/${entry}`
        if (parseSpecifier(specifier) && !/-[\w-]{8}$/.test(entry) && servedSpecifier(parsed.name, specifier)) {
          pkg.specifiers.add(specifier)
        }
      }

      try {
        await ensureBuilt(key, pkg)
      } catch (error) {
        failed(key, error as Error)
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end((error as Error).message)
        return
      }

      const dir = path.join(buildDir, key)
      const file = path.resolve(dir, match[2])
      if (!file.startsWith(dir + path.sep) || !fs.existsSync(file)) {
        res.writeHead(404).end()
        return
      }
      pkg.served = true
      res.setHeader('Content-Type', MIME_TYPES[path.extname(file)] ?? 'application/octet-stream')
      res.setHeader('Cache-Control', 'no-cache')
      res.writeHead(200).end(fs.readFileSync(file))
    },

    setReload: (fn) => {
      reload = fn
    },

    warm: async () => {
      await Promise.all(
        [...packages].map(([key, pkg]) => ensureBuilt(key, pkg).catch((error: Error) => failed(key, error))),
      )
    },

    packages: () => [...new Set([...declared, ...packages.keys()])].sort(),
  }
}
