import path from 'node:path'
import { format } from 'node:util'
import { build, type Logger } from 'vite'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { FILES, MARINER_ENV_PREFIX } from '../../constants'
import { type MarinerProject, loadMarinerConfigFile } from '../../setup'
import type { ResolvedFleetGroup } from '../../setup/types'
import { createDevLogger, fleetSource } from '../dev/logger'
import { composeImportMap, normalizePublicUrl, writeImportMap } from '../import-map/import-map'
import { resolveCargo } from '../plugins/resolve-cargo'
import { resolveVirtualNavigators } from '../plugins/resolve-virtual-navigators'
import { buildAssetUrls } from '../plugins/build-asset-urls'
import { type BuildServerOptions, groupsOf, navigatorNames } from '../options'
import { buildSharedDeps } from '../shared/build-shared'
import { normalizeShared } from '../shared/packages'
import { resolveShared } from '../shared/resolve-shared'
import { findCommonRoot } from '../utils/common-root'
import type { LinkMode } from '../link/types'
import { buildDistRoot, servedBase } from '../utils/paths'
import { poolSize, withoutConfigs, WorkerPool } from '../worker-pool'
import { buildCargo } from './build-cargo'
import {
  type AppBuildReport,
  type BuildEventListener,
  type BuildLogLevel,
  type BuildReport,
  type BuildWarning,
  type BuildWorkerEvent,
  type ImportMapReport,
  type LinkReport,
  type SharedBuildReport,
  type SourcedWarning,
  SHARED_TASK,
} from './events'
import { buildFleet } from './fleet'
import { navigatorOutput } from './navigator-output'
import {
  appOutputStats,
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

  config.build ??= {}
  config.build.rolldownOptions ??= {}
  config.build.rolldownOptions.input = path.join(project.root, project.navigator!)
  config.build.rolldownOptions.output = {
    entryFileNames: `[name].js`,
    chunkFileNames: `[name]-[hash].js`,
    assetFileNames: `[name]-[hash].[ext]`,
  }
  config.build.outDir = path.join(buildDistRoot(options.rootBase), project.mariner!)
  config.build.emptyOutDir = true

  const appsInBuild = { projects: [project], ssr: !!options.ssr, rootBase: options.rootBase }
  const shared = resolveShared({
    projects: [project],
    shared: normalizeShared(config.shared),
    rootBase: appsInBuild.rootBase,
  })

  await build({
    ...config,
    ...(emit && {
      customLogger: createDevLogger(
        project.mariner!,
        ({ level, message }) => emit({ type: 'log', level, message }),
        config.logLevel,
      ),
      ...QUIET_REPORTER,
    }),
    appType: 'custom',
    mode: options.env.mode,
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    root: project.root,
    plugins: [
      ...(config.plugins ?? []),
      cssInjectedByJs(),
      shared,
      resolveVirtualNavigators({ navigators: navigatorNames(options), rootBase: options.rootBase }),
      resolveCargo({ ...appsInBuild, onRun: emit && ((run) => emit({ type: 'cargo', ...run })) }),
      buildAssetUrls({ base: servedBase(options.rootBase, project.mariner!, normalizePublicUrl(options.publicUrl)) }),
      navigatorOutput({ ...appsInBuild, sharedUsage: shared.usage, links: linkMode(options) }),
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
          else if (event.error !== undefined) warnings.push(cargoWarning(event.ms, event.error))
        },
        onOutput: (line) => log('info', line),
      },
    )
    // SSR: the serve server runs the cargo per request
    if (context.options.ssr) await buildCargo(project, appDir, cargoLogger(app, log))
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

/** The Vite logger of an SSR cargo build: its lines are its app's */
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
  const source = fleetSource(
    group.name,
    findCommonRoot(group.projects.map((project) => project.root)),
    group.projects.map((project) => ({ name: project.mariner!, root: project.root })),
  )
  const customLogger = createDevLogger(source, (event) => log(event.level, event.message, event.source))

  const started = performance.now()
  context.mainTask = group.name
  context.emit({ type: 'task-start', task: group.name, apps, fleet: group.name })
  let reports: AppBuildReport[]
  let failure: string | undefined
  try {
    await buildFleet(context.options, group, {
      customLogger,
      onCargo: (run) => {
        if (run.error !== undefined) warn(cargoWarning(run.ms, run.error), run.app)
      },
    })
    if (context.options.ssr) {
      for (const project of group.projects) {
        await buildCargo(project, path.join(context.distRoot, project.mariner!), customLogger)
      }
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
const linkStep = async (context: BuildContext) => {
  const { options, distRoot } = context
  const mode = linkMode(options)
  const started = performance.now()
  try {
    // On demand: the parser and the link step load at the end of a build, not with the CLI
    const { linkDist } = await import('../link/link')
    const result = await linkDist({ distRoot, rootBase: options.rootBase, mode })
    const link: LinkReport = {
      status: 'linked',
      mode,
      pinned: result.pinned,
      relinked: result.changed.length,
      apps: result.apps.length,
      packages: result.packages.length,
      ms: since(started),
    }
    if (mode !== 'pinned') return { link, warnings: [] }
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

/** What a pinned build says when it removes an import map an `--import-map` build left */
export const IMPORT_MAP_REMOVED =
  'removed importmap.json and importmap.js, left by an --import-map build: the code now imports hashed URLs (build with --import-map to keep a map)'

/** `--import-map`: the import map, for pages that want it (apps work without it); what it finds about the apps */
const writeMap = async (context: BuildContext) => {
  const { options, distRoot } = context
  const file = relativePath(path.join(distRoot, `${FILES.importMap}.json`))
  try {
    const result = composeImportMap({ distRoot, rootBase: options.rootBase, publicUrl: options.publicUrl })
    await writeImportMap(distRoot, result.map)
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
 * import map (skipped when anything failed). With --ssr each app's cargo module is built with it. An app
 * that fails does not stop the others. Reports its progress to `onEvent` (without it, Vite's lines are
 * printed) and resolves with the report, `ok: false` when anything failed.
 */
export const createBuildServer = async (options: BuildServerOptions): Promise<BuildReport> => {
  const started = performance.now()
  const context: BuildContext = {
    options,
    emit: options.onEvent ?? printLines,
    distRoot: buildDistRoot(options.rootBase),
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

  // Always, whatever failed: the apps that did build must link to what the dir has
  const linked = await linkStep(context)
  const link = linked.link
  attribute(linked.warnings)
  emit({ type: 'link', link, warnings: linked.warnings })
  // What the report says of each app built now: its output as linked
  for (const report of apps) {
    if (report.status === 'built') Object.assign(report, await appOutputStats(path.join(distRoot, report.name)))
  }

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

  const stepErrors = [shared.status, link.status, importMap?.status].filter((status) => status === 'failed').length
  const totals = reportTotals(apps, warnings, stepErrors)
  return {
    version: 1,
    ok: totals.errors === 0,
    mode: options.env.mode,
    ssr: !!options.ssr,
    rootBase: options.rootBase ?? '',
    outDir: relativePath(distRoot),
    threads,
    ms: since(started),
    apps,
    shared,
    links: linkMode(options),
    link,
    importMap,
    warnings,
    totals,
  }
}
