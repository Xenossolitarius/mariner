import { describe, it, expect, vi, beforeEach } from 'vitest'
import path from 'node:path'
import realFs from 'node:fs'
import os from 'node:os'
import {
  bundleDeclarations,
  createTypeGeneratorServer,
  generateTypes,
  globalAugmentations,
  isExternalTypeImport,
  keepGlobalAugmentations,
} from './generate-types'
import { emittedDeclaration, emitterCommand } from './vue-declarations'
import type { EmitterFacts } from './emitter'
import type { ServerOptions } from '../options'
import type { TaskHooks } from '../worker-pool'
import type { GenerateEvent } from './events'
import type { MarinerProject } from '../../setup'

const bundle = vi.hoisted(() => ({ write: vi.fn(), close: vi.fn() }))
vi.mock('rolldown', () => ({ rolldown: vi.fn(async () => bundle) }))
vi.mock('rolldown-plugin-dts', () => ({ dts: vi.fn(() => ({ name: 'dts' })) }))
// generateTypes clears its output folder first; never touch a real .mariner/ from unit tests
vi.mock('node:fs/promises', () => ({ default: { rm: vi.fn() } }))

vi.mock('../../setup', async () => {
  const actual = await vi.importActual<typeof import('../../setup')>('../../setup')
  return { ...actual, loadMarinerConfigFile: vi.fn() }
})

vi.mock('./combine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./combine')>()),
  generateMarinerTypeFile: vi.fn(),
}))
vi.mock('../helm/dev-routes', () => ({ appsRoutesOf: vi.fn(async () => ({})) }))
vi.mock('../worker-pool', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../worker-pool')>()),
  WorkerPool: vi.fn().mockImplementation(function () {
    return { run: vi.fn().mockResolvedValue(undefined), close: vi.fn() }
  }),
}))

import { rolldown } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'
import fs from 'node:fs/promises'
import { loadMarinerConfigFile } from '../../setup'

beforeEach(() => vi.clearAllMocks())

function makeProject(mariner = 'shared', navigator = 'navigator.ts'): MarinerProject {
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

function makeOpts(): ServerOptions {
  return {
    setup: { projects: [], global: { fleet: null } },
    projects: [],
    env: { command: 'build', mode: 'production' },
  }
}

describe('generateTypes', () => {
  const withConfig = () =>
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/p',
      config: { mariner: 'shared' } as never,
      dependencies: [],
    })

  it('bundles the navigator declarations with rolldown and the dts plugin', async () => {
    withConfig()

    await generateTypes(makeOpts(), makeProject())

    expect(dts).toHaveBeenCalledWith({ dtsOnly: true, cwd: '/projects/shared' })
    const options = vi.mocked(rolldown).mock.calls[0][0]
    expect(options.input).toEqual({ index: '/projects/shared/navigator.ts' })
    expect(options.cwd).toBe('/projects/shared')
    expect(options.external).toBe(isExternalTypeImport)
    expect(options.plugins).toEqual([{ name: 'dts' }])
  })

  it('clears and writes to .mariner/<app> under the working directory', async () => {
    withConfig()

    await generateTypes(makeOpts(), makeProject())

    const outDir = path.join(process.cwd(), '.mariner', 'shared')
    expect(fs.rm).toHaveBeenCalledWith(outDir, { recursive: true, force: true })
    expect(bundle.write).toHaveBeenCalledWith({ dir: outDir, format: 'es' })
    expect(bundle.close).toHaveBeenCalled()
  })

  it('closes the bundle when writing fails', async () => {
    withConfig()
    bundle.write.mockRejectedValueOnce(new Error('disk full'))

    await expect(generateTypes(makeOpts(), makeProject())).rejects.toThrow('disk full')
    expect(bundle.close).toHaveBeenCalled()
  })

  it('a navigator without .vue components: TypeScript, reported to the pool', async () => {
    withConfig()
    const emit = vi.fn()

    expect(await generateTypes(makeOpts(), makeProject(), emit)).toEqual({ tool: 'typescript' })
    expect(emit).toHaveBeenCalledWith({ type: 'declarations', tool: 'typescript' })
  })

  it('writes to {typesDir}/<app> when given one (sail build --types)', async () => {
    withConfig()

    await generateTypes({ ...makeOpts(), typesDir: '/tmp/types' }, makeProject())

    expect(bundle.write).toHaveBeenCalledWith({ dir: path.join('/tmp/types', 'shared'), format: 'es' })
  })

  it('returns early when config is not found', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValue(null)

    await generateTypes(makeOpts(), makeProject())

    expect(rolldown).not.toHaveBeenCalled()
  })
})

describe('the Vue-aware emitters', () => {
  const facts: EmitterFacts = {
    vue: true,
    typescript: { dir: '/ws/node_modules/typescript', version: '7.1.0', bin: '/ws/node_modules/typescript/bin/tsc' },
    tsconfig: '/ws/app/tsconfig.json',
    golar: { dir: '/ws/node_modules/golar', version: '0.1.11', bin: '/ws/node_modules/golar/dist/bin.js' },
    golarVue: true,
    golarConfig: true,
    vueTsc: { dir: '/ws/node_modules/vue-tsc', version: '3.4.0', bin: '/ws/node_modules/vue-tsc/bin/vue-tsc.js' },
    contentMappers: ['.vue'],
    compilerSfc: '/ws/node_modules/vue',
  }
  const tscArgs = [
    '--noEmit',
    'false',
    '--declaration',
    '--emitDeclarationOnly',
    '--declarationMap',
    'false',
    '-p',
    '/ws/app/tsconfig.json',
    '--outDir',
    '/tmp/out',
    '--rootDir',
    '/',
    '--composite',
    'false',
    '--incremental',
    'false',
    '--tsBuildInfoFile',
    'null',
    '--noCheck',
  ]

  it("each runs tsc's declaration emit over the whole program, unchecked, every file under its path from the root", () => {
    expect(emitterCommand('golar', facts, '/tmp/out')).toEqual({
      script: '/ws/node_modules/golar/dist/bin.js',
      args: ['tsc', ...tscArgs],
    })
    expect(emitterCommand('content-mappers', facts, '/tmp/out')).toEqual({
      script: '/ws/node_modules/typescript/bin/tsc',
      args: ['--runExternalCode', ...tscArgs],
    })
    // TypeScript before 5.6 takes no --noCheck on the command line
    const old = { ...facts, typescript: { ...facts.typescript!, version: '5.4.5' } }
    expect(emitterCommand('vue-tsc', old, '/tmp/out')).toEqual({
      script: '/ws/node_modules/vue-tsc/bin/vue-tsc.js',
      args: tscArgs.slice(0, -1),
    })
  })

  it("emittedDeclaration: where tsc put the navigator's declaration", () => {
    expect(emittedDeclaration('/tmp/out', '/ws/app/navigator.ts')).toBe(path.join('/tmp/out', 'ws/app/navigator.d.ts'))
    expect(emittedDeclaration('/tmp/out', '/ws/app/navigator.mts')).toBe(
      path.join('/tmp/out', 'ws/app/navigator.d.mts'),
    )
    expect(emittedDeclaration('/tmp/out', '/ws/app/navigator.tsx')).toBe(path.join('/tmp/out', 'ws/app/navigator.d.ts'))
  })
})

describe('isExternalTypeImport', () => {
  it('keeps package and virtual imports external', () => {
    for (const id of ['vue', 'pinia', 'mariner-fe/navigator', 'navigator:shared', '@scope/pkg']) {
      expect(isExternalTypeImport(id)).toBe(true)
    }
  })

  it("bundles the app's own files", () => {
    for (const id of ['./src', '../shared/types', '/projects/shared/src/index.ts', '\0virtual:dts']) {
      expect(isExternalTypeImport(id)).toBe(false)
    }
  })
})

describe('globalAugmentations and keepGlobalAugmentations', () => {
  it("names the TypeScript modules the navigator reaches that declare global, as the entry's declarations import them", () => {
    const root = realFs.mkdtempSync(path.join(os.tmpdir(), 'mariner-globals-'))
    const write = (file: string, content: string) => {
      realFs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      realFs.writeFileSync(path.join(root, file), content)
    }
    try {
      const global = 'declare global { interface MarinerState { cart: string[] } }\nexport {}\n'
      write(
        'navigator.ts',
        "import './src/cart'\nimport './src/plain'\nimport './src/view.tsx'\nimport './src/m.mts'\nimport './src/old.js'\nimport './src/App.vue'\ndeclare global { interface Window { x: 1 } }\n",
      )
      write('src/cart.ts', global)
      write('src/plain.ts', 'export const plain = 1\n')
      write('src/view.tsx', global)
      write('src/m.mts', global)
      write('src/old.js', global)
      write('src/App.vue', `<script lang="ts">${global}</script>`)
      // The entry's own blocks are kept anyway; JavaScript and .vue files are left out
      expect(globalAugmentations(path.join(root, 'navigator.ts'))).toEqual(['./src/cart', './src/view', './src/m.mjs'])
    } finally {
      realFs.rmSync(root, { recursive: true, force: true })
    }
  })

  it("imports them from the entry's declarations only", () => {
    const plugin = keepGlobalAugmentations(['./src/cart'])
    const transform = plugin.transform as { filter: { id: RegExp }; handler: (code: string, id: string) => unknown }
    expect(transform.filter.id.test('/app/navigator.d.ts')).toBe(true)
    expect(transform.filter.id.test('/app/navigator.ts')).toBe(false)
    const context = (isEntry: boolean) => ({ getModuleInfo: () => ({ isEntry }) })
    expect(transform.handler.call(context(true), 'export {}', '/app/navigator.d.ts')).toBe(
      'export {}\nimport "./src/cart";\n',
    )
    expect(transform.handler.call(context(false), 'export {}', '/app/src/cart.d.ts')).toBeNull()
  })

  it('bundles with the plugin first when there are any', async () => {
    await bundleDeclarations('/app/navigator.ts', '/app', '/out', [{ name: 'dts' }], ['./src/cart'])
    const plugins = vi.mocked(rolldown).mock.calls[0][0].plugins as unknown[]
    expect(plugins).toEqual([expect.objectContaining({ name: 'mariner-keep-global-augmentations' }), [{ name: 'dts' }]])
  })
})

describe('createTypeGeneratorServer', () => {
  it('creates a worker pool, runs TS projects, and combines types', async () => {
    const projects = [
      { ...makeProject('app1'), isJs: false },
      { ...makeProject('js-app', 'navigator.js'), isJs: true },
    ] as MarinerProject[]
    const opts = { ...makeOpts(), projects }

    await createTypeGeneratorServer(opts)

    const { WorkerPool } = await import('../worker-pool')
    expect(WorkerPool).toHaveBeenCalledWith('server/generate-types/worker.mjs', undefined, undefined, undefined)

    const pool = vi.mocked(WorkerPool).mock.results[0].value
    // Only TS projects should be run (isJs skipped)
    expect(pool.run).toHaveBeenCalledTimes(1)
    expect(pool.close).toHaveBeenCalled()

    const { generateMarinerTypeFile } = await import('./combine')
    expect(generateMarinerTypeFile).toHaveBeenCalled()
  })

  it('sends the workers the apps without their loaded configs (a running Vite server makes them circular)', async () => {
    // What plugin-vue's options look like once a Vite dev server used the config: they reach its plugins
    const plugin: Record<string, unknown> = { name: 'vite:vue' }
    const plugins = [plugin]
    plugin.api = { options: { devServer: { config: { plugins } } } }
    const app1 = {
      ...makeProject('app1'),
      configFile: { path: '/projects/app1/mariner.config.ts', config: { plugins } },
    }
    const opts = {
      ...makeOpts(),
      setup: { projects: [app1], global: { fleet: null } },
      projects: [app1],
      fleetGroups: [{ name: 'vue', mode: 'shared' as const, projects: [app1] }],
    } as ServerOptions

    await createTypeGeneratorServer(opts)

    const { WorkerPool } = await import('../worker-pool')
    const pool = vi.mocked(WorkerPool).mock.results.at(-1)!.value as { run: ReturnType<typeof vi.fn> }
    const payload = pool.run.mock.calls[0][0] as { options: ServerOptions; project: MarinerProject }
    expect(() => JSON.stringify(payload)).not.toThrow()
    expect(payload.project).toEqual({ ...makeProject('app1'), configFile: null })
    expect(payload.options.setup.projects[0].configFile).toBeNull()
    expect(payload.options.fleetGroups?.[0].projects[0].configFile).toBeNull()
    // The caller's apps keep their configs
    expect(app1.configFile.config.plugins).toBe(plugins)
  })

  it("passes its log to the pool and the type file, and closes the pool when an app's types fail", async () => {
    const { WorkerPool } = await import('../worker-pool')
    const { generateMarinerTypeFile } = await import('./combine')
    vi.mocked(WorkerPool).mockImplementationOnce(function () {
      return { run: vi.fn().mockRejectedValue(new Error('app1: TS2307')), close: vi.fn() } as never
    })
    const log = vi.fn()

    await expect(
      createTypeGeneratorServer({ ...makeOpts(), projects: [makeProject('app1')] as MarinerProject[] }, log),
    ).rejects.toThrow('app1: TS2307')

    expect(WorkerPool).toHaveBeenLastCalledWith('server/generate-types/worker.mjs', undefined, log, log)
    const pool = vi.mocked(WorkerPool).mock.results.at(-1)!.value as { close: ReturnType<typeof vi.fn> }
    expect(pool.close).toHaveBeenCalled()
    expect(generateMarinerTypeFile).not.toHaveBeenCalled()
  })

  it('with a listener, runs every app, reports each one, and writes the type file only when all succeeded', async () => {
    const { WorkerPool } = await import('../worker-pool')
    const { generateMarinerTypeFile } = await import('./combine')
    vi.mocked(WorkerPool).mockImplementationOnce(function () {
      return {
        run: vi.fn(async ({ project }: { project: MarinerProject }, hooks: TaskHooks = {}) => {
          hooks.onStart?.()
          hooks.onOutput?.(`checking ${project.mariner}`)
          if (project.mariner === 'app2') throw new Error('app2: TS2307')
        }),
        close: vi.fn(),
      } as never
    })
    const events: GenerateEvent[] = []
    const projects = [
      makeProject('app1'),
      makeProject('app2'),
      { ...makeProject('js-app', 'navigator.js'), isJs: true },
    ]

    const report = await createTypeGeneratorServer({
      ...makeOpts(),
      projects,
      threads: 4,
      onEvent: (event) => events.push(event),
    })

    expect(WorkerPool).toHaveBeenLastCalledWith(
      'server/generate-types/worker.mjs',
      2,
      expect.any(Function),
      expect.any(Function),
    )
    expect(events[0]).toEqual({ type: 'start', threads: 2, apps: ['app1', 'app2'], skipped: ['js-app'] })
    expect(events.slice(1).map((event) => ('task' in event ? `${event.type} ${event.task}` : event.type))).toEqual([
      'task-start app1',
      'log app1',
      'task-start app2',
      'log app2',
      'task-end app1',
      'task-end app2',
    ])
    expect(report).toMatchObject({
      ok: false,
      threads: 2,
      file: null,
      apps: [
        { name: 'app1', status: 'generated' },
        { name: 'app2', status: 'failed', error: 'app2: TS2307' },
        { name: 'js-app', status: 'skipped', ms: 0 },
      ],
    })
    expect(generateMarinerTypeFile).not.toHaveBeenCalled()
  })

  it("with keep (sail dev), writes the type file when any app succeeded: the others' blocks stay", async () => {
    const { WorkerPool } = await import('../worker-pool')
    const { generateMarinerTypeFile } = await import('./combine')
    const failing = (name: string) =>
      vi.mocked(WorkerPool).mockImplementationOnce(function () {
        return {
          run: vi.fn(async ({ project }: { project: MarinerProject }) => {
            if (project.mariner === name) throw new Error(`${name}: UNRESOLVED_IMPORT`)
          }),
          close: vi.fn(),
        } as never
      })
    vi.mocked(generateMarinerTypeFile).mockResolvedValueOnce({
      file: path.join(process.cwd(), '.mariner', 'mariner.d.ts'),
      apps: ['app1', 'app2', 'shared'],
    })
    const keep = ['app1', 'app2', 'shared']
    const events: GenerateEvent[] = []

    failing('app2')
    const partly = await createTypeGeneratorServer({
      ...makeOpts(),
      projects: [makeProject('app1'), makeProject('app2')],
      keep,
      onEvent: (event) => events.push(event),
    })
    expect(generateMarinerTypeFile).toHaveBeenLastCalledWith(expect.any(Function), { keep, routes: {} })
    expect(partly).toMatchObject({ ok: false, file: '.mariner/mariner.d.ts' })
    expect(events.at(-1)).toMatchObject({ type: 'combined', file: '.mariner/mariner.d.ts' })

    // Nothing generated: the file is left alone
    failing('app2')
    const none = await createTypeGeneratorServer({
      ...makeOpts(),
      projects: [makeProject('app2')],
      keep,
      onEvent: () => {},
    })
    expect(generateMarinerTypeFile).toHaveBeenCalledTimes(1)
    expect(none).toMatchObject({ ok: false, file: null })
  })

  it('with a listener, reports the type file it wrote', async () => {
    const { generateMarinerTypeFile } = await import('./combine')
    vi.mocked(generateMarinerTypeFile).mockResolvedValueOnce({
      file: path.join(process.cwd(), '.mariner', 'mariner.d.ts'),
      apps: ['app1'],
    })
    const events: GenerateEvent[] = []

    const report = await createTypeGeneratorServer({
      ...makeOpts(),
      projects: [makeProject('app1')],
      onEvent: (event) => events.push(event),
    })

    expect(events.at(-1)).toEqual({ type: 'combined', file: '.mariner/mariner.d.ts', apps: ['app1'] })
    expect(report).toMatchObject({ ok: true, file: '.mariner/mariner.d.ts' })
  })

  it("writes every app's named routes into the file (the caller's, else read from the apps), and counts them", async () => {
    const { generateMarinerTypeFile } = await import('./combine')
    const { appsRoutesOf } = await import('../helm/dev-routes')
    const routes = { 'shop-app': { product: '/shop/:id', home: '/shop' } }
    const events: GenerateEvent[] = []

    vi.mocked(appsRoutesOf).mockResolvedValueOnce(routes)
    await createTypeGeneratorServer({ ...makeOpts(), projects: [makeProject('app1')], onEvent: () => {} })
    expect(appsRoutesOf).toHaveBeenCalledTimes(1)
    expect(generateMarinerTypeFile).toHaveBeenLastCalledWith(expect.any(Function), { keep: undefined, routes })

    vi.mocked(generateMarinerTypeFile).mockResolvedValueOnce({ file: path.join(process.cwd(), 'x.d.ts'), apps: [] })
    await createTypeGeneratorServer({
      ...makeOpts(),
      projects: [makeProject('app1')],
      routes: async () => routes,
      onEvent: (event) => events.push(event),
    })
    expect(appsRoutesOf).toHaveBeenCalledTimes(1)
    expect(events.at(-1)).toEqual({ type: 'combined', file: 'x.d.ts', apps: [], routes: 2 })
  })
})
