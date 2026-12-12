import { build, type Logger, type Plugin, type Rolldown } from 'vite'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { FILES } from '../../constants'
import type { MarinerProject } from '../../setup/setup'
import type { LinkMode } from '../link/types'
import { loadMarinerConfigFile } from '../../setup/utils'
import { createPointerSource, subresourceIntegrity } from '../build/navigator-output'
import {
  compareVersions,
  compatibilityLine,
  findInstalledPackage,
  mergeShared,
  parseSpecifier,
  sharedEntryName,
  sharedPointerPath,
} from './packages'
import { escapeRegExp } from '../utils/paths'
import { prefixFilter } from '../utils/vite'
import { MARINER_FE, withCompanions } from './mariner-cores'
import { resolveShared, withoutMarinerFe } from './resolve-shared'
import { indexSharedDir, readAppManifests, readSharedPackageManifests } from './shared-dir'
import type { SharedManifest, SharedPackageBuild, SharedPackageManifest } from './types'

const ENTRY_PREFIX = 'mariner-shared-entry:'

/** The module a shared build resolves a package's specifiers from: a file of that name in the install's dir */
const RESOLVE_FROM = '__mariner_shared__.js'

/** Names a `export { … } from` may re-export through Rolldown's CommonJS interop */
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/
const RESERVED = new Set(
  'await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield'.split(
    ' ',
  ),
)

/** Export names of a CommonJS module, read the only way they can be: by loading it in Node */
export const commonjsExportNames = (requireFrom: NodeJS.Require, specifier: string): string[] | null => {
  try {
    const exported = requireFrom(specifier) as unknown
    if ((typeof exported !== 'object' && typeof exported !== 'function') || exported === null) return []
    return Object.keys(exported).filter((name) => IDENTIFIER.test(name) && !RESERVED.has(name) && name !== '__esModule')
  } catch {
    return null
  }
}

/**
 * The entry module of each shared specifier: re-exports everything the package module exports.
 * ESM: `export *` (plus its default, which `export *` leaves out). CommonJS: Rolldown sees only a
 * default export, so the names come from Node and are re-exported one by one.
 */
export const sharedEntries = (resolveFrom: string): Plugin => {
  const importer = path.join(resolveFrom, RESOLVE_FROM)
  const requireFrom = createRequire(importer)

  return {
    name: 'mariner-shared-entries',
    enforce: 'pre',
    resolveId: {
      filter: { id: prefixFilter(ENTRY_PREFIX) },
      handler: (source) => (source.startsWith(ENTRY_PREFIX) ? `\0${source}` : null),
    },
    load: {
      filter: { id: prefixFilter(`\0${ENTRY_PREFIX}`) },
      async handler(id) {
        if (!id.startsWith(`\0${ENTRY_PREFIX}`)) return null
        const specifier = id.slice(ENTRY_PREFIX.length + 1)
        const resolved = await this.resolve(specifier, importer)
        if (!resolved || resolved.external) return this.error(`Cannot resolve "${specifier}" from ${resolveFrom}`)

        const target = JSON.stringify(specifier)
        const info = await this.load({ id: resolved.id })
        if (info.inputFormat !== 'cjs') {
          return (
            `export * from ${target}\n` +
            (info.exports.includes('default') ? `export { default } from ${target}\n` : '')
          )
        }

        const names = commonjsExportNames(requireFrom, specifier)
        if (names === null) {
          this.warn(`Could not load "${specifier}" in Node to list its exports: only its default export is shared.`)
        }
        const named = names?.length ? `export { ${names.join(', ')} } from ${target}\n` : ''
        return `${named}export { default } from ${target}\n`
      },
    },
  }
}

/**
 * mariner-fe's own build: an import of one of the build's entries from another of its modules (Helm's
 * `mariner-fe/lighthouse`) is that entry's module, so the entry's chunk holds the code and the importer imports it.
 * Resolved to the package's module instead, the code would go in a chunk of its own that the entry only re-exports:
 * a second module on every page that loads the entry. Only the package's own files are redirected: the entry modules
 * (`\0…`) and the resolutions made from `RESOLVE_FROM` reach the package's module
 */
export const coreEntryImports = (specifiers: readonly string[]): Plugin => ({
  name: 'mariner-shared-core-entries',
  enforce: 'pre',
  resolveId: {
    filter: { id: new RegExp(`^(?:${specifiers.map(escapeRegExp).join('|')})$`) },
    handler: (source, importer) =>
      specifiers.includes(source) && importer && !importer.startsWith('\0') && path.basename(importer) !== RESOLVE_FROM
        ? `\0${ENTRY_PREFIX}${source}`
        : null,
  },
})

/**
 * mariner-fe's own build: `__MARINER_DEV__`, which its cores read once, is whether this is a development build
 * (Vite's `isProduction`, what it replaces `process.env.NODE_ENV` by, an app's `.env` included). A production build's
 * minifier then leaves the development checks out: the cores' own `process.env.NODE_ENV` is asked in a `try` (a page
 * has no `process`), which no minifier sees through
 */
export const coreDevelopment = (): Plugin => {
  let development = 'true'
  return {
    name: 'mariner-shared-core-development',
    configResolved(config) {
      development = String(!config.isProduction)
    },
    transform: {
      filter: { code: /__MARINER_DEV__/ },
      handler: (code) => ({ code: code.replaceAll('__MARINER_DEV__', development), map: null }),
    },
  }
}

export type PackageSource = { dir: string; version: string; project?: MarinerProject }

type PackageTask = {
  name: string
  line: string
  specifiers: Set<string>
  apps: Set<string>
  /** Places the package is installed at this line: it is built from the one with the highest version */
  sources: PackageSource[]
}

export type BuildSharedOptions = {
  /** `dist/{rootBase}`: holds the app dirs; the shared dir is written inside it */
  distRoot: string
  rootBase?: string
  mode: string
  /** Every app Mariner knows of: a package is built from the install of an app that uses it */
  projects: MarinerProject[]
  /** Vite's logger for the package builds (`sail build` reports their lines as `_shared`'s) */
  customLogger?: Logger
  /**
   * `pinned` (default): no pointers, the link step then points every import at the hashed modules.
   * `pointer` (`--import-map`): a stable pointer per entry, which the code imports
   */
  links?: LinkMode
}

/** The config of the app a package is built from: its plugins and defines apply (Vue's feature flags, …) */
const appConfigOf = async (project: MarinerProject | undefined, mode: string) => {
  if (!project?.configFile) return undefined
  try {
    return (await loadMarinerConfigFile({ command: 'build', mode }, project.root))?.config
  } catch {
    return undefined
  }
}

/** The highest installed version wins; on a tie, an app's own install (its config applies) */
export const pickSource = (sources: PackageSource[]) =>
  [...sources].sort((a, b) => compareVersions(b.version, a.version) || (a.project ? -1 : 1))[0]

export type SharedPackageOptions = {
  name: string
  line: string
  specifiers: string[]
  source: PackageSource
  /** Every shared package: imports of the others become their URLs */
  shared: Map<string, string | null>
  rootBase?: string
  mode: string
  /** The shared dir: the package is written to `{sharedDir}/{name}@{line}/` */
  sharedDir: string
  minify?: boolean
  /** Vite's logger for the build (the dev server labels its lines `_shared`) */
  customLogger?: Logger
  /** Write a stable pointer per entry (default true; a pinned `sail build` has none) */
  pointers?: boolean
}

/**
 * Builds one package at one compatibility line: an entry per specifier (content-hashed) and a
 * stable pointer per entry (unless `pointers: false`). Returns what it built and the shared specifiers
 * its code imports. mariner-fe's Helm comes with Lighthouse's entry (`withCompanions`): Helm imports that entry's
 * module, which holds Lighthouse's code (`coreEntryImports`)
 */
export const buildSharedPackage = async (options: SharedPackageOptions) => {
  const key = `${options.name}@${options.line}`
  const specifiers = withCompanions(options.name, [...options.specifiers]).sort()
  const resolver = resolveShared({
    projects: [],
    shared: options.shared,
    rootBase: options.rootBase,
    self: options.name,
    resolveFrom: options.source.dir,
  })
  const appConfig = await appConfigOf(options.source.project, options.mode)

  const result = (await build({
    configFile: false,
    root: options.source.dir,
    mode: options.mode,
    logLevel: 'warn',
    customLogger: options.customLogger,
    publicDir: false,
    define: appConfig?.define,
    plugins: [
      ...(options.name === MARINER_FE ? [coreEntryImports(specifiers), coreDevelopment()] : []),
      ...(appConfig?.plugins ?? []),
      resolver,
      sharedEntries(options.source.dir),
    ],
    build: {
      outDir: path.join(options.sharedDir, key),
      // The modules an earlier build wrote stay: a page or a release may still load them (`sail link --prune`)
      emptyOutDir: false,
      copyPublicDir: false,
      manifest: false,
      minify: options.minify,
      modulePreload: { polyfill: false },
      rolldownOptions: {
        input: Object.fromEntries(
          specifiers.map((specifier) => [
            sharedEntryName(parseSpecifier(specifier)!.subpath),
            `${ENTRY_PREFIX}${specifier}`,
          ]),
        ),
        preserveEntrySignatures: 'strict',
        output: { format: 'es', entryFileNames: '[name]-[hash].js', chunkFileNames: '[name]-[hash].js' },
      },
    },
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[]

  const output = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output)
  const pointers: Record<string, string> = {}
  const entries: Record<string, string> = {}
  for (const file of output) {
    if (file.type !== 'chunk' || !file.isEntry || !file.facadeModuleId?.startsWith(`\0${ENTRY_PREFIX}`)) continue
    const specifier = file.facadeModuleId.slice(ENTRY_PREFIX.length + 1)
    if (options.pointers !== false) {
      const pointer = sharedPointerPath(options.name, options.line, parseSpecifier(specifier)!.subpath)
      await fsp.writeFile(
        path.join(options.sharedDir, pointer),
        createPointerSource(path.basename(file.fileName), file.exports),
      )
      pointers[specifier] = pointer
    }
    entries[specifier] = `${key}/${file.fileName}`
  }

  return {
    build: {
      name: options.name,
      version: options.source.version,
      line: options.line,
      pointers,
      entries,
      apps: [],
    } as SharedPackageBuild,
    /** Files written, relative to the shared dir (pointers excluded) */
    files: output.map((file) => `${key}/${file.fileName}`),
    /** Shared specifiers the package's own code imports (pinia → vue) */
    resolutions: resolver.resolutions(),
  }
}

/**
 * Before the shared packages are built again: what describes the last build goes (each package's manifest
 * and pointers, the index), its content-hashed modules stay. A page loaded before, or a release of an app,
 * may still import them; `sail link --prune` deletes the ones nothing needs
 */
const clearSharedIndex = async (sharedDir: string) => {
  for (const manifest of readSharedPackageManifests(sharedDir)) {
    for (const pointer of Object.values(manifest.pointers ?? {})) {
      await fsp.rm(path.join(sharedDir, pointer), { force: true })
    }
    await fsp.rm(path.join(sharedDir, `${manifest.name}@${manifest.line}`, FILES.sharedPackageManifest), {
      force: true,
    })
  }
  await fsp.rm(path.join(sharedDir, FILES.sharedManifest), { force: true })
}

/**
 * Builds every dependency the apps in `distRoot` share by URL into `distRoot/_shared/`: one build
 * per package and compatibility line (`vue@3`), with an entry per specifier the apps import (and with
 * `links: 'pointer'` a stable pointer per entry), and `mariner-shared.json`. Apps that bundle everything
 * need none of it, so with no shared usage there is no index (earlier modules stay for `sail link --prune`).
 * mariner-fe's cores are one of them when an app loads one (`mariner-fe@{line}/lighthouse-[hash].js`,
 * `helm-[hash].js`, Helm importing Lighthouse's entry): a build like any other, from the app's install, with
 * `process.env.NODE_ENV` replaced as Vite does for the mode
 */
export const buildSharedDeps = async (options: BuildSharedOptions): Promise<SharedManifest | null> => {
  const sharedDir = path.join(options.distRoot, FILES.sharedDir)
  const projectsByName = new Map(options.projects.map((project) => [project.mariner, project]))
  // mariner-fe is never listed: its Lighthouse core comes in through the manifests, as the apps load it
  const shared = withoutMarinerFe(mergeShared(options.projects.map((project) => project.configFile?.config?.shared)))

  const tasks = new Map<string, PackageTask>()
  const taskFor = (name: string, line: string) => {
    const key = `${name}@${line}`
    let task = tasks.get(key)
    if (!task) {
      task = { name, line, specifiers: new Set(), apps: new Set(), sources: [] }
      tasks.set(key, task)
    }
    return task
  }
  const addSource = (task: PackageTask, dir: string, project?: MarinerProject) => {
    if (task.sources.some((source) => source.dir === dir)) return
    const installed = findInstalledPackage(task.name, dir)
    if (installed && compatibilityLine(installed.version) === task.line) {
      task.sources.push({ dir, version: installed.version, project })
    }
  }

  for (const manifest of readAppManifests(options.distRoot)) {
    for (const usage of Object.values(manifest.shared ?? {})) {
      if (!shared.has(usage.name)) shared.set(usage.name, usage.range)
      const task = taskFor(usage.name, usage.line)
      usage.specifiers.forEach((specifier) => task.specifiers.add(specifier))
      task.apps.add(manifest.name)
      const project = projectsByName.get(manifest.name)
      if (project) addSource(task, project.root, project)
    }
  }

  await clearSharedIndex(sharedDir)
  if (tasks.size === 0) return null

  // Shared packages import each other (pinia → vue, react-dom → react): a build can find new
  // specifiers or packages, so build until every specifier any build resolved has been built
  const built = new Map<string, { specifiers: Set<string>; output: SharedPackageBuild; files: string[] }>()
  const nextToBuild = () =>
    [...tasks].find(([key, task]) =>
      [...task.specifiers].some((specifier) => !built.get(key)?.specifiers.has(specifier)),
    )

  let next: [string, PackageTask] | undefined
  while ((next = nextToBuild())) {
    const [key, task] = next
    addSource(task, process.cwd()) // last resort: a package hoisted to the workspace root
    const source = pickSource(task.sources)
    if (!source) {
      throw new Error(
        `Cannot build shared "${key}": it is not installed for any app being built. ` +
          `Rebuild the apps that use it (${[...task.apps].join(', ')}).`,
      )
    }

    const specifiers = [...task.specifiers]
    const {
      build: output,
      files,
      resolutions,
    } = await buildSharedPackage({
      name: task.name,
      line: task.line,
      specifiers,
      source,
      shared,
      rootBase: options.rootBase,
      mode: options.mode,
      sharedDir,
      customLogger: options.customLogger,
      pointers: options.links === 'pointer',
    })
    built.set(key, { specifiers: new Set(specifiers), output, files })

    // What this package imports from other shared packages is used by the same apps
    for (const resolution of resolutions) {
      const dependency = taskFor(resolution.name, resolution.line)
      dependency.specifiers.add(resolution.specifier)
      task.apps.forEach((app) => dependency.apps.add(app))
      addSource(dependency, resolution.fromDir)
    }
  }

  // Each package records its own build, so a dist dir merged from separate builds can be indexed again
  for (const [key, { output, files }] of built) {
    const integrity: Record<string, string> = {}
    for (const file of [...files].sort()) {
      if (file.endsWith('.js')) integrity[file] = subresourceIntegrity(await fsp.readFile(path.join(sharedDir, file)))
    }
    const packageManifest: SharedPackageManifest = {
      ...output,
      apps: [...tasks.get(key)!.apps].sort(),
      links: options.links ?? 'pinned',
      files: [...files].sort(),
      integrity,
      pins: {},
    }
    await fsp.writeFile(
      path.join(sharedDir, key, FILES.sharedPackageManifest),
      JSON.stringify(packageManifest, null, 2) + '\n',
    )
  }

  return (await indexSharedDir(options.distRoot))!
}
