import path from 'node:path'
import { format } from 'node:util'
import { build, type Logger } from 'vite'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { withMarinerBuildOptions } from '../../config/build-options'
import { appCargoMode, DEFAULT_CARGO_MODE, SSR_OPTION_RENAMED } from '../../config/cargo'
import { rendersOnServer, withoutSsrFlag } from '../../config/ssr'
import { FILES, MARINER_ENV_PREFIX } from '../../constants'
import { readJsonSync } from '../../utils/json'
import { type MarinerProject, loadMarinerConfigFile } from '../../setup'
import type { ResolvedFleetGroup } from '../../setup/types'
import { createDevLogger, fleetSource } from '../dev/logger'
import { appsNewerThanIsland, writeIslandRuntime } from '../island'
import { writeBuildOverlay } from '../preview/panel-file'
import { composeImportMap, normalizePublicUrl, writeImportMap } from '../import-map/import-map'
import { type CargoResult, resolveCargo } from '../plugins/resolve-cargo'
import { resolveVirtualNavigators } from '../plugins/resolve-virtual-navigators'
import { buildAssetUrls } from '../plugins/build-asset-urls'
import { mayHoldSolid } from '../plugins/solid-plugin'
import { type BuildServerOptions, groupsOf, navigatorNames } from '../options'
import { buildSharedDeps } from '../shared/build-shared'
import { readAppManifests } from '../shared/shared-dir'
import { normalizeShared } from '../shared/packages'
import { resolveShared } from '../shared/resolve-shared'
import { lighthouseUsage } from '../lighthouse/usage'
import { initialWarnings } from '../lighthouse/warnings'
import { helmModules } from '../helm/plugin'
import { appAdapters } from '../plugins/app-adapters'
import { vueTypes } from '../plugins/vue-types'
import { routeWarnings } from '../helm/warnings'
import { findCommonRoot } from '../utils/common-root'
import { removeBuiltCargo } from '../utils/built-cargo'
import { CSS_INJECTION } from '../utils/csp'
import type { LinkMode } from '../link/types'
import { buildDistRoot, servedBase } from '../utils/paths'
import { poolSize, withoutConfigs, WorkerPool } from '../worker-pool'
import {
  type AppBuildReport,
  type BuildEventListener,
  type BuildLogLevel,
  type BuildReport,
  type BuildWarning,
  type BuildWorkerEvent,
  type ImportMapReport,
  PRERENDER_TASK,
  type PrerenderReport,
  type LinkReport,
  type ReleasesReport,
  type SharedBuildReport,
  type SourcedWarning,
  type TypesReport,
  SHARED_TASK,
} from './events'
import { type AppManifest, navigatorOutput, servesCargo } from './navigator-output'
import {
  appOutputStats,
  missingFileWarnings,
  cargoWarning,
  errorMessage,
  importMapAppWarnings,
  linkAppWarnings,
  reportTotals,
  viteWarning,
} from './report'

/**
 * Vite's `logLevel` for a build whose lines go to a custom logger: Rolldown's native reporter prints its
 * progress lines to the process's stdout itself (not through the logger, also from a worker thread),
 * unless Vite logs warnings only. The custom logger still gets Vite's own lines at its own level
 */
export const QUIET_REPORTER = { logLevel: 'warn' } as const

/**
 * Builds one isolated app into `dist/{rootBase}/{app}/` (runs in a build worker). With `emit`, Vite's
 * lines and the cargo's runs are reported as events instead of printed.
 */
export const buildNavigator = async (
  options: BuildServerOptions,
  project: MarinerProject,
  emit?: (event: BuildWorkerEvent) => void,
) => {
  const config = (await loadMarinerConfigFile(options.env, project.root))?.config
  if (!config) return

  // What defineMarinerConfig() sets (the navigator's exports kept, Vite's manifest), whatever the config is
  config.build = withMarinerBuildOptions(config.build)
  config.build.rolldownOptions ??= {}
  config.build.rolldownOptions.input = path.join(project.root, project.navigator!)
  config.build.rolldownOptions.output = {
    entryFileNames: `[name].js`,
    chunkFileNames: `[name]-[hash].js`,
    assetFileNames: `[name]-[hash].[ext]`,
  }
  config.build.outDir = path.join(buildDistRoot(options), project.mariner!)
  // The files of earlier builds stay: a page loaded before, or a release of the app, may load them
  // (`navigator.js` and the manifest are written again; `sail link --prune` deletes what nothing needs)
  config.build.emptyOutDir = false

  // The app's own cargo mode wins over the build's (--cargo): apps with different needs build together
  const app = project.mariner!
  const appsInBuild = {
    projects: [project],
    cargo: { [app]: appCargoMode(config.cargo, options.cargo) },
    rootBase: options.rootBase,
  }
  const shared = resolveShared({
    projects: [project],
    shared: normalizeShared(config.shared),
    rootBase: appsInBuild.rootBase,
  })
  const lighthouse = lighthouseUsage([project])
  // Helm's per-app history modules, and the app's routes and links for its manifest (read when its code first
  // imports Helm)
  const helm = helmModules([project])
  const logger =
    emit && createDevLogger(app, ({ level, message }) => emit({ type: 'log', level, message }), config.logLevel)
  const onRun = emit && ((run: { app: string; ms: number; error?: string }) => emit({ type: 'cargo', ...run }))

  // Server rendering (experimental): the server module first, so an app it fails keeps its live files; its cargo run
  // is the browser build's too
  const rendered = rendersOnServer(config)
  // Its cache policy (`ssr: { cache }`), checked: a bad one fails the build. Loaded only for such an app
  const cachePolicy =
    rendered && config.ssr !== true ? (await import('../../config/ssr-cache')).ssrCachePolicy(config) : undefined
  const runs = new Map<string, CargoResult>()
  // Loaded only for an `ssr` app: the build worker of every other app stays as small
  const server =
    rendered &&
    (await (
      await import('./server-module')
    ).buildServerModule({
      options,
      project,
      cargo: appsInBuild.cargo[app],
      runs,
      customLogger: logger,
      onRun,
      onWarning: ({ message }) =>
        emit ? emit({ type: 'warning', warning: { code: 'ssr-cargo', message } }) : console.warn(message),
    }))
  const css = rendered ? (await import('../plugins/css-file')).cssFiles(app) : undefined
  // Solid's plugin made with `ssr: true` would emit the app's external dynamic imports as chunks: wrapped
  const own = config.plugins ?? []
  const plugins = mayHoldSolid(own)
    ? own.map((await import('../plugins/solid-lazy-chunks')).withoutExternalLazyChunks)
    : own

  await build({
    ...withoutSsrFlag(config),
    ...(logger && { customLogger: logger, ...QUIET_REPORTER }),
    appType: 'custom',
    mode: options.env.mode,
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    root: project.root,
    plugins: [
      ...plugins,
      ...(css ? css.plugins : [cssInjectedByJs(CSS_INJECTION)]),
      appAdapters([project]),
      vueTypes(),
      helm,
      shared,
      resolveVirtualNavigators({ navigators: navigatorNames(options), rootBase: options.rootBase }),
      resolveCargo({ ...appsInBuild, onRun, ...(rendered && { rendered: [app], runs }) }),
      buildAssetUrls({ base: servedBase(options.rootBase, app, normalizePublicUrl(options.publicUrl)) }),
      lighthouse,
      navigatorOutput({
        ...appsInBuild,
        sharedUsage: shared.usage,
        lighthouseUsage: lighthouse.usage,
        helmUsage: helm.usage,
        links: linkMode(options),
        ...(server && css && { serverModules: { [app]: server }, cssFiles: css.api }),
        ...(server && cachePolicy && { ssrCache: { [app]: cachePolicy } }),
      }),
    ],
  })
}

/** The link mode of a build: pinned, unless `--import-map` */
export const linkMode = (options: Pick<BuildServerOptions, 'importMap'>): LinkMode =>
  options.importMap ? 'pointer' : 'pinned'

const since = (started: number) => Math.round(performance.now() - started)

/** Without a listener, a build prints its lines as Vite would */
const printLines: BuildEventListener = (event) => {
  if (event.type !== 'log') return
  if (event.level === 'info') console.log(event.message)
  else console.warn(event.message)
}

/** A report path: relative to the working directory, with `/` on every platform */
const relativePath = (file: string) => path.relative(process.cwd(), file).split(path.sep).join('/') || '.'

type BuildContext = {
  options: BuildServerOptions
  emit: BuildEventListener
  distRoot: string
  /** The task building in this thread (a shared fleet, `_shared`): what plugins print here is its output */
  mainTask: string
}

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const

/**
 * While the build reports events, what plugins print with `console` in this thread (vite-plugin-css-injected-by-js
 * on a shared fleet) is a line of the task building here, not output of its own: shown while it builds,
 * kept if it fails. Never a warning: those come through Vite's logger. Returns the undo.
 */
const captureConsole = (context: BuildContext) => {
  const originals = CONSOLE_METHODS.map((method) => console[method])
  for (const method of CONSOLE_METHODS) {
    console[method] = (...args: unknown[]) =>
      context.emit({ type: 'log', task: context.mainTask, level: 'info', message: format(...args) })
  }
  return () => {
    CONSOLE_METHODS.forEach((method, i) => {
      console[method] = originals[i]
    })
  }
}

/** The lines of a task: reported as `log` events; Vite's warnings also go to `warn` */
const taskLogger = (context: BuildContext, task: string, warn: (warning: BuildWarning, source: string) => void) => {
  const log = (level: BuildLogLevel, message: string, source = task) => {
    context.emit({ type: 'log', task, level, message })
    if (level === 'warn') warn(viteWarning(message), source)
  }
  return log
}

/** A failed app's report: no output to measure, and the task's error */
const failedApp = (
  name: string,
  fleet: string | undefined,
  ms: number,
  warnings: BuildWarning[],
  error: string,
): AppBuildReport => ({
  name,
  ...(fleet && { fleet }),
  status: 'failed',
  ms,
  entry: null,
  files: 0,
  bytes: 0,
  warnings,
  error,
})

/** An isolated app, on a worker thread: its time starts when a thread takes it */
const buildIsolated = async (
  context: BuildContext,
  pool: WorkerPool<BuildServerOptions>,
  sent: BuildServerOptions,
  project: MarinerProject,
): Promise<AppBuildReport> => {
  const app = project.mariner!
  const appDir = path.join(context.distRoot, app)
  const warnings: BuildWarning[] = []
  const log = taskLogger(context, app, (warning) => warnings.push(warning))
  let started = performance.now()

  try {
    await pool.run<BuildWorkerEvent>(
      { options: sent, project },
      {
        onStart: () => {
          started = performance.now()
          context.emit({ type: 'task-start', task: app, apps: [app] })
        },
        onEvent: (event) => {
          if (event.type === 'log') log(event.level, event.message)
          else if (event.type === 'warning') warnings.push(event.warning)
          else if (event.error !== undefined) warnings.push(cargoWarning(event.ms, event.error))
        },
        onOutput: (line) => log('info', line),
      },
    )
    // Runtime and inline cargo: the serve server runs it per request (`replaceBuiltCargo`)
    await replaceBuiltCargo(project, appDir, cargoLogger(app, log), {
      mode: context.options.env.mode,
      envDir: project.root,
    })
    warnings.push(...builtRouteWarnings(appDir))
    const report: AppBuildReport = {
      name: app,
      status: 'built',
      ms: since(started),
      ...(await appOutputStats(appDir)),
      warnings,
    }
    context.emit({ type: 'task-end', task: app, apps: [report], warnings: [] })
    return report
  } catch (error) {
    const report = failedApp(app, undefined, since(started), warnings, errorMessage(error))
    context.emit({ type: 'task-end', task: app, apps: [report], warnings: [], error: report.error })
    return report
  }
}

/**
 * The app was built with runtime or inline cargo (its manifest says, whatever set the mode): `sail serve` runs
 * its cargo per request, from the `cargo.mjs` built next to it
 */
const builtServingCargo = (appDir: string) => {
  const manifest = readJsonSync<AppManifest>(path.join(appDir, FILES.manifest))
  return !!manifest && servesCargo(manifest)
}

/**
 * What the app's manifest says the build could not read of its routes, or could not say as patterns, and the
 * beacons it defines whose `initial` the import maps cannot carry
 */
const builtRouteWarnings = (appDir: string) => {
  const manifest = readJsonSync<AppManifest>(path.join(appDir, FILES.manifest))
  return [...routeWarnings(manifest), ...initialWarnings(manifest)]
}

/**
 * The app's built cargo after its build: `cargo.mjs` for runtime and inline cargo, none for `build` cargo. The dir's
 * built cargo goes first (either name: a `cargo.js` an earlier mariner-fe wrote too), so it has one at most, the
 * build's (the release that was live keeps its own copy). `env`: the build's mode and the folder whose `.env` files
 * the app's code read, so the cargo's `import.meta.env` is the code's
 */
const replaceBuiltCargo = async (
  project: MarinerProject,
  appDir: string,
  customLogger: Logger | undefined,
  env: { mode: string; envDir: string },
) => {
  await removeBuiltCargo(appDir)
  if (!builtServingCargo(appDir)) return
  // Loaded for these apps alone (a static import would put its plugin, the server build's too, in every build worker)
  const { buildCargo } = await import('./build-cargo')
  await buildCargo(project, appDir, { customLogger, ...env })
}

/** The Vite logger of a cargo build (runtime, inline): its lines are its app's */
const cargoLogger = (app: string, log: (level: BuildLogLevel, message: string) => void): Logger =>
  createDevLogger(app, ({ level, message }) => log(level, message), 'warn')

/**
 * A shared fleet, in one Vite build: one task for all its apps. A warning naming an app's files is that
 * app's; the others are the fleet's own.
 */
const buildSharedFleet = async (
  context: BuildContext,
  group: ResolvedFleetGroup,
): Promise<{ apps: AppBuildReport[]; warnings: SourcedWarning[] }> => {
  const apps = group.projects.map((project) => project.mariner!)
  const appWarnings = new Map(apps.map((app) => [app, [] as BuildWarning[]]))
  const fleetWarnings: SourcedWarning[] = []
  const warn = (warning: BuildWarning, source: string) => {
    const own = appWarnings.get(source)
    if (own) own.push(warning)
    else fleetWarnings.push({ source: group.name, ...warning })
  }
  const log = taskLogger(context, group.name, warn)
  // The fleet's one Vite: its root, where it reads the `.env` files
  const fleetRoot = findCommonRoot(group.projects.map((project) => project.root))
  const source = fleetSource(
    group.name,
    fleetRoot,
    group.projects.map((project) => ({ name: project.mariner!, root: project.root })),
  )
  const customLogger = createDevLogger(source, (event) => log(event.level, event.message, event.source))

  const started = performance.now()
  context.mainTask = group.name
  context.emit({ type: 'task-start', task: group.name, apps, fleet: group.name })
  let reports: AppBuildReport[]
  let failure: string | undefined
  try {
    // A chunk of its own: the build worker (isolated apps) never loads the fleet build or its utilities
    const { buildFleet } = await import('./fleet')
    await buildFleet(context.options, group, {
      customLogger,
      onCargo: (run) => {
        if (run.error !== undefined) warn(cargoWarning(run.ms, run.error), run.app)
      },
      onWarning: ({ app, message }) => warn({ code: 'ssr-cargo', message }, app),
    })
    for (const project of group.projects) {
      const appDir = path.join(context.distRoot, project.mariner!)
      await replaceBuiltCargo(project, appDir, customLogger, { mode: context.options.env.mode, envDir: fleetRoot })
      appWarnings.get(project.mariner!)!.push(...builtRouteWarnings(appDir))
    }
    const ms = since(started)
    reports = []
    for (const app of apps) {
      reports.push({
        name: app,
        fleet: group.name,
        status: 'built',
        ms,
        ...(await appOutputStats(path.join(context.distRoot, app))),
        warnings: appWarnings.get(app)!,
      })
    }
  } catch (error) {
    failure = errorMessage(error)
    const ms = since(started)
    reports = apps.map((app) => failedApp(app, group.name, ms, appWarnings.get(app)!, failure!))
  }
  context.mainTask = ''
  context.emit({ type: 'task-end', task: group.name, apps: reports, warnings: fleetWarnings, error: failure })
  return { apps: reports, warnings: fleetWarnings }
}

/** The dependencies the apps share by URL, built once into `dist/{rootBase}/_shared/` */
const buildShared = async (
  context: BuildContext,
): Promise<{ shared: SharedBuildReport; warnings: SourcedWarning[] }> => {
  const { options, distRoot, emit } = context
  const warnings: SourcedWarning[] = []
  const log = taskLogger(context, SHARED_TASK, (warning) => warnings.push({ source: SHARED_TASK, ...warning }))
  const started = performance.now()
  context.mainTask = SHARED_TASK
  emit({ type: 'shared-start' })

  let shared: SharedBuildReport
  try {
    // Every valid app in the workspace may provide a package, so a partial build (--navigator) still finds them installed
    const manifest = await buildSharedDeps({
      distRoot,
      rootBase: options.rootBase,
      mode: options.env.mode,
      projects: (options.setup?.projects ?? options.projects).filter((project) => project.isValid),
      customLogger: createDevLogger(SHARED_TASK, ({ level, message }) => log(level, message), 'warn'),
      links: linkMode(options),
    })
    shared = {
      status: 'built',
      ms: since(started),
      packages: (manifest?.packages ?? []).map(({ name, line, version, apps }) => ({ name, line, version, apps })),
    }
  } catch (error) {
    shared = { status: 'failed', ms: since(started), packages: [], error: errorMessage(error) }
  }
  context.mainTask = ''
  emit({ type: 'shared-end', shared, warnings })
  return { shared, warnings }
}

/**
 * Links the whole dist dir in the build's mode: pinned (the default) points every import of a shared
 * package at its content-hashed module; `--import-map` points them at the pointers again (what a pinned
 * build left). Its findings are warnings in the pinned mode (the import map reports them otherwise).
 */
const linkStep = async (context: BuildContext, served: ReadonlySet<string>) => {
  const { options, distRoot } = context
  const mode = linkMode(options)
  const started = performance.now()
  try {
    // On demand: the parser and the link step load at the end of a build, not with the CLI
    const { linkDist } = await import('../link/link')
    // A module this build wrote that the link renames was never served: it goes (what pages had stays)
    const result = await linkDist({ distRoot, rootBase: options.rootBase, mode, served })
    const link: LinkReport = {
      status: 'linked',
      mode,
      pinned: result.pinned,
      relinked: result.changed.length,
      apps: result.apps.length,
      packages: result.packages.length,
      ms: since(started),
    }
    // --import-map: the import map reports what the code imports that the dir lacks; files are the link's
    if (mode !== 'pinned') return { link, warnings: missingFileWarnings(result) }
    const warnings = linkAppWarnings(result)
    if (result.removedImportMap) {
      warnings.push({
        app: `${FILES.importMap}.json`,
        warning: {
          code: 'import-map-removed',
          message: IMPORT_MAP_REMOVED,
        },
      })
    }
    return { link, warnings }
  } catch (error) {
    const link: LinkReport = {
      status: 'failed',
      mode,
      pinned: 0,
      relinked: 0,
      apps: 0,
      packages: 0,
      ms: since(started),
      error: errorMessage(error),
    }
    return { link, warnings: [] }
  }
}

/**
 * What the apps built now change for the others in the dir (`sail check` over the dir): a name another app
 * (or its canary) imports that a built app no longer exports, or one a built app imports that the other does
 * not export; a Lighthouse beacon definition a page refuses, an action called that a definer lacks; a route whose pattern
 * matches the URLs of another app's, a query key another app owns, a link by name that breaks. Warnings: the apps build
 * all the same
 */
const exportsStep = async (context: BuildContext, built: string[]) => {
  if (built.length === 0) return []
  try {
    const { compareImports, exportWarnings } = await import('../check/compare')
    const { checkLighthouse, lighthouseWarnings } = await import('../check/lighthouse')
    const { checkHelm, routeCheckWarnings } = await import('../check/helm')
    const { distVersions } = await import('../check/sources')
    const versions = distVersions(context.distRoot)
    return [
      ...exportWarnings(compareImports(versions), new Set(built)),
      ...lighthouseWarnings(checkLighthouse(versions), new Set(built)),
      ...routeCheckWarnings(checkHelm(versions), new Set(built)),
    ]
  } catch {
    // A manifest that cannot be read is the link step's to report: no check, no warning
    return []
  }
}

/**
 * What each param of the routes the apps built now link to holds, as they were built against it (the manifests'
 * `helm.links`), for `sail check` to compare with what is deployed. Nothing without such a link
 */
const linkTypesStep = async ({ options, distRoot }: BuildContext, built: string[]) => {
  try {
    const { writeLinkTypes } = await import('../helm/link-types')
    await writeLinkTypes({ distRoot, built, projects: [...(options.setup?.projects ?? []), ...options.projects] })
  } catch {
    // A manifest that cannot be read is the link step's to report: no types, nothing more checked
  }
}

/**
 * `--types`: the declarations of the TypeScript apps built now (and of the workspace's apps they import, as
 * they are built against them), next to their code and in their manifests. Its warnings are the apps'
 */
const typesStep = async (context: BuildContext, built: string[]) => {
  context.emit({ type: 'types-start' })
  const { writeBuildTypes } = await import('./types-step')
  const written = await writeBuildTypes(context.options, context.distRoot, built)
  context.emit({ type: 'types-end', types: written.types })
  return written
}

/**
 * `--types`: what the apps built now change for the others in the dir in their types (`sail check --types`
 * over the dir): a name kept with a type another app was not built against. Warnings, as `exportsStep`'s;
 * nothing when the types cannot be compared (no TypeScript in the workspace, a declaration it cannot read)
 */
const typesCheckStep = async (context: BuildContext, built: string[]) => {
  if (built.length === 0) return []
  try {
    const { installedTool } = await import('../generate-types/emitter')
    const typescript = installedTool('typescript', process.cwd(), 'tsc')
    if (!typescript?.bin) return []
    const { typeWarnings } = await import('../check/compare')
    const { distVersions } = await import('../check/sources')
    const { checkTypes } = await import('../check/types')
    const roots = new Map(
      [...(context.options.setup?.projects ?? []), ...context.options.projects].map((project) => [
        project.mariner,
        project.root,
      ]),
    )
    const types = await checkTypes(distVersions(context.distRoot, 'dist', { types: true }), {
      typescript: { bin: typescript.bin, version: typescript.version },
      appRoot: (app) => roots.get(app),
    })
    return typeWarnings(types, new Set(built))
  } catch {
    return []
  }
}

/**
 * Writes the dir's `<mariner-island>` runtime (`mariner-island.js`, `mariner-island-[hash].js`, its map and the
 * record `mariner-island.json`), in either link mode: the newest of this mariner-fe's and the one the dir has.
 * Not a module of any app, so the link step never touches it. A failure is a warning (the apps work without
 * it), and so is an app of the dir built by a newer mariner-fe than the runtime
 */
const islandStep = async (context: BuildContext): Promise<{ app: string; warning: BuildWarning }[]> => {
  try {
    const { record } = await writeIslandRuntime(context.distRoot)
    return islandVersionWarnings(record.mariner, readAppManifests(context.distRoot))
  } catch (error) {
    return [{ app: FILES.island, warning: { code: 'island', message: `not written: ${errorMessage(error)}` } }]
  }
}

/** Each app of the dir built by a newer mariner-fe than its island runtime: a warning of that app's */
export const islandVersionWarnings = (
  runtime: string,
  manifests: { name: string; mariner?: string }[],
): { app: string; warning: BuildWarning }[] =>
  appsNewerThanIsland(runtime, manifests).map(({ app, mariner }) => ({
    app,
    warning: {
      code: 'island',
      message: `built by mariner-fe ${mariner}, newer than the dir's ${FILES.island} (${runtime}): run sail link with mariner-fe ${mariner} or later`,
    },
  }))

/** `--overlay`: writes `mariner-overlay.js`; without, removes one an earlier build wrote. A failure is a warning */
const overlayStep = async (context: BuildContext): Promise<{ app: string; warning: BuildWarning }[]> => {
  const on = context.options.overlay === true
  try {
    await writeBuildOverlay(context.distRoot, on)
    return []
  } catch (error) {
    const message = `${on ? 'not written' : 'not removed'}: ${errorMessage(error)}`
    return [{ app: FILES.overlay, warning: { code: 'overlay', message } }]
  }
}

/**
 * The releases of a build: what the dir had live before it (each app's, each shared package's), and the files
 * its manifests listed
 */
type ReleaseContext = {
  previous: Map<string, string | null>
  previousShared: Map<string, string | null>
  /** The apps live with their own shared modules (`sail rollback --with-shared`) */
  withShared: Set<string>
  listed: Set<string>
  now: Date
}

/**
 * Before the apps build: an app live without a record is recorded as it is (so it can come back), and
 * what the manifests list is noted (what the build stops listing is marked for `sail link --prune`)
 */
const beforeBuild = async (context: BuildContext, apps: string[]): Promise<ReleaseContext> => {
  const { listedFiles } = await import('../releases/files')
  const listed = listedFiles(context.distRoot)
  const now = new Date()
  if (context.options.release === false) {
    return { previous: new Map(), previousShared: new Map(), withShared: new Set(), listed, now }
  }
  const { adoptLiveReleases, livesWithShared } = await import('../releases/record')
  const { adoptSharedReleases } = await import('../releases/shared-releases')
  return {
    withShared: livesWithShared(context.distRoot, apps),
    previous: await adoptLiveReleases(context.distRoot, apps),
    // The shared packages the build may replace: recorded first, so `sail rollback vue@3` can put them back
    previousShared: await adoptSharedReleases(context.distRoot, now),
    listed,
    now,
  }
}

/**
 * After the link step: records the release of each app built (live, unless `--no-promote`: the release
 * live before goes back), and indexes the releases. Skipped when the link step failed
 */
const releaseStep = async (
  context: BuildContext,
  releases: ReleaseContext,
  built: string[],
  linked: boolean,
): Promise<ReleasesReport> => {
  const option = context.options.release || {}
  const promoted = option.promote !== false
  const started = performance.now()
  if (!linked) return { status: 'skipped', promoted, apps: [], ms: 0 }
  try {
    const { recordReleases } = await import('../releases/record')
    const { indexReleases } = await import('../releases/records')
    const { recordSharedReleases } = await import('../releases/shared-releases')
    // The shared packages first: an app's release notes the shared releases it pins
    const shared = await recordSharedReleases({
      distRoot: context.distRoot,
      id: option.id,
      now: releases.now,
      previous: releases.previousShared,
    })
    const apps = await recordReleases(
      {
        distRoot: context.distRoot,
        id: option.id,
        promote: promoted,
        now: releases.now,
        withShared: releases.withShared,
      },
      built,
      releases.previous,
    )
    await indexReleases(context.distRoot)
    return { status: 'recorded', promoted, apps, ...(shared.length > 0 && { shared }), ms: since(started) }
  } catch (error) {
    return { status: 'failed', promoted, apps: [], ms: since(started), error: errorMessage(error) }
  }
}

/**
 * `--prerender`: the HTML of each `ssr` app built, from its release as recorded (its module's URL is final). And, with
 * or without it, the warnings about the prerendered HTML the dir had: an app built now without it lost its files, one
 * not built now may hold another app as it was. `before`: the apps that had some before the build
 */
const prerenderStep = async (
  context: BuildContext,
  built: string[],
  releases: ReleasesReport | null,
  linked: boolean,
  before: ReadonlySet<string>,
): Promise<{ prerender: PrerenderReport | null; warnings: { app: string; warning: BuildWarning }[] }> => {
  const { options, distRoot, emit } = context
  const on = options.prerender
  if (!on && before.size === 0) return { prerender: null, warnings: [] }
  const { emptyWarnings, outdatedWarnings, prerenderTargets, removeOutdated } = await import('../prerender/step')
  if (!on) {
    const warnings = [...(await removeOutdated(distRoot, built, before)), ...outdatedWarnings(distRoot, built)]
    if (warnings.length > 0) emit({ type: 'prerender-end', prerender: null, warnings })
    return { prerender: null, warnings }
  }
  const started = performance.now()
  context.mainTask = PRERENDER_TASK
  emit({ type: 'prerender-start' })
  let prerender: PrerenderReport
  const warnings: { app: string; warning: BuildWarning }[] = []
  try {
    if (!linked || (releases && releases.status !== 'recorded')) {
      prerender = { status: 'skipped', apps: [], ms: since(started) }
    } else {
      const found = await prerenderTargets(distRoot, options.projects, built, releases)
      warnings.push(...found.warnings)
      const { prerenderApps } = await import('../prerender/prerender')
      const apps = await prerenderApps({
        distRoot,
        dist: buildDistRoot({ dist: options.dist }),
        rootBase: options.rootBase,
        origin: normalizePublicUrl(options.publicUrl),
        base: typeof on === 'object' ? on.base : undefined,
        threads: poolSize(options.threads),
        targets: found.targets,
        onOutput: (message) => emit({ type: 'log', task: PRERENDER_TASK, level: 'info', message }),
      })
      warnings.push(...emptyWarnings(apps))
      const failed = apps.some((app) => app.error !== undefined || app.files.some((file) => file.error !== undefined))
      prerender = { status: failed ? 'failed' : 'written', apps, ms: since(started) }
    }
  } catch (error) {
    prerender = { status: 'failed', apps: [], ms: since(started), error: errorMessage(error) }
  }
  context.mainTask = ''
  warnings.push(...(await removeOutdated(distRoot, built, before)), ...outdatedWarnings(distRoot, built))
  emit({ type: 'prerender-end', prerender, warnings })
  return { prerender, warnings }
}

/**
 * A linked build's `importmap.js`: the names-only map (`navigator:<app>`, and with `--overrides` the releases
 * `?mariner=` can pick). A failure is a warning: the apps work without it
 */
const namesOnlyMapStep = async (context: BuildContext): Promise<{ app: string; warning: BuildWarning }[]> => {
  try {
    const { writeNamesOnlyImportMap } = await import('../import-map/names-only')
    await writeNamesOnlyImportMap(context.distRoot, context.options.rootBase, {
      overrides: context.options.overrides === true,
      overlay: context.options.overlay === true,
    })
    return []
  } catch (error) {
    const app = `${FILES.importMap}.js`
    return [{ app, warning: { code: 'import-map', message: `not written: ${errorMessage(error)}` } }]
  }
}

/** What a pinned build says when it removes an import map an `--import-map` build left */
export const IMPORT_MAP_REMOVED =
  'replaced the import map an --import-map build left (importmap.json, importmap.js) with the names-only importmap.js: the code now imports hashed URLs (build with --import-map to keep a full map)'

/** `--import-map`: the import map, for pages that want it (apps work without it); what it finds about the apps */
const writeMap = async (context: BuildContext) => {
  const { options, distRoot } = context
  const file = relativePath(path.join(distRoot, `${FILES.importMap}.json`))
  try {
    const result = composeImportMap({ distRoot, rootBase: options.rootBase, publicUrl: options.publicUrl })
    await writeImportMap(distRoot, result.map, {
      overrides: options.overrides === true,
      overlay: options.overlay === true,
      rootBase: options.rootBase,
    })
    const importMap: ImportMapReport = {
      status: 'written',
      path: file,
      entries: Object.keys(result.map.imports).length,
      apps: result.apps.length,
    }
    return { importMap, warnings: importMapAppWarnings(result) }
  } catch (error) {
    const importMap: ImportMapReport = { status: 'failed', path: file, entries: 0, apps: 0, error: errorMessage(error) }
    return { importMap, warnings: [] }
  }
}

/**
 * `sail build`: the isolated apps in parallel on build workers, each shared fleet in one build, then the
 * shared dependencies (skipped when an app failed: the dist dir keeps the last ones), the link step over
 * the whole dist dir (always: apps built now must link to what the dir has), and with `--import-map` the
 * import map (skipped when anything failed). An app with runtime or inline cargo (its `cargo.mode`, else
 * `--cargo`) gets its `cargo.mjs` built with it, for `sail serve`. An app that fails does not stop the others.
 * With `prerender`, the `ssr` apps' HTML last, from their releases. Reports its progress to `onEvent` (without
 * it, Vite's lines are printed) and resolves with the report, `ok: false` when anything failed.
 */
export const createBuildServer = async (options: BuildServerOptions): Promise<BuildReport> => {
  // 2.x's `ssr: true` is `cargo: 'runtime'` (the name stays free for server rendering)
  if ('ssr' in options) throw new TypeError(SSR_OPTION_RENAMED('createBuildServer'))
  const started = performance.now()
  const context: BuildContext = {
    options,
    emit: options.onEvent ?? printLines,
    distRoot: buildDistRoot(options),
    mainTask: '',
  }
  const restoreConsole = options.onEvent ? captureConsole(context) : () => {}
  try {
    return await buildAll(context, started)
  } finally {
    restoreConsole()
  }
}

const buildAll = async (context: BuildContext, started: number): Promise<BuildReport> => {
  const { options } = context
  const { emit, distRoot } = context
  const groups = groupsOf(options)
  const isolated = groups.filter((group) => group.mode !== 'shared').flatMap((group) => group.projects)
  const fleets = groups.filter((group) => group.mode === 'shared')
  // No more threads than apps: a worker loads Vite for nothing otherwise
  const threads = isolated.length > 0 ? Math.min(poolSize(options.threads), isolated.length) : 0

  emit({
    type: 'start',
    threads,
    apps: [
      ...isolated.map((project) => ({ name: project.mariner! })),
      ...fleets.flatMap((group) => group.projects.map((project) => ({ name: project.mariner!, fleet: group.name }))),
    ],
  })

  const apps: AppBuildReport[] = []
  const warnings: SourcedWarning[] = []
  // The apps whose dir has prerendered HTML now: one built without `--prerender` loses it
  const prerenderedBefore = new Set(
    readAppManifests(distRoot).flatMap((manifest) => (manifest.ssr?.prerendered ? [manifest.name] : [])),
  )
  const releaseContext = await beforeBuild(context, [
    ...isolated.map((project) => project.mariner!),
    ...fleets.flatMap((group) => group.projects.map((project) => project.mariner!)),
  ])

  if (isolated.length > 0) {
    // A line a worker prints is its app's: the pool knows which app the worker builds (or built last)
    const pool = new WorkerPool<BuildServerOptions>(
      'server/build/worker.mjs',
      threads,
      () => {},
      (line) => emit({ type: 'log', task: '', level: 'info', message: line }),
    )
    // The workers load each config themselves; listeners and loaded configs do not cross threads
    const sent = { ...withoutConfigs(options), onEvent: undefined }
    try {
      apps.push(...(await Promise.all(isolated.map((project) => buildIsolated(context, pool, sent, project)))))
    } finally {
      await pool.close()
    }
  }

  for (const group of fleets) {
    const fleet = await buildSharedFleet(context, group)
    apps.push(...fleet.apps)
    warnings.push(...fleet.warnings)
  }

  // A warning about an app of this build is that app's; the others are about apps built before, or packages
  const attribute = (found: { app: string; warning: BuildWarning }[]) => {
    for (const { app, warning } of found) {
      const report = apps.find((candidate) => candidate.name === app)
      if (report) report.warnings.push(warning)
      else warnings.push({ source: app, ...warning })
    }
  }

  let shared: SharedBuildReport
  const failed = apps.filter((app) => app.status === 'failed').length
  if (failed > 0) {
    // The dist dir keeps the last shared dependencies: not ones missing the failed apps
    shared = { status: 'skipped', ms: 0, packages: [] }
    emit({ type: 'shared-end', shared, warnings: [] })
  } else {
    const built = await buildShared(context)
    shared = built.shared
    warnings.push(...built.warnings)
  }

  // Before the link step and the releases: the manifests name the declarations they record
  const builtNow = apps.filter((report) => report.status === 'built').map((report) => report.name)
  await linkTypesStep(context, builtNow)
  let types: TypesReport | null = null
  if (options.types) {
    const written = await typesStep(context, builtNow)
    types = written.types
    attribute(written.warnings)
  }

  // Always, whatever failed: the apps that did build must link to what the dir has
  const linked = await linkStep(context, releaseContext.listed)
  const link = linked.link
  // Reported with the link step's findings: its line is where the build's last warnings show
  linked.warnings.push(...(await islandStep(context)), ...(await overlayStep(context)))
  const builtApps = builtNow
  linked.warnings.push(...(await exportsStep(context, builtApps)))
  if (options.types) linked.warnings.push(...(await typesCheckStep(context, builtApps)))
  attribute(linked.warnings)
  // What the report says of each app built now: its output as linked
  for (const report of apps) {
    if (report.status === 'built') Object.assign(report, await appOutputStats(path.join(distRoot, report.name)))
  }
  emit({ type: 'link', link, warnings: linked.warnings, apps: apps.filter((report) => report.status === 'built') })

  let releases: ReleasesReport | null = null
  if (options.release !== false) {
    releases = await releaseStep(context, releaseContext, builtApps, link.status === 'linked')
    emit({ type: 'releases', releases })
  }
  if (!options.importMap) attribute(await namesOnlyMapStep(context))
  const { prerender, warnings: prerenderWarnings } = await prerenderStep(
    context,
    builtApps,
    releases,
    link.status === 'linked',
    prerenderedBefore,
  )
  attribute(prerenderWarnings)

  let importMap: ImportMapReport | null = null
  if (options.importMap) {
    if (failed > 0 || shared.status === 'failed' || link.status === 'failed') {
      // The dist dir keeps the last import map: not one missing the failed apps
      importMap = {
        status: 'skipped',
        path: relativePath(path.join(distRoot, `${FILES.importMap}.json`)),
        entries: 0,
        apps: 0,
      }
      emit({ type: 'import-map', importMap, warnings: [] })
    } else {
      const written = await writeMap(context)
      importMap = written.importMap
      attribute(written.warnings)
      emit({ type: 'import-map', importMap, warnings: written.warnings })
    }
  }

  // What the build stopped listing (renamed modules, a rebuilt package's), marked for `sail link --prune`
  const { touchUnlisted } = await import('../releases/files')
  await touchUnlisted(distRoot, releaseContext.listed, new Date()).catch(() => [])

  const steps = [shared.status, link.status, importMap?.status, releases?.status, types?.status, prerender?.status]
  const stepErrors = steps.filter((status) => status === 'failed').length
  const totals = reportTotals(apps, warnings, stepErrors)
  return {
    version: 1,
    ok: totals.errors === 0,
    mode: options.env.mode,
    cargo: options.cargo ?? DEFAULT_CARGO_MODE,
    rootBase: options.rootBase ?? '',
    outDir: relativePath(distRoot),
    threads,
    ms: since(started),
    apps,
    shared,
    links: linkMode(options),
    link,
    importMap,
    releases,
    types,
    prerender,
    warnings,
    totals,
  }
}
