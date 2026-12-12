import { describe, it, expect, vi, beforeEach } from 'vitest'
import path from 'node:path'
import {
  exportsNavigator,
  generateMarinerTypeFile,
  readModuleBlocks,
  routeParamsType,
  routesBlock,
  withRoutesBlock,
  writeRoutesBlock,
} from './combine'

vi.mock('node:fs/promises', () => ({
  default: {
    readdir: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    mkdir: vi.fn(),
    access: vi.fn(),
    rm: vi.fn(),
  },
}))

import fs from 'node:fs/promises'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('exportsNavigator', () => {
  it('finds an exported navigator, however the declarations export it', () => {
    expect(exportsNavigator('export const navigator: Navigator<{ title?: string }>;')).toBe(true)
    expect(exportsNavigator('export declare const navigator: Navigator;')).toBe(true)
    expect(exportsNavigator('declare const navigator: Navigator;\nexport { cargo, navigator };')).toBe(true)
    expect(exportsNavigator('declare const nav: Navigator;\nexport { nav as navigator };')).toBe(true)
    expect(exportsNavigator('export const pinia: Pinia;\nexport { navigatorish, useCounter };')).toBe(false)
    expect(exportsNavigator('declare const navigator: Navigator;\nexport { navigator as nav };')).toBe(false)
  })
})

describe('generateMarinerTypeFile', () => {
  it('logs error when no types are generated', async () => {
    vi.mocked(fs.readdir).mockResolvedValue([])
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await generateMarinerTypeFile()

    expect(logSpy).toHaveBeenCalledWith('Error: No types generated')
    expect(fs.writeFile).not.toHaveBeenCalled()

    logSpy.mockRestore()
  })

  it('combines type files from folders with index.d.ts', async () => {
    // readdir returns directory entries
    vi.mocked(fs.readdir).mockResolvedValue([
      { name: 'app1', isDirectory: () => true },
      { name: 'app2', isDirectory: () => true },
      { name: 'somefile.ts', isDirectory: () => false },
    ] as never)

    // access succeeds for both folders (they have index.d.ts)
    vi.mocked(fs.access).mockResolvedValue(undefined)

    // readFile returns type content
    vi.mocked(fs.readFile)
      .mockResolvedValueOnce('declare const foo: string;\nexport { foo };')
      .mockResolvedValueOnce('declare type Bar = number;\nexport { Bar };')

    vi.mocked(fs.writeFile).mockResolvedValue(undefined)
    vi.mocked(fs.rm).mockResolvedValue(undefined)

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await generateMarinerTypeFile()

    // Should write combined file
    expect(fs.writeFile).toHaveBeenCalledOnce()
    const [outputPath, content] = vi.mocked(fs.writeFile).mock.calls[0]

    expect(outputPath).toContain('mariner.d.ts')

    // Content should have module declarations
    const contentStr = content as string
    expect(contentStr).toContain("declare module 'navigator:app1'")
    expect(contentStr).toContain("declare module 'navigator:app2'")

    // Should remove 'declare ' keyword from content
    expect(contentStr).not.toMatch(/declare const/)
    expect(contentStr).not.toMatch(/declare type/)

    // Content should be indented
    expect(contentStr).toContain('  const foo: string;')

    logSpy.mockRestore()
  })

  it('types the islands of the apps exporting a navigator (MarinerIslands)', async () => {
    vi.mocked(fs.readdir).mockResolvedValue([
      { name: 'app1', isDirectory: () => true },
      { name: 'shared', isDirectory: () => true },
    ] as never)
    vi.mocked(fs.access).mockResolvedValue(undefined)
    vi.mocked(fs.readFile)
      .mockResolvedValueOnce(
        'export declare const navigator: import("mariner-fe/navigator").Navigator<{ title?: string }>;',
      )
      .mockResolvedValueOnce('export declare const pinia: import("pinia").Pinia;')
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await generateMarinerTypeFile()

    const content = vi.mocked(fs.writeFile).mock.calls[0][1] as string
    expect(content).toContain(
      "interface MarinerIslands {\n  'app1': import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:app1').navigator>\n}",
    )
    expect(content).not.toContain("'shared':")
    // Outside the module blocks: the file stays a global script, so the interface merges with mariner-fe/island's
    expect(content.indexOf('interface MarinerIslands')).toBeGreaterThan(
      content.lastIndexOf("declare module 'navigator:"),
    )
    vi.restoreAllMocks()
  })

  it('cleans up intermediate folders after combining', async () => {
    vi.mocked(fs.readdir).mockResolvedValue([{ name: 'app1', isDirectory: () => true }] as never)
    vi.mocked(fs.access).mockResolvedValue(undefined)
    vi.mocked(fs.readFile).mockResolvedValue('export const x: string;')
    vi.mocked(fs.writeFile).mockResolvedValue(undefined)
    vi.mocked(fs.rm).mockResolvedValue(undefined)

    vi.spyOn(console, 'log').mockImplementation(() => {})

    await generateMarinerTypeFile()

    expect(fs.rm).toHaveBeenCalledWith(expect.stringContaining('app1'), { recursive: true })
  })

  it('skips folders without index.d.ts', async () => {
    vi.mocked(fs.readdir).mockResolvedValue([
      { name: 'has-types', isDirectory: () => true },
      { name: 'no-types', isDirectory: () => true },
    ] as never)

    // First folder has index.d.ts, second doesn't
    vi.mocked(fs.access).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('ENOENT'))

    vi.mocked(fs.readFile).mockResolvedValue('export const x: string;')
    vi.mocked(fs.writeFile).mockResolvedValue(undefined)
    vi.mocked(fs.rm).mockResolvedValue(undefined)

    vi.spyOn(console, 'log').mockImplementation(() => {})

    await generateMarinerTypeFile()

    // Only one folder should be processed
    expect(fs.readFile).toHaveBeenCalledOnce()
  })

  it('skips non-directory entries', async () => {
    vi.mocked(fs.readdir).mockResolvedValue([
      { name: 'file.ts', isDirectory: () => false },
      { name: 'app1', isDirectory: () => true },
    ] as never)

    vi.mocked(fs.access).mockResolvedValue(undefined)
    vi.mocked(fs.readFile).mockResolvedValue('export const x: string;')
    vi.mocked(fs.writeFile).mockResolvedValue(undefined)
    vi.mocked(fs.rm).mockResolvedValue(undefined)

    vi.spyOn(console, 'log').mockImplementation(() => {})

    await generateMarinerTypeFile()

    // access should only be called for the directory, not the file
    expect(fs.access).toHaveBeenCalledOnce()
  })

  it('logs success message when done', async () => {
    vi.mocked(fs.readdir).mockResolvedValue([{ name: 'app1', isDirectory: () => true }] as never)
    vi.mocked(fs.access).mockResolvedValue(undefined)
    vi.mocked(fs.readFile).mockResolvedValue('export const x: string;')
    vi.mocked(fs.writeFile).mockResolvedValue(undefined)
    vi.mocked(fs.rm).mockResolvedValue(undefined)

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await generateMarinerTypeFile()

    expect(logSpy).toHaveBeenCalledWith('Mariner type file generated successfully.')

    logSpy.mockRestore()
  })
})

describe('generateMarinerTypeFile with keep (sail dev: only the apps that changed are generated)', () => {
  const declarations: Record<string, string> = {
    app1: 'type App1Props = {\n  title?: string;\n};\nexport declare const navigator: Navigator<App1Props>;\nexport {};',
    app3: 'export declare const navigator: Navigator<{ title?: string }>;',
    shared: 'export declare const pinia: Pinia;',
  }

  /** The type dir as the mocks show it: the app dirs a generation wrote, and the combined file as it is */
  const typeDir = (generated: Record<string, string>, existing?: string) => {
    vi.mocked(fs.readdir).mockResolvedValue(
      Object.keys(generated).map((name) => ({ name, isDirectory: () => true })) as never,
    )
    vi.mocked(fs.access).mockResolvedValue(undefined)
    vi.mocked(fs.readFile).mockImplementation(async (file) => {
      const name = file as string
      if (name.endsWith('mariner.d.ts')) {
        if (existing === undefined) throw new Error('ENOENT')
        return existing
      }
      const app = Object.keys(generated).find((candidate) => name.includes(`${candidate}/index.d.ts`))
      if (!app) throw new Error(`unexpected read of ${name}`)
      return generated[app]
    })
  }

  const written = () => vi.mocked(fs.writeFile).mock.calls.at(-1)?.[1] as string

  /** What `sail generate` writes for every app */
  const full = async () => {
    typeDir(declarations)
    await generateMarinerTypeFile(() => {})
    return written()
  }

  it("keeps the other apps' blocks as they were, byte for byte, and the islands of all of them", async () => {
    const before = await full()
    const blocks = await (async () => {
      vi.mocked(fs.readFile).mockResolvedValueOnce(before)
      return readModuleBlocks('/repo/.mariner/mariner.d.ts')
    })()
    expect([...blocks.keys()]).toEqual(['app1', 'app3', 'shared'])

    vi.mocked(fs.rm).mockClear()
    typeDir({ app3: 'export declare const navigator: Navigator<{ subtitle: string }>;' }, before)
    const result = await generateMarinerTypeFile(() => {}, { keep: ['app1', 'app3', 'shared'] })

    const after = written()
    expect(result?.apps).toEqual(['app1', 'app3', 'shared'])
    expect(after).toContain(blocks.get('app1'))
    expect(after).toContain(blocks.get('shared'))
    expect(after).not.toContain(blocks.get('app3'))
    expect(after).toContain('export const navigator: Navigator<{ subtitle: string }>;')
    expect(after).toContain("  'app1': ")
    expect(after).toContain("  'app3': ")
    // Only the generated app's dir is removed
    expect(vi.mocked(fs.rm).mock.calls.map(([dir]) => path.basename(String(dir)))).toEqual(['app3'])
  })

  it('generating an app again with the same declarations writes the same file as sail generate', async () => {
    const before = await full()
    typeDir({ app1: declarations.app1 }, before)
    await generateMarinerTypeFile(() => {}, { keep: ['app1', 'app3', 'shared'] })
    expect(written()).toBe(before)
  })

  it('an app it does not keep (gone from the workspace) is dropped; a new one joins in name order', async () => {
    const before = await full()
    typeDir({ app2: 'export declare const navigator: Navigator;' }, before)
    await generateMarinerTypeFile(() => {}, { keep: ['app1', 'app2', 'shared'] })
    const after = written()
    expect([...after.matchAll(/^declare module 'navigator:([^']+)'/gm)].map((match) => match[1])).toEqual([
      'app1',
      'app2',
      'shared',
    ])
  })

  it('without a file yet, writes the generated apps; with nothing generated, leaves the file alone', async () => {
    typeDir({ app1: declarations.app1 })
    await generateMarinerTypeFile(() => {}, { keep: ['app1', 'shared'] })
    expect(written()).toContain("declare module 'navigator:app1'")
    expect(written()).not.toContain('navigator:shared')

    vi.mocked(fs.writeFile).mockClear()
    vi.mocked(fs.readdir).mockRejectedValue(new Error('ENOENT'))
    expect(await generateMarinerTypeFile(() => {}, { keep: ['app1'] })).toBeNull()
    expect(fs.writeFile).not.toHaveBeenCalled()
  })
})

describe('MarinerRoutes', () => {
  const routes = {
    'vr-app': { home: '/vr', item: '/vr/item/:id' },
    'def-app': {
      product: '/def/p/:id/:tab?',
      files: '/def/files/:path*',
      docs: '/def/docs/:slug+',
      'post-it': '/:post-id',
    },
  }

  it("types each pattern's params as ParamsOf does: :name and :name+ required, ? and * optional", () => {
    expect(routeParamsType('/')).toBe('{}')
    expect(routeParamsType('/shop')).toBe('{}')
    expect(routeParamsType('/shop/:id')).toBe('{ id: string }')
    expect(routeParamsType('/shop/:id/reviews/:page?')).toBe('{ id: string; page?: string }')
    expect(routeParamsType('/files/:path*')).toBe('{ path?: string }')
    expect(routeParamsType('/docs/:slug+')).toBe('{ slug: string }')
    expect(routeParamsType('/:post-id')).toBe("{ 'post-id': string }")
  })

  it("a param its route types: a number, a list's values as a union; the rest strings; the comment its pattern", () => {
    const params = { id: 'number' as const, tab: ['info', "it's"] }
    const route = { path: '/shop/:id/:tab?/:rest*', params }
    expect(routeParamsType(route)).toBe("{ id: number; tab?: 'info' | 'it\\'s'; rest?: string }")
    expect(routeParamsType({ path: '/:day/:id?', params: { id: 'number' } })).toBe('{ day: string; id?: number }')
    expect(routesBlock({ shop: { product: route } })).toContain(
      "  /** /shop/:id/:tab?/:rest* */\n  'shop:product': { id: number; tab?: 'info' | 'it\\'s'; rest?: string }",
    )
  })

  it("is a global interface of 'app:name' entries, the apps in name order, each pattern in a doc comment", () => {
    expect(routesBlock(routes)).toBe(
      [
        "/** Each app's routes by 'app:name', with their params: mariner-fe/helm's helm(key), useHelm(key), href, navigate and HelmLink check them */",
        'interface MarinerRoutes {',
        '  /** /def/p/:id/:tab? */',
        "  'def-app:product': { id: string; tab?: string }",
        '  /** /def/files/:path* */',
        "  'def-app:files': { path?: string }",
        '  /** /def/docs/:slug+ */',
        "  'def-app:docs': { slug: string }",
        '  /** /:post-id */',
        "  'def-app:post-it': { 'post-id': string }",
        '  /** /vr */',
        "  'vr-app:home': {}",
        '  /** /vr/item/:id */',
        "  'vr-app:item': { id: string }",
        '}',
      ].join('\n'),
    )
    expect(routesBlock({})).toBe('')
    // A comment never ends inside a pattern; a quote in a name is escaped
    expect(routesBlock({ a: { "it's": '/:rest*/x' } })).toContain(
      "  /** /:rest*\\/x */\n  'a:it\\'s': { rest?: string }",
    )
  })

  it('replaces the routes block where it is, adds one at the end, removes it when no app routes', () => {
    const blocks = "declare module 'navigator:app1' {\n\n  export const x: string;\n}"
    const first = withRoutesBlock(blocks, routesBlock(routes))
    expect(first).toBe(`${blocks}\n${routesBlock(routes)}`)
    const next = withRoutesBlock(first, routesBlock({ 'vr-app': { home: '/vr' } }))
    expect(next).toBe(`${blocks}\n${routesBlock({ 'vr-app': { home: '/vr' } })}`)
    expect(withRoutesBlock(next, '')).toBe(blocks)
    expect(withRoutesBlock('', routesBlock(routes))).toBe(routesBlock(routes))
    expect(withRoutesBlock(blocks, '')).toBe(blocks)
  })

  it('sail generate: after the module blocks and MarinerIslands; JavaScript apps alone still write their routes', async () => {
    vi.mocked(fs.readdir).mockResolvedValue([{ name: 'app1', isDirectory: () => true }] as never)
    vi.mocked(fs.access).mockResolvedValue(undefined)
    vi.mocked(fs.readFile).mockResolvedValue('export declare const navigator: Navigator;')
    await generateMarinerTypeFile(() => {}, { routes })
    const content = vi.mocked(fs.writeFile).mock.calls[0][1] as string
    expect(content.endsWith(routesBlock(routes))).toBe(true)
    expect(content.indexOf('interface MarinerRoutes')).toBeGreaterThan(content.indexOf('interface MarinerIslands'))

    // No TypeScript app: the routes alone; with keep (sail dev), nothing generated writes nothing
    vi.mocked(fs.writeFile).mockClear()
    vi.mocked(fs.readdir).mockResolvedValue([])
    expect(await generateMarinerTypeFile(() => {}, { routes })).toMatchObject({ apps: [] })
    expect(vi.mocked(fs.writeFile).mock.calls[0][1]).toBe(routesBlock(routes))
    vi.mocked(fs.writeFile).mockClear()
    expect(await generateMarinerTypeFile(() => {}, { routes, keep: ['app1'] })).toBeNull()
    expect(await generateMarinerTypeFile(() => {}, {})).toBeNull()
    expect(fs.writeFile).not.toHaveBeenCalled()
  })

  it('sail dev: writes the routes block again, the rest of the file as it is; nothing when it is the same', async () => {
    const blocks = "declare module 'navigator:app1' {\n\n  export const x: string;\n}"
    vi.mocked(fs.readFile).mockResolvedValueOnce(blocks)
    expect(await writeRoutesBlock(routes, '/repo/.mariner/mariner.d.ts')).toBe('/repo/.mariner/mariner.d.ts')
    expect(vi.mocked(fs.writeFile).mock.calls[0]).toEqual([
      '/repo/.mariner/mariner.d.ts',
      `${blocks}\n${routesBlock(routes)}`,
    ])
    vi.mocked(fs.readFile).mockResolvedValueOnce(`${blocks}\n${routesBlock(routes)}`)
    expect(await writeRoutesBlock(routes, '/repo/.mariner/mariner.d.ts')).toBeNull()
    expect(fs.writeFile).toHaveBeenCalledOnce()
    // No file yet: one with the routes alone
    vi.mocked(fs.readFile).mockRejectedValueOnce(new Error('ENOENT'))
    await writeRoutesBlock(routes, '/repo/.mariner/mariner.d.ts')
    expect(vi.mocked(fs.writeFile).mock.calls[1][1]).toBe(routesBlock(routes))
  })
})
