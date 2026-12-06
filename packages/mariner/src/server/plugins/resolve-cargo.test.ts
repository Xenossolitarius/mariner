import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import type { Plugin } from 'vite'
import { resolveCargo } from './resolve-cargo'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { CARGO_VIRTUAL_MODULE, CARGO_RESOLVED_ID, CARGO_DATA_PREFIX, CARGO_INLINE_NAME } from '../../constants'
import type { MarinerProject } from '../../setup'
import { callLoad, callResolveId, callTransform, filteredOut } from './__integration__/hooks'

const makeProject = (root: string): MarinerProject => ({
  root,
  configFile: null,
  mariner: path.basename(root),
  packageJson: null,
  navigator: 'navigator.ts',
  isJs: false,
  isValid: true,
})

const baseDir = path.join(tmpdir(), `mariner-cargo-test-${Date.now()}`)
const dirs = {
  normal: path.join(baseDir, 'normal'),
  notFunc: path.join(baseDir, 'not-func'),
  defaultExport: path.join(baseDir, 'default-export'),
  runtime: path.join(baseDir, 'runtime'),
  inline: path.join(baseDir, 'inline'),
  noCargo: path.join(baseDir, 'no-cargo'),
  typescript: path.join(baseDir, 'typescript'),
  throws: path.join(baseDir, 'throws'),
  broken: path.join(baseDir, 'broken'),
}

const moduleId = (root: string) => `${CARGO_RESOLVED_ID}?root=${encodeURIComponent(root)}`

/** load() with a plugin context; the files it asks Vite to watch, and its warnings, are recorded */
const load = async (plugin: Plugin, id: string) => {
  const context = { addWatchFile: vi.fn(), warn: vi.fn() }
  const code = (await callLoad(plugin, id, context)) as string | null
  return {
    code,
    watched: context.addWatchFile.mock.calls.map(([file]) => file as string),
    warnings: context.warn.mock.calls.map(([message]) => message as string),
  }
}

/** transform() for a file that passes its filter: `{ code }`, or null when the handler leaves the file */
const transform = (plugin: Plugin, code: string, id: string) => callTransform(plugin, code, id) as { code: string }

/** hotUpdate() in a dev environment whose module graph holds the cargo module */
const hotUpdate = (plugin: Plugin, file: string, environment = 'client', inGraph = true) => {
  const env = {
    name: environment,
    moduleGraph: {
      getModuleById: vi.fn().mockReturnValue(inGraph ? { id: 'cargo-module' } : undefined),
      invalidateModule: vi.fn(),
    },
    hot: { send: vi.fn() },
  }
  const hook = plugin.hotUpdate as (this: unknown, options: { file: string }) => unknown
  return { result: hook.call({ environment: env }, { file }), env }
}

/**
 * configureServer() on a dev server whose module graph holds one cargo module. `request(url)` goes
 * through the middleware it adds, then does what Vite does: answers with the module's code, or
 * transforms it (runs the cargo) when the module has none. `runs` counts the cargo runs
 */
const devServer = (plugin: Plugin, root: string) => {
  const mod: { transformResult: object | null } = { transformResult: null }
  let runs = 0
  const moduleGraph = {
    getModuleById: vi.fn((id: string) => (id === moduleId(root) ? mod : undefined)),
    invalidateModule: vi.fn((invalidated: typeof mod) => {
      invalidated.transformResult = null
    }),
  }
  const use = vi.fn()
  const hook = plugin.configureServer as (server: unknown) => void
  hook({ environments: { client: { moduleGraph } }, middlewares: { use } })
  const middleware = use.mock.calls[0]?.[0] as
    | ((req: { url: string }, res: { on: (event: string, listener: () => void) => void }, next: () => void) => void)
    | undefined

  const run = () => {
    runs += 1
    mod.transformResult = { code: `export default { run: ${runs} }` }
  }
  const request = (url: string) => {
    const finished: (() => void)[] = []
    const next = vi.fn()
    middleware!({ url }, { on: (_event, listener) => finished.push(listener) }, next)
    if (url.includes(CARGO_VIRTUAL_MODULE) && mod.transformResult === null) run()
    for (const listener of finished) listener()
    return next
  }
  return { use, moduleGraph, request, warmUp: run, runs: () => runs }
}

/** The URL a browser requests the cargo module by, under the app's base */
const cargoUrl = (root: string) => `/app/@id/__x00__${CARGO_VIRTUAL_MODULE}?root=${encodeURIComponent(root)}`

beforeAll(() => {
  for (const dir of Object.values(dirs)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  fs.writeFileSync(path.join(dirs.normal, 'cargo.js'), 'export const cargo = async () => ({ hello: "world", num: 42 })')
  fs.writeFileSync(path.join(dirs.notFunc, 'cargo.js'), 'export const cargo = "not a function"')
  fs.writeFileSync(path.join(dirs.defaultExport, 'cargo.js'), 'export default async () => ({ from: "default" })')
  fs.writeFileSync(
    path.join(dirs.runtime, 'cargo.js'),
    'export const cargo = () => { throw new Error("should not run") }',
  )
  fs.writeFileSync(
    path.join(dirs.inline, 'cargo.js'),
    'export const cargo = () => { throw new Error("should not run") }',
  )
  fs.writeFileSync(path.join(dirs.inline, 'navigator.ts'), 'export const navigator = {}\n')
  fs.writeFileSync(
    path.join(dirs.throws, 'cargo.js'),
    'export const cargo = async () => { throw new Error("API down") }',
  )
  fs.writeFileSync(path.join(dirs.broken, 'cargo.ts'), 'export const cargo = (')
  // TypeScript importing TypeScript without an extension, as in an app's source
  fs.mkdirSync(path.join(dirs.typescript, 'data'))
  fs.writeFileSync(
    path.join(dirs.typescript, 'cargo.ts'),
    "import { greeting } from './data/greeting'\nexport const cargo = (): { greeting: string } => ({ greeting })",
  )
  fs.writeFileSync(path.join(dirs.typescript, 'data', 'greeting.ts'), "export const greeting: string = 'v1'")
})

afterAll(() => {
  fs.rmSync(baseDir, { recursive: true, force: true })
})

describe('resolveCargo', () => {
  it('has correct plugin name', () => {
    const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
    expect(plugin.name).toBe('mariner-resolve-cargo')
  })

  it("refuses 2.x's ssr option, naming cargo: 'runtime'", () => {
    expect(() => resolveCargo({ projects: [], ssr: true } as Parameters<typeof resolveCargo>[0])).toThrow(
      "cargo: 'runtime'",
    )
  })

  describe('resolveId', () => {
    it('resolves virtual:mariner-cargo', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      expect(callResolveId(plugin, CARGO_VIRTUAL_MODULE)).toBe(CARGO_RESOLVED_ID)
    })

    it('resolves virtual:mariner-cargo with query params', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      const id = `${CARGO_VIRTUAL_MODULE}?root=${encodeURIComponent(dirs.normal)}`
      expect(callResolveId(plugin, id)).toBe(moduleId(dirs.normal))
    })

    it('never sees other ids: its filter skips them', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      expect(callResolveId(plugin, 'some-other-module')).toBe(filteredOut)
    })

    it('keeps the runtime cargo data module external at /{app}/cargo-data.js', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.runtime)], cargo: 'runtime' })
      expect(callResolveId(plugin, `${CARGO_DATA_PREFIX}runtime`)).toEqual({
        id: '/runtime/cargo-data.js',
        external: true,
      })
    })

    it('prefixes the rootBase', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.runtime)], cargo: 'runtime', rootBase: 'cdn' })
      expect(callResolveId(plugin, `${CARGO_DATA_PREFIX}runtime`)).toEqual({
        id: '/cdn/runtime/cargo-data.js',
        external: true,
      })
    })
  })

  describe('load', () => {
    it('gives null data when the cargo throws, with a warning naming the app', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.throws)] })
      const { code, watched, warnings } = await load(plugin, moduleId(dirs.throws))
      expect(code).toBe('export default null')
      expect(warnings).toEqual([
        expect.stringMatching(/^cargo of throws failed, useCargo\(\) returns null: .*API down/),
      ])
      expect(watched).toEqual([path.join(dirs.throws, 'cargo.js')])
    })

    it('gives null data when the cargo does not compile, and watches it for the fix', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.broken)] })
      const { code, watched, warnings } = await load(plugin, moduleId(dirs.broken))
      expect(code).toBe('export default null')
      expect(warnings).toHaveLength(1)
      expect(watched).toEqual([path.join(dirs.broken, 'cargo.ts')])
    })

    it('reports each run, timed, to onRun (dev): a failure there instead of as a warning', async () => {
      const onRun = vi.fn()
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal), makeProject(dirs.throws)], onRun })

      expect((await load(plugin, moduleId(dirs.normal))).warnings).toEqual([])
      const failed = await load(plugin, moduleId(dirs.throws))

      expect(failed.code).toBe('export default null')
      expect(failed.warnings).toEqual([])
      expect(onRun.mock.calls).toEqual([
        [{ app: 'normal', ms: expect.any(Number) }],
        [{ app: 'throws', ms: expect.any(Number), error: expect.stringContaining('API down') }],
      ])
    })

    it("keeps each app's last run for the preview panel (api), without running it again", async () => {
      const plugin = resolveCargo({
        projects: [makeProject(dirs.normal), makeProject(dirs.throws), makeProject(dirs.noCargo)],
      })
      expect(plugin.api!.hasCargo('normal')).toBe(true)
      expect(plugin.api!.hasCargo('no-cargo')).toBe(false)
      expect(plugin.api!.lastRun('normal')).toBeUndefined()

      const before = Date.now()
      await load(plugin, moduleId(dirs.normal))
      await load(plugin, moduleId(dirs.throws))
      expect(plugin.api!.lastRun('normal')).toEqual({
        data: { hello: 'world', num: 42 },
        ms: expect.any(Number),
        at: expect.any(Number),
      })
      expect(plugin.api!.lastRun('normal')!.at).toBeGreaterThanOrEqual(before)
      expect(plugin.api!.lastRun('throws')).toEqual({
        data: null,
        ms: expect.any(Number),
        at: expect.any(Number),
        error: expect.stringContaining('API down'),
      })
      expect(plugin.api!.lastRun('no-cargo')).toBeUndefined()
    })

    it('never sees other ids: its filter skips them', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      expect(await callLoad(plugin, 'some-id')).toBe(filteredOut)
    })

    it('returns null export when no root param', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      expect((await load(plugin, CARGO_RESOLVED_ID)).code).toBe('export default null')
    })

    it('returns null export when project has no cargo file', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.noCargo)] })
      expect((await load(plugin, moduleId(dirs.noCargo))).code).toBe('export default null')
    })

    it('loads and runs cargo function, exports JSON', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      const { code } = await load(plugin, moduleId(dirs.normal))
      expect(code).toContain('"hello":"world"')
      expect(code).toContain('"num":42')
      expect(code).toMatch(/^export default /)
    })

    it('uses default export as fallback', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.defaultExport)] })
      expect((await load(plugin, moduleId(dirs.defaultExport))).code).toContain('"from":"default"')
    })

    it('returns null export when cargo is not a function', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.notFunc)] })
      expect((await load(plugin, moduleId(dirs.notFunc))).code).toBe('export default null')
    })

    it('runs TypeScript cargo through Vite: extensionless imports, and every load sees edits to them', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.typescript)] })
      const dependency = path.join(dirs.typescript, 'data', 'greeting.ts')

      const first = await load(plugin, moduleId(dirs.typescript))
      expect(first.code).toBe('export default {"greeting":"v1"}')
      // Vite watches the cargo file and what it imports
      expect(first.watched.map((file) => fs.realpathSync(file))).toEqual(
        [path.join(dirs.typescript, 'cargo.ts'), dependency].map((file) => fs.realpathSync(file)),
      )

      fs.writeFileSync(dependency, "export const greeting: string = 'v2'")
      expect((await load(plugin, moduleId(dirs.typescript))).code).toBe('export default {"greeting":"v2"}')
    })

    it('re-exports the per-request cargo data module with runtime cargo, without running the cargo', async () => {
      // dirs.runtime has a cargo that throws: the build never runs it
      const plugin = resolveCargo({ projects: [makeProject(dirs.runtime)], cargo: 'runtime' })
      expect((await load(plugin, moduleId(dirs.runtime))).code).toBe(
        `export { default } from "${CARGO_DATA_PREFIX}runtime"`,
      )
    })

    it("reads the constant on navigator.js's first line with inline cargo, without running the cargo", async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.inline)], cargo: 'inline' })
      expect((await load(plugin, moduleId(dirs.inline))).code).toBe(`export default ${CARGO_INLINE_NAME}`)
    })

    it("imports an inline app's cargo module from its navigator, so the module is in the entry chunk", async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.inline)], cargo: 'inline' })
      const navigator = fs.realpathSync(path.join(dirs.inline, 'navigator.ts')).replaceAll('\\', '/')
      expect((await load(plugin, navigator)).code).toBe(
        `export const navigator = {}\n\nimport "${CARGO_VIRTUAL_MODULE}?root=${encodeURIComponent(dirs.inline)}";\n`,
      )
      // Another mode: the navigator is Vite's to load
      const runtime = resolveCargo({ projects: [makeProject(dirs.inline)], cargo: 'runtime' })
      expect((await load(runtime, navigator)).code).toBe(filteredOut)
    })

    it('takes a mode per app: an app not named builds its cargo into the code', async () => {
      const plugin = resolveCargo({
        projects: [makeProject(dirs.normal), makeProject(dirs.runtime), makeProject(dirs.inline)],
        cargo: { runtime: 'runtime', inline: 'inline' },
      })
      expect((await load(plugin, moduleId(dirs.normal))).code).toBe('export default {"hello":"world","num":42}')
      expect((await load(plugin, moduleId(dirs.runtime))).code).toContain(CARGO_DATA_PREFIX)
      expect((await load(plugin, moduleId(dirs.inline))).code).toBe(`export default ${CARGO_INLINE_NAME}`)
    })
  })

  describe('transform', () => {
    it('never sees code without useCargo: its filter skips it', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      expect(callTransform(plugin, 'const x = 1', path.join(dirs.normal, 'nav.ts'))).toBe(filteredOut)
    })

    it('takes a file of the app whose root contains it, not of an app whose name starts the same', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal), makeProject(`${dirs.normal}10`)] })
      const result = transform(plugin, 'useCargo()', path.join(`${dirs.normal}10`, 'nav.ts'))
      expect(result).toBeNull() // normal10 has no cargo file; it is not the normal app's
    })

    it('returns null when file is not in any project root', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      expect(transform(plugin, 'const data = useCargo()', '/some/other/dir/nav.ts')).toBeNull()
    })

    it('replaces useCargo() with import from virtual module', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      const result = transform(plugin, 'const data = useCargo()', path.join(dirs.normal, 'nav.ts'))

      expect(result.code).toContain('import __mariner_cargo__')
      expect(result.code).toContain(CARGO_VIRTUAL_MODULE)
      expect(result.code).toContain('const data = __mariner_cargo__')
      expect(result.code).not.toContain('useCargo()')
    })

    it('replaces useCargo in nested subdirectory files', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      const result = transform(
        plugin,
        'const data = useCargo()',
        path.join(dirs.normal, 'src', 'components', 'App.vue'),
      )

      expect(result.code).toContain('import __mariner_cargo__')
      expect(result.code).toContain('const data = __mariner_cargo__')
    })

    it('replaces multiple useCargo() calls', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      const code = 'const a = useCargo()\nconst b = useCargo()'
      const result = transform(plugin, code, path.join(dirs.normal, 'nav.ts'))

      expect(result.code).not.toContain('useCargo')
      expect(result.code.match(/__mariner_cargo__/g)!.length).toBeGreaterThanOrEqual(2)
    })

    it('handles useCargo with whitespace inside parens', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      const result = transform(plugin, 'const data = useCargo(  )', path.join(dirs.normal, 'nav.ts'))

      expect(result.code).toContain('const data = __mariner_cargo__')
    })

    it('replaces useCargo with generic type parameter', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      const result = transform(
        plugin,
        'const data = useCargo<{ greeting: string }>()',
        path.join(dirs.normal, 'nav.ts'),
      )

      expect(result.code).toContain('const data = __mariner_cargo__')
      expect(result.code).not.toContain('useCargo')
    })

    it('does not replace useCargo with arguments', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      const result = transform(plugin, 'const data = useCargo("key")', path.join(dirs.normal, 'nav.ts'))

      expect(result).toBeNull()
    })

    it('preserves surrounding code', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      const code = 'import { useCargo } from "mariner-fe/navigator"\nconst data = useCargo()\nconsole.log(data)'
      const result = transform(plugin, code, path.join(dirs.normal, 'nav.ts'))

      expect(result.code).toContain('import { useCargo } from "mariner-fe/navigator"')
      expect(result.code).toContain('__mariner_cargo__')
      expect(result.code).toContain('console.log(data)')
    })

    it('includes project root in virtual module query', () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      const result = transform(plugin, 'useCargo()', path.join(dirs.normal, 'nav.ts'))

      expect(result.code).toContain(`root=${encodeURIComponent(dirs.normal)}`)
    })
  })

  describe('configureServer (dev)', () => {
    it('runs the cargo again on every page load', () => {
      const dev = devServer(resolveCargo({ projects: [makeProject(dirs.normal)] }), dirs.normal)
      dev.request(cargoUrl(dirs.normal))
      dev.request(cargoUrl(dirs.normal))
      dev.request(cargoUrl(dirs.normal))
      expect(dev.runs()).toBe(3)
      expect(dev.moduleGraph.invalidateModule).toHaveBeenCalledTimes(2)
    })

    it('runs it once for a page load whose cargo module Vite loaded ahead of the browser', () => {
      const dev = devServer(resolveCargo({ projects: [makeProject(dirs.normal)] }), dirs.normal)
      // Vite transforms a module's imports while the browser is still fetching the module
      dev.warmUp()
      dev.request(cargoUrl(dirs.normal))
      expect(dev.runs()).toBe(1)
      expect(dev.moduleGraph.invalidateModule).not.toHaveBeenCalled()

      // The next page load gets new data
      dev.request(cargoUrl(dirs.normal))
      expect(dev.runs()).toBe(2)
    })

    it('passes every request on to Vite', () => {
      const dev = devServer(resolveCargo({ projects: [makeProject(dirs.normal)] }), dirs.normal)
      expect(dev.request('/app/src/App.vue')).toHaveBeenCalledOnce()
      expect(dev.request(cargoUrl(dirs.normal))).toHaveBeenCalledOnce()
    })

    it('leaves other requests, and apps without cargo, alone', () => {
      const dev = devServer(
        resolveCargo({ projects: [makeProject(dirs.normal), makeProject(dirs.noCargo)] }),
        dirs.normal,
      )
      dev.request(cargoUrl(dirs.normal))
      dev.request('/app/src/App.vue')
      dev.request(cargoUrl(dirs.noCargo))
      expect(dev.moduleGraph.getModuleById).toHaveBeenCalledTimes(2) // the request, then once it finished
      expect(dev.moduleGraph.invalidateModule).not.toHaveBeenCalled()
    })

    it('adds no middleware with runtime or inline cargo: sail serve runs those', () => {
      const runtime = devServer(resolveCargo({ projects: [makeProject(dirs.runtime)], cargo: 'runtime' }), dirs.runtime)
      expect(runtime.use).not.toHaveBeenCalled()
      const inline = devServer(resolveCargo({ projects: [makeProject(dirs.inline)], cargo: 'inline' }), dirs.inline)
      expect(inline.use).not.toHaveBeenCalled()
    })
  })

  describe('hotUpdate', () => {
    it('reloads the page when the cargo file changes, dropping the cargo module so it runs again', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      await load(plugin, moduleId(dirs.normal))

      const { result, env } = hotUpdate(plugin, path.join(dirs.normal, 'cargo.js'))

      expect(env.moduleGraph.getModuleById).toHaveBeenCalledWith(moduleId(dirs.normal))
      expect(env.moduleGraph.invalidateModule).toHaveBeenCalled()
      expect(env.hot.send).toHaveBeenCalledWith({ type: 'full-reload' })
      expect(result).toEqual([])
    })

    it('reloads when a file the cargo imports changes', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.typescript)] })
      await load(plugin, moduleId(dirs.typescript))

      const { result, env } = hotUpdate(plugin, path.join(dirs.typescript, 'data', 'greeting.ts'))

      expect(env.hot.send).toHaveBeenCalledWith({ type: 'full-reload' })
      expect(result).toEqual([])
    })

    it('does nothing for other files, or before the cargo ran', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      expect(hotUpdate(plugin, path.join(dirs.normal, 'cargo.js')).result).toBeUndefined()

      await load(plugin, moduleId(dirs.normal))
      const { result, env } = hotUpdate(plugin, path.join(dirs.normal, 'src', 'App.vue'))
      expect(env.hot.send).not.toHaveBeenCalled()
      expect(result).toBeUndefined()
    })

    it('leaves environments other than the browser one alone', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      await load(plugin, moduleId(dirs.normal))

      const { result, env } = hotUpdate(plugin, path.join(dirs.normal, 'cargo.js'), 'ssr')

      expect(env.hot.send).not.toHaveBeenCalled()
      expect(result).toBeUndefined()
    })

    it('still reloads when the cargo module is not in the graph', async () => {
      const plugin = resolveCargo({ projects: [makeProject(dirs.normal)] })
      await load(plugin, moduleId(dirs.normal))

      const { result, env } = hotUpdate(plugin, path.join(dirs.normal, 'cargo.js'), 'client', false)

      expect(env.moduleGraph.invalidateModule).not.toHaveBeenCalled()
      expect(env.hot.send).toHaveBeenCalledWith({ type: 'full-reload' })
      expect(result).toEqual([])
    })
  })
})
