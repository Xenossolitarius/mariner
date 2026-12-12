import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { MarinerProject } from '../../setup/setup'
import type { SharedUsage } from '../shared/types'
import { CARGO_INLINE_LINE, CARGO_RESOLVED_ID } from '../../constants'
import {
  appSharedUsage,
  INLINE_CARGO_OUTSIDE,
  navigatorOutput,
  NO_EXPORTS,
  createPointerSource,
  contentHash,
  subresourceIntegrity,
  type AppManifest,
  type NavigatorOutputOptions,
} from './navigator-output'

let tmp: string
let outDir: string

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(outDir, file)), { recursive: true })
  fs.writeFileSync(path.join(outDir, file), content)
}
const read = (file: string) => fs.readFileSync(path.join(outDir, file), 'utf-8')
const manifestOf = (dir: string) => JSON.parse(read(path.join(dir, 'mariner-manifest.json'))) as AppManifest

/** A real app directory with a navigator.ts (and optionally a cargo.ts) */
const project = (name: string, { cargo = false } = {}): MarinerProject => {
  const root = path.join(tmp, 'apps', name)
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, 'navigator.ts'), 'export const navigator = {}')
  if (cargo) fs.writeFileSync(path.join(root, 'cargo.ts'), 'export const cargo = () => ({})')
  return { mariner: name, root, navigator: 'navigator.ts', isValid: true } as MarinerProject
}

type FakeChunk = {
  type: 'chunk'
  fileName: string
  isEntry: boolean
  facadeModuleId: string | null
  exports: string[]
  imports: string[]
  dynamicImports: string[]
  moduleIds: string[]
}
const chunk = (fileName: string, extra: Partial<FakeChunk> = {}): FakeChunk => ({
  type: 'chunk',
  fileName,
  isEntry: false,
  facadeModuleId: null,
  exports: [],
  imports: [],
  dynamicImports: [],
  moduleIds: [],
  ...extra,
})
/** The entry chunk Rolldown emits for a project's navigator (its id is the real path, as Vite resolves it) */
const entry = (fileName: string, of: MarinerProject, extra: Partial<FakeChunk> = {}) =>
  chunk(fileName, { isEntry: true, facadeModuleId: fs.realpathSync(path.join(of.root, of.navigator!)), ...extra })
const asset = (fileName: string) => ({ type: 'asset' as const, fileName })

const runWriteBundle = async (options: NavigatorOutputOptions, bundle: Record<string, unknown>) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const plugin = navigatorOutput(options) as any
  await plugin.writeBundle({ dir: outDir }, bundle)
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(tmpdir(), 'mariner-output-'))
  outDir = path.join(tmp, 'dist')
  fs.mkdirSync(outDir)
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('createPointerSource', () => {
  it('re-exports everything from the hashed module', () => {
    expect(createPointerSource('navigator-abc.js', ['navigator'])).toBe('export * from "./navigator-abc.js"\n')
  })

  it('also re-exports default, which export * leaves out', () => {
    expect(createPointerSource('navigator-abc.js', ['default', 'x'])).toContain(
      'export { default } from "./navigator-abc.js"',
    )
  })
})

describe('hashes', () => {
  it('contentHash is short, stable and filename-safe', () => {
    expect(contentHash('a')).toBe(contentHash('a'))
    expect(contentHash('a')).not.toBe(contentHash('b'))
    expect(contentHash('a')).toMatch(/^[\w-]{8}$/)
  })

  it('subresourceIntegrity is a sha384 SRI string', () => {
    expect(subresourceIntegrity('a')).toMatch(/^sha384-[A-Za-z0-9+/]+=*$/)
  })
})

describe('appSharedUsage', () => {
  it("keeps of mariner-fe's cores only those whose URL the app's modules import; other packages as they are", () => {
    const usage: Record<string, SharedUsage> = {
      vue: { name: 'vue', range: '^3', version: '3.5.0', line: '3', specifiers: ['vue'] },
      'mariner-fe': {
        name: 'mariner-fe',
        range: null,
        version: '3.0.0',
        line: '3',
        specifiers: ['mariner-fe/lighthouse', 'mariner-fe/helm'],
      },
    }
    // A shared fleet resolves Helm for every app: this one imports only Lighthouse's core
    expect(appSharedUsage(usage, ['/mfe/_shared/mariner-fe@3/lighthouse.js'], 'mfe')['mariner-fe'].specifiers).toEqual([
      'mariner-fe/lighthouse',
    ])
    expect(appSharedUsage(usage, ['/_shared/mariner-fe@3/helm.js'], undefined)['mariner-fe'].specifiers).toEqual([
      'mariner-fe/helm',
    ])
    expect(appSharedUsage(usage, [], undefined)).toEqual({ vue: usage.vue })
  })
})

describe('navigatorOutput (isolated app)', () => {
  const code = 'import "./chunk-Aa.js"; import { pinia } from "/shared/navigator.js"; export const navigator = {}'

  const build = async (links?: NavigatorOutputOptions['links']) => {
    write('navigator.js', code)
    write('chunk-Aa.js', 'export const a = 1')
    write('lazy-Bb.js', 'export const b = 1')
    write('logo.Cc.svg', '<svg/>')
    const app1 = project('app1', { cargo: true })
    await runWriteBundle(
      { projects: [app1], links },
      {
        'navigator.js': entry('navigator.js', app1, {
          exports: ['navigator', 'cargo'],
          imports: ['chunk-Aa.js', '/shared/navigator.js', '/app1/navigator.js'],
          dynamicImports: ['lazy-Bb.js', '/lazy/navigator.js'],
        }),
        'chunk-Aa.js': chunk('chunk-Aa.js'),
        'lazy-Bb.js': chunk('lazy-Bb.js'),
        'logo.Cc.svg': asset('logo.Cc.svg'),
        '.vite/manifest.json': asset('.vite/manifest.json'),
      },
    )
  }

  describe('by default (pinned)', () => {
    beforeEach(() => build())

    it('keeps navigator.js as the code: no pointer, no hashed entry', () => {
      expect(read('navigator.js')).toBe(code)
      expect(fs.readdirSync(outDir).filter((file) => file.startsWith('navigator-'))).toEqual([])
    })

    it('writes the app manifest: navigator.js is the entry, never an immutable file', () => {
      const manifest = manifestOf('.')
      expect(manifest).toMatchObject({
        version: 1,
        name: 'app1',
        entry: 'navigator.js',
        exports: ['cargo', 'navigator'],
        navigators: ['lazy', 'shared'], // its own URL and non-navigator externals are left out
        shared: {},
        cargo: 'build',
        links: 'pinned',
        pins: {},
      })
      expect(manifest).not.toHaveProperty('pointer')
      expect(manifest.files).toEqual(['chunk-Aa.js', 'lazy-Bb.js', 'logo.Cc.svg'])
    })

    it('records the integrity of every JavaScript module, navigator.js too, not of assets', () => {
      const manifest = manifestOf('.')
      expect(Object.keys(manifest.integrity).sort()).toEqual(['chunk-Aa.js', 'lazy-Bb.js', 'navigator.js'])
      expect(manifest.integrity['navigator.js']).toBe(subresourceIntegrity(code))
      expect(manifest.integrity['chunk-Aa.js']).toBe(subresourceIntegrity('export const a = 1'))
    })
  })

  describe('--import-map (pointer)', () => {
    beforeEach(() => build('pointer'))

    it('moves the code to a file named after the hash of its final bytes', () => {
      const hashed = `navigator-${contentHash(code)}.js`
      expect(read(hashed)).toBe(code)
    })

    it('turns navigator.js into a pointer to the hashed module', () => {
      expect(read('navigator.js')).toBe(
        createPointerSource(`navigator-${contentHash(code)}.js`, ['navigator', 'cargo']),
      )
    })

    it('writes the app manifest', () => {
      const hashed = `navigator-${contentHash(code)}.js`
      const manifest = manifestOf('.')
      expect(manifest).toMatchObject({
        version: 1,
        name: 'app1',
        entry: hashed,
        pointer: 'navigator.js',
        exports: ['cargo', 'navigator'],
        navigators: ['lazy', 'shared'],
        shared: {},
        cargo: 'build',
        links: 'pointer',
      })
      expect(manifest.files).toEqual([hashed, 'chunk-Aa.js', 'lazy-Bb.js', 'logo.Cc.svg'])
    })

    it('records the integrity of every JavaScript module, not of assets', () => {
      const manifest = manifestOf('.')
      expect(Object.keys(manifest.integrity).sort()).toEqual(
        [`navigator-${contentHash(code)}.js`, 'chunk-Aa.js', 'lazy-Bb.js'].sort(),
      )
      expect(manifest.integrity['chunk-Aa.js']).toBe(subresourceIntegrity('export const a = 1'))
    })
  })
})

describe('navigatorOutput (entry exports)', () => {
  /** Runs generateBundle as Rolldown would: `this.error` throws */
  const runGenerateBundle = (options: NavigatorOutputOptions, bundle: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const plugin = navigatorOutput(options) as any
    const context = {
      error: (error: Error) => {
        throw error
      },
    }
    plugin.generateBundle.call(context, {}, bundle)
  }

  it('fails the build, naming the app and its navigator, when an entry exports nothing', () => {
    const app1 = project('app1')
    expect(() => runGenerateBundle({ projects: [app1] }, { 'navigator.js': entry('navigator.js', app1) })).toThrow(
      NO_EXPORTS('app1', 'navigator.ts'),
    )
    expect(NO_EXPORTS('app1', 'navigator.ts')).toMatch(/^app1: navigator\.ts exports nothing/)
  })

  it('passes entries with any export (a navigator, a store, a default)', () => {
    const app1 = project('app1')
    const shared = project('shared')
    expect(() =>
      runGenerateBundle(
        { projects: [app1, shared] },
        {
          'app1/navigator.js': entry('app1/navigator.js', app1, { exports: ['navigator'] }),
          'shared/navigator.js': entry('shared/navigator.js', shared, { exports: ['pinia', 'useCounter'] }),
          'chunks/common-Zz.js': chunk('chunks/common-Zz.js'),
        },
      ),
    ).not.toThrow()
  })

  it("names the fleet's app whose entry exports nothing", () => {
    const app1 = project('app1')
    const empty = project('empty')
    expect(() =>
      runGenerateBundle(
        { projects: [app1, empty] },
        {
          'app1/navigator.js': entry('app1/navigator.js', app1, { exports: ['navigator'] }),
          'empty/navigator.js': entry('empty/navigator.js', empty),
        },
      ),
    ).toThrow(/^empty: navigator\.ts exports nothing/)
  })
})

describe('navigatorOutput (details)', () => {
  it('--import-map: renames the sourcemap with the module and points the comment at it', async () => {
    write('navigator.js', 'export const navigator = {}\n//# sourceMappingURL=navigator.js.map\n')
    write('navigator.js.map', '{}')
    const app1 = project('app1')
    await runWriteBundle(
      { projects: [app1], links: 'pointer' },
      { 'navigator.js': entry('navigator.js', app1, { exports: ['navigator'] }) },
    )
    const hashed = `navigator-${contentHash('export const navigator = {}')}.js`
    expect(read(hashed)).toContain(`//# sourceMappingURL=${hashed}.map`)
    expect(fs.existsSync(path.join(outDir, `${hashed}.map`))).toBe(true)
    expect(fs.existsSync(path.join(outDir, 'navigator.js.map'))).toBe(false)
  })

  it('recognises navigator imports under the rootBase', async () => {
    write('navigator.js', 'x')
    const app1 = project('app1')
    await runWriteBundle(
      { projects: [app1], rootBase: 'cdn' },
      { 'navigator.js': entry('navigator.js', app1, { imports: ['/cdn/shared/navigator.js', '/other/navigator.js'] }) },
    )
    expect(manifestOf('.').navigators).toEqual(['shared'])
  })

  it('handles shared-fleet output: one entry per app dir, chunks in ../chunks, other entries are navigators', async () => {
    const app1Code = 'import "../chunks/common-Zz.js"; import "../shared/navigator.js"; export const navigator = 1'
    write('app1/navigator.js', app1Code)
    write('shared/navigator.js', 'export const pinia = 1')
    write('chunks/common-Zz.js', 'export {}')
    const app1 = project('app1')
    const shared = project('shared')
    await runWriteBundle(
      {
        projects: [app1, shared],
        sharedUsage: (name): Record<string, SharedUsage> =>
          name === 'app1'
            ? { 'vue@3': { name: 'vue', range: '^3.5.0', version: '3.5.47', line: '3', specifiers: ['vue'] } }
            : {},
      },
      {
        'app1/navigator.js': entry('app1/navigator.js', app1, {
          exports: ['navigator'],
          imports: ['chunks/common-Zz.js', 'shared/navigator.js'],
        }),
        'shared/navigator.js': entry('shared/navigator.js', shared, { exports: ['pinia'] }),
        'chunks/common-Zz.js': chunk('chunks/common-Zz.js'),
      },
    )
    const manifest = manifestOf('app1')
    expect(manifest.entry).toBe('navigator.js')
    expect(read('app1/navigator.js')).toBe(app1Code)
    // The other app's navigator.js is not a chunk of this one: it is that app, imported by its stable URL
    expect(manifest.files).toEqual(['../chunks/common-Zz.js'])
    expect(manifest.navigators).toEqual(['shared'])
    expect(Object.keys(manifest.integrity).sort()).toEqual(['../chunks/common-Zz.js', 'navigator.js'])
    expect(manifest.integrity['../chunks/common-Zz.js']).toBe(subresourceIntegrity('export {}'))
    expect(manifest.shared['vue@3'].version).toBe('3.5.47')
    expect(manifestOf('shared').exports).toEqual(['pinia'])
    // Imported for its side effects only: the app, no name
    expect(manifest.imports).toEqual({ shared: [] })
  })

  it("Lighthouse: the core in an app's shared only where its modules import it, and what its code does with it", async () => {
    const core = '/cdn/_shared/mariner-fe@3/lighthouse.js'
    write('app1/navigator.js', 'import "../chunks/store-Aa.js"; export const navigator = 1')
    write('chunks/store-Aa.js', `import "${core}"`)
    write('shared/navigator.js', 'export const pinia = 1')
    const app1 = project('app1')
    const shared = project('shared')
    const usage = {
      defines: [{ key: 'cart', owners: ['app1'], actions: ['add'], literal: true, initial: [] }],
      reads: [],
      calls: [],
      emits: [],
      listens: [],
    }
    await runWriteBundle(
      {
        projects: [app1, shared],
        rootBase: 'cdn',
        // A shared fleet resolves a dependency's import of the core for every app of the fleet
        sharedUsage: (): Record<string, SharedUsage> => ({
          'mariner-fe@3': {
            name: 'mariner-fe',
            range: '^3.0.0',
            version: '3.1.0',
            line: '3',
            specifiers: ['mariner-fe/lighthouse'],
          },
          'vue@3': { name: 'vue', range: '^3.5.0', version: '3.5.47', line: '3', specifiers: ['vue'] },
        }),
        lighthouseUsage: (name) => (name === 'app1' ? usage : undefined),
      },
      {
        'app1/navigator.js': entry('app1/navigator.js', app1, {
          exports: ['navigator'],
          imports: ['chunks/store-Aa.js'],
        }),
        'chunks/store-Aa.js': chunk('chunks/store-Aa.js', { imports: [core] }),
        'shared/navigator.js': entry('shared/navigator.js', shared, { exports: ['pinia'] }),
      },
    )
    expect(Object.keys(manifestOf('app1').shared).sort()).toEqual(['mariner-fe@3', 'vue@3'])
    expect(manifestOf('app1').lighthouse).toEqual(usage)
    expect(Object.keys(manifestOf('shared').shared)).toEqual(['vue@3'])
    expect(manifestOf('shared')).not.toHaveProperty('lighthouse')
  })

  it("records the names each app imports from other navigators, in every module it loads, '*' where it cannot tell", async () => {
    const app1Code = [
      'import { pinia as p, useCounter } from "/shared/navigator.js"',
      'import theme from "/theme/navigator.js"',
      'import * as all from "/everything/navigator.js"',
      'export { format } from "/text/navigator.js"',
      'export * from "/reexported/navigator.js"',
      'import { self } from "/app1/navigator.js"',
      'import "./chunk-Aa.js"',
      'export const navigator = [p, useCounter, theme, all, self]',
    ].join('\n')
    write('navigator.js', app1Code)
    write(
      'chunk-Aa.js',
      'export const lazy = () => import("/lazy/navigator.js"); import { pinia } from "/shared/navigator.js"',
    )
    const app1 = project('app1')
    await runWriteBundle(
      { projects: [app1] },
      {
        'navigator.js': entry('navigator.js', app1, { exports: ['navigator', 'format'], imports: ['chunk-Aa.js'] }),
        'chunk-Aa.js': chunk('chunk-Aa.js'),
      },
    )
    expect(manifestOf('.').imports).toEqual({
      everything: ['*'],
      lazy: ['*'],
      reexported: ['*'],
      shared: ['pinia', 'useCounter'],
      text: ['format'],
      theme: ['default'],
    })
  })

  it('records the imports of a shared fleet app from another app of the fleet (a relative URL)', async () => {
    write('app1/navigator.js', 'import { pinia } from "../shared/navigator.js"; export const navigator = pinia')
    write('shared/navigator.js', 'export const pinia = 1')
    const app1 = project('app1')
    const shared = project('shared')
    await runWriteBundle(
      { projects: [app1, shared] },
      {
        'app1/navigator.js': entry('app1/navigator.js', app1, {
          exports: ['navigator'],
          imports: ['shared/navigator.js'],
        }),
        'shared/navigator.js': entry('shared/navigator.js', shared, { exports: ['pinia'] }),
      },
    )
    expect(manifestOf('app1').imports).toEqual({ shared: ['pinia'] })
    expect(manifestOf('shared').imports).toEqual({})
  })

  it('skips projects whose entry is not in the bundle, and entries of other modules', async () => {
    write('worker.js', 'x')
    await runWriteBundle(
      { projects: [project('gone')] },
      { 'worker.js': chunk('worker.js', { isEntry: true, facadeModuleId: path.join(tmp, 'worker.ts') }) },
    )
    expect(fs.readdirSync(outDir)).toEqual(['worker.js'])
  })

  it('records how cargo is delivered: build, runtime, inline, page (with or without a cargo.ts), or not at all (no cargo)', async () => {
    const withCargo = project('with', { cargo: true })
    const without = project('without')
    const bundle = {
      'with/navigator.js': entry('with/navigator.js', withCargo),
      'without/navigator.js': entry('without/navigator.js', without),
    }
    const run = async (cargo?: NavigatorOutputOptions['cargo']) => {
      write('with/navigator.js', 'a')
      write('without/navigator.js', 'b')
      await runWriteBundle({ projects: [withCargo, without], cargo }, bundle)
      return [manifestOf('with').cargo, manifestOf('without').cargo]
    }
    expect(await run()).toEqual(['build', null])
    expect(await run('runtime')).toEqual(['runtime', null])
    expect(await run({ with: 'inline' })).toEqual(['inline', null])
    expect(await run({ without: 'inline' })).toEqual(['build', null])
    // The page gives the cargo: page with no cargo.ts too (a cargo.ts is dev's sample)
    expect(await run('page')).toEqual(['page', 'page'])
    expect(await run({ with: 'page' })).toEqual(['page', null])
  })
})

describe('navigatorOutput (server rendering)', () => {
  it("records an ssr app's server module and CSS file (both in files), and leaves another app's CSS file out", async () => {
    write('shop/navigator.js', 'export const navigator = 1')
    write('cart/navigator.js', 'export const navigator = 2')
    write('plain/navigator.js', 'export const navigator = 3')
    write('shop/style-Ss.css', '.a{}')
    write('cart/style-Ss.css', '.a{}')
    const [shop, cart, plain] = [project('shop'), project('cart'), project('plain')]
    const cssFiles = {
      files: (app: string) => (app === 'plain' ? [] : [`${app}/style-Ss.css`]),
      all: () => ['shop/style-Ss.css', 'cart/style-Ss.css'],
    }
    await runWriteBundle(
      {
        projects: [shop, cart, plain],
        serverModules: { shop: { file: 'server-Aa1.mjs' }, cart: { file: 'server-Bb2.mjs' } },
        cssFiles,
      },
      {
        'shop/navigator.js': entry('shop/navigator.js', shop, { exports: ['navigator'] }),
        'cart/navigator.js': entry('cart/navigator.js', cart, { exports: ['navigator'] }),
        'plain/navigator.js': entry('plain/navigator.js', plain, { exports: ['navigator'] }),
        'shop/style-Ss.css': asset('shop/style-Ss.css'),
        'cart/style-Ss.css': asset('cart/style-Ss.css'),
        'chunks/logo-Ll.svg': asset('chunks/logo-Ll.svg'),
      },
    )

    expect(manifestOf('shop').ssr).toEqual({ server: 'server-Aa1.mjs', css: ['style-Ss.css'] })
    expect(manifestOf('shop').files).toEqual(['style-Ss.css', '../chunks/logo-Ll.svg', 'server-Aa1.mjs'])
    expect(manifestOf('cart').ssr).toEqual({ server: 'server-Bb2.mjs', css: ['style-Ss.css'] })
    expect(manifestOf('cart').files).toEqual(['style-Ss.css', '../chunks/logo-Ll.svg', 'server-Bb2.mjs'])
    // An app without ssr: no ssr, no server module, none of the ssr apps' CSS files (the CSS is in its code)
    expect(manifestOf('plain')).not.toHaveProperty('ssr')
    expect(manifestOf('plain').files).toEqual(['../chunks/logo-Ll.svg'])
    // The server module is never a module of the browser's: no integrity, not read for imports
    expect(Object.keys(manifestOf('shop').integrity)).toEqual(['navigator.js'])
  })

  it('lists a module of CSS alone, which fleetCss writes as an asset, among the chunks: once, with its integrity', async () => {
    write('shop/navigator.js', 'import "../chunks/theme-Tt.js"; export const navigator = 1')
    write('chunks/theme-Tt.js', 'addTheStyle()')
    const shop = project('shop')
    await runWriteBundle(
      { projects: [shop] },
      {
        'shop/navigator.js': entry('shop/navigator.js', shop, {
          exports: ['navigator'],
          imports: ['chunks/theme-Tt.js'],
        }),
        'chunks/theme-Tt.js': asset('chunks/theme-Tt.js'),
        'chunks/logo-Ll.svg': asset('chunks/logo-Ll.svg'),
      },
    )

    expect(manifestOf('shop').files).toEqual(['../chunks/theme-Tt.js', '../chunks/logo-Ll.svg'])
    expect(manifestOf('shop').integrity).toMatchObject({
      '../chunks/theme-Tt.js': subresourceIntegrity('addTheStyle()'),
    })
  })

  it('records an ssr app without CSS with an empty css list', async () => {
    write('navigator.js', 'export const navigator = 1')
    const shop = project('shop')
    await runWriteBundle(
      {
        projects: [shop],
        serverModules: { shop: { file: 'server-Aa1.mjs' } },
        cssFiles: { files: () => [], all: () => [] },
      },
      { 'navigator.js': entry('navigator.js', shop, { exports: ['navigator'] }) },
    )

    expect(manifestOf('.').ssr).toEqual({ server: 'server-Aa1.mjs', css: [] })
    expect(manifestOf('.').files).toEqual(['server-Aa1.mjs'])
  })
})

describe('navigatorOutput (inline cargo)', () => {
  const code = 'import "./chunk-Aa.js"; export const navigator = { cargo: __MARINER_CARGO__ }\n'
  const cargoModule = (of: MarinerProject) => `${CARGO_RESOLVED_ID}?root=${encodeURIComponent(of.root)}`

  const build = async (links?: NavigatorOutputOptions['links'], { holder = 'navigator.js', map = false } = {}) => {
    const app1 = project('app1', { cargo: true })
    write('navigator.js', map ? `${code}//# sourceMappingURL=navigator.js.map\n` : code)
    if (map) write('navigator.js.map', JSON.stringify({ version: 3, sources: ['a.ts'], names: [], mappings: 'AAAA' }))
    write('chunk-Aa.js', 'export const a = 1')
    const moduleIds = (fileName: string) => (fileName === holder ? [cargoModule(app1)] : [])
    await runWriteBundle(
      { projects: [app1], links, cargo: { app1: 'inline' } },
      {
        'navigator.js': entry('navigator.js', app1, {
          exports: ['navigator'],
          imports: ['chunk-Aa.js'],
          moduleIds: moduleIds('navigator.js'),
        }),
        'chunk-Aa.js': chunk('chunk-Aa.js', { moduleIds: moduleIds('chunk-Aa.js') }),
      },
    )
  }

  it('puts the constant sail serve fills in on the first line of navigator.js: null until then', async () => {
    await build()
    expect(read('navigator.js')).toBe(`${CARGO_INLINE_LINE}${code}`)
    expect(read('navigator.js').split('\n')[0]).toBe('const __MARINER_CARGO__=/*mariner:cargo*/null;')
  })

  it('records the mode, and no integrity for navigator.js (it changes per request); its chunks keep theirs', async () => {
    await build()
    const manifest = manifestOf('.')
    expect(manifest.cargo).toBe('inline')
    expect(manifest.entry).toBe('navigator.js')
    expect(manifest.integrity).toEqual({ 'chunk-Aa.js': subresourceIntegrity('export const a = 1') })
    expect(manifest.files).toEqual(['chunk-Aa.js'])
  })

  it('keeps the code at navigator.js with --import-map: no pointer, no hashed entry', async () => {
    await build('pointer')
    expect(read('navigator.js')).toBe(`${CARGO_INLINE_LINE}${code}`)
    expect(fs.readdirSync(outDir).filter((file) => file.startsWith('navigator-'))).toEqual([])
    const manifest = manifestOf('.')
    expect(manifest).not.toHaveProperty('pointer')
    expect(manifest.entry).toBe('navigator.js')
    expect(manifest.integrity).not.toHaveProperty('navigator.js')
  })

  it("moves the sourcemap's mappings a line down", async () => {
    await build(undefined, { map: true })
    expect(JSON.parse(read('navigator.js.map')).mappings).toBe(';AAAA')
  })

  it('fails the app when its cargo module is bundled into another chunk', async () => {
    const app1 = project('app1', { cargo: true })
    write('navigator.js', code)
    write('chunk-Aa.js', 'export const a = 1')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const plugin = navigatorOutput({ projects: [app1], cargo: 'inline' }) as any
    const context = {
      error: (error: Error) => {
        throw error
      },
    }
    await expect(
      plugin.writeBundle.call(
        context,
        { dir: outDir },
        {
          'navigator.js': entry('navigator.js', app1, { exports: ['navigator'], moduleIds: [] }),
          'chunk-Aa.js': chunk('chunk-Aa.js', { moduleIds: [cargoModule(app1)] }),
        },
      ),
    ).rejects.toThrow(INLINE_CARGO_OUTSIDE('app1', 'chunk-Aa.js'))
  })
})
