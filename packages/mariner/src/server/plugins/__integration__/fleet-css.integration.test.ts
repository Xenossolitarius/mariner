import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { SourceMap, type SourceMapping } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { build } from 'vite'
import { fleetCss } from '../fleet-css'

// A shared fleet built by a real Vite as `buildFleet` builds one, its modules then loaded in Node with a `document`
// that notes each `<style>`: what a page with these apps would get, in which order

let dir: string

const FILES: Record<string, string> = {
  // Both apps import card.js, then the two stylesheets: theme.css after card's own
  'one/navigator.js': [
    "import { card } from '../widgets/card.js'",
    "import '../widgets/theme.css'",
    "import './one.css'",
    'export const navigator = { name: `one ${card}` }',
    "export const panel = () => import('./panel.js')",
    "export const print = () => import('./print.css')",
  ].join('\n'),
  'one/one.css': '.one{color:red}',
  'one/panel.js': "import './panel.css'\nexport const open = () => 'the panel of one'",
  'one/panel.css': '.panel{color:red}',
  'one/print.css': '.print{color:red}',
  'two/navigator.js': [
    "import { card } from '../widgets/card.js'",
    "import '../widgets/theme.css'",
    "import './two.css'",
    'export const navigator = { name: `two ${card}` }',
  ].join('\n'),
  'two/two.css': '.two{color:red}',
  'three/navigator.js': "import '../widgets/theme.css'\nexport const navigator = { name: 'three' }",
  'plain/navigator.js': "export const navigator = { name: 'plain' }",
  'widgets/card.js': "import './card.css'\nexport const card = 'has the card'",
  'widgets/card.css': '.card{color:red}',
  'widgets/theme.css': '.theme{color:red}',
  'package.json': '{ "type": "module" }',
  // node page.mjs '{"dist", "apps": [], "lazy": ["one.panel"], "links": ["one"]}' → the page's styles
  'page.mjs': [
    'const { dist, apps, lazy = [], links = [] } = JSON.parse(process.argv[2])',
    'const styles = []',
    'globalThis.document = {',
    '  querySelector: (selector) =>',
    '    links.some((app) => selector.includes(`link[data-mariner-css="${app}"]`)) ? {} : null,',
    "  createElement: () => ({ text: '', setAttribute() {}, appendChild(node) { this.text += node } }),",
    '  createTextNode: (text) => text,',
    '  head: { appendChild: (style) => styles.push(style.text) },',
    '}',
    'const loaded = {}',
    'for (const app of apps) loaded[app] = await import(`${dist}/${app}/navigator.js`)',
    "for (const name of lazy) await loaded[name.split('.')[0]][name.split('.')[1]]()",
    'console.log(JSON.stringify(styles))',
  ].join('\n'),
}

type BuildOptions = { rendered?: string[]; edits?: Record<string, string>; sourcemap?: boolean | 'inline' }

const buildOnce = async (name: string, { rendered = [], edits = {}, sourcemap = false }: BuildOptions) => {
  const root = path.join(dir, name)
  for (const [file, text] of Object.entries({ ...FILES, ...edits })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  const css = fleetCss(rendered)
  const dist = path.join(root, 'dist')
  const apps = ['one', 'two', 'three', 'plain']
  await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    plugins: css.plugins,
    build: {
      outDir: dist,
      manifest: true,
      sourcemap,
      modulePreload: { polyfill: false },
      rolldownOptions: {
        input: Object.fromEntries(apps.map((app) => [`${app}/navigator`, path.join(root, app, 'navigator.js')])),
        preserveEntrySignatures: 'exports-only',
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: 'chunks/[name]-[hash].[ext]',
        },
      },
    },
  })
  const files = fs
    .readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dist, path.join(entry.parentPath, entry.name)))
    .toSorted()
  return {
    dist,
    files,
    css: css.api,
    read: (file: string) => fs.readFileSync(path.join(dist, file), 'utf8'),
    /** The chunk of this name */
    chunk: (chunk: string) => files.find((file) => file.startsWith(`chunks/${chunk}-`) && file.endsWith('.js'))!,
  }
}

type Built = Awaited<ReturnType<typeof buildOnce>>
const builds = new Map<string, Promise<Built>>()
/** The fleet built into a dir of this name, once */
const buildFleet = (name: string, options: BuildOptions = {}) => {
  const built = builds.get(name) ?? buildOnce(name, options)
  builds.set(name, built)
  return built
}

const classesIn = (css: string) => [...css.matchAll(/\.([\w-]+)(?=[{,])/g)].map(([, name]) => name).join()

/** The classes of each `<style>` a page with these apps gets, in order */
const stylesOf = ({ dist }: Built, apps: string[], page: { lazy?: string[]; links?: string[] } = {}) => {
  const script = path.join(path.dirname(dist), 'page.mjs')
  const output = execFileSync(process.execPath, [script, JSON.stringify({ dist, apps, ...page })], { encoding: 'utf8' })
  return (JSON.parse(output) as string[]).map(classesIn)
}

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-fleet-css-')))
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('fleetCss in Vite', () => {
  it('gives a page the styles of the apps it loads, once each, in the order of their imports', async () => {
    const built = await buildFleet('fleet')

    expect(stylesOf(built, ['one'])).toEqual(['card', 'theme', 'one'])
    expect(stylesOf(built, ['two'])).toEqual(['card', 'theme', 'two'])
    expect(stylesOf(built, ['three'])).toEqual(['theme'])
    expect(stylesOf(built, ['plain'])).toEqual([])
    expect(stylesOf(built, ['three', 'two', 'one'])).toEqual(['theme', 'card', 'two', 'one'])
    // No stylesheet is left for a <link>, and theme.css is a module of its own
    expect(built.files.filter((file) => file.endsWith('.css'))).toEqual([])
    expect(built.chunk('theme')).toMatch(/^chunks\/theme-[\w-]{8}\.js$/)
    for (const file of built.files) expect(built.read(file)).not.toContain('$vite$')
  })

  it('leaves a lazy chunk its CSS, and an import() of a stylesheet, until the app loads them', async () => {
    const built = await buildFleet('fleet')

    expect(stylesOf(built, ['one'], { lazy: ['one.panel', 'one.print', 'one.panel'] })).toEqual([
      ...['card', 'theme', 'one'],
      ...['panel', 'print'],
    ])
  })

  it("writes an ssr app's CSS as a file too, and adds none of it on a page that links the file", async () => {
    const built = await buildFleet('ssr', { rendered: ['one'] })

    const [file, ...others] = built.css.files('one')
    expect(file).toMatch(/^one\/style-[\w-]{8}\.css$/)
    expect(others).toEqual([])
    expect(classesIn(built.read(file))).toBe('card,theme,one,panel,print')
    expect(built.css.files('two')).toEqual([])
    expect(built.css.all()).toEqual([file])

    const lazy = ['one.panel', 'one.print']
    expect(stylesOf(built, ['one'], { lazy, links: ['one'] })).toEqual([])
    expect(stylesOf(built, ['one'])).toEqual(['card', 'theme', 'one'])
    // What the file lacks is still added
    expect(stylesOf(built, ['one', 'two'], { links: ['one'] })).toEqual(['two'])
  })

  it('gives each of two ssr apps its own file, and a chunk both load skips on either', async () => {
    const built = await buildFleet('ssr-two', { rendered: ['one', 'two', 'plain'] })

    expect(built.css.files('two').map((file) => classesIn(built.read(file)))).toEqual(['card,theme,two'])
    expect(stylesOf(built, ['one', 'two'], { links: ['two'] })).toEqual(['one'])
    expect(stylesOf(built, ['one', 'two'], { links: ['one'] })).toEqual(['two'])
    // No CSS, no file
    expect(built.css.files('plain')).toEqual([])
  })

  it('names a chunk anew when its CSS changes, or which pages it skips on', async () => {
    const built = await buildFleet('fleet')
    const edited = await buildFleet('edited', {
      edits: { 'widgets/card.css': '.card{color:blue}', 'widgets/theme.css': '.theme{color:blue}' },
    })
    const rendered = await buildFleet('ssr', { rendered: ['one'] })

    for (const name of ['card', 'theme']) {
      expect(edited.chunk(name)).not.toBe(built.chunk(name))
      expect(rendered.chunk(name)).not.toBe(built.chunk(name))
    }
    expect(edited.chunk('print')).toBe(built.chunk('print'))
  })

  it.each([true, 'inline'] as const)('keeps the sourcemaps right (sourcemap: %s)', async (sourcemap) => {
    const built = await buildFleet(`maps-${sourcemap}`, { sourcemap })

    for (const [file, text, source] of [
      ['one/navigator.js', '`one ', 'one/navigator.js'],
      [built.chunk('card'), '`has the card`', 'widgets/card.js'],
      [built.chunk('panel'), '`the panel of one`', 'one/panel.js'],
    ]) {
      const code = built.read(file)
      const inline = /sourceMappingURL=data:application\/json;[^,]*base64,(\S+)/.exec(code)?.[1]
      expect(!!inline).toBe(sourcemap === 'inline')
      const map = JSON.parse(inline ? Buffer.from(inline, 'base64').toString() : built.read(`${file}.map`))
      const lines = code.split('\n')
      const line = lines.findIndex((each) => each.includes(text))
      const entry = new SourceMap(map).findEntry(line, lines[line].indexOf(text)) as SourceMapping
      expect(entry.originalSource).toMatch(new RegExp(`(^|/)${source}$`))
      const original = FILES[source].split('\n')[entry.originalLine]
      expect(original).toContain(text.replaceAll('`', '').trim())
    }
    // A stylesheet's module has no code of the app's to map
    expect(built.files).not.toContain(`${built.chunk('theme')}.map`)
  })
})
