import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import satisfies from 'semver/functions/satisfies'
import type { MarinerUserConfig } from '../../config'
import { cargoConfigProblem } from '../../config/cargo'
import { serverRendered, ssrCachePolicy, ssrConfigProblem } from '../../config/ssr-cache'
import { CARGO_INLINE_LINE, FILES, NAVIGATOR_MODULE_PREFIX, RESERVED_APP_NAMES } from '../../constants'
// The small defaults module, not dev.ts or https.ts: the doctor's chunk must not take the dev server along
import { certificateValidity, reusableCertificate } from '../../server/dev/certificate'
import { CERTIFICATE_PATH, getHmrPortBase } from '../../server/dev/defaults'
import { compareImports, versionName } from '../../server/check/compare'
import { distVersions } from '../../server/check/sources'
import { namesOnlyMapApps, takesOverrides } from '../../server/import-map/names-only'
import { hasOverlay } from '../../server/import-map/overlay'
import { appsNewerThanIsland, readIslandRecord } from '../../server/island'
import { fullImportMapFiles, linkDist, linkModes, linkProblems } from '../../server/link/link'
import { servesCargo } from '../../server/build/navigator-output'
import { navigatorImports } from '../../server/build/server-imports'
import { releaseMissingFiles } from '../../server/releases/files'
import { hasInlineCargoLine } from '../../server/serve/inline-cargo'
import { CacheStoreError, type CacheStoreSpec, cacheStoreSpec, specText } from '../../server/serve/cache-store'
import {
  readCanary as readCanaryFile,
  readIndexFile,
  readRecord,
  readRecords,
  releaseIndex,
} from '../../server/releases/records'
import { readSharedRecords, sharedReleaseMissingFiles } from '../../server/releases/shared-releases'
import { checkableRange, rangeMismatchMessage } from '../../server/shared/ranges'
import {
  compareVersions,
  compatibilityLine,
  declaredRange,
  findInstalledPackage,
  normalizeShared,
} from '../../server/shared/packages'
import { readAppManifests } from '../../server/shared/shared-dir'
// The template helpers only (node:path): not the preview handler
import { hasPlaceholder, hostTemplateFile } from '../../server/preview/template'
import { builtCargoIn } from '../../server/utils/built-cargo'
import * as M from '../messages/doctor'
import type { SelectionFlags } from '../prompt/selection'
import { fleetAppProblems } from '../steps/setup'
import { isPortFree } from '../steps/port'
import { addCommand, packageManager } from '../utils/package-manager'
import type { CliPackage } from '../version'
import type { SettingsInUse } from './settings'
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
  /** The apps `sail dev` ran last (its remembered choices), for the HMR ports; none: every app */
  devSelection?: SelectionFlags
  /** `SAIL_CACHE_STORE`, or the fleet config's `serve.cacheStore`: the cache store `sail serve` would share the renders in (undefined: none) */
  cacheStore?: string
  /** The options the fleet config and the environment set, for the list of them */
  settings?: SettingsInUse
  /** Where mariner-fe is installed (its folder): unstorage, an optional peer, is looked up from it */
  marinerRoot?: string
  /** Whether something answers at a host and port (tests pass their own) */
  reachable?: (host: string, port: number) => Promise<boolean>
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
  // `_shared`, `_fleet`, `_preview`: an app with one of these names would share its URLs with Mariner's own
  const reserved = context.apps.filter((app) => RESERVED_APP_NAMES.includes(app.name))
  if (context.apps.length === 0) return check('names', 'workspace', 'skip', M.NAMES_OK)
  if (same.length > 0) {
    return check(
      'names',
      'workspace',
      'fail',
      M.NAMES_FAIL,
      [
        ...same.map(([name, list]) => M.SAME_NAME(name, list)),
        ...reserved.map((app) => M.RESERVED_NAME(app.name, app.folder)),
      ],
      M.NAMES_FIX,
    )
  }
  if (reserved.length > 0) {
    return check(
      'names',
      'workspace',
      'fail',
      M.NAMES_RESERVED(reserved.map((app) => app.name)),
      reserved.map((app) => M.RESERVED_NAME(app.name, app.folder)),
      M.NAMES_RESERVED_FIX(RESERVED_APP_NAMES),
    )
  }
  return check('names', 'workspace', 'ok', M.NAMES_OK)
}

export const fleetConfigCheck = (context: DoctorContext): DoctorCheck => {
  const { fleetFile, fleetProblem } = context
  if (fleetFile === undefined) return check('fleet-config', 'workspace', 'skip', M.FLEET_NONE)
  if (fleetProblem) {
    const ignored = fleetProblem.startsWith('Ignoring ')
    return check(
      'fleet-config',
      'workspace',
      'fail',
      fleetProblem.replace(/^Ignoring /, ''),
      [],
      ignored ? M.FLEET_FIX : M.FLEET_STOPS_FIX,
    )
  }
  return check('fleet-config', 'workspace', 'ok', M.FLEET_OK(Object.keys(context.fleets ?? {}), fleetFile))
}

/** The commands' options the workspace's config and the environment set, and the apps' defaults */
export const settingsCheck = ({ settings, fleetFile }: DoctorContext): DoctorCheck =>
  !settings || settings.lines.length === 0
    ? check('settings', 'workspace', 'skip', M.SETTINGS_NONE)
    : check(
        'settings',
        'workspace',
        'ok',
        M.SETTINGS_OK(settings.fromFile, fleetFile, settings.fromEnv),
        settings.lines,
      )

/**
 * What a fleet config's defaults and an app's own config leave without effect: an option of the app's in a shared
 * fleet, whose one Vite takes it from the fleet's defaults, and the defaults of an app's second fleet
 */
export const fleetOptionsCheck = async (context: DoctorContext): Promise<DoctorCheck> => {
  const fleets = Object.entries(context.fleets ?? {})
  const { ignoredInFleet } = await import('../../setup/defaults')
  const problems = fleets
    .filter(([, fleet]) => fleet.mode === 'shared')
    .flatMap(([name, fleet]) =>
      context.apps.flatMap((app) => {
        const config = app.own ?? app.config
        const ignored = config && fleet.apps.includes(app.name) ? ignoredInFleet(config) : []
        return ignored.length > 0 ? [M.FLEET_IGNORES(app.name, name, ignored)] : []
      }),
    )
  const withDefaults = Object.entries(context.fleetConfig?.fleets ?? {}).flatMap(([name, fleet]) =>
    !Array.isArray(fleet) && fleet.defaults ? [{ name, apps: fleet.apps }] : [],
  )
  for (const app of context.apps) {
    const [first, ...others] = withDefaults.filter((fleet) => fleet.apps.includes(app.name)).map(({ name }) => name)
    if (others.length > 0) problems.push(M.FLEET_SECOND_DEFAULTS(app.name, first!, others))
  }
  if (problems.length > 0) {
    return check('fleet-options', 'workspace', 'warn', M.FLEET_OPTIONS_WARN, problems, M.FLEET_OPTIONS_FIX)
  }
  return check('fleet-options', 'workspace', fleets.length > 0 ? 'ok' : 'skip', M.FLEET_OPTIONS_OK)
}

export const fleetAppsCheck = (context: DoctorContext): DoctorCheck => {
  if (!context.fleets) return check('fleet-apps', 'workspace', 'skip', M.FLEET_APPS_OK)
  const problems = fleetAppProblems(
    context.fleets,
    context.apps.map((app) => app.name),
    context.fleetFile,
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

/**
 * How many Vite servers `sail dev` starts, each with an HMR port: one per isolated app, one for a shared
 * fleet's apps. For the selection `sail dev` ran last (`--all`, `-n`, `--fleet`, as remembered), else every
 * app on its own (`sail dev --all`). `fleet`: the shared fleet whose apps share a server
 */
export const devViteServers = (context: DoctorContext) => {
  const names = selectable(context).map((app) => app.name)
  const flags = context.devSelection ?? {}
  const entry = flags.fleet ? context.fleets?.[flags.fleet] : undefined
  const apps = flags.all
    ? names
    : flags.navigator?.length
      ? names.filter((name) => flags.navigator!.includes(name))
      : entry
        ? names.filter((name) => entry.apps.includes(name))
        : names
  const inFleet = entry?.mode === 'shared' ? apps.filter((name) => entry.apps.includes(name)) : []
  return {
    servers: apps.length - inFleet.length + (inFleet.length > 0 ? 1 : 0),
    ...(inFleet.length > 0 && { fleet: flags.fleet }),
    remembered: context.devSelection !== undefined,
  }
}

/** sail dev gives each Vite server (an app, or a shared fleet's apps) an HMR port, from its port's block of 100 */
export const hmrCheck = async (context: DoctorContext): Promise<DoctorCheck> => {
  const { servers, fleet, remembered } = devViteServers(context)
  if (servers === 0) return check('hmr-ports', 'dev', 'skip', M.NO_HMR)
  const first = getHmrPortBase(context.port)
  const ports = Array.from({ length: Math.min(servers, 100) }, (_, i) => first + i)
  const free = await Promise.all(ports.map((port) => (context.portFree ?? isPortFree)(port, context.hostname)))
  const busy = ports.filter((_, i) => !free[i])
  const details = [M.HMR_SERVERS(servers, remembered, fleet)]
  return busy.length === 0
    ? check('hmr-ports', 'dev', 'ok', M.HMR_OK(first, ports.at(-1)!), details)
    : check('hmr-ports', 'dev', 'warn', M.HMR_BUSY(busy), details, M.HMR_FIX)
}

const isoDate = (time: number) => new Date(time).toISOString().slice(0, 10)

/**
 * `sail dev --https`'s cached certificate: until when it is valid, or that the next `sail dev --https`
 * replaces it (it expires within `CERTIFICATE_RENEW_DAYS`, has expired, or the file holds none). Never a
 * problem: the dev server reuses a certificate by its own dates, so it never serves an expired one
 */
export const certificateCheck = (context: DoctorContext): DoctorCheck => {
  const file = path.join(context.cwd, CERTIFICATE_PATH)
  const name = relative(context, file)
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return check('https-cert', 'dev', 'skip', M.CERT_NONE)
  }
  // sail dev --https replaces what it cannot reuse: by the certificate's own dates
  const validity = certificateValidity(text)
  if (!validity) return check('https-cert', 'dev', 'ok', M.CERT_BROKEN(name))
  if (reusableCertificate(text, context.now)) return check('https-cert', 'dev', 'ok', M.CERT_OK(isoDate(validity.to)))
  return check('https-cert', 'dev', 'ok', M.CERT_RENEWS(isoDate(validity.to), validity.to <= context.now))
}

/** `mariner.host.html` (in the working directory): the layout preview pages show the apps in */
export const hostTemplateCheck = (context: DoctorContext): DoctorCheck => {
  const file = hostTemplateFile(context.cwd)
  const name = relative(context, file)
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return check('host-template', 'dev', 'skip', M.HOST_NONE(name))
  }
  return hasPlaceholder(text)
    ? check('host-template', 'dev', 'ok', M.HOST_OK(name))
    : check('host-template', 'dev', 'warn', M.HOST_NO_PLACEHOLDER(name), [], M.HOST_FIX)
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
  // An app live with the shared packages of its build is built too (the link leaves it; its own check warns)
  const apps = result.apps.length + result.ownPins.length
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
 * The import map of `{dist}/{rootBase}` against the apps built there. A linked dir's is the names-only
 * `importmap.js` (`navigator:<app>`, overrides): it should name each app with a live release, and a full
 * map an `--import-map` build left there misleads. An `--import-map` dir's map is optional, and a stale one
 * misleads
 */
export const importMapCheck = (context: DoctorContext): DoctorCheck => {
  const dir = relative(context, context.distRoot)
  if (!fs.existsSync(context.distRoot)) return check('import-map', 'build', 'skip', M.BUILD_NONE(dir))
  const manifests = readAppManifests(context.distRoot)
  if (manifests.length === 0) return check('import-map', 'build', 'skip', M.BUILD_NO_APPS(dir))
  const file = path.join(context.distRoot, `${FILES.importMap}.json`)
  const script = path.join(context.distRoot, `${FILES.importMap}.js`)
  const name = relative(context, file)
  const scriptName = relative(context, script)
  const source = fs.existsSync(script) ? fs.readFileSync(script, 'utf8') : null
  const namesOnly = source === null ? null : namesOnlyMapApps(source)
  // A map built with --overrides or --overlay: fine for staging, said so for production
  const overrides = [
    ...(source !== null && takesOverrides(source) ? [M.MAP_TAKES_OVERRIDES] : []),
    ...(source !== null && hasOverlay(source) ? [M.MAP_HAS_OVERLAY] : []),
  ]
  const pinned = manifests.filter((manifest) => manifest.links === 'pinned').map((manifest) => manifest.name)
  if (pinned.length === manifests.length) {
    const full = fullImportMapFiles(context.distRoot)
    if (full.length > 0) {
      return check('import-map', 'build', 'warn', M.MAP_UNUSED(relative(context, full[0])), [], M.MAP_UNUSED_FIX)
    }
    if (namesOnly === null) return check('import-map', 'build', 'skip', M.MAP_NOT_NEEDED(dir))
    const written = mtime(script) ?? 0
    const live = manifests.filter((manifest) => manifest.entry)
    const problems = live.flatMap((manifest) => {
      if (!namesOnly.includes(manifest.name)) return [M.MAP_LACKS(manifest.name)]
      const built = mtime(path.join(context.distRoot, manifest.name, FILES.manifest)) ?? 0
      return built > written ? [M.MAP_OLDER(manifest.name)] : []
    })
    return problems.length === 0
      ? check('import-map', 'build', 'ok', M.MAP_NAMES_OK(scriptName, namesOnly.length), overrides)
      : check('import-map', 'build', 'warn', M.MAP_NAMES_STALE(scriptName), problems, M.MAP_NAMES_FIX)
  }
  let imports: Record<string, unknown>
  try {
    imports = (JSON.parse(fs.readFileSync(file, 'utf8')) as { imports?: Record<string, unknown> }).imports ?? {}
  } catch {
    if (namesOnly !== null) {
      return check('import-map', 'build', 'warn', M.MAP_NAMES_IN_POINTER_DIR(scriptName), [], M.MAP_FIX)
    }
    return check('import-map', 'build', 'ok', M.MAP_MISSING(dir, manifests.length))
  }
  const written = mtime(file) ?? 0
  const problems = manifests.flatMap((manifest) => {
    if (!(`navigator:${manifest.name}` in imports)) return [M.MAP_LACKS(manifest.name)]
    const built = mtime(path.join(context.distRoot, manifest.name, FILES.manifest)) ?? 0
    return built > written ? [M.MAP_OLDER(manifest.name)] : []
  })
  return problems.length === 0
    ? check('import-map', 'build', 'ok', M.MAP_OK(dir, manifests.length), overrides)
    : check('import-map', 'build', 'warn', M.MAP_STALE(name), problems, M.MAP_FIX)
}

/**
 * The island runtime of `{dist}/{rootBase}`: its record (`mariner-island.json`) and content-hashed copy are
 * there, and no app was built by a newer mariner-fe than the runtime (such an app may use what it lacks)
 */
export const islandCheck = (context: DoctorContext): DoctorCheck => {
  const dir = relative(context, context.distRoot)
  if (!fs.existsSync(context.distRoot)) return check('island', 'build', 'skip', M.BUILD_NONE(dir))
  const manifests = readAppManifests(context.distRoot)
  if (manifests.length === 0) return check('island', 'build', 'skip', M.BUILD_NO_APPS(dir))
  const name = relative(context, path.join(context.distRoot, FILES.island))
  const record = readIslandRecord(context.distRoot)
  if (!record || !fs.existsSync(path.join(context.distRoot, FILES.island))) {
    return check('island', 'build', 'warn', M.ISLAND_MISSING(name), [], M.ISLAND_FIX)
  }
  if (!fs.existsSync(path.join(context.distRoot, record.file))) {
    return check('island', 'build', 'warn', M.ISLAND_COPY_MISSING(name, record.file), [], M.ISLAND_FIX)
  }
  const newer = appsNewerThanIsland(record.mariner, manifests)
  return newer.length === 0
    ? check('island', 'build', 'ok', M.ISLAND_OK(name, record.mariner, record.file))
    : check(
        'island',
        'build',
        'warn',
        M.ISLAND_OLDER(name, record.mariner),
        newer.map(({ app, mariner }) => M.ISLAND_NEWER_APP(app, mariner)),
        M.ISLAND_FIX,
      )
}

/**
 * The releases of `{dist}/{rootBase}` (`_releases/`): each can go live (every file it needs is there), the live
 * one of each app has its record, a canary names a release there is, and the index matches the records
 */
export const releasesCheck = (context: DoctorContext): DoctorCheck => {
  const dir = relative(context, context.distRoot)
  if (!fs.existsSync(context.distRoot)) return check('releases', 'build', 'skip', M.BUILD_NONE(dir))
  const index = releaseIndex(context.distRoot)
  const apps = Object.keys(index.apps)
  if (apps.length === 0 && !index.shared) return check('releases', 'build', 'skip', M.RELEASES_NONE(dir))
  const problems: string[] = []
  // An app live with the shared packages of its build: it works, with a copy of each of its own on the page
  const ownPins: string[] = []
  const stored = readIndexFile(context.distRoot)
  if (JSON.stringify(stored) !== JSON.stringify(index)) problems.push(M.RELEASES_INDEX_STALE)
  for (const manifest of readAppManifests(context.distRoot)) {
    const live = manifest.release?.id
    if (live && !index.apps[manifest.name]?.releases.some((release) => release.id === live)) {
      problems.push(M.RELEASES_LIVE_UNRECORDED(manifest.name, live))
    }
    if (live && manifest.ownPins) {
      const shared = readRecord(context.distRoot, manifest.name, live)?.own?.shared ?? {}
      ownPins.push(
        M.RELEASES_OWN_PINS(
          manifest.name,
          live,
          Object.entries(shared).map(([pkg, id]) => `${pkg} ${id}`),
        ),
      )
    }
  }
  for (const [pkg, records] of readSharedRecords(context.distRoot)) {
    for (const record of records) {
      const missing = sharedReleaseMissingFiles(context.distRoot, record)
      if (missing.length > 0) problems.push(M.RELEASES_SHARED_FILES_MISSING(pkg, record.id, missing))
    }
  }
  for (const [app, records] of readRecords(context.distRoot)) {
    for (const record of records) {
      const missing = releaseMissingFiles(context.distRoot, record, context.rootBase || undefined)
      if (missing.length > 0) problems.push(M.RELEASES_FILES_MISSING(app, record.id, missing))
    }
    const canary = readCanaryFile(context.distRoot, app)
    if (canary && !records.some((record) => record.id === canary.release)) {
      problems.push(M.RELEASES_CANARY_MISSING(app, canary.release))
    }
  }
  if (problems.length > 0) {
    return check('releases', 'build', 'warn', M.RELEASES_PROBLEMS(dir), [...problems, ...ownPins], M.RELEASES_FIX)
  }
  if (ownPins.length > 0) {
    return check('releases', 'build', 'warn', M.RELEASES_OWN_PINS_TITLE(dir), ownPins, M.RELEASES_OWN_PINS_FIX)
  }
  const count = Object.values(index.apps).reduce((sum, app) => sum + app.releases.length, 0)
  const canaries = Object.entries(index.apps)
    .filter(([, app]) => app.canary)
    .map(([name, app]) => `${name}@${app.canary!.release} ${app.canary!.share}%`)
  const shared = Object.values(index.shared ?? {})
  const sharedCount = shared.reduce((sum, pkg) => sum + pkg.releases.length, 0)
  return check(
    'releases',
    'build',
    'ok',
    M.RELEASES_OK(dir, count, apps.length, canaries, { releases: sharedCount, packages: shared.length }),
  )
}

/** The first bytes of a file (none when it cannot be read) */
const fileStart = (file: string, bytes: number) => {
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const buffer = Buffer.alloc(bytes)
      return buffer.subarray(0, fs.readSync(fd, buffer, 0, bytes, 0))
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return Buffer.alloc(0)
  }
}

/** The app has a `cargo.ts` or `cargo.js` (a `page` app's: sample data for `sail dev`) */
const hasCargoFile = (root: string) =>
  ['.ts', '.js'].some((ext) => fs.existsSync(path.join(root, `${FILES.cargo}${ext}`)))

/**
 * How the apps get their cargo: a config whose `cargo` is not valid (✖, the app's build fails), a runtime or
 * inline app built without its `cargo.mjs`, an inline app whose `navigator.js` lost its cargo line (✖); the
 * apps whose cargo `sail serve` runs per request are named (a static host has no cargo for them), and those whose
 * cargo the page gives (`page`: a render call's, the backend's script), a `cargo.ts` of theirs noted as dev's sample
 */
export const cargoCheck = (context: DoctorContext): DoctorCheck => {
  const dir = relative(context, context.distRoot)
  const problems: string[] = []
  for (const app of context.apps) {
    const problem = cargoConfigProblem(app.config?.cargo)
    if (problem) problems.push(M.CARGO_CONFIG_PROBLEM(app.folder, app.configFile, problem))
  }
  const manifests = fs.existsSync(context.distRoot)
    ? readAppManifests(context.distRoot).filter((manifest) => manifest.entry)
    : []
  const served = manifests.filter(servesCargo)
  for (const manifest of served) {
    const appDir = path.join(context.distRoot, manifest.name)
    if (!builtCargoIn(appDir)) {
      problems.push(M.CARGO_FILE_MISSING(manifest.name, manifest.cargo!))
    }
    if (
      manifest.cargo === 'inline' &&
      !hasInlineCargoLine(fileStart(path.join(appDir, `${FILES.navigator}.js`), CARGO_INLINE_LINE.length))
    ) {
      problems.push(M.CARGO_LINE_MISSING(manifest.name))
    }
  }
  if (problems.length > 0) return check('cargo', 'build', 'fail', M.CARGO_PROBLEMS, problems, M.CARGO_FIX)
  // From the page: the built `page` apps, and the apps configured so (their cargo.ts, if any, is dev's sample)
  const fromPage = manifests.filter((manifest) => manifest.cargo === 'page').map((manifest) => manifest.name)
  const samples = context.apps
    .filter((app) => (app.config?.cargo as { mode?: unknown } | undefined)?.mode === 'page' && hasCargoFile(app.root))
    .map((app) => M.CARGO_PAGE_SAMPLE(app.name))
  const details = [...(fromPage.length > 0 ? [M.CARGO_FROM_PAGE(fromPage)] : []), ...samples]
  if (served.length === 0 && fromPage.length > 0) {
    return check('cargo', 'build', 'ok', M.CARGO_ONLY_FROM_PAGE(dir, fromPage), samples)
  }
  if (served.length === 0)
    return check('cargo', 'build', manifests.length > 0 ? 'ok' : 'skip', M.CARGO_NONE(dir), samples)
  return check(
    'cargo',
    'build',
    'ok',
    M.CARGO_PER_REQUEST(
      dir,
      served.map((manifest) => `${manifest.name} (${manifest.cargo})`),
    ),
    details,
  )
}

/** Preact's server renderer: `mariner-fe/navigator/preact/server` imports it */
const PREACT_RENDERER = 'preact-render-to-string'

/** The first Svelte with `$props.id()` and `render()`'s `idPrefix`: what `mariner-fe/navigator/svelte/server` needs */
const SVELTE_SSR = '5.20.0'

/** Solid 2: what `mariner-fe/navigator/solid` is for (`solid-js`, its renderer in `@solidjs/web`) */
const SOLID_SSR = '2.0.0'
const SOLID_RENDERER = '@solidjs/web'

/** Lit's server renderer (`@lit-labs/ssr`, experimental): `mariner-fe/navigator/lit/server` imports it */
const LIT_RENDERER = '@lit-labs/ssr'

/** The names of an app's Vite plugins (its config's `plugins`, nested arrays flattened; promises left out) */
const pluginNames = (plugins: unknown): string[] =>
  Array.isArray(plugins)
    ? plugins.flatMap(pluginNames)
    : plugins && typeof plugins === 'object' && typeof (plugins as { name?: unknown }).name === 'string'
      ? [(plugins as { name: string }).name]
      : []

/**
 * Whether an app's Solid plugin was made without `ssr: true`: `@solidjs/vite-plugin` then compiles components without
 * hydration keys (`solid` is its main plugin, `solid:client-build-first` one only `ssr: true` adds)
 */
const solidWithoutSsr = (config: MarinerUserConfig | undefined) => {
  const names = pluginNames(config?.plugins)
  return names.includes('solid') && !names.includes('solid:client-build-first')
}

/**
 * Server rendering (experimental): an app whose `ssr` is no boolean, an app with `ssr: true` whose source imports an app
 * without `ssr: true` outside its shared fleet (its renders load that app's server module) or has `export *` from one
 * (its server build refuses it), a Preact app with `ssr: true` without `preact-render-to-string` installed (its server
 * entry's renderer, an optional peer: the server build cannot resolve it), a Svelte app with `ssr: true` on a Svelte
 * older than 5.20 (no `idPrefix`: hydration would find other ids), a Solid app with `ssr: true` on a Solid before 2, or
 * without `@solidjs/web`, a Lit app with `ssr: true` without `@lit-labs/ssr` (✖); a Solid app whose plugin is made
 * without `ssr: true` (its components hydrate nothing), an app importing one this workspace does not have, an app of
 * the dist dir built before its config said `ssr: true` (so without a server module) or with another cache policy (▲). The apps each one
 * imports: what its renders load, what its server module bundles. Skipped when no app has `ssr: true`
 */
export const ssrCheck = async (context: DoctorContext): Promise<DoctorCheck> => {
  const dir = relative(context, context.distRoot)
  const configProblems: string[] = []
  const importProblems: string[] = []
  const rendered: DoctorApp[] = []
  for (const app of context.apps) {
    const problem = ssrConfigProblem(app.config?.ssr)
    if (problem) configProblems.push(M.SSR_CONFIG_PROBLEM(app.folder, app.configFile, problem))
    else if (serverRendered(app.config?.ssr)) rendered.push(app)
  }
  // A framework whose server renderer is a package of its own, which the app installs (an optional peer of mariner-fe)
  const unrendered = rendered.filter(
    (app) => findInstalledPackage('preact', app.root) && !findInstalledPackage(PREACT_RENDERER, app.root),
  )
  // Solid: Solid 2 (the adapter's), its renderer installed, its plugin compiling hydratable components
  const solidApps = rendered.flatMap((app) => {
    const solid = findInstalledPackage('solid-js', app.root)
    return solid ? [{ app, version: solid.version }] : []
  })
  const oldSolid = solidApps.filter(({ version }) => !satisfies(version, `>=${SOLID_SSR}`, { includePrerelease: true }))
  const unrenderedSolid = solidApps
    .filter((one) => !oldSolid.includes(one))
    .map(({ app }) => app)
    .filter((app) => !findInstalledPackage(SOLID_RENDERER, app.root))
  const solidPlugins = solidApps
    .filter(({ app }) => solidWithoutSsr(app.config))
    .map(({ app }) => M.SSR_SOLID_PLUGIN(app.name, app.folder))
  // Lit: its server renderer, a package of its own (an optional peer of mariner-fe)
  const unrenderedLit = rendered.filter(
    (app) => findInstalledPackage('lit', app.root) && !findInstalledPackage(LIT_RENDERER, app.root),
  )
  const oldSvelte = rendered.flatMap((app) => {
    const svelte = findInstalledPackage('svelte', app.root)
    return svelte && !satisfies(svelte.version, `>=${SVELTE_SSR}`, { includePrerelease: true })
      ? [{ app, version: svelte.version }]
      : []
  })
  const rendererProblems = [
    ...unrendered.map((app) => M.SSR_RENDERER_MISSING(app.name, app.folder, 'Preact', PREACT_RENDERER)),
    ...oldSvelte.map(({ app, version }) => M.SSR_SVELTE_OLD(app.name, app.folder, version, SVELTE_SSR)),
    ...oldSolid.map(({ app, version }) => M.SSR_SOLID_OLD(app.name, app.folder, version)),
    ...unrenderedSolid.map((app) => M.SSR_RENDERER_MISSING(app.name, app.folder, 'Solid', SOLID_RENDERER)),
    ...unrenderedLit.map((app) => M.SSR_RENDERER_MISSING(app.name, app.folder, 'Lit', LIT_RENDERER)),
  ]
  // Each app's imports of other apps: one of its shared fleet is bundled into its server module, another's server
  // module loaded with it at render time (its ssr: true needed); `export *` from one the server build refuses
  const byName = new Map(context.apps.map((app) => [app.name, app]))
  const sharedFleetOf = (name: string) =>
    Object.entries(context.fleets ?? {}).find(([, fleet]) => fleet.mode === 'shared' && fleet.apps.includes(name))?.[0]
  const notSsr = new Set<string>()
  let exportAll = false
  const importNotes: string[] = []
  const elsewhere: string[] = []
  for (const app of rendered) {
    if (!app.navigator) continue
    const loaded = new Set<string>()
    const bundled = new Set<string>()
    const missing = new Set<string>()
    const fleet = sharedFleetOf(app.name)
    for (const found of await navigatorImports(app.root, path.join(app.root, app.navigator))) {
      const other = found.source.slice(NAVIGATOR_MODULE_PREFIX.length)
      if (other === app.name) continue
      const file = `${app.folder}/${found.file}`
      if (found.exportAll) {
        importProblems.push(M.SSR_IMPORT_EXPORT_ALL(app.name, file, other))
        exportAll = true
      } else if (fleet && sharedFleetOf(other) === fleet) bundled.add(other)
      else if (!byName.has(other)) missing.add(other)
      else if (!serverRendered(byName.get(other)!.config?.ssr)) {
        importProblems.push(M.SSR_IMPORT_NOT_SSR(app.name, file, other))
        notSsr.add(other)
      } else loaded.add(other)
    }
    if (loaded.size > 0 || bundled.size > 0) importNotes.push(M.SSR_IMPORTS(app.name, [...loaded], [...bundled]))
    if (missing.size > 0) elsewhere.push(M.SSR_IMPORT_ELSEWHERE(app.name, [...missing]))
  }

  const manifests = rendered.length > 0 && fs.existsSync(context.distRoot) ? readAppManifests(context.distRoot) : []
  const built = rendered.flatMap((app) => manifests.filter((manifest) => manifest.name === app.name && manifest.entry))
  const unbuilt = built.filter((manifest) => !manifest.ssr).map((manifest) => manifest.name)
  // The render cache's policy (`ssr: { cache }`) is the build's: a build with another one keeps renders as built
  const policies = new Map(rendered.map((app) => [app.name, ssrCachePolicy(app.config ?? {})]))
  const stale = built
    .filter(
      (manifest) =>
        manifest.ssr &&
        JSON.stringify(manifest.ssr.cache ?? null) !== JSON.stringify(policies.get(manifest.name) ?? null),
    )
    .map((manifest) => manifest.name)
  const rebuild = [...unbuilt, ...stale]
  const outdated = [
    ...(unbuilt.length > 0 ? [M.SSR_UNBUILT(dir, unbuilt)] : []),
    ...(stale.length > 0 ? [M.SSR_CACHE_STALE(dir, stale)] : []),
  ]

  // A failure still names the apps built before their ssr: true, and each fix says what it is for
  if (configProblems.length > 0 || rendererProblems.length > 0 || importProblems.length > 0) {
    const details = [...configProblems, ...rendererProblems, ...importProblems, ...solidPlugins, ...outdated]
    const fixes = [
      ...(configProblems.length > 0 ? [M.SSR_CONFIG_FIX] : []),
      ...(unrendered.length > 0
        ? [
            M.SSR_RENDERER_FIX(
              PREACT_RENDERER,
              unrendered.map((app) => app.folder),
              addCommand(packageManager(context.cwd), PREACT_RENDERER),
            ),
          ]
        : []),
      ...(oldSvelte.length > 0
        ? [
            M.SSR_SVELTE_FIX(
              oldSvelte.map(({ app }) => app.folder),
              addCommand(packageManager(context.cwd), `svelte@^${SVELTE_SSR}`),
            ),
          ]
        : []),
      ...(oldSolid.length > 0
        ? [
            M.SSR_SOLID_FIX(
              oldSolid.map(({ app }) => app.folder),
              addCommand(packageManager(context.cwd), `solid-js@^${SOLID_SSR} ${SOLID_RENDERER}@^${SOLID_SSR}`),
            ),
          ]
        : []),
      ...(unrenderedSolid.length > 0
        ? [
            M.SSR_RENDERER_FIX(
              SOLID_RENDERER,
              unrenderedSolid.map((app) => app.folder),
              addCommand(packageManager(context.cwd), SOLID_RENDERER),
            ),
          ]
        : []),
      ...(unrenderedLit.length > 0
        ? [
            M.SSR_RENDERER_FIX(
              LIT_RENDERER,
              unrenderedLit.map((app) => app.folder),
              addCommand(packageManager(context.cwd), LIT_RENDERER),
            ),
          ]
        : []),
      ...(notSsr.size > 0 ? [M.SSR_IMPORT_FIX([...notSsr])] : []),
      ...(exportAll ? [M.SSR_EXPORT_ALL_FIX] : []),
      // After the others: it starts with code, which the capital letter would change
      ...(solidPlugins.length > 0 ? [M.SSR_SOLID_PLUGIN_FIX] : []),
      ...(rebuild.length > 0 ? [M.SSR_UNBUILT_FIX(rebuild)] : []),
    ]
    const fix = fixes.join('; ')
    return check('ssr', 'build', 'fail', M.SSR_PROBLEMS, details, fix.charAt(0).toUpperCase() + fix.slice(1))
  }
  if (rendered.length === 0) return check('ssr', 'build', 'skip', M.SSR_NONE)
  const warnings = [...solidPlugins, ...outdated, ...elsewhere]
  if (warnings.length > 0) {
    const fixes = [
      ...(solidPlugins.length > 0 ? [M.SSR_SOLID_PLUGIN_FIX] : []),
      ...(rebuild.length > 0 ? [M.SSR_UNBUILT_FIX(rebuild)] : []),
    ]
    const fix = fixes.length > 0 ? fixes.join('; ') : undefined
    return check('ssr', 'build', 'warn', warnings[0]!, [...warnings.slice(1), ...importNotes], fix)
  }
  const cached = rendered.flatMap((app) => {
    const policy = policies.get(app.name)
    return policy ? [M.SSR_CACHED(app.name, policy)] : []
  })
  return check(
    'ssr',
    'build',
    'ok',
    M.SSR_OK(
      rendered.map((app) => app.name),
      dir,
      built.length,
    ),
    [...cached, ...importNotes],
  )
}

/** A TCP connection answered within a second (the cache store's Redis: nothing is sent) */
const answersAt = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect({ host, port })
    const done = (answered: boolean) => {
      socket.destroy()
      resolve(answered)
    }
    socket.setTimeout(1000, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })

/**
 * The cache store `sail serve --cache-store` would share the kept renders in, from `SAIL_CACHE_STORE` (experimental):
 * a spec it cannot read, unstorage (an optional peer) or a Redis spec's ioredis not installed next to mariner-fe (✖:
 * the serve fails at start); unstorage outside the peer range, a Redis nothing answers at, no app keeping its renders
 * (▲); – none set
 */
export const cacheStoreCheck = async (context: DoctorContext): Promise<DoctorCheck> => {
  const keeping = context.apps
    .filter((app) => serverRendered(app.config?.ssr) && ssrCachePolicy(app.config ?? {}))
    .map((app) => app.name)
  const value = context.cacheStore?.trim()
  if (!value) return check('cache-store', 'build', 'skip', M.CACHE_STORE_NONE(keeping))
  let spec: CacheStoreSpec
  try {
    spec = cacheStoreSpec(value, context.cwd)
  } catch (error) {
    const message = error instanceof CacheStoreError ? error.message : String(error)
    return check('cache-store', 'build', 'fail', M.CACHE_STORE_BAD, [message], M.CACHE_STORE_BAD_FIX)
  }
  const shown = specText(spec)
  // As serve imports them: unstorage from mariner-fe's folder, its Redis driver's ioredis from unstorage's
  const unstorage = context.marinerRoot ? findInstalledPackage('unstorage', context.marinerRoot) : null
  const ioredis =
    spec.kind === 'redis' && unstorage ? findInstalledPackage('ioredis', fs.realpathSync(unstorage.dir)) : null
  const missing = [...(unstorage ? [] : ['unstorage']), ...(spec.kind === 'redis' && !ioredis ? ['ioredis'] : [])]
  if (missing.length > 0 || !unstorage) {
    const install = addCommand(packageManager(context.cwd), missing.join(' '))
    return check(
      'cache-store',
      'build',
      'fail',
      M.CACHE_STORE_MISSING(shown, missing),
      [],
      M.CACHE_STORE_INSTALL(missing, install),
    )
  }
  const range = context.cli.peerDependencies?.unstorage
  const details = [
    ...(range && !satisfies(unstorage.version, range, { includePrerelease: true })
      ? [M.CACHE_STORE_RANGE(unstorage.version, range)]
      : []),
  ]
  if (spec.kind === 'redis') {
    const url = new URL(spec.url)
    const host = url.hostname.replace(/^\[(.*)\]$/, '$1') || 'localhost'
    const port = Number(url.port) || 6379
    if (!(await (context.reachable ?? answersAt)(host, port))) {
      return check(
        'cache-store',
        'build',
        'warn',
        M.CACHE_STORE_UNREACHABLE(shown),
        details,
        M.CACHE_STORE_UNREACHABLE_FIX,
      )
    }
  }
  if (keeping.length === 0) {
    return check('cache-store', 'build', 'warn', M.CACHE_STORE_UNUSED(shown), details, M.CACHE_STORE_UNUSED_FIX)
  }
  if (details.length > 0) {
    return check('cache-store', 'build', 'warn', details[0]!, [M.CACHE_STORE_OK(shown, unstorage.version, keeping)])
  }
  return check('cache-store', 'build', 'ok', M.CACHE_STORE_OK(shown, unstorage.version, keeping))
}

/** `sail check` over the build: each app's imports of the others (and their canaries') against their exports */
export const exportsCheck = (context: DoctorContext): DoctorCheck => {
  const dir = relative(context, context.distRoot)
  if (!fs.existsSync(context.distRoot)) return check('exports', 'build', 'skip', M.BUILD_NONE(dir))
  const versions = distVersions(context.distRoot)
  if (versions.length === 0 || versions.every((version) => !version.imports)) {
    return check('exports', 'build', 'skip', M.EXPORTS_UNRECORDED(dir))
  }
  const report = compareImports(versions)
  if (!report.ok) {
    const problems = report.problems.map((problem) =>
      M.EXPORTS_PROBLEM(
        versionName(problem.consumer, problem.consumerVersion, problem.consumerOrigin),
        problem.missing,
        problem.provider,
        versionName(problem.provider, problem.providerVersion, problem.providerOrigin),
      ),
    )
    return check('exports', 'build', 'fail', M.EXPORTS_PROBLEMS(dir, report.problems.length), problems, M.EXPORTS_FIX)
  }
  return check('exports', 'build', 'ok', M.EXPORTS_OK(dir, report.checked))
}

type GroupChecks = (context: DoctorContext) => DoctorCheck[] | Promise<DoctorCheck[]>

/** The checks, by group, in the order they run and print */
export const DOCTOR_GROUPS: [DoctorGroup, GroupChecks][] = [
  ['environment', (context) => [nodeCheck(context), typescriptCheck(context)]],
  [
    'workspace',
    async (context) => [
      appsCheck(context),
      configsCheck(context),
      navigatorsCheck(context),
      namesCheck(context),
      fleetConfigCheck(context),
      fleetAppsCheck(context),
      await fleetOptionsCheck(context),
      settingsCheck(context),
      viteCheck(context),
    ],
  ],
  ['shared', (context) => [sharedInstalledCheck(context), sharedRangesCheck(context)]],
  [
    'dev',
    async (context) => [
      await portCheck(context),
      await hmrCheck(context),
      certificateCheck(context),
      hostTemplateCheck(context),
    ],
  ],
  ['types', (context) => [typesCheck(context)]],
  [
    'build',
    async (context) => [
      await linksCheck(context),
      importMapCheck(context),
      islandCheck(context),
      cargoCheck(context),
      await ssrCheck(context),
      await cacheStoreCheck(context),
      releasesCheck(context),
      exportsCheck(context),
    ],
  ],
]
