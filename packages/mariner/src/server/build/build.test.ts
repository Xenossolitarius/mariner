import { describe, it, expect, vi, beforeEach } from 'vitest'
import { buildNavigator, createBuildServer } from './build'
import type { BuildServerOptions } from '../options'
import type { MarinerProject } from '../../setup'
import type { TaskHooks, TaskPayload } from '../worker-pool'
import type { BuildEvent, BuildWorkerEvent } from './events'
import type { LinkResult } from '../link/link'

vi.mock('vite', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vite')>()),
  build: vi.fn(),
}))

vi.mock('../../setup', async () => {
  const actual = await vi.importActual<typeof import('../../setup')>('../../setup')
  return { ...actual, loadMarinerConfigFile: vi.fn() }
})

vi.mock('vite-plugin-css-injected-by-js', () => ({ default: vi.fn(() => ({ name: 'css-injected' })) }))
vi.mock('../plugins/resolve-virtual-navigators', () => ({ resolveVirtualNavigators: vi.fn(() => ({ name: 'nav' })) }))
/**
 * The pool's tasks: each app's worker reports what `workerScript[app]` says (Vite lines, cargo runs,
 * printed lines), then succeeds, or fails with `error`
 */
type WorkerScript = {
  events?: BuildWorkerEvent[]
  output?: string[]
  error?: string
}
const workerScript: Record<string, WorkerScript> = {}
vi.mock('../worker-pool', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../worker-pool')>()),
  WorkerPool: vi.fn().mockImplementation(function () {
    return {
      run: vi.fn(async (payload: TaskPayload, hooks: TaskHooks<BuildWorkerEvent> = {}) => {
        const script = workerScript[payload.project.mariner!] ?? {}
        hooks.onStart?.()
        for (const event of script.events ?? []) hooks.onEvent?.(event)
        for (const line of script.output ?? []) hooks.onOutput?.(line)
        if (script.error) throw new Error(script.error)
      }),
      close: vi.fn(),
    }
  }),
}))
vi.mock('../plugins/build-asset-urls', () => ({ buildAssetUrls: vi.fn(() => ({ name: 'asset-urls' })) }))
vi.mock('../shared/build-shared', () => ({ buildSharedDeps: vi.fn().mockResolvedValue(null) }))
vi.mock('./build-cargo', () => ({ buildCargo: vi.fn() }))
// What an app's built manifest says (null: none): whether its cargo is built for sail serve
vi.mock('../../utils/json', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/json')>()),
  readJsonSync: vi.fn(() => null),
}))
vi.mock('./fleet', () => ({ buildFleet: vi.fn() }))
vi.mock('./server-module', () => ({
  buildServerModule: vi.fn(async () => ({ file: 'server-abcdefgh.mjs', imports: [], bundles: [] })),
}))
vi.mock('./report', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./report')>()),
  appOutputStats: vi.fn(async () => ({
    entry: { file: 'navigator-abc.js', bytes: 6540, gzip: 3060 },
    files: 2,
    bytes: 7000,
  })),
}))
const { linkResult } = vi.hoisted(() => ({
  /** What the link step finds in a dist dir that has app1 and nothing to fix */
  linkResult: (overrides: Partial<LinkResult> = {}): LinkResult => ({
    mode: 'pinned',
    apps: ['app1'],
    ownPins: [],
    packages: ['vue@3'],
    pinned: 3,
    changed: ['app1/navigator.js'],
    renamed: {},
    cycles: [],
    missingNavigators: {},
    missingShared: {},
    outsideBase: {},
    base: '/',
    rangeMismatches: [],
    missingFiles: [],
    missingFileOwners: {},
    pointersWritten: [],
    pointersRemoved: [],
    removedImportMap: false,
    releases: [],
    ...overrides,
  }),
}))
vi.mock('../link/link', () => ({ linkDist: vi.fn(async () => linkResult()) }))
// Releases: recorded in memory (a build here writes no file)
vi.mock('../releases/files', () => ({ listedFiles: vi.fn(() => new Set()), touchUnlisted: vi.fn(async () => []) }))
vi.mock('../releases/record', () => ({
  adoptLiveReleases: vi.fn(async (_distRoot: string, apps: string[]) => new Map(apps.map((app) => [app, null]))),
  livesWithShared: vi.fn(() => new Set(['app1'])),
  recordReleases: vi.fn(async (options: { id?: string; promote: boolean }, apps: string[]) =>
    apps.map((name) => ({ name, id: options.id ?? 'r1', recorded: true, live: options.promote, previous: null })),
  ),
}))
vi.mock('../releases/records', () => ({ indexReleases: vi.fn(async () => null) }))
vi.mock('../prerender/step', () => ({
  emptyWarnings: vi.fn(() => []),
  outdatedWarnings: vi.fn(() => []),
  prerenderTargets: vi.fn(() => ({ targets: [{ app: 'app1', entries: [{ name: 'default' }] }], warnings: [] })),
  removeOutdated: vi.fn(async () => []),
}))
vi.mock('../prerender/prerender', () => ({ prerenderApps: vi.fn(async () => []) }))
vi.mock('../releases/shared-releases', () => ({
  adoptSharedReleases: vi.fn(async () => new Map()),
  recordSharedReleases: vi.fn(async () => []),
}))
vi.mock('../import-map/names-only', () => ({ writeNamesOnlyImportMap: vi.fn(async () => 'importmap.js') }))
const islandWrite = {
  record: { version: 1, mariner: '3.0.0', file: 'mariner-island-abcdefgh.js', integrity: 'sha384-x', map: null },
  own: true,
  written: [],
  previous: null,
}
vi.mock('../island', async (importOriginal) => ({
  appsNewerThanIsland: (await importOriginal<typeof import('../island')>()).appsNewerThanIsland,
  writeIslandRuntime: vi.fn(async () => islandWrite),
}))
vi.mock('../preview/panel-file', () => ({ writeBuildOverlay: vi.fn(async () => false) }))
vi.mock('../shared/shared-dir', () => ({ readAppManifests: vi.fn(() => []) }))
vi.mock('../import-map/import-map', () => ({
  composeImportMap: vi.fn(() => ({
    map: { imports: { 'navigator:app1': '/app1/navigator-abc.js' }, integrity: {} },
    apps: ['app1'],
    missingNavigators: {},
    missingShared: {},
    rangeMismatches: [],
  })),
  writeImportMap: vi.fn(),
  importMapProblems: vi.fn(() => []),
  importMapWarnings: vi.fn(() => []),
  normalizePublicUrl: (url?: string) => url ?? '',
}))

import { build, type Logger } from 'vite'
import cssInjectedByJs from 'vite-plugin-css-injected-by-js'
import { buildAssetUrls } from '../plugins/build-asset-urls'
import { CSS_INJECTION } from '../utils/csp'
import { loadMarinerConfigFile } from '../../setup'
import { composeImportMap, writeImportMap } from '../import-map/import-map'
import { writeIslandRuntime } from '../island'
import { linkDist } from '../link/link'
import { buildSharedDeps } from '../shared/build-shared'
import { WorkerPool } from '../worker-pool'
import { buildCargo } from './build-cargo'
import { buildFleet } from './fleet'
import { buildServerModule } from './server-module'
import { readJsonSync } from '../../utils/json'

beforeEach(() => {
  vi.clearAllMocks()
  for (const app of Object.keys(workerScript)) delete workerScript[app]
})

function makeProject(mariner = 'app1', navigator = 'navigator.ts'): MarinerProject {
  return {
    mariner,
    root: `/projects/${mariner}`,
    navigator,
    isJs: false,
    isValid: true,
    packageJson: null,
    configFile: null,
  }
}

function makeOpts(projects: MarinerProject[] = []): BuildServerOptions {
  return {
    setup: { projects, global: { fleet: null } },
    projects,
    env: { command: 'build', mode: 'production' },
    rootBase: '',
  }
}

describe('buildNavigator', () => {
  it('calls vite build with correct config', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { rolldownOptions: {} } } as never,
      dependencies: [],
    })

    await buildNavigator(makeOpts(), makeProject())

    expect(build).toHaveBeenCalledWith(
      expect.objectContaining({
        appType: 'custom',
        mode: 'production',
        configFile: false,
        root: '/projects/app1',
      }),
    )
  })

  it('sets outDir to dist/{appname}', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { rolldownOptions: {} } } as never,
      dependencies: [],
    })

    await buildNavigator(makeOpts(), makeProject())

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    expect(buildConfig.outDir).toContain('dist')
    expect(buildConfig.outDir).toContain('app1')
  })

  it('includes rootBase in outDir', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { rolldownOptions: {} } } as never,
      dependencies: [],
    })

    const opts = { ...makeOpts(), rootBase: 'cdn' }

    await buildNavigator(opts, makeProject())

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    expect(buildConfig.outDir).toContain('cdn')
  })

  it("serves the app's assets from /{rootBase}/{app}/, after the --public-url origin", async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { rolldownOptions: {} } } as never,
      dependencies: [],
    })

    await buildNavigator(makeOpts(), makeProject())
    await buildNavigator({ ...makeOpts(), rootBase: 'cdn', publicUrl: 'https://cdn.example.com' }, makeProject())

    expect(vi.mocked(buildAssetUrls).mock.calls).toEqual([
      [{ base: '/app1/' }],
      [{ base: 'https://cdn.example.com/cdn/app1/' }],
    ])
  })

  it('builds a config without defineMarinerConfig() as defineMarinerConfig() would: the entry keeps its exports', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: {
        mariner: 'app1',
        build: { manifest: false, rolldownOptions: { preserveEntrySignatures: false } },
      } as never,
      dependencies: [],
    })

    await buildNavigator(makeOpts(), makeProject())

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    expect(buildConfig).toMatchObject({
      manifest: true,
      modulePreload: { polyfill: false },
      rolldownOptions: { preserveEntrySignatures: 'exports-only', input: '/projects/app1/navigator.ts' },
    })
  })

  it("injects the app's CSS with the page's CSP nonce", async () => {
    await buildNavigator(makeOpts(), makeProject())

    expect(cssInjectedByJs).toHaveBeenCalledWith(CSS_INJECTION)
  })

  it("builds an ssr app's server module first, then its browser build with the CSS file and the manifest's ssr", async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', ssr: true, cargo: { mode: 'runtime' } } as never,
      dependencies: [],
    })
    const order: string[] = []
    vi.mocked(buildServerModule).mockImplementationOnce(async () => {
      order.push('server')
      return { file: 'server-abcdefgh.mjs', imports: [], bundles: [] }
    })
    vi.mocked(build).mockImplementationOnce(async () => {
      order.push('browser')
      return [] as never
    })
    const emit = vi.fn()

    await buildNavigator(makeOpts(), makeProject(), emit)

    expect(order).toEqual(['server', 'browser'])
    const server = vi.mocked(buildServerModule).mock.calls[0][0]
    expect(server).toMatchObject({ cargo: 'runtime', project: makeProject() })
    expect(server.fleet).toBeUndefined()
    // The two builds share the cargo's runs, and the server build's findings are the app's warnings
    server.onWarning!({ app: 'app1', message: 'top-level' })
    expect(emit).toHaveBeenCalledWith({ type: 'warning', warning: { code: 'ssr-cargo', message: 'top-level' } })
    const config = vi.mocked(build).mock.calls[0][0] as { ssr?: unknown; plugins: { name?: string }[] }
    // Mariner's flag is no Vite option
    expect(config).not.toHaveProperty('ssr')
    expect(config.plugins.map((plugin) => plugin.name)).toContain('mariner-css-file')
    expect(cssInjectedByJs).not.toHaveBeenCalledWith(CSS_INJECTION)
    expect(vi.mocked(cssInjectedByJs).mock.calls[0][0]).toMatchObject({ injectCode: expect.any(Function) })
  })

  it('fails an ssr app whose server build fails before its browser build writes anything', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', ssr: true } as never,
      dependencies: [],
    })
    vi.mocked(buildServerModule).mockRejectedValueOnce(new Error('app1: navigator.ts imports "navigator:app2"'))

    await expect(buildNavigator(makeOpts(), makeProject())).rejects.toThrow('imports "navigator:app2"')
    expect(build).not.toHaveBeenCalled()
  })

  it('fails an app whose ssr is not a boolean, naming environments.ssr', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', ssr: { noExternal: true } } as never,
      dependencies: [],
    })

    await expect(buildNavigator(makeOpts(), makeProject())).rejects.toThrow('environments.ssr')
    expect(buildServerModule).not.toHaveBeenCalled()
  })

  it('builds an app without ssr as before: no server module, the CSS injected as every app', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', ssr: false } as never,
      dependencies: [],
    })

    await buildNavigator(makeOpts(), makeProject())

    expect(buildServerModule).not.toHaveBeenCalled()
    expect(cssInjectedByJs).toHaveBeenCalledWith(CSS_INJECTION)
    expect(vi.mocked(build).mock.calls[0][0]).not.toHaveProperty('ssr')
  })

  it('keeps the rest of the build options a plain config sets', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { sourcemap: true, rolldownOptions: { external: ['jquery'] } } } as never,
      dependencies: [],
    })

    await buildNavigator(makeOpts(), makeProject())

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    expect(callArgs.build).toMatchObject({ sourcemap: true, rolldownOptions: { external: ['jquery'] } })
  })

  it('returns early when config is not found', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue(null)

    await buildNavigator(makeOpts(), makeProject())

    expect(build).not.toHaveBeenCalled()
  })

  it('sets output naming conventions', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { rolldownOptions: {} } } as never,
      dependencies: [],
    })

    await buildNavigator(makeOpts(), makeProject())

    const callArgs = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    const buildConfig = callArgs.build as Record<string, unknown>
    const rolldownOptions = buildConfig.rolldownOptions as Record<string, unknown>
    const output = rolldownOptions.output as Record<string, string>
    expect(output.entryFileNames).toBe('[name].js')
    expect(output.chunkFileNames).toBe('[name]-[hash].js')
  })
})

describe('buildNavigator with events', () => {
  it("reports Vite's lines through its own logger, with Rolldown's reporter quiet (it would print past the logger)", async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { rolldownOptions: {} } } as never,
      dependencies: [],
    })
    const events: BuildWorkerEvent[] = []

    await buildNavigator(makeOpts(), makeProject(), (event) => events.push(event))

    const config = vi.mocked(build).mock.calls[0][0] as { customLogger: Logger; logLevel: string }
    expect(config.logLevel).toBe('warn')
    config.customLogger.warn('a plugin warns')
    config.customLogger.error('it failed')
    expect(events).toEqual([
      { type: 'log', level: 'warn', message: 'a plugin warns' },
      { type: 'log', level: 'error', message: 'it failed' },
    ])
  })

  it("keeps Vite's own logging without a listener", async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'app1', build: { rolldownOptions: {} } } as never,
      dependencies: [],
    })

    await buildNavigator(makeOpts(), makeProject())

    const config = vi.mocked(build).mock.calls[0][0] as Record<string, unknown>
    expect(config.customLogger).toBeUndefined()
    expect(config.logLevel).toBeUndefined()
  })
})

const run = async (options: BuildServerOptions) => {
  const events: BuildEvent[] = []
  const report = await createBuildServer({ ...options, onEvent: (event) => events.push(event) })
  return { report, events }
}

const sharedFleet = (name: string, projects: MarinerProject[]): BuildServerOptions => ({
  ...makeOpts(projects),
  fleetGroups: [{ name, mode: 'shared', projects }],
})

describe('createBuildServer', () => {
  it('builds the isolated apps on a pool of at most one thread per app, then closes it', async () => {
    const projects = [makeProject('app1'), makeProject('app2')]

    await createBuildServer({ ...makeOpts(projects), threads: 4 })

    expect(WorkerPool).toHaveBeenCalledWith('server/build/worker.mjs', 2, expect.any(Function), expect.any(Function))
    const pool = vi.mocked(WorkerPool).mock.results[0].value
    expect(pool.run).toHaveBeenCalledTimes(2)
    expect(pool.close).toHaveBeenCalled()
  })

  it('sends the workers the options without listeners or loaded configs', async () => {
    const project = { ...makeProject('app1'), configFile: { path: '/p', config: {}, dependencies: [] } as never }

    await createBuildServer({ ...makeOpts([project]), onEvent: () => {} })

    const pool = vi.mocked(WorkerPool).mock.results[0].value
    const payload = pool.run.mock.calls[0][0] as TaskPayload<BuildServerOptions>
    expect(payload.options.onEvent).toBeUndefined()
    expect(payload.options.projects[0].configFile).toBeNull()
    expect(payload.project).toBe(project)
  })

  it('reports the build as events, and resolves with the report', async () => {
    const { report, events } = await run({ ...makeOpts([makeProject('app1'), makeProject('app2')]), threads: 2 })

    // The two apps build at once: their events interleave in whatever order the workers finish, so each task's
    // events are checked on their own (a task starts before it ends), and the steps after the builds in order
    const names = events.map((event) => ('task' in event ? `${event.type} ${event.task}` : event.type))
    expect(names[0]).toBe('start')
    expect(names.slice(1, 5).toSorted()).toEqual([
      'task-end app1',
      'task-end app2',
      'task-start app1',
      'task-start app2',
    ])
    for (const task of ['app1', 'app2']) {
      expect(names.indexOf(`task-start ${task}`)).toBeLessThan(names.indexOf(`task-end ${task}`))
    }
    expect(names.slice(5)).toEqual(['shared-start', 'shared-end', 'link', 'releases'])
    expect(events[0]).toEqual({ type: 'start', threads: 2, apps: [{ name: 'app1' }, { name: 'app2' }] })
    expect(report).toMatchObject({
      version: 1,
      ok: true,
      mode: 'production',
      cargo: 'build',
      rootBase: '',
      outDir: 'dist',
      threads: 2,
      shared: { status: 'built', packages: [] },
      links: 'pinned',
      link: { status: 'linked', mode: 'pinned', pinned: 3, relinked: 1, apps: 1, packages: 1, ms: expect.any(Number) },
      importMap: null,
      warnings: [],
      totals: { apps: 2, built: 2, failed: 0, warnings: 0, errors: 0 },
    })
    expect(composeImportMap).not.toHaveBeenCalled()
    expect(report.apps[0]).toEqual({
      name: 'app1',
      status: 'built',
      ms: expect.any(Number),
      entry: { file: 'navigator-abc.js', bytes: 6540, gzip: 3060 },
      files: 2,
      bytes: 7000,
      warnings: [],
    })
  })

  it("gives an app its worker's lines, Vite's warnings and its failed cargo as warnings", async () => {
    workerScript.app1 = {
      events: [
        { type: 'log', level: 'info', message: 'vite v8 building client environment for production...' },
        { type: 'log', level: 'warn', message: '\x1b[33m(!) Some chunks are larger than 500 kB\x1b[39m' },
        { type: 'cargo', app: 'app1', ms: 12, error: 'API down' },
        { type: 'cargo', app: 'app1', ms: 3 },
      ],
      output: ['a plugin printed this'],
    }

    const { report, events } = await run(makeOpts([makeProject('app1')]))

    expect(events.filter((event) => event.type === 'log')).toEqual([
      { type: 'log', task: 'app1', level: 'info', message: 'vite v8 building client environment for production...' },
      { type: 'log', task: 'app1', level: 'warn', message: '\x1b[33m(!) Some chunks are larger than 500 kB\x1b[39m' },
      { type: 'log', task: 'app1', level: 'info', message: 'a plugin printed this' },
    ])
    expect(report.apps[0].warnings).toEqual([
      { code: 'vite', message: '(!) Some chunks are larger than 500 kB' },
      { code: 'cargo', message: 'cargo failed in 12 ms, useCargo() returns null: API down' },
    ])
    expect(report.totals.warnings).toBe(2)
    expect(report.ok).toBe(true)
  })

  it("gives an ssr app its server build's findings (ssr-cargo) as warnings", async () => {
    const warning = { code: 'ssr-cargo' as const, message: 'src/a.ts calls useCargo() once outside a function' }
    workerScript.app1 = { events: [{ type: 'warning', warning }] }

    const { report } = await run(makeOpts([makeProject('app1')]))

    expect(report.apps[0].warnings).toEqual([warning])
  })

  it('builds every app when one fails, leaves the shared dependencies as they were, and links what built', async () => {
    workerScript.broken = {
      events: [{ type: 'log', level: 'info', message: 'vite v8 building...' }],
      error: 'Could not resolve ./missing',
    }

    const { report, events } = await run(makeOpts([makeProject('broken'), makeProject('app1')]))

    expect(report.apps.map((app) => [app.name, app.status])).toEqual([
      ['broken', 'failed'],
      ['app1', 'built'],
    ])
    expect(report.apps[0]).toMatchObject({ entry: null, files: 0, bytes: 0, error: 'Could not resolve ./missing' })
    expect(events.find((event) => event.type === 'task-end' && event.task === 'broken')).toMatchObject({
      error: 'Could not resolve ./missing',
    })
    expect(buildSharedDeps).not.toHaveBeenCalled()
    expect(report.shared.status).toBe('skipped')
    // The apps that built import the shared packages the dir keeps
    expect(linkDist).toHaveBeenCalled()
    expect(report.link.status).toBe('linked')
    // The link event has the apps that built, read again after linking: the report's sizes
    const link = events.find((event) => event.type === 'link')
    expect(link?.type === 'link' && link.apps).toEqual([report.apps[1]])
    expect(events.at(-1)?.type).toBe('releases')
    // Only the apps that built are recorded
    expect(report.releases?.apps.map((app) => app.name)).toEqual(['app1'])
    expect(report.importMap).toBeNull()
    expect(report.ok).toBe(false)
    expect(report.totals).toEqual({ apps: 2, built: 1, failed: 1, warnings: 0, errors: 1 })

    // --import-map: the dir keeps its last import map too
    const again = await run({ ...makeOpts([makeProject('broken'), makeProject('app1')]), importMap: true })
    expect(writeImportMap).not.toHaveBeenCalled()
    expect(again.report.importMap?.status).toBe('skipped')
  })

  it('then builds the dependencies the apps share into dist/{rootBase}/_shared, with every valid app of the workspace', async () => {
    const projects = [makeProject('app1'), { ...makeProject('broken'), isValid: false }]
    vi.mocked(buildSharedDeps).mockResolvedValueOnce({
      packages: [{ name: 'vue', line: '3', version: '3.5.0', apps: ['app1'] }],
    } as never)

    const { report, events } = await run({ ...makeOpts(projects), rootBase: 'cdn' })

    expect(buildSharedDeps).toHaveBeenCalledWith({
      distRoot: expect.stringMatching(/dist[\\/]cdn$/),
      rootBase: 'cdn',
      mode: 'production',
      projects: [projects[0]],
      customLogger: expect.anything(),
      links: 'pinned',
    })
    expect(report.shared).toEqual({
      status: 'built',
      ms: expect.any(Number),
      packages: [{ name: 'vue', line: '3', version: '3.5.0', apps: ['app1'] }],
    })
    expect(events.find((event) => event.type === 'shared-end')).toMatchObject({ shared: report.shared, warnings: [] })
  })

  it("counts the shared dependencies' warnings as _shared's, and a failure as an error (no import map then)", async () => {
    vi.mocked(buildSharedDeps).mockImplementationOnce(async (options) => {
      options.customLogger?.warn('a shared package warns')
      throw new Error('vue is not installed')
    })

    const { report } = await run({ ...makeOpts([makeProject('app1')]), importMap: true })

    expect(report.shared).toMatchObject({ status: 'failed', error: 'vue is not installed' })
    expect(report.importMap?.status).toBe('skipped')
    expect(report.warnings).toEqual([{ source: '_shared', code: 'vite', message: 'a shared package warns' }])
    expect(report.ok).toBe(false)
    expect(report.totals.errors).toBe(1)
  })

  it('links the whole dist dir, and gives each app what the link found about it', async () => {
    vi.mocked(linkDist).mockResolvedValueOnce(
      linkResult({
        apps: ['app1', 'old'],
        missingNavigators: { shared: ['app1', 'old'] },
        cycles: [['a@1', 'b@1']],
        removedImportMap: true,
      }),
    )

    const { report, events } = await run({ ...makeOpts([makeProject('app1')]), rootBase: 'cdn' })

    expect(linkDist).toHaveBeenCalledWith({
      distRoot: expect.stringMatching(/dist[\\/]cdn$/),
      rootBase: 'cdn',
      mode: 'pinned',
      served: expect.any(Set),
    })
    const missing = 'imports navigator:shared, which is not in the dist dir (build it too)'
    expect(report.apps[0].warnings).toEqual([{ code: 'missing-navigator', message: missing }])
    expect(report.warnings.map(({ source, code }) => [source, code])).toEqual([
      ['old', 'missing-navigator'],
      ['a@1', 'link-cycle'],
      ['b@1', 'link-cycle'],
      ['importmap.json', 'import-map-removed'],
    ])
    expect(report.warnings[1].message).toBe('imports b@1 in a cycle: those imports keep the pointer URL')
    expect(events.find((event) => event.type === 'link')).toMatchObject({
      link: { status: 'linked', mode: 'pinned', apps: 2 },
    })
    expect(events.some((event) => event.type === 'import-map')).toBe(false)
  })

  it('writes mariner-island.js into dist/{rootBase}, in either link mode; failing to is a warning', async () => {
    await run({ ...makeOpts([makeProject('app1')]), rootBase: 'cdn' })
    expect(writeIslandRuntime).toHaveBeenCalledWith(expect.stringMatching(/dist[\\/]cdn$/))

    await run({ ...makeOpts([makeProject('app1')]), importMap: true })
    expect(writeIslandRuntime).toHaveBeenLastCalledWith(expect.stringMatching(/dist$/))

    vi.mocked(writeIslandRuntime).mockRejectedValueOnce(new Error('ENOENT: dist/island/index.mjs'))
    const { report, events } = await run(makeOpts([makeProject('app1')]))
    expect(report.ok).toBe(true)
    expect(report.warnings).toEqual([
      { source: 'mariner-island.js', code: 'island', message: 'not written: ENOENT: dist/island/index.mjs' },
    ])
    // Printed with the link step's findings
    expect(events.find((event) => event.type === 'link')).toMatchObject({
      warnings: [{ app: 'mariner-island.js', warning: { code: 'island' } }],
    })
  })

  it("warns about each app of the dir built by a newer mariner-fe than the runtime: the app's own when built now", async () => {
    const { readAppManifests } = await import('../shared/shared-dir')
    // Read before the build (which apps have prerendered HTML) and after it
    const manifests = [
      { name: 'app1', mariner: '3.1.0' },
      { name: 'old', mariner: '3.2.0-beta.1' },
      { name: 'same', mariner: '3.0.0' },
      { name: 'before', mariner: '2.9.0' },
      { name: 'unknown' },
    ] as never
    vi.mocked(readAppManifests).mockReturnValueOnce(manifests).mockReturnValueOnce(manifests)
    const { report } = await run(makeOpts([makeProject('app1')]))
    expect(report.ok).toBe(true)
    expect(report.apps[0].warnings).toEqual([
      {
        code: 'island',
        message:
          "built by mariner-fe 3.1.0, newer than the dir's mariner-island.js (3.0.0): run sail link with mariner-fe 3.1.0 or later",
      },
    ])
    expect(report.warnings).toEqual([
      {
        source: 'old',
        code: 'island',
        message:
          "built by mariner-fe 3.2.0-beta.1, newer than the dir's mariner-island.js (3.0.0): run sail link with mariner-fe 3.2.0-beta.1 or later",
      },
    ])
  })

  it('--prerender renders the apps built after their releases, under the base; the report has what was written', async () => {
    const { prerenderApps } = await import('../prerender/prerender')
    const apps = [{ name: 'app1', live: true, files: [{ name: 'default', file: 'x.html', bytes: 9, ms: 1 }] }]
    vi.mocked(prerenderApps).mockResolvedValueOnce(apps)
    const { report, events } = await run({
      ...makeOpts([makeProject('app1')]),
      rootBase: 'cdn',
      prerender: { base: '/shop' },
    })
    expect(prerenderApps).toHaveBeenCalledWith(
      expect.objectContaining({ rootBase: 'cdn', base: '/shop', targets: [expect.objectContaining({ app: 'app1' })] }),
    )
    expect(report.ok).toBe(true)
    expect(report.prerender).toMatchObject({ status: 'written', apps })
    const order = events.map((event) => event.type)
    expect(order.indexOf('prerender-start')).toBeGreaterThan(order.indexOf('releases'))
    expect(order.at(-1)).toBe('prerender-end')
  })

  it('--prerender: a render that fails fails the build, and so does the step; nothing is rendered after a failed link', async () => {
    const { prerenderApps } = await import('../prerender/prerender')
    const options = { ...makeOpts([makeProject('app1')]), prerender: true }
    const file = { name: 'default', file: 'app1/prerendered/default.html', bytes: 0, ms: 1, error: 'timed out' }
    vi.mocked(prerenderApps).mockResolvedValueOnce([{ name: 'app1', live: true, files: [file] }])
    const failed = (await run(options)).report
    expect(failed).toMatchObject({ ok: false, prerender: { status: 'failed', apps: [{ files: [file] }] } })
    expect(failed.totals).toMatchObject({ failed: 0, errors: 1 })

    vi.mocked(prerenderApps).mockRejectedValueOnce(new Error('thread.mjs is not built'))
    expect((await run(options)).report).toMatchObject({
      ok: false,
      prerender: { status: 'failed', apps: [], error: 'thread.mjs is not built' },
    })

    vi.mocked(prerenderApps).mockClear()
    vi.mocked(linkDist).mockRejectedValueOnce(new Error('Cannot parse'))
    expect((await run(options)).report.prerender).toMatchObject({ status: 'skipped', apps: [] })
    expect(prerenderApps).not.toHaveBeenCalled()
  })

  it("without --prerender: nothing is rendered, and the warnings about the files the dir had are the apps' own", async () => {
    const { prerenderApps } = await import('../prerender/prerender')
    const { removeOutdated } = await import('../prerender/step')
    const { readAppManifests } = await import('../shared/shared-dir')
    vi.mocked(prerenderApps).mockClear()
    vi.mocked(removeOutdated).mockClear()
    const none = await run(makeOpts([makeProject('app1')]))
    expect(none.report.prerender).toBeNull()
    expect(none.events.some((event) => event.type === 'prerender-end')).toBe(false)
    expect(removeOutdated).not.toHaveBeenCalled()

    const before = [{ name: 'app1', ssr: { server: 's.mjs', prerendered: [{ name: 'default' }] } }] as never
    vi.mocked(readAppManifests).mockReturnValueOnce(before)
    const warning = { code: 'prerender' as const, message: 'gone' }
    vi.mocked(removeOutdated).mockResolvedValueOnce([{ app: 'app1', warning }])
    const { report, events } = await run(makeOpts([makeProject('app1')]))
    expect(removeOutdated).toHaveBeenCalledWith(expect.any(String), ['app1'], new Set(['app1']))
    expect(report).toMatchObject({ ok: true, prerender: null, apps: [{ warnings: [warning] }] })
    expect(events.at(-1)).toEqual({ type: 'prerender-end', prerender: null, warnings: [{ app: 'app1', warning }] })
    expect(prerenderApps).not.toHaveBeenCalled()
  })

  it('--overlay writes mariner-overlay.js and the map sets it up; without, it goes; failing to is a warning', async () => {
    const { writeBuildOverlay } = await import('../preview/panel-file')
    const { writeNamesOnlyImportMap } = await import('../import-map/names-only')
    await run({ ...makeOpts([makeProject('app1')]), overlay: true })
    expect(writeBuildOverlay).toHaveBeenLastCalledWith(expect.stringMatching(/dist$/), true)
    expect(vi.mocked(writeNamesOnlyImportMap).mock.calls.at(-1)?.[2]).toEqual({ overrides: false, overlay: true })

    await run({ ...makeOpts([makeProject('app1')]), importMap: true, overlay: true })
    expect(vi.mocked(writeImportMap).mock.calls.at(-1)?.[2]).toMatchObject({ overlay: true })

    await run(makeOpts([makeProject('app1')]))
    expect(writeBuildOverlay).toHaveBeenLastCalledWith(expect.stringMatching(/dist$/), false)
    expect(vi.mocked(writeNamesOnlyImportMap).mock.calls.at(-1)?.[2]).toEqual({ overrides: false, overlay: false })

    vi.mocked(writeBuildOverlay).mockRejectedValueOnce(new Error('EACCES'))
    const { report } = await run({ ...makeOpts([makeProject('app1')]), overlay: true })
    expect(report.ok).toBe(true)
    expect(report.warnings).toEqual([{ source: 'mariner-overlay.js', code: 'overlay', message: 'not written: EACCES' }])
  })

  it('with --import-map, links to the pointers and leaves the findings to the import map', async () => {
    vi.mocked(linkDist).mockResolvedValueOnce(
      linkResult({ mode: 'pointer', pinned: 0, changed: [], missingNavigators: { shared: ['app1'] } }),
    )

    const { report, events } = await run({ ...makeOpts([makeProject('app1')]), importMap: true })

    expect(linkDist).toHaveBeenCalledWith(expect.objectContaining({ mode: 'pointer' }))
    expect(events.slice(-3).map((event) => event.type)).toEqual(['link', 'releases', 'import-map'])
    expect(report).toMatchObject({
      links: 'pointer',
      link: { status: 'linked', mode: 'pointer', pinned: 0, relinked: 0 },
      importMap: { status: 'written', path: 'dist/importmap.json', entries: 1, apps: 1 },
    })
    // The map reports what it finds (here: nothing); the link's findings are not counted twice
    expect(report.apps[0].warnings).toEqual([])
  })

  it('records a release of each app built, after the link step: --release names it, --no-promote keeps the live one', async () => {
    const { adoptLiveReleases, recordReleases } = await import('../releases/record')
    const { writeNamesOnlyImportMap } = await import('../import-map/names-only')
    const { report } = await run({ ...makeOpts([makeProject('app1'), makeProject('app2')]), threads: 2 })
    // What was live is recorded first (it can come back), and the linked build writes the names-only map
    expect(adoptLiveReleases).toHaveBeenCalledWith(expect.any(String), ['app1', 'app2'])
    expect(report.releases).toMatchObject({ status: 'recorded', promoted: true })
    expect(report.releases?.apps).toEqual([
      { name: 'app1', id: 'r1', recorded: true, live: true, previous: null },
      { name: 'app2', id: 'r1', recorded: true, live: true, previous: null },
    ])
    expect(writeNamesOnlyImportMap).toHaveBeenCalledTimes(1)

    const named = await run({ ...makeOpts([makeProject('app1')]), release: { id: 'pr-123', promote: false } })
    // An app live with its own shared modules (`sail rollback --with-shared`) stays so under --no-promote
    expect(vi.mocked(recordReleases).mock.calls.at(-1)?.[0]).toMatchObject({
      id: 'pr-123',
      promote: false,
      withShared: new Set(['app1']),
    })
    expect(named.report.releases).toMatchObject({ promoted: false, apps: [{ id: 'pr-123', live: false }] })
  })

  it('--no-release records nothing, and the report says so (null)', async () => {
    const { adoptLiveReleases, recordReleases } = await import('../releases/record')
    const { report, events } = await run({ ...makeOpts([makeProject('app1')]), release: false })
    expect(adoptLiveReleases).not.toHaveBeenCalled()
    expect(recordReleases).not.toHaveBeenCalled()
    expect(report.releases).toBeNull()
    expect(events.some((event) => event.type === 'releases')).toBe(false)
  })

  it('skips the releases when the link step failed, and reports a failed recording as an error', async () => {
    const { recordReleases } = await import('../releases/record')
    vi.mocked(linkDist).mockRejectedValueOnce(new Error('Cannot parse app1/navigator.js'))
    const unlinked = await run(makeOpts([makeProject('app1')]))
    expect(unlinked.report.releases).toMatchObject({ status: 'skipped', apps: [] })
    expect(recordReleases).not.toHaveBeenCalled()

    vi.mocked(recordReleases).mockRejectedValueOnce(new Error('EACCES: _releases'))
    const failed = await run(makeOpts([makeProject('app1')]))
    expect(failed.report.releases).toMatchObject({ status: 'failed', error: 'EACCES: _releases' })
    expect(failed.report.ok).toBe(false)
    expect(failed.report.totals.errors).toBe(1)
  })

  it('reports a failed link step as an error, and skips the import map', async () => {
    vi.mocked(linkDist).mockRejectedValueOnce(new Error('Cannot parse app1/navigator.js'))

    const pinned = await run(makeOpts([makeProject('app1')]))
    expect(pinned.report.link).toMatchObject({ status: 'failed', error: 'Cannot parse app1/navigator.js' })
    expect(pinned.report.ok).toBe(false)
    expect(pinned.report.totals.errors).toBe(1)

    vi.mocked(linkDist).mockRejectedValueOnce(new Error('Cannot parse app1/navigator.js'))
    const mapped = await run({ ...makeOpts([makeProject('app1')]), importMap: true })
    expect(mapped.report.importMap?.status).toBe('skipped')
    expect(writeImportMap).not.toHaveBeenCalled()
  })

  it('with --import-map, writes the import map next to the apps, and gives each app what the map found about it', async () => {
    vi.mocked(composeImportMap).mockReturnValueOnce({
      map: { imports: {}, integrity: {} },
      apps: ['app1', 'old'],
      missingNavigators: { shared: ['app1', 'old'] },
      missingShared: { 'react@19': ['app1'] },
      rangeMismatches: [],
    })

    const { report, events } = await run({
      ...makeOpts([makeProject('app1')]),
      rootBase: 'cdn',
      publicUrl: 'https://cdn.example.com',
      importMap: true,
    })

    expect(composeImportMap).toHaveBeenCalledWith({
      distRoot: expect.stringMatching(/dist[\\/]cdn$/),
      rootBase: 'cdn',
      publicUrl: 'https://cdn.example.com',
    })
    expect(writeImportMap).toHaveBeenCalledWith(
      expect.stringMatching(/dist[\\/]cdn$/),
      { imports: {}, integrity: {} },
      { overrides: false, overlay: false, rootBase: 'cdn' },
    )
    const missing = 'imports navigator:shared, which is not in the dist dir (build it too)'
    expect(report.apps[0].warnings).toEqual([
      { code: 'missing-navigator', message: missing },
      { code: 'missing-shared', message: 'loads the shared react@19, which is not in the shared dir' },
    ])
    // An app of the dist dir this build did not build: a warning of the build, named after it
    expect(report.warnings).toEqual([{ source: 'old', code: 'missing-navigator', message: missing }])
    expect(events.find((event) => event.type === 'import-map')).toMatchObject({
      importMap: { status: 'written', path: 'dist/cdn/importmap.json', apps: 2 },
    })
    expect(report.totals.warnings).toBe(3)
  })

  it('reports a failed import map as an error', async () => {
    vi.mocked(writeImportMap).mockRejectedValueOnce(new Error('EACCES'))

    const { report } = await run({ ...makeOpts([makeProject('app1')]), importMap: true })

    expect(report.importMap).toMatchObject({ status: 'failed', error: 'EACCES' })
    expect(report.ok).toBe(false)
  })

  it('builds a shared fleet in one task: a warning naming an app is that app’s, the others the fleet’s', async () => {
    const projects = [makeProject('app1'), makeProject('app2')]
    vi.mocked(buildFleet).mockImplementationOnce(async (_options, _group, hooks = {}) => {
      hooks.customLogger?.info('vite v8 building client environment for production...')
      hooks.customLogger?.warn('app2/navigator.ts: a plugin warns')
      hooks.customLogger?.warn('a fleet-wide warning')
      hooks.onCargo?.({ app: 'app1', ms: 5, error: 'API down' })
      // What a plugin prints (vite-plugin-css-injected-by-js) is the fleet's output, never a warning
      console.warn('css injected')
    })

    const { report, events } = await run(sharedFleet('shared-vue', projects))

    expect(WorkerPool).not.toHaveBeenCalled()
    expect(events[0]).toEqual({
      type: 'start',
      threads: 0,
      apps: [
        { name: 'app1', fleet: 'shared-vue' },
        { name: 'app2', fleet: 'shared-vue' },
      ],
    })
    expect(events[1]).toEqual({ type: 'task-start', task: 'shared-vue', apps: ['app1', 'app2'], fleet: 'shared-vue' })
    expect(
      events.filter((event) => event.type === 'log').map((event) => [event.task, event.level, event.message]),
    ).toEqual([
      ['shared-vue', 'info', 'vite v8 building client environment for production...'],
      ['shared-vue', 'warn', 'app2/navigator.ts: a plugin warns'],
      ['shared-vue', 'warn', 'a fleet-wide warning'],
      ['shared-vue', 'info', 'css injected'],
    ])
    expect(report.apps.map((app) => [app.name, app.fleet, app.warnings.map((warning) => warning.code)])).toEqual([
      ['app1', 'shared-vue', ['cargo']],
      ['app2', 'shared-vue', ['vite']],
    ])
    expect(report.warnings).toEqual([{ source: 'shared-vue', code: 'vite', message: 'a fleet-wide warning' }])
    expect(events.find((event) => event.type === 'task-end')).toMatchObject({
      task: 'shared-vue',
      warnings: report.warnings,
    })
  })

  it('fails every app of a shared fleet whose build fails', async () => {
    vi.mocked(buildFleet).mockRejectedValueOnce(new Error('\x1b[31mBuild failed\x1b[39m'))

    const { report } = await run(sharedFleet('shared-vue', [makeProject('app1'), makeProject('app2')]))

    expect(report.apps.map((app) => [app.name, app.status, app.error])).toEqual([
      ['app1', 'failed', 'Build failed'],
      ['app2', 'failed', 'Build failed'],
    ])
    expect(report.totals.errors).toBe(2)
  })

  it('gives the console back once the build is over', async () => {
    const log = console.log
    await run(sharedFleet('shared-vue', [makeProject('app1')]))
    expect(console.log).toBe(log)
  })

  it("builds the cargo sail serve runs (the manifest says runtime or inline), inside the app's task", async () => {
    const projects = [makeProject('app1')]
    vi.mocked(readJsonSync).mockReturnValueOnce({ cargo: 'inline' })

    const options = makeOpts(projects)
    const { report } = await run({ ...options, env: { ...options.env, mode: 'staging' }, cargo: 'runtime' })

    // The build's mode and the app's own folder: the .env files its code read
    expect(buildCargo).toHaveBeenCalledWith(projects[0], expect.stringMatching(/dist[\\/]app1$/), {
      customLogger: expect.anything(),
      mode: 'staging',
      envDir: '/projects/app1',
    })
    expect(report.cargo).toBe('runtime')
  })

  it("builds a shared fleet app's cargo with the .env files of the fleet's root, where its one Vite reads them", async () => {
    const projects = [makeProject('app1'), makeProject('app2')]
    vi.mocked(readJsonSync).mockReturnValueOnce({ cargo: 'runtime' })

    await run(sharedFleet('shop', projects))

    expect(buildCargo).toHaveBeenCalledWith(projects[0], expect.stringMatching(/dist[\\/]app1$/), {
      customLogger: expect.anything(),
      mode: 'production',
      envDir: '/projects',
    })
  })

  it('builds no cargo for an app built with build cargo; the report says build by default', async () => {
    vi.mocked(readJsonSync).mockReturnValueOnce({ cargo: 'build' })

    const { report } = await run(makeOpts([makeProject('app1')]))

    expect(buildCargo).not.toHaveBeenCalled()
    expect(report.cargo).toBe('build')
  })

  it('refuses the ssr option of 2.x, naming cargo: runtime', async () => {
    await expect(createBuildServer({ ...makeOpts(), ssr: true } as BuildServerOptions)).rejects.toThrow(
      "cargo: 'runtime'",
    )
  })

  it("prints Vite's lines without a listener", async () => {
    workerScript.app1 = { events: [{ type: 'log', level: 'warn', message: 'a warning' }] }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const report = await createBuildServer(makeOpts([makeProject('app1')]))

    expect(warn).toHaveBeenCalledWith('a warning')
    expect(report.apps[0].warnings).toEqual([{ code: 'vite', message: 'a warning' }])
    warn.mockRestore()
  })
})
