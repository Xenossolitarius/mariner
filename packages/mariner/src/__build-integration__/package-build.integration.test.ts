import { describe, it, expect, beforeAll } from 'vitest'
import { execFileSync, execSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { minifySync } from 'rolldown/utils'

// Tests the unbuild output: file structure, sizes, exports, types, and CLI bundle.
// Rebuilds the package before running.

const pkgDir = path.resolve(__dirname, '../..')
const distDir = path.join(pkgDir, 'dist')

function fileSize(filePath: string): number {
  return fs.statSync(path.join(distDir, filePath)).size
}

function fileExists(filePath: string): boolean {
  return fs.existsSync(path.join(distDir, filePath))
}

function fileContent(filePath: string): string {
  return fs.readFileSync(path.join(distDir, filePath), 'utf-8')
}

function getDirSize(dirPath: string): number {
  let size = 0
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name)
    size += entry.isDirectory() ? getDirSize(full) : fs.statSync(full).size
  }
  return size
}

/** The files a dist module imports (relative specifiers only), statically or with import() */
function relativeImports(file: string): { static: string[]; dynamic: string[] } {
  const code = fileContent(file)
  const resolve = (specifier: string) =>
    path.relative(distDir, path.resolve(path.dirname(path.join(distDir, file)), specifier))
  return {
    static: [...code.matchAll(/^import\s[^;]*?from\s*["'](\.[^"']+)["']/gm)].map((match) => resolve(match[1])),
    dynamic: [...code.matchAll(/import\(\s*["'](\.[^"']+)["']\s*\)/g)].map((match) => resolve(match[1])),
  }
}

/** The packages a dist module imports statically (bare specifiers: externals and `node:` modules) */
function packageImports(file: string): string[] {
  const code = fileContent(file)
  return [...code.matchAll(/^import\s(?:[^;]*?from\s*)?["']([^."'][^"']*)["']/gm)].map((match) => match[1])
}

/** Every dist file a module loads at startup (its static imports, transitively), itself included */
function staticGraph(entry: string): string[] {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const imported of relativeImports(file).static) visit(imported)
  }
  visit(entry)
  return [...seen]
}

/** Every dist file a module may load (its static and dynamic imports, transitively), itself included */
function fullGraph(entry: string): string[] {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const { static: imported, dynamic } = relativeImports(file)
    for (const next of [...imported, ...dynamic]) visit(next)
  }
  visit(entry)
  return [...seen]
}

/** The dist chunk whose code contains `marker` */
function chunkWith(marker: string): string {
  const chunks = fs.readdirSync(path.join(distDir, '_chunks')).filter((name) => name.endsWith('.mjs'))
  const found = chunks.find((name) => fileContent(`_chunks/${name}`).includes(marker))
  if (!found) throw new Error(`no chunk contains ${marker}`)
  return `_chunks/${found}`
}

function formatKB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`
}

beforeAll(() => {
  execSync('pnpm build', { cwd: pkgDir, stdio: 'pipe', timeout: 30000 })
}, 30000)

describe('package build — file structure', () => {
  it('produces all expected library entry files', () => {
    expect(fileExists('index.mjs')).toBe(true)
    expect(fileExists('index.d.mts')).toBe(true)
    expect(fileExists('index.d.mts')).toBe(true)
  })

  it('produces navigator entry files', () => {
    expect(fileExists('navigator/index.mjs')).toBe(true)
    expect(fileExists('navigator/index.d.mts')).toBe(true)
  })

  it('produces the framework adapters as entries of their own (mariner-fe/navigator/vue, /react)', () => {
    for (const adapter of ['vue', 'react']) {
      expect(fileExists(`navigator/${adapter}.mjs`), adapter).toBe(true)
      expect(fileExists(`navigator/${adapter}.d.mts`), adapter).toBe(true)
    }
  })

  it('produces the <mariner-island> runtime entry (mariner-fe/island)', () => {
    expect(fileExists('island/index.mjs')).toBe(true)
    expect(fileExists('island/index.d.mts')).toBe(true)
  })

  it('produces Lighthouse: the core (mariner-fe/lighthouse) and its bindings (/vue, /react)', () => {
    for (const entry of ['index', 'vue', 'react']) {
      expect(fileExists(`lighthouse/${entry}.mjs`), entry).toBe(true)
      expect(fileExists(`lighthouse/${entry}.d.mts`), entry).toBe(true)
    }
  })

  it('produces plugins entry files', () => {
    expect(fileExists('server/plugins/index.mjs')).toBe(true)
    expect(fileExists('server/plugins/index.d.mts')).toBe(true)
    expect(fileExists('server/plugins/index.d.mts')).toBe(true)
  })

  it('produces the serve handler (mariner-fe/server) and the Nitro module (mariner-fe/nitro, experimental)', () => {
    for (const file of ['server/index.mjs', 'server/index.d.mts', 'nitro/index.mjs', 'nitro/index.d.mts']) {
      expect(fileExists(file), file).toBe(true)
    }
    // What the module's virtual modules import into a server build, by path
    expect(fileExists('nitro/runtime.mjs')).toBe(true)
    expect(fileExists('nitro/preview.mjs')).toBe(true)
  })

  it('produces CLI bundle', () => {
    expect(fileExists('cli/index.mjs')).toBe(true)
  })

  it('produces worker files without types', () => {
    expect(fileExists('server/build/worker.mjs')).toBe(true)
    expect(fileExists('server/generate-types/worker.mjs')).toBe(true)

    // Workers should NOT have declaration files
    expect(fileExists('server/build/worker.d.ts')).toBe(false)
    expect(fileExists('server/build/worker.d.mts')).toBe(false)
    expect(fileExists('server/generate-types/worker.d.ts')).toBe(false)
    expect(fileExists('server/generate-types/worker.d.mts')).toBe(false)
  })

  it('CLI bundle has no declaration files', () => {
    expect(fileExists('cli/index.d.mts')).toBe(false)
    expect(fileExists('cli/index.d.mts')).toBe(false)
  })

  it('bin/index.mjs exists', () => {
    expect(fs.existsSync(path.join(pkgDir, 'bin/index.mjs'))).toBe(true)
  })
})

describe('package build — bundle sizes', () => {
  it('library dist size under 100 KB (excludes CLI and workers)', () => {
    const libSize =
      fileSize('index.mjs') +
      fileSize('index.d.mts') +
      fileSize('navigator/index.mjs') +
      fileSize('navigator/index.d.mts') +
      fileSize('server/plugins/index.mjs') +
      fileSize('server/plugins/index.d.mts')
    const total = getDirSize(distDir)
    console.log(`    📦 Library entries: ${formatKB(libSize)}`)
    console.log(`    📦 Total dist (with CLI + workers): ${formatKB(total)}`)
    expect(libSize).toBeLessThan(100 * 1024)
  })

  it('library entries are small (externalized deps)', () => {
    const indexSize = fileSize('index.mjs')
    const navSize = fileSize('navigator/index.mjs')
    const pluginsSize = fileSize('server/plugins/index.mjs')

    console.log(`    📄 index.mjs: ${formatKB(indexSize)}`)
    console.log(`    📄 navigator/index.mjs: ${formatKB(navSize)}`)
    console.log(`    📄 plugins/index.mjs: ${formatKB(pluginsSize)}`)

    expect(indexSize, 'index.mjs').toBeLessThan(10 * 1024)
    expect(navSize, 'navigator should be tiny').toBeLessThan(2 * 1024)
    expect(pluginsSize, 'plugins').toBeLessThan(10 * 1024)
  })

  it('CLI bundle is self-contained but reasonable', () => {
    const size = fileSize('cli/index.mjs')
    console.log(`    📄 cli/index.mjs: ${formatKB(size)}`)
    // First-party code only: bundled libraries go to _chunks/libs/. ~38 KB: the commands' options and
    // the guided flow. The dev, build and serve servers (with Vite), the dev console, the build and
    // generate task lists and shell completion are chunks the commands load when they run (see below)
    expect(size).toBeLessThan(80 * 1024)
    expect(size).toBeGreaterThan(10 * 1024) // should have real code
  })

  it("the CLI's own code loaded at startup stays small; the progress printers, completion, create and doctor load on demand", () => {
    const graph = staticGraph('cli/index.mjs')
    const firstParty = graph.filter((file) => !file.startsWith('_chunks/libs/'))
    const size = firstParty.reduce((sum, file) => sum + fileSize(file), 0)
    console.log(`    📄 CLI first-party code at startup: ${formatKB(size)} (${firstParty.join(', ')})`)
    // ~91 KB: cli/index.mjs, plus the UI, messages, prompts and discovery's parts Rolldown puts in chunks
    // it shares with the lazy ones
    expect(size).toBeLessThan(120 * 1024)

    const lazy = {
      'build task list': chunkWith('createBuildPrinter'),
      'generate task list': chunkWith('createGeneratePrinter'),
      'shell completion': chunkWith('completionTree'),
      'sail create': chunkWith('readCreateContext'),
      'sail doctor': chunkWith('readDoctorWorkspace'),
    }
    const { dynamic } = relativeImports('cli/index.mjs')
    for (const [what, chunk] of Object.entries(lazy)) {
      expect(graph, what).not.toContain(chunk)
      expect(dynamic, what).toContain(chunk)
    }
    // @bomb.sh/tab is bundled, and only the completion chunk loads it
    const tab = staticGraph(lazy['shell completion']).filter((file) => file.startsWith('_chunks/libs/@bomb.sh/'))
    expect(tab.length).toBeGreaterThan(0)
    for (const file of tab) expect(graph).not.toContain(file)
  })

  it('the CLI starts without Vite or Rolldown: the commands load them when they run (completion runs on every Tab)', () => {
    const packages = new Set(staticGraph('cli/index.mjs').flatMap(packageImports))
    console.log(`    📄 CLI startup imports: ${[...packages].filter((name) => !name.startsWith('node:')).join(', ')}`)
    for (const heavy of ['vite', 'rolldown', 'rolldown/utils', 'rolldown-plugin-dts', 'typescript']) {
      expect(packages, heavy).not.toContain(heavy)
    }
    // The dev, build and serve servers and discovery are chunks the commands import when they run
    const graph = staticGraph('cli/index.mjs')
    for (const marker of ['createDevServer', 'createBuildServer', 'createServeServer', 'getMarinerSetup']) {
      expect(graph, marker).not.toContain(chunkWith(`const ${marker} =`))
    }
  })

  it('workers are small', () => {
    const buildWorker = fileSize('server/build/worker.mjs')
    const typesWorker = fileSize('server/generate-types/worker.mjs')

    console.log(`    📄 build/worker.mjs: ${formatKB(buildWorker)}`)
    console.log(`    📄 generate-types/worker.mjs: ${formatKB(typesWorker)}`)

    // The build worker holds the build plugins: navigators, cargo, assets, output hashing, the imports each
    // app makes of the others (sail check), the CSS injection with the page's CSP nonce, shared
    // dependency resolution and Lighthouse's per-app facade and usage plugin (~38 KB)
    expect(buildWorker).toBeLessThan(40 * 1024)
    expect(typesWorker).toBeLessThan(10 * 1024)
    // Lighthouse's usage reader (the walk over a module's syntax tree) is a chunk of its own, loaded only for a
    // module whose code names mariner-fe/lighthouse
    expect(fileContent('server/build/worker.mjs')).not.toContain('const CORE_CALLS')
    expect(relativeImports('server/build/worker.mjs').dynamic).toEqual([expect.stringMatching(/module-usage\.mjs$/)])
    // The Vue tools' code (Golar, vue-tsc, content mappers, compiler-sfc sidecars) is a chunk of its own, loaded
    // only for a navigator that reaches .vue files
    const types = fileContent('server/generate-types/worker.mjs')
    expect(types).not.toContain('golar')
    expect(relativeImports('server/generate-types/worker.mjs').dynamic).toEqual([
      expect.stringMatching(/vue-declarations\.mjs$/),
    ])
  })
})

describe('package build — library exports', () => {
  it('index.mjs exports config helpers and setup functions', () => {
    const code = fileContent('index.mjs')
    expect(code).toContain('defineMarinerConfig')
    expect(code).toContain('getMarinerSetup')
  })

  it('navigator/index.mjs exports what every navigator uses, and no framework adapter', () => {
    const code = fileContent('navigator/index.mjs')
    expect(code).toContain('defineNavigator')
    expect(code).toContain('resolveTarget')
    expect(code).toContain('useCargo')
    expect(code).not.toContain('createVueNavigator')
    expect(code).not.toContain('createReactNavigator')
  })

  it('navigator/vue.mjs and navigator/react.mjs export their adapter', () => {
    expect(fileContent('navigator/vue.mjs')).toContain('createVueNavigator')
    expect(fileContent('navigator/react.mjs')).toContain('createReactNavigator')
  })

  it('island/index.mjs defines <mariner-island> when imported', () => {
    const code = fileContent('island/index.mjs')
    expect(code).toContain('mariner-island')
    expect(code).toContain('customElements.define')
    expect(code).toMatch(/export\s*\{[^}]*setIslandBase/)
    expect(code).toMatch(/export\s*\{[^}]*mountIsland/)
  })

  it('plugins/index.mjs exports Vite plugins', () => {
    const code = fileContent('server/plugins/index.mjs')
    expect(code).toContain('resolveVirtualNavigators')
    expect(code).toContain('buildAssetUrls')
  })

  it('CLI bundle exports run function', () => {
    const code = fileContent('cli/index.mjs')
    expect(code).toContain('export')
    expect(code).toContain('run')
  })
})

describe('package build — externals', () => {
  it('library entries externalize vite and defu', () => {
    const code = fileContent('index.mjs')
    expect(code).toMatch(/from ['"]vite['"]/)
    expect(code).toMatch(/from ['"]defu['"]/)
  })

  it('navigator entry imports no framework: an app of one framework never loads the other', () => {
    const code = fileContent('navigator/index.mjs')
    expect(code).not.toContain('createApp')
    expect(code).not.toContain('createElement')
    for (const file of staticGraph('navigator/index.mjs')) expect(packageImports(file), file).toEqual([])
  })

  it("each adapter imports only its own framework, external (the app's own copy, or the shared one)", () => {
    const graphImports = (entry: string) => [...new Set(staticGraph(entry).flatMap(packageImports))].sort()
    expect(graphImports('navigator/vue.mjs')).toEqual(['vue'])
    // (react from the adapter and from `_chunks/library/react-app.mjs`, the context it shares with Lighthouse)
    expect(graphImports('navigator/react.mjs')).toEqual(['react', 'react-dom/client'])
    // Not bundled: the adapters are a few kilobytes (their error handling and measures included)
    expect(fileSize('navigator/vue.mjs')).toBeLessThan(4 * 1024)
    expect(fileSize('navigator/react.mjs')).toBeLessThan(4 * 1024)
  })

  it('the island runtime is self-contained: no import of any file or package, so it is served as one file', () => {
    const code = fileContent('island/index.mjs')
    expect(packageImports('island/index.mjs')).toEqual([])
    expect(relativeImports('island/index.mjs')).toEqual({ static: [], dynamic: [] })
    expect(code).not.toMatch(/^\s*import\s/m)
    // (`'props-from'` is an attribute's name, no import)
    expect(code).not.toMatch(/(?:^|[\s}])from\s*["']/m)
    // Its one import() is of a navigator's URL, which bundlers must leave alone
    expect(code).toContain('/* @vite-ignore */')
    // Readable (an app's bundler minifies it, sail dev serves it): not what a built page downloads
    expect(fileSize('island/index.mjs')).toBeLessThan(16 * 1024)
  })

  it('the island runtime a build writes is minified, self-contained, with a sourcemap back to the readable entry', () => {
    const code = fileContent('island/mariner-island.js')
    const readable = fileSize('island/index.mjs')
    const size = fileSize('island/mariner-island.js')
    const gzipped = gzipSync(code).length
    console.log(
      `    📄 island/mariner-island.js: ${formatKB(size)} (${formatKB(gzipped)} gzip; readable ${formatKB(readable)})`,
    )
    expect(packageImports('island/mariner-island.js')).toEqual([])
    expect(relativeImports('island/mariner-island.js')).toEqual({ static: [], dynamic: [] })
    // Minified, a static import would be `import{…}from"…"` or `import"…"` after a `;` or `}` (`` `import` `` is a
    // phase's name, `props-from` an attribute's)
    expect(code).not.toMatch(/(?:^|[;}])import\s*[{*"'`]/m)
    expect(code).not.toMatch(/(?:^|[\s}])from\s*["'`]/m)
    expect(code).toMatch(/\bimport\(\w+\)/)
    // No banner and no sourceMappingURL: sail build adds both (the version is stamped after the package build)
    expect(code).not.toContain('sourceMappingURL')
    expect(code.split('\n').filter(Boolean)).toHaveLength(1)
    // ~7.5 KB, ~3 KB gzipped (the readable entry: ~13 KB, ~4 KB)
    expect(size).toBeLessThan(8 * 1024)
    expect(size).toBeLessThan(readable * 0.7)
    expect(gzipped).toBeLessThan(3.5 * 1024)
    const map = JSON.parse(fileContent('island/mariner-island.js.map')) as {
      file: string
      sources: string[]
      sourcesContent: string[]
      mappings: string
    }
    expect(map).toMatchObject({ file: 'mariner-island.js', sources: ['mariner-fe/island/index.mjs'] })
    expect(map.sourcesContent[0]).toBe(fileContent('island/index.mjs'))
    expect(map.mappings.length).toBeGreaterThan(100)
  })

  it('the Lighthouse core is self-contained: alien-signals bundled in, no import or export-from of anything', () => {
    const code = fileContent('lighthouse/index.mjs')
    expect(packageImports('lighthouse/index.mjs')).toEqual([])
    expect(relativeImports('lighthouse/index.mjs')).toEqual({ static: [], dynamic: [] })
    expect(code).not.toMatch(/^\s*import[\s{*"']/m)
    expect(code).not.toMatch(/\bimport\s*\(/)
    expect(code).not.toMatch(/^\s*export\s[^;]*?\sfrom\s*["']/m)
    // alien-signals' reactive system, in the entry (not a `_chunks/library/libs/` chunk)
    expect(code).toContain('checkDirty')
    expect(code).toContain('shallowPropagate')
    expect(fs.existsSync(path.join(distDir, '_chunks/library/libs'))).toBe(false)
    // The version the build wrote in, for the runtime it installs
    const { version } = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8')) as { version: string }
    expect(code).toContain(`const VERSION = ${JSON.stringify(version)}`)
    expect(code).not.toContain('__MARINER_VERSION__')
    // Read in development (freeze, refused writes throw), replaced by the app's bundler or the shared build
    expect(code).toContain('process.env.NODE_ENV')
  })

  it('the Lighthouse core is small: under 10 KiB minified, 4 KiB gzipped (what a page downloads once)', () => {
    const readable = fileContent('lighthouse/index.mjs')
    // What an app's production build (or the shared build) makes of it: NODE_ENV replaced, minified
    const production = readable.replaceAll('process.env.NODE_ENV', '"production"')
    const minified = minifySync('index.mjs', production, { module: true, compress: true, mangle: { toplevel: true } })
    expect(minified.errors).toEqual([])
    const gzipped = gzipSync(minified.code).length
    console.log(
      `    📄 lighthouse/index.mjs: ${formatKB(minified.code.length)} minified (${formatKB(gzipped)} gzip; readable ${formatKB(readable.length)})`,
    )
    // ~9.3 KB, ~3.8 KB gzipped (readable ~20 KB): alien-signals' system is ~1.8 KB of it
    expect(minified.code.length).toBeLessThan(10 * 1024)
    expect(gzipped).toBeLessThan(4 * 1024)
    expect(readable.length).toBeLessThan(24 * 1024)
  })

  it('the Lighthouse bindings import their framework and the core by its name, nothing else', () => {
    const graphImports = (entry: string) => [...new Set(staticGraph(entry).flatMap(packageImports))].sort()
    expect(graphImports('lighthouse/vue.mjs')).toEqual(['mariner-fe/lighthouse', 'vue'])
    expect(graphImports('lighthouse/react.mjs')).toEqual(['mariner-fe/lighthouse', 'react'])
    expect(relativeImports('lighthouse/vue.mjs')).toEqual({ static: [], dynamic: [] })
    // The context createReactNavigator provides the app with: one chunk, both entries import it
    expect(relativeImports('lighthouse/react.mjs')).toEqual({ static: ['_chunks/library/react-app.mjs'], dynamic: [] })
    expect(relativeImports('navigator/react.mjs').static).toContain('_chunks/library/react-app.mjs')
    expect(fileContent('_chunks/library/react-app.mjs')).toMatch(/createContext\(null\)/)
    for (const entry of ['lighthouse/vue.mjs', 'lighthouse/react.mjs']) {
      expect(fileSize(entry), entry).toBeLessThan(3 * 1024)
      // The core is never bundled into a binding
      expect(fileContent(entry), entry).not.toContain('checkDirty')
    }
  })

  it('the adapters and the navigator entry never load Lighthouse: an app that does not use it does not get it', () => {
    for (const entry of ['navigator/index.mjs', 'navigator/vue.mjs', 'navigator/react.mjs']) {
      const graph = fullGraph(entry)
      expect(graph.flatMap(packageImports), entry).not.toContain('mariner-fe/lighthouse')
      expect(graph, entry).not.toContain('lighthouse/index.mjs')
      for (const file of graph) expect(fileContent(file), `${entry}: ${file}`).not.toContain('checkDirty')
    }
    // What they do give it: the mount's app name
    expect(fileContent('navigator/vue.mjs')).toContain('Symbol.for("mariner.app")')
    expect(fileContent('lighthouse/vue.mjs')).toContain('Symbol.for("mariner.app")')
  })

  it('runs the built core: one runtime on globalThis, its protocol and version, a slice and a computed', async () => {
    const key = Symbol.for('mariner.lighthouse')
    const holder = globalThis as Record<symbol, unknown>
    Reflect.deleteProperty(holder, key)
    try {
      const core = (await import(path.join(distDir, 'lighthouse/index.mjs'))) as {
        lighthouse: (key: string, init?: () => unknown) => { get(): unknown; set(value: unknown): void }
        computed: (fn: () => unknown) => { get(): unknown }
      }
      expect(holder[key]).toBeUndefined()
      const count = core.lighthouse('count', () => 1)
      const double = core.computed(() => (count.get() as number) * 2)
      count.set(4)
      expect(double.get()).toBe(8)
      const { version } = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8')) as {
        version: string
      }
      expect(holder[key]).toMatchObject({ protocol: 1, version })
    } finally {
      Reflect.deleteProperty(holder, key)
    }
  })

  it('the preview panel is self-contained too: sail dev and sail serve --preview serve it as one file', () => {
    const code = fileContent('preview/index.mjs')
    expect(packageImports('preview/index.mjs')).toEqual([])
    expect(relativeImports('preview/index.mjs')).toEqual({ static: [], dynamic: [] })
    expect(code).not.toMatch(/^\s*import\s/m)
    expect(code).toContain('mariner-preview-panel')
    // Not an entry of the package: no declarations, not in exports
    expect(fileExists('preview/index.d.mts')).toBe(false)
    expect(fileSize('preview/index.mjs')).toBeLessThan(16 * 1024)
  })

  it('the overlay is self-contained as well: sail dev serves it, sail build --overlay writes it', () => {
    const code = fileContent('overlay/index.mjs')
    expect(packageImports('overlay/index.mjs')).toEqual([])
    expect(relativeImports('overlay/index.mjs')).toEqual({ static: [], dynamic: [] })
    expect(code).not.toMatch(/^\s*import\s/m)
    expect(code).toContain('mariner-dev-overlay')
    expect(fileExists('overlay/index.d.mts')).toBe(false)
    expect(fileSize('overlay/index.mjs')).toBeLessThan(16 * 1024)
    // What pages load never names it: the island, the navigators, an app's build
    for (const file of ['index.mjs', 'island/index.mjs', 'navigator/index.mjs', 'server/build/worker.mjs']) {
      expect(fileContent(file)).not.toContain('mariner-overlay')
    }
  })

  it('CLI externalizes vite (peer dep)', () => {
    // The dev server's chunk imports it; no chunk bundles it
    expect(fileContent(chunkWith('const createDevServer ='))).toMatch(/from ['"]vite['"]/)
    expect(fs.readdirSync(path.join(distDir, '_chunks/libs')).some((lib) => lib.startsWith('vite.'))).toBe(false)
  })

  it('CLI does NOT bundle removed deps (koa, connect)', () => {
    const code = fileContent('cli/index.mjs')
    expect(code).not.toContain("from 'koa'")
    expect(code).not.toContain("from 'connect'")
    expect(code).not.toContain("from 'koa-connect'")
    expect(code).not.toContain("from '@koa/cors'")
  })

  it('CLI bundles clack, and loads selfsigned only for --https (its X.509 libraries are most of the weight)', () => {
    const code = fileContent('cli/index.mjs')
    // Bundled, loaded at startup (from a chunk the lazy commands share: the prompts, the UI)
    expect(staticGraph('cli/index.mjs')).toContain('_chunks/libs/@clack/prompts.mjs')
    expect(code).not.toMatch(/from ['"]@clack\/prompts['"]/)
    // The dev server's chunk imports selfsigned with import(), for --https only
    const dev = fileContent(chunkWith('const createDevServer ='))
    expect(dev).toMatch(/import\(['"]\.\/libs\/selfsigned\.mjs['"]\)/)
    expect(dev).not.toMatch(/from ['"][^'"]*selfsigned[^'"]*['"]/)
  })

  it('CLI no longer bundles chalk, boxen, ora, inquirer or node-forge', () => {
    const libs = fs.readdirSync(path.join(distDir, '_chunks/libs'))
    for (const name of ['chalk', 'boxen', 'ora', 'inquirer', '@inquirer', 'node-forge']) {
      expect(
        libs.some((lib) => lib === name || lib.startsWith(`${name}.`)),
        name,
      ).toBe(false)
    }
    const licenses = fileContent('THIRD-PARTY-LICENSES.md')
    expect(licenses).not.toMatch(/^## (chalk|boxen|ora|inquirer|@inquirer\/|node-forge)/m)
  })

  it("names alien-signals in the bundled licenses (the Lighthouse core's engine)", () => {
    expect(fileContent('THIRD-PARTY-LICENSES.md')).toMatch(/^## alien-signals\n\nLicense: MIT/m)
  })

  it('CLI uses node:http and node:https (not http2)', () => {
    const code = fileContent(chunkWith('const createDevServer ='))
    expect(code).toMatch(/from ['"]node:http['"]/)
    expect(code).toMatch(/from ['"]node:https['"]/)
    expect(code).not.toMatch(/from ['"]node:http2['"]/)
  })
})

describe('package build — CLI runs from dist', () => {
  it('has no "#" subpath imports left (mariner-fe defines no imports map to resolve them)', () => {
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.name.endsWith('.mjs') && /(?:from|import)\s*\(?\s*["']#/.test(fs.readFileSync(full, 'utf-8')))
          offenders.push(path.relative(distDir, full))
      }
    }
    walk(distDir)
    expect(offenders).toEqual([])
  })

  it('bin/index.mjs starts and prints help under the sail name', () => {
    const out = execFileSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), '--help'], {
      encoding: 'utf-8',
      timeout: 20000,
    })
    expect(out).toContain('Usage: sail ')
    expect(out).toContain('generate')
  })

  it('help is colorless without a terminal, and shows examples and the environment variables', () => {
    const out = execFileSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), 'dev', '--help'], {
      encoding: 'utf-8',
      timeout: 20000,
      env: { ...process.env, FORCE_COLOR: undefined, NO_COLOR: '1' },
    })
    expect(out).toContain('Usage: sail dev ')
    expect(out).toContain('Examples:')
    expect(out).toContain('env: SAIL_PORT')
    expect(out).not.toContain('\x1b[')
  })

  const fails = (args: string[], cwd = pkgDir) => {
    try {
      execFileSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), ...args], {
        cwd,
        encoding: 'utf-8',
        timeout: 60000,
        stdio: 'pipe',
        env: { ...process.env, NO_COLOR: '1' },
      })
    } catch (error) {
      const { status, stdout, stderr } = error as { status: number; stdout: string; stderr: string }
      return { status, output: stdout + stderr }
    }
    throw new Error(`sail ${args.join(' ')} did not fail`)
  }

  it('an unknown command fails with a suggestion', () => {
    const { status, output } = fails(['biuld'])
    expect(status).toBe(1)
    expect(output).toContain("unknown command 'biuld'")
    expect(output).toContain('(Did you mean build?)')
  })

  it('without a terminal, an unknown app fails naming the closest one and the flag, never prompting', () => {
    const { status, output } = fails(['dev', '-n', 'ap1,app2'], path.resolve(pkgDir, '../..'))
    expect(status).toBe(1)
    expect(output).toContain('Error: No app "ap1", did you mean app1?')
    expect(output).toContain('sail dev --navigator <app1,app2>')
  }, 60000)

  it('bin/index.mjs --version prints the package.json version (read at runtime, the release stamps it after build)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    const out = execFileSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), '--version'], {
      encoding: 'utf-8',
      timeout: 20000,
    })
    expect(out.trim().split('\n').at(-1)).toBe(pkg.version)
    const quotedVersion = new RegExp(`["']${pkg.version.replaceAll('.', '\\.')}["']`)
    expect(fileContent('cli/index.mjs')).not.toMatch(quotedVersion)
  })
})

describe('package build — shell completion and --json', () => {
  const sail = (args: string[], cwd = pkgDir) =>
    spawnSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), ...args], {
      cwd,
      encoding: 'utf-8',
      timeout: 60000,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined },
    })

  it('sail completion zsh prints the script and nothing else (no logo, no frame)', () => {
    const { status, stdout, stderr } = sail(['completion', 'zsh'])
    expect(status).toBe(0)
    expect(stdout.startsWith('#compdef sail\n')).toBe(true)
    expect(stdout).toContain('sail complete --')
    expect(stdout).not.toContain('Safe voyage')
    expect(stdout).not.toContain('Working in')
    expect(stderr).toBe('')
  })

  it("the scripts' sail complete answers with the workspace's apps, without loading a config", () => {
    const { status, stdout, stderr } = sail(['complete', '--', 'dev', '-n', 'app1,'], path.resolve(pkgDir, '../..'))
    expect(status).toBe(0)
    expect(stderr).toBe('')
    const lines = stdout.trim().split('\n')
    expect(lines.at(-1)).toMatch(/^:\d+$/)
    expect(lines).toContain('app1,app2\tplayground/app2')
    expect(lines.some((line) => line.startsWith('app1,app1'))).toBe(false)
  })

  it('sail build --json prints one JSON report on stdout, the progress on stderr', () => {
    const workspace = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-json-')))
    try {
      fs.writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ name: 'solo', type: 'module' }))
      fs.writeFileSync(
        path.join(workspace, 'mariner.config.js'),
        // A plain config: sail build keeps the navigator's exports without defineMarinerConfig()
        "export default { mariner: 'solo' }\n",
      )
      fs.writeFileSync(path.join(workspace, 'navigator.js'), "export const hello = 'world'\n")

      const { status, stdout, stderr } = sail(['build', '--all', '--json'], workspace)

      expect(status, stderr).toBe(0)
      const report = JSON.parse(stdout)
      expect(report).toMatchObject({
        version: 1,
        ok: true,
        outDir: 'dist',
        apps: [{ name: 'solo', status: 'built', warnings: [] }],
        links: 'pinned',
        link: { status: 'linked', mode: 'pinned', apps: 1 },
        importMap: null,
        totals: { apps: 1, built: 1, failed: 0, errors: 0 },
      })
      expect(report.apps[0].entry.bytes).toBeGreaterThan(0)
      expect(stderr).toContain('Building 1 app on 1 thread')
      expect(stderr).toContain('built   solo')
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  }, 60000)
})

describe('package build — sail create and sail doctor', () => {
  const sail = (args: string[], cwd: string) =>
    spawnSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), ...args], {
      cwd,
      encoding: 'utf-8',
      timeout: 60000,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1' },
    })

  it('sail create writes an app from its flags without a terminal, and fails naming a missing one', () => {
    const workspace = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-create-cli-')))
    try {
      const missing = sail(['create', 'widget'], workspace)
      expect(missing.status).toBe(1)
      expect(missing.stderr).toContain('Pick a framework')
      expect(missing.stderr).toContain('--framework vue|react|vanilla')
      expect(fs.readdirSync(workspace)).toEqual([])

      const { status, stdout, stderr } = sail(
        ['create', 'widget', '--framework', 'vanilla', '--js', '--new-fleet', 'widgets', '--cargo'],
        workspace,
      )

      expect(status, stderr).toBe(0)
      expect(stdout).toContain('Created widget (Vanilla · JavaScript): package.json, mariner.config.js, navigator.js')
      expect(stdout).toContain('fleet.config.json: new isolated fleet widgets with widget')
      expect(fs.readdirSync(path.join(workspace, 'widget')).sort()).toEqual([
        'cargo.js',
        'mariner.config.js',
        'navigator.js',
        'package.json',
        'src',
      ])
      expect(JSON.parse(fs.readFileSync(path.join(workspace, 'fleet.config.json'), 'utf-8'))).toEqual({
        widgets: { apps: ['widget'], mode: 'isolated' },
      })
      // Outside the monorepo, mariner-fe is the running version
      const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
      const created = JSON.parse(fs.readFileSync(path.join(workspace, 'widget', 'package.json'), 'utf-8'))
      expect(created.devDependencies['mariner-fe']).toBe(`^${pkg.version}`)

      // Never over an existing app
      const again = sail(['create', 'widget', '--framework', 'vue'], workspace)
      expect(again.status).toBe(1)
      expect(again.stderr).toContain('There is an app named widget already')
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  }, 60000)

  it('sail doctor --json prints one JSON report on stdout, the checklist on stderr, exit 1 on a failed check', () => {
    const workspace = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-doctor-cli-')))
    try {
      fs.writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ name: 'ws', type: 'module' }))
      // Two apps with the same name: one URL for both
      for (const folder of ['solo', 'solo-copy']) {
        fs.mkdirSync(path.join(workspace, folder))
        fs.writeFileSync(path.join(workspace, folder, 'mariner.config.js'), "export default { mariner: 'solo' }\n")
        fs.writeFileSync(path.join(workspace, folder, 'navigator.js'), "export const hello = 'world'\n")
      }

      const { status, stdout, stderr } = sail(['doctor', '--json', '--port', '45123'], workspace)

      expect(status, stderr).toBe(1)
      const report = JSON.parse(stdout)
      expect(report).toMatchObject({ version: 1, ok: false, cwd: workspace })
      expect(report.checks.find((check: { id: string }) => check.id === 'names')).toMatchObject({
        status: 'fail',
        details: ['solo: solo, solo-copy'],
      })
      expect(stderr).toContain('Workspace')
      expect(stderr).toMatch(/\d+ problems?/)

      // Plain output without --json, on stdout
      const plain = sail(['doctor', '--port', '45123'], workspace)
      expect(plain.status).toBe(1)
      expect(plain.stdout).toContain('  fail  Apps with the same name')
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  }, 60000)
})

describe('package build — type declarations', () => {
  it('index.d.mts exports MarinerUserConfig type', () => {
    const dts = fileContent('index.d.mts')
    expect(dts).toContain('MarinerUserConfig')
    expect(dts).toContain('defineMarinerConfig')
  })

  it("index.d.mts exports the types of sail build's --json report", () => {
    const dts = fileContent('index.d.mts')
    for (const name of ['BuildReport', 'AppBuildReport', 'BuildWarning', 'SharedBuildReport', 'ImportMapReport']) {
      expect(dts, name).toMatch(new RegExp(`\\b${name}\\b`))
    }
  })

  it("index.d.mts exports the types of sail check's --json report, with --types", () => {
    const dts = fileContent('index.d.mts')
    for (const name of ['CheckReport', 'TypeCheckReport', 'TypeProblem', 'TypeSkip', 'TypesReport', 'AppTypes']) {
      expect(dts, name).toMatch(new RegExp(`\\b${name}\\b`))
    }
  })

  it('navigator types export the contract types and defineNavigator; the adapters have their own', () => {
    const dts = fileContent('navigator/index.d.mts')
    for (const name of [
      'Navigator',
      'MountedNavigator',
      'NavigatorProps',
      'defineNavigator',
      'resolveTarget',
      'useCargo',
    ]) {
      expect(dts, name).toMatch(new RegExp(`\\b${name}\\b`))
    }
    expect(fileContent('navigator/vue.d.mts')).toContain('createVueNavigator')
    expect(fileContent('navigator/react.d.mts')).toContain('createReactNavigator')
  })

  it('island types declare the element, its events and the MarinerIslands map', () => {
    const dts = fileContent('island/index.d.mts')
    for (const name of [
      'MarinerIslandElement',
      'MarinerIslands',
      'HTMLElementTagNameMap',
      "'mariner-island'",
      'setIslandBase',
      'mountIsland',
      'MountedIsland',
    ]) {
      expect(dts, name).toContain(name)
    }
    expect(dts).toContain("'mariner-island:mount'")
    expect(dts).toContain("'mariner-island:error'")
    // What the adapters dispatch (`mariner:error`), which the island relays
    expect(dts).toContain('NavigatorErrorDetail')
  })

  it('Lighthouse types: the global state and event maps, the API; the bindings name the core by its package', () => {
    const dts = fileContent('lighthouse/index.d.mts')
    for (const name of [
      'interface MarinerState',
      'interface MarinerEvents',
      'declare global',
      'Slice',
      'Lighthouse',
      'LighthouseRuntime',
      'Inspector',
      'forApp',
      'persist',
      'sync',
    ]) {
      expect(dts, name).toContain(name)
    }
    for (const binding of ['vue', 'react']) {
      const types = fileContent(`lighthouse/${binding}.d.mts`)
      expect(types, binding).toMatch(/from ["']mariner-fe\/lighthouse["']/)
      expect(types, binding).toContain('useLighthouse')
      expect(types, binding).toContain('useLighthouseEvent')
    }
  })

  it('plugins types export plugin functions', () => {
    const dts = fileContent('server/plugins/index.d.mts')
    expect(dts).toContain('resolveVirtualNavigators')
    expect(dts).toContain('buildAssetUrls')
  })

  it('.d.mts declaration files exist for all entries', () => {
    expect(fileExists('index.d.mts')).toBe(true)
    expect(fileExists('navigator/index.d.mts')).toBe(true)
    expect(fileExists('navigator/vue.d.mts')).toBe(true)
    expect(fileExists('navigator/react.d.mts')).toBe(true)
    expect(fileExists('island/index.d.mts')).toBe(true)
    expect(fileExists('lighthouse/index.d.mts')).toBe(true)
    expect(fileExists('lighthouse/vue.d.mts')).toBe(true)
    expect(fileExists('lighthouse/react.d.mts')).toBe(true)
    expect(fileExists('server/plugins/index.d.mts')).toBe(true)
    expect(fileExists('server/index.d.mts')).toBe(true)
    expect(fileExists('nitro/index.d.mts')).toBe(true)
  })
})

describe('package build — the serve handler and the Nitro module', () => {
  /** What only the CLI's bundle has: its own chunks, the libraries it inlines, Vite and Rolldown */
  const cliCode = (file: string) =>
    file.startsWith('cli/') || (file.startsWith('_chunks/') && !file.startsWith('_chunks/library/'))
  const CLI_PACKAGES = ['commander', '@clack/prompts', '@bomb.sh/tab', 'semver', 'selfsigned', 'vite', 'rolldown']

  it('mariner-fe/server and mariner-fe/nitro carry no CLI code', () => {
    for (const entry of ['server/index.mjs', 'nitro/index.mjs', 'nitro/runtime.mjs', 'nitro/preview.mjs']) {
      const graph = fullGraph(entry)
      expect(graph.filter(cliCode), entry).toEqual([])
      const packages = new Set(graph.flatMap(packageImports))
      for (const name of CLI_PACKAGES) expect(packages, `${entry}: ${name}`).not.toContain(name)
      for (const file of graph) expect(fileContent(file), `${entry}: ${file}`).not.toContain('createBuildServer')
    }
  })

  it('the handler imports no Node module until a dir on disk or the preview pages need one', () => {
    const graph = staticGraph('server/index.mjs')
    console.log(
      `    📄 mariner-fe/server at startup: ${formatKB(graph.reduce((sum, file) => sum + fileSize(file), 0))}`,
    )
    expect(graph.flatMap(packageImports).filter((name) => name.startsWith('node:'))).toEqual([])
    // node-files and preview-fetch: dynamic imports
    const lazy = relativeImports('server/index.mjs').dynamic
    expect(lazy.some((file) => fileContent(file).includes('node:fs'))).toBe(true)
  })

  it('the Nitro runtime imports nothing of Node, not even lazily (Workers bundle all of it)', () => {
    const graph = fullGraph('nitro/runtime.mjs')
    expect(graph.flatMap((file) => relativeImports(file).dynamic)).toEqual([])
    for (const file of graph) {
      expect(packageImports(file), file).toEqual([])
      expect(fileContent(file), file).not.toMatch(/["']node:/)
    }
  })

  it('exports the handler and the Nitro module, with nitro an optional peer at the version it was built with', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    expect(pkg.exports['./server']).toEqual({ types: './dist/server/index.d.mts', import: './dist/server/index.mjs' })
    expect(pkg.exports['./nitro']).toEqual({ types: './dist/nitro/index.d.mts', import: './dist/nitro/index.mjs' })
    expect(pkg.peerDependenciesMeta.nitro).toEqual({ optional: true })
    expect(pkg.peerDependencies.nitro).toBe(`^${pkg.devDependencies.nitro}`)
    for (const name of [
      'createMarinerHandler',
      'MarinerFiles',
      'MarinerHandlerOptions',
      'toNodeListener',
      'ReleaseIndexAnswer',
    ]) {
      expect(fileContent('server/index.d.mts'), name).toContain(name)
    }
    expect(fileContent('nitro/index.d.mts')).toContain('MarinerNitroOptions')
  })

  it('runs a dist dir through the built handler', async () => {
    const { createMarinerHandler } = (await import(path.join(distDir, 'server/index.mjs'))) as {
      createMarinerHandler: (options: { dist: string }) => (request: Request) => Promise<Response>
    }
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'mariner-pkg-server-'))
    try {
      fs.mkdirSync(path.join(dir, 'app1'))
      fs.writeFileSync(path.join(dir, 'app1/navigator.js'), 'export const navigator = {}\n')
      const response = await createMarinerHandler({ dist: dir })(new Request('http://localhost/app1/navigator.js'))
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-cache')
      expect(await response.text()).toBe('export const navigator = {}\n')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('package build — package.json consistency', () => {
  it('every exports entry points to existing files', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    const exports = pkg.exports

    for (const [key, value] of Object.entries(exports)) {
      if (key === './package.json') continue
      const entry = value as Record<string, string>
      for (const [condition, filePath] of Object.entries(entry)) {
        const fullPath = path.join(pkgDir, filePath)
        expect(fs.existsSync(fullPath), `exports["${key}"].${condition} → ${filePath} should exist`).toBe(true)
      }
    }
  })

  it('exports the adapters, the island runtime and Lighthouse as entries of their own', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    expect(Object.keys(pkg.exports)).toEqual(
      expect.arrayContaining([
        './navigator',
        './navigator/vue',
        './navigator/react',
        './island',
        './lighthouse',
        './lighthouse/vue',
        './lighthouse/react',
      ]),
    )
  })

  it('bundles alien-signals (an exact devDependency), never installs it', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    expect(pkg.devDependencies['alien-signals']).toMatch(/^\d+\.\d+\.\d+$/)
    expect(pkg.dependencies['alien-signals']).toBeUndefined()
    expect(pkg.peerDependencies['alien-signals']).toBeUndefined()
  })

  it("keeps `import 'mariner-fe/island'` (it defines the element): the one module with side effects", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    expect(pkg.sideEffects).toEqual(['./dist/island/index.mjs'])
  })

  it('the frameworks are optional peers: an app installs only its own', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    for (const name of ['vue', 'react', 'react-dom']) {
      expect(pkg.peerDependencies[name], name).toBeDefined()
      expect(pkg.peerDependenciesMeta[name], name).toEqual({ optional: true })
    }
  })

  it('installs the CLI as sail and sail-cli', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    expect(Object.keys(pkg.bin).sort()).toEqual(['sail', 'sail-cli'])
  })

  it('bin entry points to existing file', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    for (const [name, binPath] of Object.entries(pkg.bin as Record<string, string>)) {
      const fullPath = path.join(pkgDir, binPath)
      expect(fs.existsSync(fullPath), `bin.${name} → ${binPath} should exist`).toBe(true)
    }
  })

  it('types field points to existing file', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    expect(fs.existsSync(path.join(pkgDir, pkg.types))).toBe(true)
  })
})
