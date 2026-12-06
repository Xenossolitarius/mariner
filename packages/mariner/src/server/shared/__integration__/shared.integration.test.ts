import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { build, createLogger, type InlineConfig, type Rolldown } from 'vite'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { MarinerProject } from '../../../setup/setup'
import type { AppManifest } from '../../build/navigator-output'
import { subresourceIntegrity } from '../../build/navigator-output'
import { normalizeShared } from '../packages'
import { resolveShared } from '../resolve-shared'
import { buildSharedDeps } from '../build-shared'
import { indexSharedDir } from '../shared-dir'
import { composeImportMap } from '../../import-map/import-map'
import { linkDist } from '../../link/link'
import type { SharedConfig, SharedUsage } from '../types'

// Real Vite builds against fake packages in a temp dir:
//   esm-lib 2.1.0 (ESM, default export, a subpath and a CSS file), cjs-lib 1.2.0 (CommonJS),
//   zero-lib 0.4.2, core-lib 1.2.0 / 1.3.0 (app-a / app-b), ui-lib 1.0.0 (imports core-lib,
//   which is its peer), cjs-consumer (CommonJS that requires cjs-lib; never shared)

const root = path.join(tmpdir(), `mariner-shared-${process.pid}-${Date.now()}`)
const appA = path.join(root, 'app-a')
const appB = path.join(root, 'app-b')
const distRoot = path.join(root, 'dist')

const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
}

const fakePackage = (appRoot: string, name: string, pkg: Record<string, unknown>, files: Record<string, string>) => {
  const dir = path.join(appRoot, 'node_modules', name)
  write(path.join(dir, 'package.json'), { name, ...pkg })
  for (const [file, content] of Object.entries(files)) write(path.join(dir, file), content)
}

const project = (mariner: string, appRoot: string, shared: SharedConfig): MarinerProject => ({
  mariner,
  root: appRoot,
  navigator: 'navigator.js',
  isJs: true,
  isValid: true,
  packageJson: null,
  configFile: { path: path.join(appRoot, 'mariner.config.js'), config: { mariner, shared }, dependencies: [] },
})

beforeAll(() => {
  fakePackage(
    appA,
    'esm-lib',
    {
      version: '2.1.0',
      type: 'module',
      exports: { '.': './index.js', './feature': './feature.js', './style.css': './style.css' },
    },
    {
      'index.js': "export const a = 'esm'\nexport default 'esm-default'\n",
      'feature.js': 'export const feature = 1\n',
      'style.css': '.esm-lib { color: red }\n',
    },
  )
  fakePackage(
    appA,
    'cjs-lib',
    { version: '1.2.0', main: 'index.js' },
    {
      'index.js': "exports.hello = () => 'hi'\nexports.value = 42\n",
    },
  )
  fakePackage(
    appA,
    'zero-lib',
    { version: '0.4.2', type: 'module', main: 'index.js' },
    {
      'index.js': 'export const zero = 0\n',
    },
  )
  for (const [appRoot, version] of [
    [appA, '1.2.0'],
    [appB, '1.3.0'],
  ]) {
    fakePackage(
      appRoot,
      'core-lib',
      { version, type: 'module', exports: { '.': './index.js', './extra': './extra.js' } },
      {
        'index.js': `export const core = 'core ${version}'\n`,
        'extra.js': 'export const extra = 1\n',
      },
    )
  }
  fakePackage(
    appA,
    'ui-lib',
    { version: '1.0.0', type: 'module', main: 'index.js', peerDependencies: { 'core-lib': '^1' } },
    {
      'index.js':
        "import { core } from 'core-lib'\nimport { extra } from 'core-lib/extra'\nexport const ui = core + extra\n",
    },
  )
  fakePackage(
    appA,
    'cjs-consumer',
    { version: '1.0.0', main: 'index.js' },
    {
      'index.js': "const lib = require('cjs-lib')\nexports.greet = () => lib.hello()\n",
    },
  )
  write(path.join(appA, 'package.json'), { dependencies: { 'esm-lib': '^2.0.0', 'cjs-lib': '^1.0.0' } })
  write(
    path.join(appA, 'entry.js'),
    [
      "import esmDefault, { a } from 'esm-lib'",
      "import { feature } from 'esm-lib/feature'",
      "import 'esm-lib/style.css'",
      "import { hello } from 'cjs-lib'",
      "import { zero } from 'zero-lib'",
      "import { greet } from 'cjs-consumer'",
      "import { ui } from 'ui-lib'",
      'export const all = [esmDefault, a, feature, hello, zero, greet, ui]',
    ].join('\n'),
  )
  write(
    path.join(appA, 'peer-entry.js'),
    "import { ui } from 'ui-lib'\nimport { core } from 'core-lib'\nexport const x = [ui, core]\n",
  )
  write(path.join(appA, 'no-peer-entry.js'), "import { ui } from 'ui-lib'\nexport const x = ui\n")
})

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const ALL = ['esm-lib', 'cjs-lib', 'zero-lib', 'ui-lib', 'core-lib']

/** Builds an app-a entry with resolveShared; returns the entry chunk, the plugin and the warnings */
const buildApp = async (
  options: { entry?: string; shared?: SharedConfig; rootBase?: string; external?: string[] } = {},
) => {
  const app = project('app-a', appA, options.shared ?? ALL)
  const plugin = resolveShared({
    projects: [app],
    shared: normalizeShared(options.shared ?? ALL),
    rootBase: options.rootBase,
  })
  const warnings: string[] = []
  const logger = createLogger('warn')
  logger.warn = (message) => void warnings.push(message)
  const config: InlineConfig = {
    root: appA,
    configFile: false,
    logLevel: 'warn',
    customLogger: logger,
    publicDir: false,
    plugins: [plugin],
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input: path.join(appA, options.entry ?? 'entry.js'),
        external: options.external,
        preserveEntrySignatures: 'exports-only',
        onwarn: (warning) => void warnings.push(warning.message),
      },
    },
  }
  const result = (await build(config)) as Rolldown.RolldownOutput
  const chunk = result.output.find((file) => file.type === 'chunk' && file.isEntry) as Rolldown.OutputChunk
  return { chunk, output: result.output, plugin, warnings }
}

describe('resolveShared (app build)', () => {
  it('imports shared packages from their URL, keyed by compatibility line', async () => {
    const { chunk } = await buildApp()
    expect(chunk.imports).toEqual(
      expect.arrayContaining([
        '/_shared/esm-lib@2/index.js',
        '/_shared/esm-lib@2/feature.js',
        '/_shared/cjs-lib@1/index.js',
        '/_shared/zero-lib@0.4/index.js',
        '/_shared/ui-lib@1/index.js',
      ]),
    )
    expect(chunk.code).not.toContain("'esm-default'")
  })

  it('keeps unlisted packages and non-JavaScript files bundled', async () => {
    const { chunk, output } = await buildApp()
    expect(chunk.code).toContain('greet') // cjs-consumer is bundled
    expect(output.some((file) => file.fileName.endsWith('.css'))).toBe(true) // esm-lib/style.css is bundled
  })

  it('routes require() of a shared package through an ESM proxy (require cannot load a URL)', async () => {
    const { chunk } = await buildApp()
    expect(chunk.code).toMatch(/import \* as \w+ from "\/_shared\/cjs-lib@1\/index\.js"/)
    expect(chunk.code).not.toContain('Calling `require`')
  })

  it('records what the app uses, with the range from its package.json', async () => {
    const { plugin } = await buildApp()
    const usage = plugin.usage('app-a')
    expect(Object.keys(usage).sort()).toEqual(['cjs-lib@1', 'esm-lib@2', 'ui-lib@1', 'zero-lib@0.4'])
    expect(usage['esm-lib@2']).toEqual<SharedUsage>({
      name: 'esm-lib',
      range: '^2.0.0',
      version: '2.1.0',
      line: '2',
      specifiers: ['esm-lib', 'esm-lib/feature'],
    })
    expect(usage['zero-lib@0.4'].range).toBeNull() // not in package.json
  })

  it('takes the range from the config when it gives one', async () => {
    const { plugin } = await buildApp({ shared: { 'esm-lib': '>=2.1.0' } })
    expect(plugin.usage('app-a')['esm-lib@2'].range).toBe('>=2.1.0')
  })

  it('puts the shared dir under the rootBase', async () => {
    const { chunk } = await buildApp({ rootBase: 'cdn' })
    expect(chunk.imports).toContain('/cdn/_shared/esm-lib@2/index.js')
  })

  it('leaves host-provided externals alone, and warns when one is also shared', async () => {
    const { chunk, warnings } = await buildApp({ external: ['esm-lib'] })
    expect(chunk.imports).toContain('esm-lib')
    expect(chunk.imports).not.toContain('/_shared/esm-lib@2/index.js')
    expect(warnings.join('\n')).toContain('"esm-lib" is both external')
  })

  it('warns when the app bundles a peer of a shared package (two copies of it)', async () => {
    const { warnings } = await buildApp({ entry: 'peer-entry.js', shared: ['ui-lib'] })
    expect(warnings.join('\n')).toContain('"core-lib" is bundled, but the shared "ui-lib" has it as a peer dependency')
  })

  it('does not warn when the app never imports that peer', async () => {
    const { warnings } = await buildApp({ entry: 'no-peer-entry.js', shared: ['ui-lib'] })
    expect(warnings.join('\n')).not.toContain('peer dependency')
  })
})

describe('buildSharedDeps', () => {
  const sharedDir = path.join(distRoot, '_shared')
  const projects = [project('app-a', appA, ALL), project('app-b', appB, ['core-lib'])]
  const manifest = (name: string, shared: Record<string, SharedUsage>) =>
    write(path.join(distRoot, name, 'mariner-manifest.json'), { version: 1, name, shared } as Partial<AppManifest>)
  const usage = (name: string, version: string, line: string, specifiers: string[]): SharedUsage => ({
    name,
    range: null,
    version,
    line,
    specifiers,
  })
  const readShared = (file: string) => fs.readFileSync(path.join(sharedDir, file), 'utf-8')
  const importShared = (file: string) => import(pathToFileURL(path.join(sharedDir, file)).href)

  let result: Awaited<ReturnType<typeof buildSharedDeps>>

  beforeAll(async () => {
    manifest('app-a', {
      'esm-lib@2': usage('esm-lib', '2.1.0', '2', ['esm-lib', 'esm-lib/feature']),
      'cjs-lib@1': usage('cjs-lib', '1.2.0', '1', ['cjs-lib']),
      'ui-lib@1': usage('ui-lib', '1.0.0', '1', ['ui-lib']),
    })
    manifest('app-b', { 'core-lib@1': usage('core-lib', '1.3.0', '1', ['core-lib']) })
    write(path.join(distRoot, 'not-an-app/readme.txt'), 'x')
    // The pointers of an --import-map build; the default (linked) is below
    result = await buildSharedDeps({ distRoot, mode: 'production', projects, links: 'pointer' })
  }, 60000)

  it('builds every package once per compatibility line', () => {
    expect(result!.packages.map((pkg) => `${pkg.name}@${pkg.line}`)).toEqual([
      'cjs-lib@1',
      'core-lib@1',
      'esm-lib@2',
      'ui-lib@1',
    ])
  })

  it('writes a stable pointer per specifier that re-exports a content-hashed module', () => {
    const esm = result!.packages.find((pkg) => pkg.name === 'esm-lib')!
    expect(esm.pointers).toEqual({ 'esm-lib': 'esm-lib@2/index.js', 'esm-lib/feature': 'esm-lib@2/feature.js' })
    expect(esm.entries['esm-lib']).toMatch(/^esm-lib@2\/index-[\w-]+\.js$/)
    expect(readShared('esm-lib@2/index.js')).toContain(`from "./${path.basename(esm.entries['esm-lib'])}"`)
  })

  it('re-exports an ESM package exactly: its named exports and its default', async () => {
    const esm = result!.packages.find((pkg) => pkg.name === 'esm-lib')!
    const mod = await importShared(esm.entries['esm-lib'])
    expect(mod.a).toBe('esm')
    expect(mod.default).toBe('esm-default')
    expect(readShared('esm-lib@2/index.js')).toContain('export { default }')
    expect(readShared('esm-lib@2/feature.js')).not.toContain('default') // feature.js has none
  })

  it('gives a CommonJS package named exports (Rolldown alone would only give a default)', async () => {
    const cjs = result!.packages.find((pkg) => pkg.name === 'cjs-lib')!
    const mod = await importShared(cjs.entries['cjs-lib'])
    expect(mod.hello()).toBe('hi')
    expect(mod.value).toBe(42)
    expect(mod.default).toEqual({ hello: mod.hello, value: 42 })
  })

  it('builds the highest version installed on the line', async () => {
    const core = result!.packages.find((pkg) => pkg.name === 'core-lib')!
    expect(core.version).toBe('1.3.0')
    expect((await importShared(core.entries['core-lib'])).core).toBe('core 1.3.0')
  })

  it('follows shared packages into each other: ui-lib loads core-lib by URL, with the subpath it adds', () => {
    const ui = result!.packages.find((pkg) => pkg.name === 'ui-lib')!
    const code = readShared(ui.entries['ui-lib'])
    expect(code).toContain('"/_shared/core-lib@1/index.js"')
    expect(code).toContain('"/_shared/core-lib@1/extra.js"')

    const core = result!.packages.find((pkg) => pkg.name === 'core-lib')!
    expect(Object.keys(core.pointers).sort()).toEqual(['core-lib', 'core-lib/extra'])
    expect(core.apps).toEqual(['app-a', 'app-b']) // app-a through ui-lib
  })

  it('writes mariner-shared.json: immutable files and their integrity', () => {
    const manifest = JSON.parse(readShared('mariner-shared.json'))
    expect(manifest).toEqual(result)
    for (const pkg of manifest.packages) {
      for (const entry of Object.values(pkg.entries) as string[]) expect(manifest.files).toContain(entry)
      for (const pointer of Object.values(pkg.pointers) as string[]) expect(manifest.files).not.toContain(pointer)
    }
    const [file] = Object.keys(manifest.integrity)
    expect(manifest.integrity[file]).toBe(subresourceIntegrity(fs.readFileSync(path.join(sharedDir, file))))
  })

  it('gives every package its own manifest, which the index is made from', () => {
    const esm = JSON.parse(readShared('esm-lib@2/mariner-package.json'))
    const indexed = result!.packages.find((pkg) => pkg.name === 'esm-lib')!
    expect(esm).toMatchObject({ ...indexed, files: expect.any(Array), integrity: expect.any(Object) })
    expect(esm.files).toEqual(result!.files.filter((file) => file.startsWith('esm-lib@2/')))
  })

  it('a dist merged from separate builds is indexed back to every package', async () => {
    // Two CI jobs, one app each, their outputs copied into one directory: the second job's
    // mariner-shared.json overwrites the first's
    const job = async (name: string, app: string, shared: Record<string, SharedUsage>) => {
      const dir = path.join(root, name)
      const entry = 'navigator-x.js'
      write(path.join(dir, app, 'mariner-manifest.json'), {
        version: 1,
        name: app,
        entry,
        pointer: 'navigator.js',
        exports: ['navigator'],
        files: [entry],
        integrity: { [entry]: 'sha384-x' },
        navigators: [],
        shared,
        cargo: null,
      } satisfies AppManifest)
      await buildSharedDeps({ distRoot: dir, mode: 'production', projects, links: 'pointer' })
      return dir
    }
    const first = await job('job-a', 'app-a', { 'esm-lib@2': usage('esm-lib', '2.1.0', '2', ['esm-lib']) })
    const second = await job('job-b', 'app-b', { 'core-lib@1': usage('core-lib', '1.3.0', '1', ['core-lib']) })
    const merged = path.join(root, 'merged')
    fs.cpSync(first, merged, { recursive: true })
    fs.cpSync(second, merged, { recursive: true })
    expect(composeImportMap({ distRoot: merged }).missingShared).toEqual({ 'esm-lib@2': ['app-a'] })

    const index = await indexSharedDir(merged)
    expect(index!.packages.map((pkg) => `${pkg.name}@${pkg.line} ${pkg.apps.join(',')}`)).toEqual([
      'core-lib@1 app-b',
      'esm-lib@2 app-a',
    ])
    const { map, missingShared } = composeImportMap({ distRoot: merged })
    expect(missingShared).toEqual({})
    expect(map.imports['/_shared/esm-lib@2/index.js']).toMatch(/^\/_shared\/esm-lib@2\/index-[\w-]+\.js$/)
    expect(map.imports['/_shared/core-lib@1/index.js']).toMatch(/^\/_shared\/core-lib@1\/index-[\w-]+\.js$/)
  }, 60000)

  it('by default writes no pointers: the link step points every import at the hashed modules', async () => {
    const linked = path.join(root, 'dist-linked')
    write(path.join(linked, 'app-a/mariner-manifest.json'), {
      version: 1,
      name: 'app-a',
      entry: 'navigator.js',
      exports: ['navigator'],
      files: [],
      integrity: { 'navigator.js': 'sha384-as-built' },
      navigators: [],
      shared: {
        'ui-lib@1': usage('ui-lib', '1.0.0', '1', ['ui-lib']),
        'esm-lib@2': usage('esm-lib', '2.1.0', '2', ['esm-lib/feature']),
      },
      cargo: null,
      links: 'pinned',
    } satisfies AppManifest)
    write(
      path.join(linked, 'app-a/navigator.js'),
      'import { ui } from "/_shared/ui-lib@1/index.js"\nexport const navigator = () => import("/_shared/esm-lib@2/feature.js")\n',
    )
    const built = await buildSharedDeps({ distRoot: linked, mode: 'production', projects })
    const ui = built!.packages.find((pkg) => pkg.name === 'ui-lib')!
    expect(ui).toMatchObject({ pointers: {}, links: 'pinned' })
    expect(fs.existsSync(path.join(linked, '_shared/ui-lib@1/index.js'))).toBe(false)
    // Built, ui-lib imports core-lib by its stable URL, which has no file: the link step pins it
    expect(fs.readFileSync(path.join(linked, '_shared', ui.entries['ui-lib']), 'utf8')).toContain(
      '"/_shared/core-lib@1/index.js"',
    )

    const result = await linkDist({ distRoot: linked })
    expect(result).toMatchObject({ mode: 'pinned', apps: ['app-a'], missingShared: {}, cycles: [], missingFiles: [] })
    const index = JSON.parse(fs.readFileSync(path.join(linked, '_shared/mariner-shared.json'), 'utf8'))
    const entryOf = (name: string, specifier = name) =>
      `/_shared/${index.packages.find((pkg: { name: string }) => pkg.name === name).entries[specifier]}`
    // ui-lib's code changed, so it has a new hash; the app imports that one
    expect(entryOf('ui-lib')).not.toBe(`/_shared/${ui.entries['ui-lib']}`)
    const uiCode = fs.readFileSync(path.join(linked, entryOf('ui-lib')), 'utf8')
    expect(uiCode).toContain(`"${entryOf('core-lib')}"`)
    expect(uiCode).toContain(`"${entryOf('core-lib', 'core-lib/extra')}"`)
    expect(uiCode).not.toContain('/_shared/core-lib@1/index.js')
    expect(fs.existsSync(path.join(linked, '_shared', ui.entries['ui-lib']))).toBe(false)
    const app = fs.readFileSync(path.join(linked, 'app-a/navigator.js'), 'utf8')
    expect(app).toContain(`from "${entryOf('ui-lib')}"`)
    expect(app).toContain(`import("${entryOf('esm-lib', 'esm-lib/feature')}")`)
    expect(index.files).toContain(entryOf('ui-lib').slice('/_shared/'.length))
    const manifest = JSON.parse(fs.readFileSync(path.join(linked, 'app-a/mariner-manifest.json'), 'utf8'))
    expect(manifest.pins).toEqual({
      '/_shared/esm-lib@2/feature.js': entryOf('esm-lib', 'esm-lib/feature'),
      '/_shared/ui-lib@1/index.js': entryOf('ui-lib'),
    })
    expect(manifest.integrity['navigator.js']).toBe(subresourceIntegrity(app))

    expect((await linkDist({ distRoot: linked })).changed).toEqual([])
  }, 60000)

  it('fails clearly when a package is installed for none of the apps being built', async () => {
    const other = path.join(root, 'dist-missing')
    write(path.join(other, 'app-x/mariner-manifest.json'), {
      name: 'app-x',
      shared: { 'gone@1': usage('gone', '1.0.0', '1', ['gone']) },
    })
    await expect(buildSharedDeps({ distRoot: other, mode: 'production', projects })).rejects.toThrow(
      'Cannot build shared "gone@1": it is not installed for any app being built. Rebuild the apps that use it (app-x).',
    )
  })

  it('indexes nothing when no app shares anything, and keeps the modules earlier builds wrote', async () => {
    const empty = path.join(root, 'dist-empty')
    write(path.join(empty, '_shared/old@1/index-AbCd1234.js'), 'old')
    write(path.join(empty, '_shared/old@1/index.js'), "export * from './index-AbCd1234.js'\n")
    write(path.join(empty, '_shared/old@1/mariner-package.json'), {
      name: 'old',
      line: '1',
      version: '1.0.0',
      pointers: { old: 'old@1/index.js' },
      entries: { old: 'old@1/index-AbCd1234.js' },
      apps: [],
      files: ['old@1/index-AbCd1234.js'],
      integrity: {},
    })
    write(path.join(empty, '_shared/mariner-shared.json'), { version: 1, packages: [], files: [], integrity: {} })
    write(path.join(empty, 'app-a/mariner-manifest.json'), { name: 'app-a', shared: {} })
    expect(await buildSharedDeps({ distRoot: empty, mode: 'production', projects })).toBeNull()
    // The last build's description goes (its manifest, pointer, index); its module stays for `sail link --prune`
    expect(fs.existsSync(path.join(empty, '_shared/old@1/index-AbCd1234.js'))).toBe(true)
    for (const file of ['old@1/index.js', 'old@1/mariner-package.json', 'mariner-shared.json']) {
      expect(fs.existsSync(path.join(empty, '_shared', file))).toBe(false)
    }
  })
})
