import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { SourceMap } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { type AppManifest, contentHash, createPointerSource, subresourceIntegrity } from '../build/navigator-output'
import { sharedEntryName, sharedPointerPath } from '../shared/packages'
import { indexSharedDir } from '../shared/shared-dir'
import type { SharedManifest, SharedPackageManifest } from '../shared/types'
import { writeNamesOnlyImportMap } from '../import-map/names-only'
import { fullImportMapFiles, linkDist, linkModes, linkProblems, linkWarnings } from './link'
import { inlineSourceMap, mapGeneratedColumns, type RawSourceMap } from './sourcemap'
import type { LinkMode } from './types'

// Synthetic dist dirs, laid out as `sail build` writes them: apps with their manifests (navigator.js the
// code, or a pointer with --import-map), shared packages in `_shared/` with theirs, and the index.

let dist: string
const at = (file: string) => path.join(dist, file)
const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true })
  fs.writeFileSync(at(file), typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n')
}
const read = (file: string) => fs.readFileSync(at(file), 'utf8')
const json = <T>(file: string) => JSON.parse(read(file)) as T
const exists = (file: string) => fs.existsSync(at(file))
/** Every file of the dist dir with its content */
const snapshot = () =>
  Object.fromEntries(
    (fs.readdirSync(dist, { recursive: true }) as string[])
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => fs.statSync(at(file)).isFile())
      .sort()
      .map((file) => [file, read(file)]),
  )

beforeEach(() => {
  dist = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-link-')))
})
afterEach(() => {
  fs.rmSync(dist, { recursive: true, force: true })
})

/** A content-hashed name: `stem-[hash].js` */
const hashed = (stem: string, code: string) =>
  `${stem}-${contentHash(code.replace(/\n?\/\/# sourceMappingURL=[^\n]*\s*$/, ''))}.js`

/**
 * A shared package in `_shared/{name}@{line}/`: each specifier's code as its content-hashed entry, with
 * pointers when `links` is `pointer` (an --import-map build). Returns specifier → entry file (in `_shared/`)
 */
const sharedPackage = (
  name: string,
  line: string,
  entries: Record<string, string>,
  { links = 'pinned' as LinkMode, pins }: { links?: LinkMode; pins?: Record<string, string> } = {},
) => {
  const key = `${name}@${line}`
  const manifest: SharedPackageManifest = {
    name,
    version: `${line}.0.0`,
    line,
    pointers: {},
    entries: {},
    apps: [],
    files: [],
    integrity: {},
    links,
    ...(pins && { pins }),
  }
  for (const [specifier, code] of Object.entries(entries)) {
    const subpath = specifier === name ? '' : specifier.slice(name.length + 1)
    const file = `${key}/${hashed(sharedEntryName(subpath), code)}`
    write(`_shared/${file}`, code)
    manifest.entries[specifier] = file
    manifest.files.push(file)
    manifest.integrity[file] = subresourceIntegrity(code)
    if (links === 'pointer') {
      const pointer = sharedPointerPath(name, line, subpath)
      write(`_shared/${pointer}`, createPointerSource(path.basename(file), []))
      manifest.pointers[specifier] = pointer
    }
  }
  write(`_shared/${key}/mariner-package.json`, manifest)
  return manifest.entries
}

/**
 * An app in `{name}/`: navigator.js is its code (pinned), or a pointer to `navigator-[hash].js`
 * (--import-map); its chunks (relative to the app dir: `lazy-x.js`, `../chunks/common-x.js`) are files
 */
const app = (
  name: string,
  code: string,
  {
    chunks = {},
    links = 'pinned' as LinkMode,
    navigators = [],
    files = [],
    pins,
  }: {
    chunks?: Record<string, string>
    links?: LinkMode
    navigators?: string[]
    files?: string[]
    pins?: Record<string, string>
  } = {},
) => {
  const entry = links === 'pinned' ? 'navigator.js' : hashed('navigator', code)
  write(`${name}/${entry}`, code)
  if (links === 'pointer') write(`${name}/navigator.js`, createPointerSource(entry, ['navigator']))
  for (const [file, chunk] of Object.entries(chunks)) write(path.posix.join(name, file), chunk)
  const manifest: AppManifest = {
    version: 1,
    name,
    entry,
    ...(links === 'pointer' && { pointer: 'navigator.js' }),
    exports: ['navigator'],
    files: [...(links === 'pointer' ? [entry] : []), ...Object.keys(chunks), ...files],
    integrity: Object.fromEntries(
      [[entry, code] as const, ...Object.entries(chunks)].map(([file, content]) => [
        file,
        subresourceIntegrity(content),
      ]),
    ),
    navigators,
    shared: {},
    cargo: null,
    links,
    ...(pins && { pins }),
  }
  write(`${name}/mariner-manifest.json`, manifest)
}

const VUE = 'export const ref = (value) => ({ value })\nexport default { ref }\n'
const PINIA = 'import { ref } from "/_shared/vue@3/index.js"\nexport const defineStore = () => ref(0)\n'

const appManifest = (name: string) => json<AppManifest>(`${name}/mariner-manifest.json`)
const packageManifest = (key: string) => json<SharedPackageManifest>(`_shared/${key}/mariner-package.json`)
/** The entry of a shared specifier, as the dir's package manifest says now */
const entryUrl = (key: string, specifier: string, base = '') =>
  `${base}/_shared/${packageManifest(key).entries[specifier]}`

describe('linkDist (pinned, the default)', () => {
  it('pins every import of a shared package: static, re-exports, import() of a string or a plain template', async () => {
    const [vue] = Object.values(sharedPackage('vue', '3', { vue: VUE }))
    const code = [
      'import { ref } from "/_shared/vue@3/index.js"',
      "export { default as vue } from '/_shared/vue@3/index.js'",
      'export * from "/_shared/vue@3/index.js"',
      'const lazy = () => import("/_shared/vue@3/index.js")',
      'const template = () => import(`/_shared/vue@3/index.js`)',
      'const notAnImport = "/_shared/vue@3/index.js"',
      'const other = () => import("/app2/navigator.js")',
      'export const navigator = { ref, lazy, template, notAnImport, other }',
      '',
    ].join('\n')
    app('app1', code)
    app('app2', 'export const navigator = 2\n')
    await indexSharedDir(dist)

    const result = await linkDist({ distRoot: dist })

    const pinned = `/_shared/${vue}`
    const linked = read('app1/navigator.js')
    expect(linked).toBe(
      code
        .replace('import { ref } from "/_shared/vue@3/index.js"', `import { ref } from "${pinned}"`)
        .replace("from '/_shared/vue@3/index.js'", `from '${pinned}'`)
        .replace('export * from "/_shared/vue@3/index.js"', `export * from "${pinned}"`)
        .replace('import("/_shared/vue@3/index.js")', `import("${pinned}")`)
        .replace('import(`/_shared/vue@3/index.js`)', `import(\`${pinned}\`)`),
    )
    // A plain string is not an import; another app is imported by its stable URL, never pinned
    expect(linked).toContain('const notAnImport = "/_shared/vue@3/index.js"')
    expect(linked).toContain('import("/app2/navigator.js")')
    expect(result).toMatchObject({
      mode: 'pinned',
      apps: ['app1', 'app2'],
      packages: ['vue@3'],
      pinned: 5,
      changed: ['app1/navigator.js'],
      renamed: {},
      cycles: [],
      missingNavigators: {},
      missingShared: {},
      missingFiles: [],
    })
    expect(appManifest('app1')).toMatchObject({
      entry: 'navigator.js',
      files: [],
      integrity: { 'navigator.js': subresourceIntegrity(linked) },
      links: 'pinned',
      pins: { '/_shared/vue@3/index.js': pinned },
    })
    expect(appManifest('app2').pins).toEqual({})
  })

  it('links shared packages into each other in dependency order, renaming what changed after its new content', async () => {
    const vue = sharedPackage('vue', '3', { vue: VUE }).vue
    const pinia = sharedPackage('pinia', '3', { pinia: PINIA }).pinia
    app('app1', 'import { defineStore } from "/_shared/pinia@3/index.js"\nexport const navigator = defineStore\n')
    await indexSharedDir(dist)

    const result = await linkDist({ distRoot: dist })

    const piniaCode = PINIA.replace('/_shared/vue@3/index.js', `/_shared/${vue}`)
    const renamed = `pinia@3/${hashed('index', piniaCode)}`
    expect(result.renamed).toEqual({ [`_shared/${pinia}`]: `_shared/${renamed}` })
    expect(result.changed).toEqual([`_shared/${pinia}`, 'app1/navigator.js'])
    expect(read(`_shared/${renamed}`)).toBe(piniaCode)
    // The module it replaces goes: this build wrote it, no page loaded it
    expect(exists(`_shared/${pinia}`)).toBe(false)
    expect(read('app1/navigator.js')).toContain(`from "/_shared/${renamed}"`)
    expect(packageManifest('pinia@3')).toMatchObject({
      entries: { pinia: renamed },
      files: [renamed],
      integrity: { [renamed]: subresourceIntegrity(piniaCode) },
      links: 'pinned',
      pins: { '/_shared/vue@3/index.js': `/_shared/${vue}` },
    })
    const index = json<SharedManifest>('_shared/mariner-shared.json')
    expect(index.files).toEqual([renamed, vue].sort())
    expect(index.packages.find((pkg) => pkg.name === 'pinia')!.entries).toEqual({ pinia: renamed })
    expect(index.packages[0]).not.toHaveProperty('pins')
    expect(result.pinned).toBe(2)
  })

  it("a package's own modules import each other by file; one package pins another's subpath", async () => {
    const react = sharedPackage('react', '19', {
      react: 'export const createElement = () => {}\n',
      'react/jsx-runtime': 'import { createElement } from "./index-Rr00Rr00.js"\nexport const jsx = createElement\n',
    })
    // What Rolldown writes: the entries of one build import each other by file name
    fs.renameSync(at(`_shared/${react.react}`), at('_shared/react@19/index-Rr00Rr00.js'))
    const manifest = packageManifest('react@19')
    manifest.entries.react = 'react@19/index-Rr00Rr00.js'
    manifest.files[0] = 'react@19/index-Rr00Rr00.js'
    write('_shared/react@19/mariner-package.json', manifest)
    sharedPackage('react-dom', '19', {
      'react-dom': 'import { createElement } from "/_shared/react@19/index.js"\nexport const render = createElement\n',
    })
    app(
      'app1',
      'import { jsx } from "/_shared/react@19/jsx-runtime.js"\nimport { render } from "/_shared/react-dom@19/index.js"\nexport const navigator = [jsx, render]\n',
    )

    const result = await linkDist({ distRoot: dist })

    expect(read(`_shared/${react['react/jsx-runtime']}`)).toContain('from "./index-Rr00Rr00.js"')
    expect(read(`_shared/${packageManifest('react-dom@19').entries['react-dom']}`)).toContain(
      'from "/_shared/react@19/index-Rr00Rr00.js"',
    )
    expect(read('app1/navigator.js')).toContain(`from "/_shared/${react['react/jsx-runtime']}"`)
    expect(result.changed).not.toContain(`_shared/${react['react/jsx-runtime']}`)
  })

  it("links a shared fleet's chunks, which several apps list, and keeps relative imports relative", async () => {
    const vue = sharedPackage('vue', '3', { vue: VUE }).vue
    const common = 'import { ref } from "/_shared/vue@3/index.js"\nexport const common = ref(1)\n'
    const chunk = `../chunks/${hashed('common', common)}`
    app('app1', `import { common } from "${chunk}"\nexport const navigator = common\n`, { chunks: { [chunk]: common } })
    app('app2', `import { common } from "${chunk}"\nexport const navigator = common\n`, { chunks: { [chunk]: common } })

    const result = await linkDist({ distRoot: dist })

    const linkedChunk = common.replace('/_shared/vue@3/index.js', `/_shared/${vue}`)
    const renamed = `../chunks/${hashed('common', linkedChunk)}`
    expect(read(`chunks/${path.basename(renamed)}`)).toBe(linkedChunk)
    expect(exists(`chunks/${path.basename(chunk)}`)).toBe(false)
    for (const name of ['app1', 'app2']) {
      expect(read(`${name}/navigator.js`)).toContain(`from "${renamed}"`)
      const manifest = appManifest(name)
      expect(manifest.files).toEqual([renamed])
      expect(manifest.integrity[renamed]).toBe(subresourceIntegrity(linkedChunk))
      expect(manifest.integrity[chunk]).toBeUndefined()
      expect(manifest.pins).toEqual({ '/_shared/vue@3/index.js': `/_shared/${vue}` })
    }
    expect(result.pinned).toBe(1)
  })

  it("follows a renamed chunk in Vite's preload list, its sourcemap and Vite's manifest", async () => {
    const vue = sharedPackage('vue', '3', { vue: VUE }).vue
    const lazy = 'import { ref } from "/_shared/vue@3/index.js"\nexport const lazy = ref(2)\n'
    const lazyFile = hashed('lazy', lazy)
    const lazyWithMap = `${lazy}//# sourceMappingURL=${lazyFile}.map\n`
    const code = [
      `const __vite__mapDeps = (i, m = __vite__mapDeps, d = (m.f || (m.f = ["./${lazyFile}", "./lazy.css"]))) => i.map((i) => d[i])`,
      `export const navigator = () => import("./${lazyFile}")`,
      '',
    ].join('\n')
    app('app1', code, { chunks: { [lazyFile]: lazyWithMap } })
    write(`app1/${lazyFile}.map`, { version: 3, file: lazyFile, mappings: '' })
    write('app1/.vite/manifest.json', { 'lazy.ts': { file: lazyFile }, 'navigator.ts': { file: 'navigator.js' } })

    await linkDist({ distRoot: dist })

    const linkedLazy = lazy.replace('/_shared/vue@3/index.js', `/_shared/${vue}`)
    // Hashed without the sourcemap comment (it names the file)
    const renamed = hashed('lazy', `${linkedLazy}//# sourceMappingURL=${lazyFile}.map\n`)
    const navigator = read('app1/navigator.js')
    expect(navigator).toContain(`["./${renamed}", "./lazy.css"]`)
    expect(navigator).toContain(`import("./${renamed}")`)
    expect(read(`app1/${renamed}`)).toBe(`${linkedLazy}//# sourceMappingURL=${renamed}.map\n`)
    expect(json<{ file: string }>(`app1/${renamed}.map`).file).toBe(renamed)
    // The renamed module's old file and map go (never served)
    expect(exists(`app1/${lazyFile}`) || exists(`app1/${lazyFile}.map`)).toBe(false)
    expect(json<Record<string, { file: string }>>('app1/.vite/manifest.json')).toEqual({
      'lazy.ts': { file: renamed },
      'navigator.ts': { file: 'navigator.js' },
    })
  })

  it('moves the mappings after a rewritten import, in a map file and in an inline map', async () => {
    const vue = sharedPackage('vue', '3', { vue: VUE }).vue
    // Minified: the import and the code after it on one line; `r(2)` comes from line 2, column 0 of lazy.ts
    const lazy = 'import{ref as r}from"/_shared/vue@3/index.js";export const lazy=r(2)'
    const lazyFile = hashed('lazy', lazy)
    const mappingAt = (code: string, token: string) =>
      mapGeneratedColumns('AAAA,CACA', (_line, column) => (column === 1 ? code.indexOf(token) : column))
    const sourceMap = (code: string, file: string): RawSourceMap => ({
      version: 3,
      file,
      sources: ['../src/lazy.ts'],
      names: [],
      mappings: mappingAt(code, 'r(2)'),
    })
    const inline = (map: RawSourceMap) =>
      `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`
    const navigator = 'import{ref as r}from"/_shared/vue@3/index.js";export const navigator=r(1)'
    const navigatorMap = { ...sourceMap(navigator, 'navigator.js'), mappings: mappingAt(navigator, 'r(1)') }
    app('app1', `${navigator}\n${inline(navigatorMap)}\n`, {
      chunks: { [lazyFile]: `${lazy}\n//# sourceMappingURL=${lazyFile}.map\n` },
    })
    write(`app1/${lazyFile}.map`, sourceMap(lazy, lazyFile))

    await linkDist({ distRoot: dist })

    // The mapping is at the token's new column: there it maps to its source, just before it not yet
    const origin = (code: string, map: RawSourceMap, token: string) => {
      const at = (column: number) => {
        const entry = new SourceMap(map as never).findEntry(0, column)
        return 'originalLine' in entry ? [entry.originalLine, entry.originalColumn] : undefined
      }
      expect(at(code.indexOf(token) - 1)).toEqual([0, 0])
      return at(code.indexOf(token))
    }
    const renamed = hashed('lazy', lazy.replace('/_shared/vue@3/index.js', `/_shared/${vue}`))
    const linkedLazy = read(`app1/${renamed}`)
    expect(linkedLazy).toContain(`from"/_shared/${vue}";export const lazy=r(2)`)
    const lazyMap = json<RawSourceMap>(`app1/${renamed}.map`)
    expect(lazyMap.file).toBe(renamed)
    expect(lazyMap.sources).toEqual(['../src/lazy.ts'])
    expect(origin(linkedLazy, lazyMap, 'r(2)')).toEqual([1, 0])

    // navigator.js keeps its name and its inline map, which follows the code; its integrity is of those bytes
    const linkedNavigator = read('app1/navigator.js')
    expect(linkedNavigator).toContain(`from"/_shared/${vue}";export const navigator=r(1)`)
    const map = inlineSourceMap(linkedNavigator)!
    expect(map.file).toBe('navigator.js')
    expect(origin(linkedNavigator, map, 'r(1)')).toEqual([1, 0])
    expect(appManifest('app1').integrity['navigator.js']).toBe(subresourceIntegrity(linkedNavigator))
  })

  it('hashes modules of one build that import each other together, and links them to nothing new again', async () => {
    const vue = sharedPackage('vue', '3', { vue: VUE }).vue
    const a =
      'import { b } from "./b-Bb00Bb00.js"\nimport { ref } from "/_shared/vue@3/index.js"\nexport const a = () => [b, ref]\n'
    const b = 'import { a } from "./a-Aa00Aa00.js"\nexport const b = () => a\n'
    app('app1', 'import { a } from "./a-Aa00Aa00.js"\nexport const navigator = a\n', {
      chunks: { 'a-Aa00Aa00.js': a, 'b-Bb00Bb00.js': b },
    })

    const result = await linkDist({ distRoot: dist })

    const files = appManifest('app1').files
    expect(files).toHaveLength(2)
    const [newA, newB] = files
    expect(newA).toMatch(/^a-[\w-]{8}\.js$/)
    expect(newB).toMatch(/^b-[\w-]{8}\.js$/)
    expect(newA).not.toBe('a-Aa00Aa00.js')
    expect(newB).not.toBe('b-Bb00Bb00.js')
    expect(read(`app1/${newA}`)).toBe(
      `import { b } from "./${newB}"\nimport { ref } from "/_shared/${vue}"\nexport const a = () => [b, ref]\n`,
    )
    expect(read(`app1/${newB}`)).toBe(`import { a } from "./${newA}"\nexport const b = () => a\n`)
    expect(read('app1/navigator.js')).toContain(`from "./${newA}"`)
    expect(result.cycles).toEqual([]) // a cycle inside one build is no problem
    expect((await linkDist({ distRoot: dist })).changed).toEqual([])
  })

  it('keeps the pointer on imports between shared packages that import each other, and writes that pointer', async () => {
    const one = sharedPackage('one', '1', {
      one: 'import { two } from "/_shared/two@1/index.js"\nexport const one = 1\n',
    })
    const two = sharedPackage('two', '1', {
      two: 'import { one } from "/_shared/one@1/index.js"\nexport const two = 2\nexport default two\n',
    })
    app('app1', 'import { one } from "/_shared/one@1/index.js"\nexport const navigator = one\n')

    const result = await linkDist({ distRoot: dist })

    expect(result.cycles).toEqual([['one@1', 'two@1']])
    expect(result.pointersWritten).toEqual(['_shared/one@1/index.js', '_shared/two@1/index.js'])
    expect(read('_shared/one@1/index.js')).toBe(createPointerSource(path.basename(one.one), []))
    expect(read('_shared/two@1/index.js')).toBe(createPointerSource(path.basename(two.two), ['default']))
    expect(read(`_shared/${one.one}`)).toContain('"/_shared/two@1/index.js"')
    expect(packageManifest('one@1').pointers).toEqual({ one: 'one@1/index.js' })
    // The app is outside the cycle: it imports the hashed module
    expect(read('app1/navigator.js')).toContain(`from "/_shared/${one.one}"`)
    expect(linkWarnings(result)).toEqual(['one@1, two@1 import each other: those imports keep the pointer URL'])
    expect(linkProblems(result)).toEqual([])
    expect((await linkDist({ distRoot: dist })).changed).toEqual([])
  })

  it('reports what the dir does not have, and leaves those imports as they are', async () => {
    sharedPackage('vue', '3', { vue: VUE })
    const code = [
      'import { a } from "/_shared/pinia@3/index.js"',
      'import { b } from "/_shared/vue@3/server-renderer.js"',
      'export const navigator = [a, b]',
      '',
    ].join('\n')
    app('app1', code, { navigators: ['gone'], files: ['lost-Ll00Ll00.js'] })

    const result = await linkDist({ distRoot: dist })

    expect(read('app1/navigator.js')).toBe(code)
    expect(result).toMatchObject({
      missingShared: { 'pinia@3': ['app1'], 'vue@3/server-renderer.js': ['app1'] },
      missingNavigators: { gone: ['app1'] },
      missingFiles: ['app1/lost-Ll00Ll00.js'],
      missingFileOwners: { 'app1/lost-Ll00Ll00.js': ['app1'] },
    })
    expect(linkProblems(result)).toEqual([
      'navigator "gone" is imported by app1 but is not in the dist dir',
      'shared "pinia@3" is loaded by app1 but is not in the shared dir',
      'shared "vue@3/server-renderer.js" is loaded by app1 but is not in the shared dir',
      'app1/lost-Ll00Ll00.js is listed in a manifest but is not in the dist dir',
    ])
  })

  it('links a linked dir to nothing new, and again after a package was rebuilt', async () => {
    const vue = sharedPackage('vue', '3', { vue: VUE }).vue
    sharedPackage('pinia', '3', { pinia: PINIA })
    app('app1', 'import { defineStore } from "/_shared/pinia@3/index.js"\nexport const navigator = defineStore\n')
    await linkDist({ distRoot: dist })
    const linked = snapshot()

    const again = await linkDist({ distRoot: dist })
    expect(again.changed).toEqual([])
    expect(again.renamed).toEqual({})
    expect(snapshot()).toEqual(linked)

    // vue is rebuilt (a new version on its line): pinia and app1 must load the new one
    fs.rmSync(at(`_shared/${vue}`))
    const newVue = sharedPackage('vue', '3', { vue: `${VUE}export const version = '3.6'\n` }).vue
    await indexSharedDir(dist)
    const relinked = await linkDist({ distRoot: dist })

    const pinia = entryUrl('pinia@3', 'pinia')
    expect(read(pinia.slice(1))).toContain(`from "/_shared/${newVue}"`)
    expect(read('app1/navigator.js')).toContain(`from "${pinia}"`)
    expect(relinked.changed).toHaveLength(2)
    expect(packageManifest('pinia@3').pins).toEqual({ '/_shared/vue@3/index.js': `/_shared/${newVue}` })
    expect(linkProblems(relinked)).toEqual([])
  })

  it('writes nothing in a dry run', async () => {
    sharedPackage('vue', '3', { vue: VUE })
    sharedPackage('pinia', '3', { pinia: PINIA })
    app('app1', 'import { defineStore } from "/_shared/pinia@3/index.js"\nexport const navigator = defineStore\n')
    const before = snapshot()

    const result = await linkDist({ distRoot: dist, dryRun: true })

    expect(result.changed).toHaveLength(2)
    expect(Object.keys(result.renamed)).toHaveLength(1)
    expect(snapshot()).toEqual(before)
  })

  it('removes the pointers and the import map an --import-map build left', async () => {
    const vue = sharedPackage('vue', '3', { vue: VUE }, { links: 'pointer' }).vue
    app('app1', 'import { ref } from "/_shared/vue@3/index.js"\nexport const navigator = ref\n', { links: 'pointer' })
    write('importmap.json', { imports: {} })
    write('importmap.js', '// Generated by Mariner: adds the import map to this page.')
    await indexSharedDir(dist)

    const result = await linkDist({ distRoot: dist })

    expect(result.pointersRemoved).toEqual(['_shared/vue@3/index.js'])
    expect(result.removedImportMap).toBe(true)
    expect(exists('_shared/vue@3/index.js')).toBe(false)
    expect(exists('importmap.json') || exists('importmap.js')).toBe(false)
    expect(packageManifest('vue@3')).toMatchObject({ pointers: {}, links: 'pinned' })
    // An app built with --import-map keeps its layout (a pointer and its hashed module), linked
    const manifest = appManifest('app1')
    expect(read(`app1/${manifest.entry}`)).toContain(`from "/_shared/${vue}"`)
    expect(read('app1/navigator.js')).toBe(createPointerSource(manifest.entry, ['navigator']))
    expect(manifest).toMatchObject({ pointer: 'navigator.js', links: 'pinned', files: [manifest.entry] })
    expect(linkWarnings(result)).toEqual([
      'replaced the import map an --import-map build left (importmap.json, importmap.js) with the names-only importmap.js: it no longer matched the code',
    ])
  })

  it("keeps a linked dir's names-only importmap.js: it is the dir's own map", async () => {
    sharedPackage('vue', '3', { vue: VUE })
    app('app1', 'import { ref } from "/_shared/vue@3/index.js"\nexport const navigator = ref\n')
    await indexSharedDir(dist)
    await writeNamesOnlyImportMap(dist)

    const result = await linkDist({ distRoot: dist })

    expect(result.removedImportMap).toBe(false)
    expect(exists('importmap.js')).toBe(true)
    expect(fullImportMapFiles(dist)).toEqual([])
    // An importmap.json beside it is a full map's: it goes
    write('importmap.json', { imports: {} })
    expect(fullImportMapFiles(dist)).toEqual([at('importmap.json')])
    expect((await linkDist({ distRoot: dist })).removedImportMap).toBe(true)
    expect(exists('importmap.json')).toBe(false)
  })

  it("ignores a pointer another build left that names a module the dir's manifest replaced", async () => {
    // Merged: job A's --import-map build left vue@3/index.js → index-[A].js; job B's manifest names index-[B].js
    const vue = sharedPackage('vue', '3', { vue: VUE }).vue
    write('_shared/vue@3/index.js', createPointerSource('index-Aa00Aa00.js', ['default']))
    write('_shared/vue@3/index-Aa00Aa00.js', `${VUE}// job A\n`)
    app('app1', 'import { ref } from "/_shared/vue@3/index.js"\nexport const navigator = ref\n')

    const result = await linkDist({ distRoot: dist })

    expect(linkProblems(result)).toEqual([])
    expect(result.pointersRemoved).toEqual(['_shared/vue@3/index.js'])
    expect(read('app1/navigator.js')).toContain(`from "/_shared/${vue}"`)
    expect(exists('_shared/vue@3/index.js')).toBe(false)
  })

  it('links the releases the dir keeps with it, and rewrites their records', async () => {
    sharedPackage('vue', '3', { vue: VUE })
    app('app1', 'import { ref } from "/_shared/vue@3/index.js"\nexport const navigator = ref\n')
    await indexSharedDir(dist)
    await linkDist({ distRoot: dist })
    // Release v1 is a copy of the linked navigator.js, under its content hash, with its record
    const code = read('app1/navigator.js')
    const entry = hashed('navigator', code)
    write(`app1/${entry}`, code)
    const live = appManifest('app1')
    write('_releases/app1/v1/release.json', {
      version: 1,
      app: 'app1',
      id: 'v1',
      at: '2026-12-01T00:00:00.000Z',
      manifest: {
        ...live,
        entry,
        files: [entry],
        integrity: { [entry]: subresourceIntegrity(code) },
        ssr: { server: 'server-Ss00Ss00.mjs', prerendered: [{ name: 'default' }] },
      },
    })
    // Its prerendered HTML names its module
    write('_releases/app1/v1/prerendered/default.json', {
      islands: [{ app: 'app1', html: '<p>one</p>', attributes: { src: `/app1/${entry}`, ssr: '' }, ms: 0 }],
    })
    write(
      '_releases/app1/v1/prerendered/default.html',
      `<mariner-island name="app1" src="/app1/${entry}" ssr><p>one</p></mariner-island>\n`,
    )
    // An older release whose package the dir no longer has: its import stays, and is no problem of the dir's
    const gone = 'import "/_shared/gone@1/index-Gg00Gg00.js"\nexport const navigator = 0\n'
    const goneEntry = hashed('navigator', gone)
    write(`app1/${goneEntry}`, gone)
    write('_releases/app1/v0/release.json', {
      version: 1,
      app: 'app1',
      id: 'v0',
      at: '2026-11-01T00:00:00.000Z',
      manifest: { ...live, entry: goneEntry, files: [goneEntry], integrity: {}, pins: {} },
    })

    // vue is rebuilt (its old module stays, as a build leaves it): the live app and release v1 load the new one
    const newVue = sharedPackage('vue', '3', { vue: `${VUE}export const version = '3.6'\n` }).vue
    await indexSharedDir(dist)
    // Release v1's module was served (a page may still load it)
    const result = await linkDist({ distRoot: dist, served: new Set([`app1/${entry}`]) })

    expect(result.releases).toEqual(['app1@v0', 'app1@v1'])
    expect(linkProblems(result)).toEqual([])
    expect(result.missingShared).toEqual({})
    const record = json<{ manifest: AppManifest }>('_releases/app1/v1/release.json').manifest
    expect(record.entry).not.toBe(entry)
    expect(result.renamed[`app1/${entry}`]).toBe(`app1/${record.entry}`)
    expect(read(`app1/${record.entry}`)).toContain(`from "/_shared/${newVue}"`)
    expect(record).toMatchObject({ files: [record.entry], pins: { '/_shared/vue@3/index.js': `/_shared/${newVue}` } })
    expect(record.integrity[record.entry]).toBe(subresourceIntegrity(read(`app1/${record.entry}`)))
    expect(read('_releases/app1/v1/prerendered/default.html')).toBe(
      `<mariner-island name="app1" src="/app1/${record.entry}" ssr><p>one</p></mariner-island>\n`,
    )
    expect(read('_releases/app1/v1/prerendered/default.json')).toContain(`"src": "/app1/${record.entry}"`)
    // The old module stays (served: a page may still load it; a prune takes it), and so does v0's import
    expect(exists(`app1/${entry}`)).toBe(true)
    expect(read(`app1/${goneEntry}`)).toBe(gone)
    expect(json<{ manifest: AppManifest }>('_releases/app1/v0/release.json').manifest.entry).toBe(goneEntry)
  })

  it("leaves an ssr app's server module and its CSS file alone, live and in a release: no browser loads them", async () => {
    sharedPackage('vue', '3', { vue: VUE })
    // A server module bundles everything; one that names a shared URL anyway is still never linked
    const server = 'const lazy = () => import("/_shared/vue@3/index.js")\nexport const navigator = { lazy }\n'
    const serverFile = hashed('server', server)
    app('app1', 'import { ref } from "/_shared/vue@3/index.js"\nexport const navigator = ref\n', {
      chunks: { [serverFile]: server },
      files: ['style-Ss00Ss00.css'],
    })
    write('app1/style-Ss00Ss00.css', '.a{}')
    const live = appManifest('app1')
    write('app1/mariner-manifest.json', { ...live, ssr: { server: serverFile, css: ['style-Ss00Ss00.css'] } })
    write('_releases/app1/v1/release.json', {
      version: 1,
      app: 'app1',
      id: 'v1',
      at: '2026-12-01T00:00:00.000Z',
      manifest: { ...live, ssr: { server: serverFile, css: ['style-Ss00Ss00.css'] } },
    })
    await indexSharedDir(dist)

    const result = await linkDist({ distRoot: dist })

    expect(result.changed).toEqual(['app1/navigator.js'])
    expect(result.renamed).toEqual({})
    expect(read(`app1/${serverFile}`)).toBe(server)
    expect(appManifest('app1')).toMatchObject({
      files: [serverFile, 'style-Ss00Ss00.css'],
      ssr: { server: serverFile },
    })
    expect(json<{ manifest: AppManifest }>('_releases/app1/v1/release.json').manifest.ssr!.server).toBe(serverFile)
  })

  it('reads URLs under the root base', async () => {
    const vue = sharedPackage('vue', '3', { vue: VUE }).vue
    app('app1', 'import { ref } from "/mfe/_shared/vue@3/index.js"\nexport const navigator = ref\n')

    const result = await linkDist({ distRoot: dist, rootBase: 'mfe' })

    expect(read('app1/navigator.js')).toContain(`from "/mfe/_shared/${vue}"`)
    expect(appManifest('app1').pins).toEqual({ '/mfe/_shared/vue@3/index.js': `/mfe/_shared/${vue}` })
    expect(result.pinned).toBe(1)
  })

  it('reports imports outside the root base (a linked dir copied under another one) by their URL', async () => {
    const vue = sharedPackage('vue', '3', { vue: VUE }).vue
    sharedPackage('pinia', '3', { pinia: PINIA })
    app('app1', 'import { defineStore } from "/_shared/pinia@3/index.js"\nexport const navigator = defineStore\n')
    await linkDist({ distRoot: dist })
    const linked = snapshot()
    const pinia = entryUrl('pinia@3', 'pinia')

    // The same files, served at /mfe/ now: their imports still name /_shared/…
    const result = await linkDist({ distRoot: dist, rootBase: 'mfe' })

    expect(snapshot()).toEqual(linked)
    expect(result.missingShared).toEqual({})
    expect(result.base).toBe('/mfe/')
    expect(result.outsideBase).toEqual({ [`/_shared/${vue}`]: ['pinia@3'], [pinia]: ['app1'] })
    expect(linkProblems(result)).toEqual([
      `app1 loads ${pinia}, outside /mfe/, where this dist dir is served: it was built for another --rootBase (build it again with --rootBase mfe)`,
      `pinia@3 loads /_shared/${vue}, outside /mfe/, where this dist dir is served: it was built for another --rootBase (build it again with --rootBase mfe)`,
    ])
  })
})

describe('linkDist (pointer, --import-map)', () => {
  it('changes nothing in a fresh --import-map build', async () => {
    sharedPackage('vue', '3', { vue: VUE }, { links: 'pointer' })
    sharedPackage('pinia', '3', { pinia: PINIA }, { links: 'pointer' })
    app('app1', 'import { defineStore } from "/_shared/pinia@3/index.js"\nexport const navigator = defineStore\n', {
      links: 'pointer',
    })
    await indexSharedDir(dist)
    const before = snapshot()

    const result = await linkDist({ distRoot: dist, mode: 'pointer' })

    expect(result).toMatchObject({ mode: 'pointer', pinned: 0, changed: [], missingShared: {} })
    // Only the manifests' pins (none) are written
    const after = snapshot()
    for (const [file, content] of Object.entries(before)) {
      if (!file.endsWith('.json')) expect(after[file]).toBe(content)
    }
  })

  it('points what a pinned build pinned at the pointers again', async () => {
    const vue = sharedPackage('vue', '3', { vue: VUE }, { links: 'pointer' }).vue
    const pinnedPinia = PINIA.replace('/_shared/vue@3/index.js', `/_shared/${vue}`)
    sharedPackage(
      'pinia',
      '3',
      { pinia: pinnedPinia },
      { links: 'pointer', pins: { '/_shared/vue@3/index.js': `/_shared/${vue}` } },
    )
    const piniaEntry = packageManifest('pinia@3').entries.pinia
    app('app1', `import { defineStore } from "/_shared/${piniaEntry}"\nexport const navigator = defineStore\n`, {
      pins: { '/_shared/pinia@3/index.js': `/_shared/${piniaEntry}` },
    })

    const result = await linkDist({ distRoot: dist, mode: 'pointer' })

    const pinia = entryUrl('pinia@3', 'pinia')
    expect(result.changed).toEqual(['_shared/pinia@3/index.js', `_shared/${piniaEntry}`, 'app1/navigator.js'].sort())
    expect(result.renamed).toEqual({ [`_shared/${piniaEntry}`]: pinia.slice(1) })
    expect(read(pinia.slice(1))).toBe(PINIA)
    expect(read('_shared/pinia@3/index.js')).toBe(createPointerSource(path.basename(pinia), []))
    expect(read('app1/navigator.js')).toContain('from "/_shared/pinia@3/index.js"')
    expect(appManifest('app1')).toMatchObject({ links: 'pointer', pins: {} })
    expect(packageManifest('pinia@3')).toMatchObject({
      links: 'pointer',
      pins: {},
      pointers: { pinia: 'pinia@3/index.js' },
    })
  })
})

describe('linkModes', () => {
  it('lists the apps and packages by the mode their manifest records (none: pointer, as before linking)', () => {
    sharedPackage('vue', '3', { vue: VUE }, { links: 'pointer' })
    app('app1', 'export const navigator = 1\n')
    app('app2', 'export const navigator = 2\n', { links: 'pointer' })
    const manifest = appManifest('app2')
    delete manifest.links
    write('app2/mariner-manifest.json', manifest)

    expect(linkModes(dist)).toEqual({ pinned: ['app1'], pointer: ['app2', 'vue@3'] })
    expect(linkModes(path.join(dist, 'nothing'))).toEqual({ pinned: [], pointer: [] })
  })
})
