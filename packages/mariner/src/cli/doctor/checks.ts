import fs from 'node:fs'
import path from 'node:path'
import { X509Certificate } from 'node:crypto'
import satisfies from 'semver/functions/satisfies'
import type { MarinerUserConfig } from '../../config'
import { FILES } from '../../constants'
// The small defaults module, not dev.ts or https.ts: the doctor's chunk must not take the dev server along
import { CERTIFICATE_DAYS, CERTIFICATE_PATH, getHmrPortBase } from '../../server/dev/defaults'
import { linkDist, linkModes, linkProblems } from '../../server/link/link'
import { checkableRange, rangeMismatchMessage } from '../../server/shared/ranges'
import {
  compareVersions,
  compatibilityLine,
  declaredRange,
  findInstalledPackage,
  normalizeShared,
} from '../../server/shared/packages'
import { readAppManifests } from '../../server/shared/shared-dir'
import * as M from '../messages/doctor'
import { fleetAppProblems } from '../steps/setup'
import { isPortFree } from '../steps/port'
import { addCommand, packageManager } from '../utils/package-manager'
import type { CliPackage } from '../version'
import type { DoctorCheck, DoctorGroup, DoctorStatus } from './types'
import type { DoctorApp, DoctorWorkspace } from './workspace'

/** What the checks look at: the workspace, and what they compare it with */
export type DoctorContext = DoctorWorkspace & {
  /** The running Node.js version (`26.14.0`) */
  node: string
  /** mariner-fe's own package.json: engines, peer dependencies */
  cli: Pick<CliPackage, 'engines' | 'peerDependencies'>
  /** The dev port and hostname `sail dev` would take */
  port: number
  hostname: string
  /** Where `sail build` writes: `{dist}/{rootBase}`, absolute */
  distRoot: string
  /** The base path the build is served from (its URLs start with `/{rootBase}/`) */
  rootBase: string
  /** Now, in milliseconds (tests pass their own) */
  now: number
  /** Whether a port is free (tests pass their own) */
  portFree?: (port: number, hostname: string) => Promise<boolean>
}

/** What the doctor is told rather than finds: the checks' context without the workspace */
export type DoctorSettings = Omit<DoctorContext, keyof DoctorWorkspace>

const check = (
  id: string,
  group: DoctorGroup,
  status: DoctorStatus,
  title: string,
  details: string[] = [],
  fix?: string,
): DoctorCheck => ({ id, group, status, title, details, ...(fix !== undefined && status !== 'ok' && { fix }) })

/** A path for messages: relative to the workspace, with `/` */
const relative = (context: DoctorContext, file: string) =>
  path.relative(context.cwd, file).split(path.sep).join('/') || '.'

const selectable = (context: DoctorContext) => context.apps.filter((app) => app.navigator)

const typescriptApps = (context: DoctorContext) =>
  context.apps.filter((app) => app.navigator === `${FILES.navigator}.ts`)

const loaded = (context: DoctorContext) =>
  context.apps.filter((app): app is DoctorApp & { config: MarinerUserConfig } => !!app.config)

const byVersion = (entries: [version: string, app: string][]) => {
  const versions = new Map<string, string[]>()
  for (const [version, app] of entries) versions.set(version, [...(versions.get(version) ?? []), app])
  return [...versions.keys()].sort((a, b) => compareVersions(b, a))
}

// Environment

export const nodeCheck = (context: DoctorContext): DoctorCheck => {
  const range = context.cli.engines?.node
  if (!range) return check('node', 'environment', 'skip', M.NODE_UNKNOWN(context.node))
  return satisfies(context.node, range, { includePrerelease: true })
    ? check('node', 'environment', 'ok', M.NODE_OK(context.node, range))
    : check('node', 'environment', 'fail', M.NODE_FAIL(context.node, range), [], M.NODE_FIX)
}

/** sail generate runs each TypeScript app's own TypeScript (mariner-fe's optional peer: `>=5`) */
export const typescriptCheck = (context: DoctorContext): DoctorCheck => {
  const apps = typescriptApps(context)
  if (apps.length === 0) return check('typescript', 'environment', 'skip', M.TS_NONE)
  const range = context.cli.peerDependencies?.typescript ?? '>=5.0.0'
  const found: [string, string][] = []
  const problems: string[] = []
  for (const app of apps) {
    const installed = findInstalledPackage('typescript', app.root)
    if (!installed) problems.push(M.TS_MISSING(app.name, app.folder))
    else if (!satisfies(installed.version, range, { includePrerelease: true })) {
      problems.push(M.TS_OLD(app.name, installed.version, range))
    } else found.push([installed.version, app.name])
  }
  if (problems.length > 0) {
    return check(
      'typescript',
      'environment',
      'warn',
      M.TS_PROBLEMS,
      problems,
      M.TS_FIX(addCommand(packageManager(context.cwd), 'typescript', true)),
    )
  }
  return check('typescript', 'environment', 'ok', M.TS_OK(byVersion(found), apps.length))
}

// Workspace

export const appsCheck = (context: DoctorContext): DoctorCheck =>
  context.apps.length === 0
    ? check('apps', 'workspace', 'fail', M.NO_APPS(context.cwd), [], M.NO_APPS_FIX)
    : check('apps', 'workspace', 'ok', M.APPS_OK(context.apps.map((app) => app.name)))

export const configsCheck = (context: DoctorContext): DoctorCheck => {
  const failed = context.apps.filter((app) => app.configError !== undefined)
  if (context.apps.length === 0) return check('configs', 'workspace', 'skip', M.CONFIGS_OK)
  return failed.length === 0
    ? check('configs', 'workspace', 'ok', M.CONFIGS_OK)
    : check(
        'configs',
        'workspace',
        'fail',
        M.CONFIGS_FAIL,
        failed.map((app) => M.CONFIG_ERROR(app.folder, app.configFile, app.configError!)),
        M.CONFIGS_FIX,
      )
}

export const navigatorsCheck = (context: DoctorContext): DoctorCheck => {
  const without = context.apps.filter((app) => !app.navigator)
  if (context.apps.length === 0) return check('navigators', 'workspace', 'skip', M.NAVIGATORS_OK)
  return without.length === 0
    ? check('navigators', 'workspace', 'ok', M.NAVIGATORS_OK)
    : check(
        'navigators',
        'workspace',
        'warn',
        M.NAVIGATORS_WARN,
        without.map((app) => M.NO_NAVIGATOR(app.name, app.folder)),
        M.NAVIGATORS_FIX,
      )
}

export const namesCheck = (context: DoctorContext): DoctorCheck => {
  const folders = new Map<string, string[]>()
  for (const app of context.apps) folders.set(app.name, [...(folders.get(app.name) ?? []), app.folder])
  const same = [...folders].filter(([, list]) => list.length > 1)
  if (context.apps.length === 0) return check('names', 'workspace', 'skip', M.NAMES_OK)
  return same.length === 0
    ? check('names', 'workspace', 'ok', M.NAMES_OK)
    : check(
        'names',
        'workspace',
        'fail',
        M.NAMES_FAIL,
        same.map(([name, list]) => M.SAME_NAME(name, list)),
        M.NAMES_FIX,
      )
}

/**
 * Whether a build keeps the navigator's exports. `defineMarinerConfig()` sets
 * `build.rolldownOptions.preserveEntrySignatures` (`exports-only`, and the app cannot override it); a plain
 * config leaves Vite's app default, under which Rolldown drops the entry's exports: the navigator builds
 * as an empty module. Read from the loaded config, so a config that wraps defineMarinerConfig() in a
 * helper passes, and so does a hand-written one that sets the option itself.
 */
export const keepsExports = (config: MarinerUserConfig) => {
  const signatures =
    config.build?.rolldownOptions?.preserveEntrySignatures ??
    (config.build as { rollupOptions?: { preserveEntrySignatures?: unknown } } | undefined)?.rollupOptions
      ?.preserveEntrySignatures
  return signatures !== undefined && signatures !== false
}

export const defineConfigCheck = (context: DoctorContext): DoctorCheck => {
  const apps = loaded(context)
  if (apps.length === 0) return check('define-config', 'workspace', 'skip', M.DEFINE_OK)
  const plain = apps.filter((app) => !keepsExports(app.config))
  return plain.length === 0
    ? check('define-config', 'workspace', 'ok', M.DEFINE_OK)
    : check(
        'define-config',
        'workspace',
        'fail',
        M.DEFINE_FAIL,
        plain.map((app) => M.NO_DEFINE(app.name, app.folder, app.configFile)),
        M.DEFINE_FIX,
      )
}

export const fleetConfigCheck = (context: DoctorContext): DoctorCheck => {
  if (context.fleetText === null) return check('fleet-config', 'workspace', 'skip', M.FLEET_NONE)
  if (context.fleetProblem) {
    return check('fleet-config', 'workspace', 'fail', context.fleetProblem.replace(/^Ignoring /, ''), [], M.FLEET_FIX)
  }
  return check('fleet-config', 'workspace', 'ok', M.FLEET_OK(Object.keys(context.fleets ?? {})))
}

export const fleetAppsCheck = (context: DoctorContext): DoctorCheck => {
  if (!context.fleets) return check('fleet-apps', 'workspace', 'skip', M.FLEET_APPS_OK)
  const problems = fleetAppProblems(
    context.fleets,
    context.apps.map((app) => app.name),
  )
  return problems.length === 0
    ? check('fleet-apps', 'workspace', 'ok', M.FLEET_APPS_OK)
    : check('fleet-apps', 'workspace', 'warn', M.FLEET_APPS_WARN, problems, M.FLEET_APPS_FIX)
}

/** Each app's plugins run on the Vite it has installed: it must be one mariner-fe takes (its peer range) */
export const viteCheck = (context: DoctorContext): DoctorCheck => {
  const range = context.cli.peerDependencies?.vite ?? '^8.0.0'
  const apps = selectable(context)
  if (apps.length === 0) return check('vite', 'workspace', 'skip', M.VITE_OK([], range))
  const found: [string, string][] = []
  const problems: string[] = []
  for (const app of apps) {
    const installed = findInstalledPackage('vite', app.root)
    if (!installed) problems.push(M.VITE_MISSING(app.name))
    else if (!satisfies(installed.version, range, { includePrerelease: true })) {
      problems.push(M.VITE_WRONG(app.name, installed.version))
    } else found.push([installed.version, app.name])
  }
  return problems.length === 0
    ? check('vite', 'workspace', 'ok', M.VITE_OK(byVersion(found), range))
    : check(
        'vite',
        'workspace',
        'fail',
        M.VITE_FAIL(range),
        problems,
        M.VITE_FIX(addCommand(packageManager(context.cwd), `vite@${range}`, true)),
      )
}

// Shared dependencies

/** Each app that shares packages, with what it shares: package → the range its config gives (null: package.json's) */
const sharing = (context: DoctorContext) =>
  loaded(context)
    .filter((app) => app.navigator)
    .map((app) => ({ app, shared: normalizeShared(app.config.shared) }))
    .filter(({ shared }) => shared.size > 0)

export const sharedInstalledCheck = (context: DoctorContext): DoctorCheck => {
  const apps = sharing(context)
  if (apps.length === 0) return check('shared-installed', 'shared', 'skip', M.SHARED_NONE)
  const problems: string[] = []
  const names = new Set<string>()
  let first: { app: DoctorApp; name: string } | undefined
  for (const { app, shared } of apps) {
    for (const name of shared.keys()) {
      names.add(name)
      if (findInstalledPackage(name, app.root)) continue
      problems.push(M.SHARED_MISSING(app.name, name))
      first ??= { app, name }
    }
  }
  if (!first) return check('shared-installed', 'shared', 'ok', M.SHARED_INSTALLED_OK([...names]))
  const add = `${addCommand(packageManager(context.cwd), first.name)} in ${first.app.folder}`
  return check('shared-installed', 'shared', 'warn', M.SHARED_INSTALLED_WARN, problems, M.SHARED_INSTALLED_FIX(add))
}

/**
 * The version each shared package line is built from is the highest one installed for the apps sharing
 * it (as `sail build` and `sail dev` pick it); every one of those apps should accept it: its config's
 * range, else its package.json's (`workspace:*`, `catalog:` and tags cannot be checked)
 */
export const sharedRangesCheck = (context: DoctorContext): DoctorCheck => {
  const apps = sharing(context)
  if (apps.length === 0) return check('shared-ranges', 'shared', 'skip', M.SHARED_NONE)
  const uses: { app: DoctorApp; name: string; line: string; range: string | null }[] = []
  const versions = new Map<string, string>()
  for (const { app, shared } of apps) {
    for (const [name, configRange] of shared) {
      const installed = findInstalledPackage(name, app.root)
      if (!installed) continue
      const line = compatibilityLine(installed.version)
      const key = `${name}@${line}`
      const highest = versions.get(key)
      if (!highest || compareVersions(installed.version, highest) > 0) versions.set(key, installed.version)
      uses.push({ app, name, line, range: configRange ?? declaredRange(app.root, name) })
    }
  }
  const problems = uses.flatMap(({ app, name, line, range }) => {
    const version = versions.get(`${name}@${line}`)!
    const checkable = checkableRange(range)
    return checkable && !satisfies(version, checkable, { includePrerelease: true })
      ? [rangeMismatchMessage({ app: app.name, key: `${name}@${line}`, name, range: range!, version })]
      : []
  })
  const shared = [...versions].map(([key, version]) => `${key} (${version})`).sort()
  return problems.length === 0
    ? check('shared-ranges', 'shared', 'ok', M.RANGES_OK(shared))
    : check('shared-ranges', 'shared', 'warn', M.RANGES_WARN, problems, M.RANGES_FIX)
}

// Dev server

export const portCheck = async (context: DoctorContext): Promise<DoctorCheck> => {
  const free = await (context.portFree ?? isPortFree)(context.port, context.hostname)
  return free
    ? check('dev-port', 'dev', 'ok', M.PORT_OK(context.port, context.hostname))
    : check('dev-port', 'dev', 'warn', M.PORT_BUSY(context.port, context.hostname), [], M.PORT_FIX)
}

/** sail dev gives each app (or shared fleet) a Vite server with an HMR port, from its port's block of 100 */
export const hmrCheck = async (context: DoctorContext): Promise<DoctorCheck> => {
  const count = selectable(context).length
  if (count === 0) return check('hmr-ports', 'dev', 'skip', M.NO_HMR)
  const first = getHmrPortBase(context.port)
  const ports = Array.from({ length: Math.min(count, 100) }, (_, i) => first + i)
  const free = await Promise.all(ports.map((port) => (context.portFree ?? isPortFree)(port, context.hostname)))
  const busy = ports.filter((_, i) => !free[i])
  return busy.length === 0
    ? check('hmr-ports', 'dev', 'ok', M.HMR_OK(first, ports.at(-1)!))
    : check('hmr-ports', 'dev', 'warn', M.HMR_BUSY(busy), [], M.HMR_FIX)
}

const DAY = 24 * 60 * 60 * 1000

const isoDate = (time: number) => new Date(time).toISOString().slice(0, 10)

/**
 * `sail dev --https`'s cached certificate: when its file is younger than 30 days it is used as it is (by
 * the file's ctime, not the certificate's own dates), else replaced. An expired certificate in a file
 * younger than that would be served, and browsers refuse it.
 */
export const certificateCheck = (context: DoctorContext): DoctorCheck => {
  const file = path.join(context.cwd, CERTIFICATE_PATH)
  const name = relative(context, file)
  let text: string
  let changed: number
  try {
    text = fs.readFileSync(file, 'utf8')
    changed = fs.statSync(file).ctimeMs
  } catch {
    return check('https-cert', 'dev', 'skip', M.CERT_NONE)
  }
  let validTo: number
  try {
    const pem = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(text)?.[0]
    if (!pem) throw new Error('no certificate')
    validTo = new Date(new X509Certificate(pem).validTo).getTime()
    if (Number.isNaN(validTo)) throw new Error('no expiry date')
  } catch {
    return check('https-cert', 'dev', 'warn', M.CERT_BROKEN(name), [], M.CERT_FIX(name))
  }
  if (validTo > context.now) return check('https-cert', 'dev', 'ok', M.CERT_OK(isoDate(validTo)))
  const reused = context.now - changed <= CERTIFICATE_DAYS * DAY
  return reused
    ? check('https-cert', 'dev', 'warn', M.CERT_STUCK(isoDate(validTo)), [], M.CERT_FIX(name))
    : check('https-cert', 'dev', 'ok', M.CERT_RENEWS(isoDate(validTo)))
}

// Types

const mtime = (file: string) => {
  try {
    return fs.statSync(file).mtimeMs
  } catch {
    return undefined
  }
}

/** `.mariner/mariner.d.ts` (what `sail generate` writes in the working directory) against the TypeScript navigators */
export const typesCheck = (context: DoctorContext): DoctorCheck => {
  const apps = typescriptApps(context)
  if (apps.length === 0) return check('types', 'types', 'skip', M.TYPES_NONE)
  const file = path.join(context.cwd, FILES.typeDir, FILES.typeFile)
  const name = relative(context, file)
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return check('types', 'types', 'warn', M.TYPES_MISSING(name), [], M.TYPES_FIX)
  }
  const written = mtime(file) ?? 0
  const declared = new Set([...text.matchAll(/declare module ['"]navigator:([^'"]+)['"]/g)].map((match) => match[1]))
  const names = new Set(context.apps.map((app) => app.name))
  const problems = [
    ...apps.flatMap((app) => {
      if (!declared.has(app.name)) return [M.TYPES_NOT_IN(app.name)]
      const navigator = path.join(app.root, app.navigator!)
      return (mtime(navigator) ?? 0) > written ? [M.TYPES_NEWER(app.name, `${app.folder}/${app.navigator}`)] : []
    }),
    ...[...declared].filter((app) => !names.has(app)).map((app) => M.TYPES_GONE(app)),
  ]
  return problems.length === 0
    ? check('types', 'types', 'ok', M.TYPES_OK(name, declared.size))
    : check('types', 'types', 'warn', M.TYPES_STALE(name), problems, M.TYPES_FIX)
}

// Build

/**
 * How the code of `{dist}/{rootBase}` reaches `_shared/`: linked (`sail build`: every import of a shared
 * package names its hashed module) or by pointers (`sail build --import-map`). A dry run of the link step
 * finds what a page would miss (a module the dir lacks) and what is not linked yet (a dir merged from
 * separate builds, before `sail link`).
 */
export const linksCheck = async (context: DoctorContext): Promise<DoctorCheck> => {
  const dir = relative(context, context.distRoot)
  if (!fs.existsSync(context.distRoot)) return check('links', 'build', 'skip', M.BUILD_NONE(dir))
  if (readAppManifests(context.distRoot).length === 0) return check('links', 'build', 'skip', M.BUILD_NO_APPS(dir))
  const modes = linkModes(context.distRoot)
  if (modes.pinned.length > 0 && modes.pointer.length > 0) {
    return check(
      'links',
      'build',
      'warn',
      M.LINKS_MIXED(dir),
      [M.LINKS_MIXED_PINNED(modes.pinned), M.LINKS_MIXED_POINTER(modes.pointer)],
      M.LINKS_MIXED_FIX,
    )
  }
  const mode = modes.pinned.length > 0 ? 'pinned' : 'pointer'
  let result: Awaited<ReturnType<typeof linkDist>>
  try {
    result = await linkDist({ distRoot: context.distRoot, rootBase: context.rootBase, mode, dryRun: true })
  } catch (error) {
    return check('links', 'build', 'fail', M.LINKS_UNREADABLE(dir), [(error as Error).message], M.LINKS_REBUILD_FIX)
  }
  const problems = linkProblems(result)
  if (problems.length > 0) {
    return check('links', 'build', 'fail', M.LINKS_MISSING(dir), problems, M.LINKS_MISSING_FIX)
  }
  const apps = result.apps.length
  if (mode === 'pointer') {
    return result.changed.length === 0
      ? check('links', 'build', 'ok', M.LINKS_POINTER_OK(dir, apps))
      : check('links', 'build', 'warn', M.LINKS_POINTER_PINNED(dir), result.changed, M.LINKS_POINTER_FIX)
  }
  const unlinked = [...result.changed, ...result.pointersRemoved]
  return unlinked.length === 0
    ? check('links', 'build', 'ok', M.LINKS_OK(dir, apps, result.pinned))
    : check('links', 'build', 'warn', M.LINKS_STALE(dir), unlinked, M.LINKS_FIX)
}

/**
 * The import map of `{dist}/{rootBase}` against the apps built there. Only `--import-map` builds have one,
 * and it is optional there; a stale one misleads, and linked code does not read one
 */
export const importMapCheck = (context: DoctorContext): DoctorCheck => {
  const dir = relative(context, context.distRoot)
  if (!fs.existsSync(context.distRoot)) return check('import-map', 'build', 'skip', M.BUILD_NONE(dir))
  const manifests = readAppManifests(context.distRoot)
  if (manifests.length === 0) return check('import-map', 'build', 'skip', M.BUILD_NO_APPS(dir))
  const file = path.join(context.distRoot, `${FILES.importMap}.json`)
  const name = relative(context, file)
  const pinned = manifests.filter((manifest) => manifest.links === 'pinned').map((manifest) => manifest.name)
  if (pinned.length === manifests.length) {
    return fs.existsSync(file)
      ? check('import-map', 'build', 'warn', M.MAP_UNUSED(name), [], M.MAP_UNUSED_FIX)
      : check('import-map', 'build', 'skip', M.MAP_NOT_NEEDED(dir))
  }
  let imports: Record<string, unknown>
  try {
    imports = (JSON.parse(fs.readFileSync(file, 'utf8')) as { imports?: Record<string, unknown> }).imports ?? {}
  } catch {
    return check('import-map', 'build', 'ok', M.MAP_MISSING(dir, manifests.length))
  }
  const written = mtime(file) ?? 0
  const problems = manifests.flatMap((manifest) => {
    if (!(`navigator:${manifest.name}` in imports)) return [M.MAP_LACKS(manifest.name)]
    const built = mtime(path.join(context.distRoot, manifest.name, FILES.manifest)) ?? 0
    return built > written ? [M.MAP_OLDER(manifest.name)] : []
  })
  return problems.length === 0
    ? check('import-map', 'build', 'ok', M.MAP_OK(dir, manifests.length))
    : check('import-map', 'build', 'warn', M.MAP_STALE(name), problems, M.MAP_FIX)
}

type GroupChecks = (context: DoctorContext) => DoctorCheck[] | Promise<DoctorCheck[]>

/** The checks, by group, in the order they run and print */
export const DOCTOR_GROUPS: [DoctorGroup, GroupChecks][] = [
  ['environment', (context) => [nodeCheck(context), typescriptCheck(context)]],
  [
    'workspace',
    (context) => [
      appsCheck(context),
      configsCheck(context),
      navigatorsCheck(context),
      namesCheck(context),
      defineConfigCheck(context),
      fleetConfigCheck(context),
      fleetAppsCheck(context),
      viteCheck(context),
    ],
  ],
  ['shared', (context) => [sharedInstalledCheck(context), sharedRangesCheck(context)]],
  ['dev', async (context) => [await portCheck(context), await hmrCheck(context), certificateCheck(context)]],
  ['types', (context) => [typesCheck(context)]],
  ['build', async (context) => [await linksCheck(context), importMapCheck(context)]],
]
