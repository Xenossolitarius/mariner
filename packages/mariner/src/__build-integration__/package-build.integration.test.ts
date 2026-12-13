import { describe, it, expect, beforeAll } from 'vitest'
import { execFileSync, execSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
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

/**
 * The files a dist module imports (relative specifiers only), statically (`import … from`, and `export … from`: a
 * facade such as `navigator/react.mjs` re-exports a chunk) or with import()
 */
function relativeImports(file: string): { static: string[]; dynamic: string[] } {
  const code = fileContent(file)
  const resolve = (specifier: string) =>
    path.relative(distDir, path.resolve(path.dirname(path.join(distDir, file)), specifier))
  return {
    static: [...code.matchAll(/^(?:import|export)\s[^;]*?from\s*["'](\.[^"']+)["']/gm)].map((match) =>
      resolve(match[1]),
    ),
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

  it('produces the framework adapters as entries of their own (mariner-fe/navigator/vue, /react, their /server)', () => {
    for (const adapter of ['vue', 'react', 'vue-server', 'react-server']) {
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

  it('produces Helm: the core (mariner-fe/helm), its bindings (/vue, /react) and histories (/vue-router, /react-router, /tanstack-router)', () => {
    for (const entry of ['index', 'vue', 'react', 'vue-router', 'react-router', 'tanstack-router']) {
      expect(fileExists(`helm/${entry}.mjs`), entry).toBe(true)
      expect(fileExists(`helm/${entry}.d.mts`), entry).toBe(true)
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
    // With render or proxy (server rendering, experimental), lazily
    expect(fileExists('nitro/render.mjs')).toBe(true)
    expect(fileExists('nitro/proxy.mjs')).toBe(true)
    // With proxy on Node's own server, for the site's WebSockets
    expect(fileExists('nitro/upgrade.mjs')).toBe(true)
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

    // 22.8 KB (23,330 bytes): discovery, the config helpers, and the fleet config's reading and checks with its schema,
    // without the descriptions (9.4 KB before `fleet.config.ts`). What merges its defaults and Vite's loading of a
    // script are chunks of their own
    expect(indexSize, 'index.mjs').toBeLessThan(23.5 * 1024)
    expect(navSize, 'navigator should be tiny').toBeLessThan(2 * 1024)
    // ~12.2 KB (12,520 bytes), most of it resolveCargo: with server rendering's branches and cargo mode page's (~1.3 KB
    // with sail dev's preview renders; which cargo module, its code and the top-level check are chunks loaded only by
    // the builds of an `ssr` or `page` app). 12 KiB until an `ssr` or `page` app's browser useCargo() became a call
    // (the newest page view's cargo after a client navigation: 12,285 bytes before), 12.25 KiB until a cargo's run
    // took the app's `.env` values from its Vite config (~0.2 KB: 12,749 bytes now)
    expect(pluginsSize, 'plugins').toBeLessThan(12.5 * 1024)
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

  it("the CLI's own code loaded at startup stays small; the guided setup, the progress printers, completion, create and doctor load on demand", () => {
    const graph = staticGraph('cli/index.mjs')
    const firstParty = graph.filter((file) => !file.startsWith('_chunks/libs/'))
    const size = firstParty.reduce((sum, file) => sum + fileSize(file), 0)
    console.log(`    📄 CLI first-party code at startup: ${formatKB(size)} (${firstParty.join(', ')})`)
    // ~91 KB: cli/index.mjs, plus the UI, messages, prompts and discovery's parts Rolldown puts in chunks
    // it shares with the lazy ones. ~117,500 bytes now: the serve action and its messages are a lazy chunk (with
    // `--proxy` it was 122,533); `sail dev --proxy`'s flags and example added ~1 KB. 122,758 bytes until
    // `sail serve --cache-store` (its flag and variable, 223 bytes: 122,981), past 120 KiB: the limit was 121 KiB since.
    // `console` through the streams on Bun and Deno (~1.5 KB: `--json` and the live task list), 123 KiB since. The guided
    // setup is a lazy chunk since `--prerender` (126,730 bytes with its question)
    expect(size).toBeLessThan(123 * 1024)

    const lazy = {
      // Plain `sail` in a terminal: its questions
      'guided setup': chunkWith('const guidedFlow ='),
      'build task list': chunkWith('createBuildPrinter'),
      'generate task list': chunkWith('createGeneratePrinter'),
      'shell completion': chunkWith('completionTree'),
      'sail create': chunkWith('readCreateContext'),
      'sail doctor': chunkWith('readDoctorWorkspace'),
      // The action and its messages (the ready box, the render and proxy lines)
      'sail serve': chunkWith('PROXY_NEEDS_ROOT_BASE'),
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
    // dependency resolution, Lighthouse's per-app facade and usage plugin, and Helm's per-app modules plugin
    // with the ids of its facade and history modules (~45 KB; ~38 KB before Helm's ~7 KB: the plugin's hooks,
    // which every build needs to see an app import Helm, and the shared cores generalized), and server rendering's
    // hooks (~51 KB with them: the `ssr` check, the manifest's `ssr`, the cargo's server branches; the server build,
    // the CSS file plugin, the render code and the shared fleet build are chunks loaded only when an app needs them),
    // and the check for Solid's plugin (~0.4 KB: 53 KiB until then, ~54,240 bytes then; its wrapper is a chunk),
    // and the adapters' per-app modules (the app's name from the build: ~1.6 KB, 54 KiB until then; every build with a
    // framework needs them), and a cargo's `.env` values, the app's code's (~0.3 KB: 56 KiB until then, 57,256 bytes
    // then; 57,555 now)
    expect(buildWorker).toBeLessThan(56.5 * 1024)
    expect(typesWorker).toBeLessThan(10 * 1024)
    // Lighthouse's usage reader (the walk over a module's syntax tree) is a chunk of its own, loaded only for a
    // module whose code names mariner-fe/lighthouse; so are Helm's reader (the app's routes and links:
    // `scan.mjs`, with the normalizers and the patterns) and the code of its per-app modules (`facade-code.mjs`),
    // loaded only when an app's code imports mariner-fe/helm
    const worker = fileContent('server/build/worker.mjs')
    expect(worker).not.toContain('const CORE_CALLS')
    expect(worker).not.toContain('const vueRouterTable')
    expect(worker).not.toContain('const readModuleRoutes')
    expect(worker).not.toContain('const helmFacade =')
    // Server rendering's server build, CSS file plugin, cargo modules and top-level check: chunks of their own, loaded
    // only by an `ssr` app's builds
    expect(worker).not.toContain('const reactDomClientStub')
    expect(worker).not.toContain('const serverCargoModule')
    // The render cache's policy (`ssr: { cache }`): its checks loaded only for an app that says `ssr: { … }`
    expect(worker).not.toContain('ssr.cache.vary')
    // The wrapper of Solid's plugin (its moduleParsed sees no external import): loaded only for an app with Solid's
    expect(worker).not.toContain('const modulesOnly')
    expect([...new Set(relativeImports('server/build/worker.mjs').dynamic)].sort()).toEqual([
      expect.stringMatching(/code\.mjs$/),
      expect.stringMatching(/css-file\.mjs$/),
      expect.stringMatching(/facade-code\.mjs$/),
      expect.stringMatching(/module-usage\.mjs$/),
      expect.stringMatching(/scan\.mjs$/),
      expect.stringMatching(/server-module\.mjs$/),
      expect.stringMatching(/solid-lazy-chunks\.mjs$/),
      expect.stringMatching(/ssr-cache\.mjs$/),
      expect.stringMatching(/top-level\.mjs$/),
      // What Vue's compiler reads imported prop types with on TypeScript 7: only for an app with @vitejs/plugin-vue
      expect.stringMatching(/vue-typescript\.mjs$/),
    ])
    // The Vue tools' code (Golar, vue-tsc, content mappers, compiler-sfc sidecars) is a chunk of its own, loaded
    // only for a navigator that reaches .vue files; the Svelte sidecars' (svelte/compiler) too, for .svelte files
    const types = fileContent('server/generate-types/worker.mjs')
    expect(types).not.toContain('golar')
    expect(types).not.toContain('svelte/compiler')
    expect(relativeImports('server/generate-types/worker.mjs').dynamic).toEqual([
      expect.stringMatching(/vue-declarations\.mjs$/),
      expect.stringMatching(/svelte-declarations\.mjs$/),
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
    expect(code).toContain('escapeHtml')
    expect(code).toContain('islandHtml')
    expect(code).not.toContain('createVueNavigator')
    expect(code).not.toContain('createReactNavigator')
  })

  it('navigator/vue.mjs, navigator/react.mjs, navigator/preact.mjs, navigator/svelte.mjs, navigator/solid.mjs and navigator/lit.mjs export their adapter, and so do their server entries', () => {
    expect(fileContent('navigator/vue.mjs')).toContain('createVueNavigator')
    expect(fileContent('navigator/react.mjs')).toContain('createReactNavigator')
    expect(fileContent('navigator/preact.mjs')).toContain('createPreactNavigator')
    expect(fileContent('navigator/vue-server.mjs')).toMatch(/export\s*\{[^}]*createVueNavigator/)
    expect(fileContent('navigator/react-server.mjs')).toMatch(/export\s*\{[^}]*createReactNavigator/)
    expect(fileContent('navigator/preact-server.mjs')).toMatch(/export\s*\{[^}]*createPreactNavigator/)
    // Svelte's: the adapter and `MarinerIsland`, nothing else (the server entry's helpers are a chunk's)
    for (const entry of ['navigator/svelte.mjs', 'navigator/svelte-server.mjs']) {
      expect(
        fileContent(entry)
          .match(/^export\s*\{([^}]*)\}/m)?.[1]
          .trim(),
        entry,
      ).toBe('MarinerIsland, createSvelteNavigator')
    }
    // Solid's the same way (the browser entry re-exports the chunk its server entry extends)
    for (const entry of ['navigator/solid.mjs', 'navigator/solid-server.mjs']) {
      expect(
        fileContent(entry)
          .match(/^export\s*\{([^}]*)\}/m)?.[1]
          .trim(),
        entry,
      ).toBe('MarinerIsland, createSolidNavigator')
    }
    // Lit's the same way
    for (const entry of ['navigator/lit.mjs', 'navigator/lit-server.mjs']) {
      expect(
        fileContent(entry)
          .match(/^export\s*\{([^}]*)\}/m)?.[1]
          .trim(),
        entry,
      ).toBe('MarinerIsland, createLitNavigator')
    }
    // An island inside an app: the same component in the browser's entry and the server's
    for (const entry of ['vue', 'vue-server', 'react', 'react-server', 'preact', 'preact-server']) {
      expect(fileContent(`navigator/${entry}.mjs`), entry).toMatch(/export\s*\{[^}]*\bMarinerIsland\b/)
    }
  })

  it("Svelte's components ship as Svelte source, which the app's Svelte compiles, each with its declarations", () => {
    for (const file of ['navigator/svelte/MarinerRoot', 'navigator/svelte/MarinerIsland', 'helm/svelte/HelmLink']) {
      const source = fileContent(`${file}.svelte`)
      // Plain JavaScript: an app compiles them with no TypeScript preprocessor
      expect(source, file).toMatch(/^<script>$/m)
      expect(source, file).not.toContain('lang="ts"')
      expect(fileContent(`${file}.svelte.d.ts`), file).toMatch(/^import type \{ Component\b[^}]*\} from 'svelte'$/m)
      // Their imports: Svelte, and mariner-fe by its exports (never a dist path: the app resolves them)
      for (const [, specifier] of source.matchAll(/^\s*import\s[^;]*?from\s*'([^']+)'/gm)) {
        expect(['svelte', 'mariner-fe/navigator', 'mariner-fe/helm'], `${file}: ${specifier}`).toContain(specifier)
      }
    }
    // The entries import them by the package's name (resolved through its exports by the app's bundler and Svelte)
    expect(packageImports('navigator/svelte.mjs')).toEqual(
      expect.arrayContaining([
        'mariner-fe/navigator/svelte/MarinerRoot.svelte',
        'mariner-fe/navigator/svelte/MarinerIsland.svelte',
      ]),
    )
    expect(packageImports('helm/svelte.mjs')).toContain('mariner-fe/helm/svelte/HelmLink.svelte')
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
    // (preact/hooks for `MarinerIsland`'s state; preact from the adapter and `_chunks/library/preact-app.mjs`)
    expect(graphImports('navigator/preact.mjs')).toEqual(['preact', 'preact/hooks'])
    // (its root and `MarinerIsland` are Svelte source the app compiles: `.svelte` files of the package)
    expect(graphImports('navigator/svelte.mjs')).toEqual([
      'mariner-fe/navigator/svelte/MarinerIsland.svelte',
      'mariner-fe/navigator/svelte/MarinerRoot.svelte',
      'svelte',
    ])
    // (`@solidjs/web`: Solid 2's DOM renderer, `render` and `hydrate`)
    expect(graphImports('navigator/solid.mjs')).toEqual(['@solidjs/web', 'solid-js'])
    // (`@lit-labs/ssr-client`: Lit's `hydrate`, and its hydration support for LitElement)
    expect(graphImports('navigator/lit.mjs')).toEqual([
      '@lit-labs/ssr-client',
      '@lit-labs/ssr-client/lit-element-hydrate-support.js',
      'lit',
      'lit/directive.js',
      'lit/static-html.js',
    ])
    // The hydration support patches LitElement as Lit evaluates it: the adapter's first import, kept although it
    // imports nothing (`build.config.ts`: obuild takes externals as free of side effects)
    expect(packageImports('_chunks/library/lit.mjs')[0]).toBe('@lit-labs/ssr-client/lit-element-hydrate-support.js')
    expect(fileContent('_chunks/library/lit.mjs')).toMatch(
      /^import "@lit-labs\/ssr-client\/lit-element-hydrate-support\.js";$/m,
    )
    // Not bundled: the adapters are a few kilobytes with the chunks they load (their error handling, measures and
    // hydrate included; ~6.7 KB and ~7.9 KB). `navigator/react.mjs` re-exports the chunk holding the adapter and
    // the tree it renders, which its server entry renders too. Raised from 5.5 and 6.5 KiB (5,616 and 5,702 bytes)
    // for `MarinerIsland`, an island inside an app, with the attributes it shares with `islandHtml` (~1 KB each,
    // React's with `escapeHtml` for its fallback); an app that never renders one leaves it out (Vue's definition is
    // pure). React's raised from 7 KiB (7,023 bytes) for the hydration a router holds (a React Router app's `lazy`
    // route: `mariner-fe/helm/react-router`'s holds, an update meanwhile rendered once hydrated), ~500 bytes, and
    // from 7.5 KiB (7,513 bytes) for `MarinerIsland`'s fallback as text in the browser (Trusted Types), ~340
    const graphSize = (entry: string) => staticGraph(entry).reduce((sum, file) => sum + fileSize(file), 0)
    expect(graphSize('navigator/vue.mjs')).toBeLessThan(6.75 * 1024)
    expect(graphSize('navigator/react.mjs')).toBeLessThan(7.75 * 1024)
    // Preact's (~8.2 KB): React's parts, and the hydration mismatches Preact tells through its `options` hook. Raised
    // from 7.75 KiB (~7.6 KB) for the same fallback, the server's islands counted until Preact adopted them
    expect(graphSize('navigator/preact.mjs')).toBeLessThan(8.25 * 1024)
    // Svelte's (~6.1 KB with its chunks, and ~2.9 KB of Svelte source the app compiles: the root (an error boundary)
    // and `MarinerIsland`)
    expect(graphSize('navigator/svelte.mjs')).toBeLessThan(6.25 * 1024)
    expect(
      fileSize('navigator/svelte/MarinerRoot.svelte') + fileSize('navigator/svelte/MarinerIsland.svelte'),
    ).toBeLessThan(3.25 * 1024)
    // Solid's (~8.7 KB with its chunks): its hydration's checks (the server's nodes claimed once it ended, Solid's
    // hydration state made ready for a late island, a mismatch rendered again) and `MarinerIsland`
    expect(graphSize('navigator/solid.mjs')).toBeLessThan(9 * 1024)
    // Lit's (~11.4 KB with its chunks): the root element it defines per component and tag, its hydration's checks
    // (the server's parts adopted, a structural mismatch rendered again, the server's HTML put back) and
    // `MarinerIsland`, a directive
    expect(graphSize('navigator/lit.mjs')).toBeLessThan(12 * 1024)
  })

  it('the server entries add only their framework’s server renderer, external, to the adapter they extend', () => {
    const graphImports = (entry: string) => [...new Set(staticGraph(entry).flatMap(packageImports))].sort()
    expect(graphImports('navigator/vue-server.mjs')).toEqual(['vue', 'vue/server-renderer'])
    expect(graphImports('navigator/react-server.mjs')).toEqual(['react', 'react-dom/client', 'react-dom/server'])
    expect(graphImports('navigator/preact-server.mjs')).toEqual(['preact', 'preact-render-to-string', 'preact/hooks'])
    expect(graphImports('navigator/svelte-server.mjs')).toEqual([
      'mariner-fe/navigator/svelte/MarinerIsland.svelte',
      'mariner-fe/navigator/svelte/MarinerRoot.svelte',
      'svelte',
      'svelte/server',
    ])
    // Solid's renderer is `@solidjs/web` itself: a server build resolves it to Solid's server build
    expect(graphImports('navigator/solid-server.mjs')).toEqual(['@solidjs/web', 'solid-js'])
    expect(fileContent('navigator/solid-server.mjs')).toMatch(/import \{ renderToStream \} from "@solidjs\/web"/)
    // Lit's: `@lit-labs/ssr` (a server build maps Lit's packages to their `node/` builds)
    expect(packageImports('navigator/lit-server.mjs')).toEqual(['@lit-labs/ssr', '@lit-labs/ssr/lib/render-result.js'])
    expect(graphImports('navigator/lit-server.mjs')).toEqual(
      [...graphImports('navigator/lit.mjs'), '@lit-labs/ssr', '@lit-labs/ssr/lib/render-result.js'].sort(),
    )
    expect(packageImports('navigator/vue-server.mjs')).toContain('vue/server-renderer')
    expect(packageImports('navigator/react-server.mjs')).toContain('react-dom/server')
    expect(packageImports('navigator/preact-server.mjs')).toEqual(['preact-render-to-string'])
    expect(packageImports('navigator/svelte-server.mjs')).toEqual([
      'svelte/server',
      'mariner-fe/navigator/svelte/MarinerRoot.svelte',
    ])
    // The browser's adapter (mount and hydrate) and `MarinerIsland`, not a copy of them
    expect(staticGraph('navigator/vue-server.mjs')).toContain('navigator/vue.mjs')
    expect(staticGraph('navigator/react-server.mjs')).toEqual(
      expect.arrayContaining(staticGraph('navigator/react.mjs').filter((file) => file !== 'navigator/react.mjs')),
    )
    expect(staticGraph('navigator/preact-server.mjs')).toEqual(
      expect.arrayContaining(staticGraph('navigator/preact.mjs').filter((file) => file !== 'navigator/preact.mjs')),
    )
    expect(staticGraph('navigator/svelte-server.mjs')).toContain('navigator/svelte.mjs')
    expect(staticGraph('navigator/solid-server.mjs')).toEqual(
      expect.arrayContaining(staticGraph('navigator/solid.mjs').filter((file) => file !== 'navigator/solid.mjs')),
    )
    expect(staticGraph('navigator/lit-server.mjs')).toEqual(
      expect.arrayContaining(staticGraph('navigator/lit.mjs').filter((file) => file !== 'navigator/lit.mjs')),
    )
    // Vue's holds the router and the pinia per page view (`pageViewRouter`, `pageViewPinia`: ~3.6 KB); React's its
    // HTML in parts on a page written in order (the shell, then each flush: ~1.4 KB, 2 KiB until then); Preact's
    // its render alone (~1.2 KB), and Svelte's (~1.5 KB: its render, given up on the call's abort)
    for (const [entry, limit] of [
      ['navigator/vue-server.mjs', 6 * 1024],
      ['navigator/react-server.mjs', 3 * 1024],
      ['navigator/preact-server.mjs', 1.5 * 1024],
      ['navigator/svelte-server.mjs', 1.75 * 1024],
      // Solid's (~1.3 KB: its render, `renderToStream` awaited with the island's id and the call's signal)
      ['navigator/solid-server.mjs', 1.5 * 1024],
      // Lit's (~1.3 KB: its render, `@lit-labs/ssr`'s result collected, given up on the call's abort)
      ['navigator/lit-server.mjs', 1.5 * 1024],
    ] as const) {
      expect(fileSize(entry), entry).toBeLessThan(limit)
      expect(fileContent(entry), entry).not.toContain('createRoot(')
    }
  })

  it('no browser module reaches a server renderer: the adapters, the navigator entry, the island, Lighthouse, Helm', () => {
    const renderers = [
      'vue/server-renderer',
      'react-dom/server',
      'preact-render-to-string',
      'svelte/server',
      '@lit-labs/ssr',
      '@lit-labs/ssr/lib/render-result.js',
    ]
    for (const entry of [
      'navigator/index.mjs',
      'navigator/vue.mjs',
      'navigator/react.mjs',
      'navigator/preact.mjs',
      'navigator/svelte.mjs',
      'navigator/solid.mjs',
      'navigator/lit.mjs',
      'island/index.mjs',
      'lighthouse/index.mjs',
      'lighthouse/vue.mjs',
      'lighthouse/react.mjs',
      'lighthouse/preact.mjs',
      'lighthouse/svelte.mjs',
      'lighthouse/solid.mjs',
      'lighthouse/lit.mjs',
      'helm/index.mjs',
      'helm/vue.mjs',
      'helm/react.mjs',
      'helm/preact.mjs',
      'helm/svelte.mjs',
      'helm/solid.mjs',
      'helm/lit.mjs',
      'helm/vue-router.mjs',
      'helm/react-router.mjs',
      'helm/tanstack-router.mjs',
    ]) {
      const graph = fullGraph(entry)
      for (const renderer of renderers) expect(graph.flatMap(packageImports), entry).not.toContain(renderer)
      expect(graph, entry).not.toContain('navigator/vue-server.mjs')
      expect(graph, entry).not.toContain('navigator/react-server.mjs')
      expect(graph, entry).not.toContain('navigator/preact-server.mjs')
      expect(graph, entry).not.toContain('navigator/svelte-server.mjs')
      expect(graph, entry).not.toContain('navigator/solid-server.mjs')
      expect(graph, entry).not.toContain('navigator/lit-server.mjs')
      expect(graph, entry).not.toContain('helm/react-router-server.mjs')
      expect(graph, entry).not.toContain('helm/tanstack-router-server.mjs')
      for (const file of graph) {
        expect(fileContent(file), `${entry}: ${file}`).not.toMatch(
          /renderToString|renderToReadableStream|renderToStream/,
        )
      }
    }
    expect(fileContent('island/mariner-island.js')).not.toMatch(/renderToString|renderToReadableStream|server-renderer/)
    // Svelte's source components: never its server renderer
    for (const file of [
      'navigator/svelte/MarinerRoot.svelte',
      'navigator/svelte/MarinerIsland.svelte',
      'helm/svelte/HelmLink.svelte',
    ]) {
      expect(fileContent(file), file).not.toContain('svelte/server')
    }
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
    // Readable (an app's bundler minifies it, sail dev serves it): not what a built page downloads. ~17.7 KB: streamed
    // pages (`<mariner-swap>`, the `stream` wait) took it from ~15.3 KB past 16 KiB
    expect(fileSize('island/index.mjs')).toBeLessThan(18 * 1024)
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
    // ~10 KB, ~3.9 KB gzipped (the readable entry: ~17.8 KB; 10,071 and 3,999 bytes with the markers leaving the page,
    // 10,080 and 4,009 with the `props` property taking JSON: an island inside a React app). Server rendering's hydration (the `ssr` attribute,
    // the copy of the server's HTML, `hydrate`'s phase and `info`, `mountIsland`'s `ssr`) took it from ~8.1 KB past
    // 8 KiB to ~8.7 KB (8.75 KiB); streamed pages (`<mariner-swap>`: a result's head part moved, its Lighthouse state
    // handed to `restore`, its stylesheets waited for, its islands' attributes and HTML swapped in; the `stream` wait,
    // the islands before a marker begun) added ~1.3 KB, ~450 bytes gzipped: 10.25 KiB and 4 KiB (the user's call,
    // 2026-12-09: in this file, not a second one)
    expect(size).toBeLessThan(10.25 * 1024)
    expect(size).toBeLessThan(readable * 0.7)
    expect(gzipped).toBeLessThan(4 * 1024)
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
    // Read in development (freeze, refused writes throw), replaced by the app's bundler or the shared build, which
    // writes in the other too (undefined anywhere else)
    expect(code).toContain('process.env.NODE_ENV')
    expect(code).toContain('typeof __MARINER_DEV__')
  })

  it('the Lighthouse core is small: under 11.5 KiB minified, 5 KiB gzipped (what a page downloads once)', () => {
    const readable = fileContent('lighthouse/index.mjs')
    // What the shared build makes of it in production (`build-shared.ts` `coreDevelopment`), minified
    const production = readable
      .replaceAll('process.env.NODE_ENV', '"production"')
      .replaceAll('__MARINER_DEV__', 'false')
    const minified = minifySync('index.mjs', production, { module: true, compress: true, mangle: { toplevel: true } })
    expect(minified.errors).toEqual([])
    const gzipped = gzipSync(minified.code).length
    console.log(
      `    📄 lighthouse/index.mjs: ${formatKB(minified.code.length)} minified (${formatKB(gzipped)} gzip; readable ${formatKB(readable.length)})`,
    )
    // ~11.8 KB, ~5 KB gzipped (readable ~26.6 KB): alien-signals' system is ~1.8 KB of it. `restore` (a streamed
    // result's state handed over late) replaced the startup's own reading of the server's state: 48 bytes smaller. Beacons raised it from
    // 10 KiB and 4 KiB (~9.3 and ~3.8 KB before): their actions (a method on every app's handle, learned from a
    // definition or the map), owner lists and the second definition's checks, the map's initial values. Tasks (async
    // actions: their calls, `pending`, the newest call aborting the one before) took the gzip limit from 4.75 KiB,
    // after `__MARINER_DEV__` let the minifier drop the development messages (~700 bytes, ~220 gzipped)
    expect(minified.code.length).toBeLessThan(11.5 * 1024)
    expect(gzipped).toBeLessThan(5 * 1024)
    expect(readable.length).toBeLessThan(27 * 1024)
    for (const message of ['did nothing', 'may not be named', 'wrote a promise']) {
      expect(readable).toContain(message)
      expect(minified.code).not.toContain(message)
    }
  })

  it('the Lighthouse bindings import their framework and the core by its name, nothing else', () => {
    const graphImports = (entry: string) => [...new Set(staticGraph(entry).flatMap(packageImports))].sort()
    expect(graphImports('lighthouse/vue.mjs')).toEqual(['mariner-fe/lighthouse', 'vue'])
    expect(graphImports('lighthouse/react.mjs')).toEqual(['mariner-fe/lighthouse', 'react'])
    expect(graphImports('lighthouse/preact.mjs')).toEqual(['mariner-fe/lighthouse', 'preact', 'preact/hooks'])
    // (svelte/reactivity's `createSubscriber`: a subscription while something reads the value)
    expect(graphImports('lighthouse/svelte.mjs')).toEqual(['mariner-fe/lighthouse', 'svelte', 'svelte/reactivity'])
    expect(graphImports('lighthouse/solid.mjs')).toEqual(['mariner-fe/lighthouse', 'solid-js'])
    // (Lit's controllers need nothing of Lit's at run time: the host is the element)
    expect(graphImports('lighthouse/lit.mjs')).toEqual(['mariner-fe/lighthouse'])
    expect(relativeImports('lighthouse/vue.mjs')).toEqual({ static: [], dynamic: [] })
    // The context createReactNavigator provides the app with: one chunk, both entries import it
    expect(relativeImports('lighthouse/react.mjs')).toEqual({ static: ['_chunks/library/react-app.mjs'], dynamic: [] })
    expect(staticGraph('navigator/react.mjs')).toContain('_chunks/library/react-app.mjs')
    expect(fileContent('_chunks/library/react-app.mjs')).toMatch(/createContext\(null\)/)
    // Preact's: the mount (its app, whether it hydrates) createPreactNavigator provides, in one chunk the same way
    expect(relativeImports('lighthouse/preact.mjs')).toEqual({
      static: ['_chunks/library/preact-app.mjs'],
      dynamic: [],
    })
    expect(staticGraph('navigator/preact.mjs')).toContain('_chunks/library/preact-app.mjs')
    expect(packageImports('_chunks/library/preact-app.mjs')).toEqual(['preact'])
    // Svelte's: the mount createSvelteNavigator puts in every mount's context, one chunk the same way
    expect(relativeImports('lighthouse/svelte.mjs')).toEqual({
      static: ['_chunks/library/svelte-app.mjs'],
      dynamic: [],
    })
    expect(staticGraph('navigator/svelte.mjs')).toContain('_chunks/library/svelte-app.mjs')
    expect(packageImports('_chunks/library/svelte-app.mjs')).toEqual(['svelte'])
    // Solid's: the mount createSolidNavigator provides (its context), one chunk the same way
    expect(relativeImports('lighthouse/solid.mjs')).toEqual({ static: ['_chunks/library/solid-app.mjs'], dynamic: [] })
    expect(staticGraph('navigator/solid.mjs')).toContain('_chunks/library/solid-app.mjs')
    expect(packageImports('_chunks/library/solid-app.mjs')).toEqual(['solid-js'])
    // Lit's: the mount createLitNavigator gives its root element (its app, whether it hydrates), one chunk the same way
    expect(relativeImports('lighthouse/lit.mjs')).toEqual({ static: ['_chunks/library/lit-app.mjs'], dynamic: [] })
    expect(staticGraph('navigator/lit.mjs')).toContain('_chunks/library/lit-app.mjs')
    expect(packageImports('_chunks/library/lit-app.mjs')).toEqual([])
    for (const entry of [
      'lighthouse/vue.mjs',
      'lighthouse/react.mjs',
      'lighthouse/preact.mjs',
      'lighthouse/svelte.mjs',
      'lighthouse/solid.mjs',
      'lighthouse/lit.mjs',
    ]) {
      expect(fileSize(entry), entry).toBeLessThan(3 * 1024)
      // The core is never bundled into a binding
      expect(fileContent(entry), entry).not.toContain('checkDirty')
    }
  })

  it('the adapters and the navigator entry never load Lighthouse: an app that does not use it does not get it', () => {
    for (const entry of [
      'navigator/index.mjs',
      'navigator/vue.mjs',
      'navigator/react.mjs',
      'navigator/preact.mjs',
      'navigator/svelte.mjs',
      'navigator/solid.mjs',
      'navigator/lit.mjs',
    ]) {
      const graph = fullGraph(entry)
      expect(graph.flatMap(packageImports), entry).not.toContain('mariner-fe/lighthouse')
      expect(graph, entry).not.toContain('lighthouse/index.mjs')
      for (const file of graph) expect(fileContent(file), `${entry}: ${file}`).not.toContain('checkDirty')
    }
    // What they do give it: the mount's app name
    expect(fileContent('navigator/vue.mjs')).toContain('Symbol.for("mariner.app")')
    expect(fileContent('lighthouse/vue.mjs')).toContain('Symbol.for("mariner.app")')
  })

  it('runs the built core: one runtime on globalThis, its protocol and version, a beacon, its action and a computed', async () => {
    const key = Symbol.for('mariner.lighthouse')
    const holder = globalThis as Record<symbol, unknown>
    Reflect.deleteProperty(holder, key)
    type Beacon = { get(): unknown; set(value: unknown): void }
    try {
      const core = (await import(path.join(distDir, 'lighthouse/index.mjs'))) as {
        defineBeacon: (key: string, options: object) => Beacon & { inc(): boolean }
        lighthouse: (key: string) => Beacon & { inc(): boolean }
        computed: (fn: () => unknown) => { get(): unknown }
      }
      expect(holder[key]).toBeUndefined()
      const count = core.defineBeacon('count', { initial: 1, actions: { inc: (n: number) => n + 1 } })
      const double = core.computed(() => (count.get() as number) * 2)
      count.set(3)
      expect(core.lighthouse('count').inc()).toBe(true)
      expect(double.get()).toBe(8)
      const { version } = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8')) as {
        version: string
      }
      expect(holder[key]).toMatchObject({ protocol: 1, version })
    } finally {
      Reflect.deleteProperty(holder, key)
    }
  })

  it('the Helm core imports only mariner-fe/lighthouse, by its name: nothing bundled, no import()', () => {
    const code = fileContent('helm/index.mjs')
    expect(packageImports('helm/index.mjs')).toEqual(['mariner-fe/lighthouse'])
    expect(relativeImports('helm/index.mjs')).toEqual({ static: [], dynamic: [] })
    expect(code).not.toMatch(/\bimport\s*\(/)
    expect(code).not.toMatch(/^\s*export\s[^;]*?\sfrom\s*["']/m)
    // Lighthouse (and its alien-signals) is never bundled in: no license of its own to name
    expect(code).not.toContain('checkDirty')
    const { version } = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8')) as { version: string }
    expect(code).toContain(`const VERSION = ${JSON.stringify(version)}`)
    expect(code).not.toContain('__MARINER_VERSION__')
    expect(code).toContain('process.env.NODE_ENV')
    expect(code).toContain('typeof __MARINER_DEV__')
  })

  it('the Helm core is under 18.75 KiB minified, 7.75 KiB gzipped (Lighthouse not counted: the page has it once)', () => {
    const readable = fileContent('helm/index.mjs')
    // What the shared build makes of it in production (`build-shared.ts` `coreDevelopment`), minified
    const production = readable
      .replaceAll('process.env.NODE_ENV', '"production"')
      .replaceAll('__MARINER_DEV__', 'false')
    const minified = minifySync('index.mjs', production, { module: true, compress: true, mangle: { toplevel: true } })
    expect(minified.errors).toEqual([])
    const gzipped = gzipSync(minified.code).length
    console.log(
      `    📄 helm/index.mjs: ${formatKB(minified.code.length)} minified (${formatKB(gzipped)} gzip; readable ${formatKB(readable.length)})`,
    )
    // ~17.3 KB, ~7.1 KB gzipped (readable ~32.1 KB): the Navigation API's path and the History fallback, guards,
    // loaders, the commit in a View Transition, scroll/focus/announcement, coalescing, the pattern matcher, inspect;
    // (round 2, ~2.2 KB, ~0.7 KB gzipped) what the histories need: go, ask, settled, setState, match,
    // registerRoutes(router); (round 3a, ~0.6 KB) the map's tables; and the route handles, helm('app:name') (~0.85 KB,
    // ~0.3 KB gzipped: the API's main form, so the budget went from 17 to 18 KiB minified, 32 to 34 KiB readable).
    // Typed params, an app's query keys and a plain link's app out of shadow roots and mounts took it from 18,079 and
    // 7,422 bytes to 18,962 and 7,911, without the development checks (~0.4 KB, ~0.15 KB gzipped) it had until then
    expect(minified.code.length).toBeLessThan(18.75 * 1024)
    expect(gzipped).toBeLessThan(7.75 * 1024)
    expect(readable.length).toBeLessThan(36 * 1024)
  })

  it('the Helm bindings import their framework and the core by its name, nothing else', () => {
    const graphImports = (entry: string) => [...new Set(staticGraph(entry).flatMap(packageImports))].sort()
    expect(graphImports('helm/vue.mjs')).toEqual(['mariner-fe/helm', 'vue'])
    expect(graphImports('helm/react.mjs')).toEqual(['mariner-fe/helm', 'react'])
    expect(graphImports('helm/preact.mjs')).toEqual(['mariner-fe/helm', 'preact', 'preact/hooks'])
    // (`HelmLink` is Svelte source the app compiles)
    expect(graphImports('helm/svelte.mjs')).toEqual([
      'mariner-fe/helm',
      'mariner-fe/helm/svelte/HelmLink.svelte',
      'svelte',
      'svelte/reactivity',
    ])
    expect(relativeImports('helm/vue.mjs')).toEqual({ static: [], dynamic: [] })
    // The context createReactNavigator provides the app with (the chunk Lighthouse's binding shares)
    expect(relativeImports('helm/react.mjs')).toEqual({ static: ['_chunks/library/react-app.mjs'], dynamic: [] })
    expect(relativeImports('helm/preact.mjs')).toEqual({ static: ['_chunks/library/preact-app.mjs'], dynamic: [] })
    expect(relativeImports('helm/svelte.mjs')).toEqual({ static: ['_chunks/library/svelte-app.mjs'], dynamic: [] })
    // (`@solidjs/web`'s `dynamic`: `HelmLink`'s anchor, plain TypeScript)
    expect(graphImports('helm/solid.mjs')).toEqual(['@solidjs/web', 'mariner-fe/helm', 'solid-js'])
    expect(relativeImports('helm/solid.mjs')).toEqual({ static: ['_chunks/library/solid-app.mjs'], dynamic: [] })
    // (Lit's controllers and `helmLink`'s directive-free attributes: nothing of Lit's at run time)
    expect(graphImports('helm/lit.mjs')).toEqual(['mariner-fe/helm'])
    expect(relativeImports('helm/lit.mjs')).toEqual({ static: ['_chunks/library/lit-app.mjs'], dynamic: [] })
    expect(fileContent('helm/vue.mjs')).toContain('Symbol.for("mariner.app")')
    // Preact's ~3.3 KB: the subscription React's useSyncExternalStore does for the React binding (preact/hooks has none)
    for (const [entry, limit] of [
      ['helm/vue.mjs', 3 * 1024],
      // (3 KiB until it read an app's query keys too)
      ['helm/react.mjs', 3.25 * 1024],
      ['helm/preact.mjs', 3.5 * 1024],
      ['helm/svelte.mjs', 2.5 * 1024],
      // Solid's ~2.9 KB: `HelmLink` in plain TypeScript (Svelte's is source the app compiles)
      ['helm/solid.mjs', 3.25 * 1024],
      // Lit's ~3.6 KB: its controllers (`useHelm`, the leave guard) and `helmLink`, which navigates as its app with
      // `replace` and `state`
      ['helm/lit.mjs', 4 * 1024],
    ] as const) {
      expect(fileSize(entry), entry).toBeLessThan(limit)
      // The core is never bundled into a binding
      expect(fileContent(entry), entry).not.toContain('startViewTransition')
      expect(fileContent(entry), entry).not.toContain('mariner-fe/lighthouse')
    }
  })

  it('the histories import their router (vue-router: types only) and the core by its name, through one shared chunk', () => {
    const graphImports = (entry: string) => [...new Set(staticGraph(entry).flatMap(packageImports))].sort()
    expect(graphImports('helm/vue-router.mjs')).toEqual(['mariner-fe/helm'])
    // Lighthouse by its name too: `serverValue`, the hydration data a server render gave the app (server rendering)
    // (React and its root: the marker a commit of the page waits for, rendered after the router's page)
    expect(graphImports('helm/react-router.mjs')).toEqual([
      'mariner-fe/helm',
      'mariner-fe/lighthouse',
      'react',
      'react-dom/client',
      'react-router',
    ])
    // TanStack Router: its router and history, its hydration (`/ssr/client`), React for the root's component
    expect(graphImports('helm/tanstack-router.mjs')).toEqual([
      '@tanstack/react-router',
      '@tanstack/react-router/ssr/client',
      'mariner-fe/helm',
      'mariner-fe/lighthouse',
      'react',
    ])
    // The page history and the normalizers: one chunk the three share, importing only the core
    for (const entry of ['helm/vue-router.mjs', 'helm/react-router.mjs', 'helm/tanstack-router.mjs'])
      expect(relativeImports(entry), entry).toEqual({ static: ['_chunks/library/history.mjs'], dynamic: [] })
    expect(packageImports('_chunks/library/history.mjs')).toEqual(['mariner-fe/helm'])
    expect(relativeImports('_chunks/library/history.mjs')).toEqual({ static: [], dynamic: [] })
    for (const file of [
      'helm/vue-router.mjs',
      'helm/react-router.mjs',
      'helm/tanstack-router.mjs',
      '_chunks/library/history.mjs',
    ]) {
      // The core is never bundled in
      expect(fileContent(file), file).not.toContain('startViewTransition')
      expect(fileContent(file), file).not.toMatch(/\bimport\s*\(/)
    }
    // React Router's UNSAFE API: in its history's entry alone, of every library file
    const library = fs
      .readdirSync(distDir, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.mjs') && !file.startsWith('cli') && !file.startsWith(`_chunks${path.sep}libs`))
      .filter((file) => !/^_chunks[\\/][^\\/]+\.mjs$/.test(file))
    const unsafe = library.filter((file) => fileContent(file).includes('UNSAFE_'))
    expect(unsafe.map((file) => file.split(path.sep).join('/'))).toEqual(['helm/react-router.mjs'])
    expect(fileContent('helm/react-router.mjs')).toMatch(
      /import \{[^}]*\bUNSAFE_createRouter\b[^}]*\} from "react-router"/,
    )
  })

  it("React Router's server entry: its static handler and router (no UNSAFE API), the browser entry's history, no browser module importing it", () => {
    const graphImports = (entry: string) => [...new Set(staticGraph(entry).flatMap(packageImports))].sort()
    expect(packageImports('helm/react-router-server.mjs').sort()).toEqual(['mariner-fe/helm', 'react-router'])
    expect(fileContent('helm/react-router-server.mjs')).toMatch(
      /import \{[^}]*\bcreateStaticHandler\b[^}]*\bcreateStaticRouter\b[^}]*\} from "react-router"/,
    )
    // `createHelmHistory` and `elsewhereRoute` are the browser entry's own (imported, not copied)
    const server = relativeImports('helm/react-router-server.mjs')
    expect({ ...server, static: server.static.toSorted() }).toEqual({
      static: ['_chunks/library/history.mjs', 'helm/react-router.mjs'],
      dynamic: [],
    })
    // (React and its root are the browser entry's: a server module's `react-dom/client` is a stub)
    expect(graphImports('helm/react-router-server.mjs')).toEqual([
      'mariner-fe/helm',
      'mariner-fe/lighthouse',
      'react',
      'react-dom/client',
      'react-router',
    ])
    // Small: the preparation, the stable router, the inert one (~7.8 KB readable, ~4.4 KB minified, ~2.2 KB gzipped;
    // a server module bundles it, no page loads it). Raised from 6 and 3.5 KiB (5,075 and 3,001 bytes) for the
    // error boundaries (the caught errors sent as React Router serializes them, an Error's message hidden in
    // production), `lazy` routes and the app's own `dataStrategy`; from 6.75, 4 and 2 KiB (~6.3, ~3.6 and ~1.8 KB) for
    // a form's action (its data, cookies and redirect, run once per page view)
    const code = fileContent('helm/react-router-server.mjs')
    const minified = minifySync('react-router-server.mjs', code.replace(/^import[^;\n]*from\s*"\.[^"]+";?$/gm, ''), {
      module: true,
      compress: true,
      mangle: { toplevel: true },
    })
    expect(minified.errors).toEqual([])
    expect(code.length).toBeLessThan(8 * 1024)
    expect(minified.code.length).toBeLessThan(4.75 * 1024)
    expect(gzipSync(minified.code).length).toBeLessThan(2.25 * 1024)
    expect(fileContent('helm/react-router-server.mjs')).not.toContain('startViewTransition')
    // Only a server module imports it: no browser entry, island, worker or other server entry reaches it
    const entries = fs
      .readdirSync(distDir, { recursive: true, encoding: 'utf8' })
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => file.endsWith('.mjs') && !/^(?:cli|_chunks)\//.test(file))
      .filter((file) => file !== 'helm/react-router-server.mjs')
    expect(entries).toContain('helm/react-router.mjs')
    for (const entry of entries) expect(fullGraph(entry), entry).not.toContain('helm/react-router-server.mjs')
  })

  it("TanStack Router's server entry: its router on a memory history, the browser entry's history and tree, no browser module importing it", () => {
    const graphImports = (entry: string) => [...new Set(staticGraph(entry).flatMap(packageImports))].sort()
    expect(packageImports('helm/tanstack-router-server.mjs').sort()).toEqual([
      '@tanstack/react-router',
      'mariner-fe/helm',
    ])
    expect(fileContent('helm/tanstack-router-server.mjs')).toMatch(
      /import \{[^}]*\bcreateMemoryHistory\b[^}]*\bcreateRouter\b[^}]*\} from "@tanstack\/react-router"/,
    )
    // `createHelmHistory`, the prepared tree and the revived errors are the browser entry's own (imported, not copied)
    const server = relativeImports('helm/tanstack-router-server.mjs')
    expect({ ...server, static: server.static.toSorted() }).toEqual({
      static: ['_chunks/library/history.mjs', 'helm/tanstack-router.mjs'],
      dynamic: [],
    })
    expect(graphImports('helm/tanstack-router-server.mjs')).toEqual([
      '@tanstack/react-router',
      '@tanstack/react-router/ssr/client',
      'mariner-fe/helm',
      'mariner-fe/lighthouse',
      'react',
    ])
    // Small: the preparation per page view, the stable router (~5.4 KB readable, ~2.9 KB minified, ~1.6 KB gzipped; a
    // server module bundles it, no page loads it)
    const code = fileContent('helm/tanstack-router-server.mjs')
    const minified = minifySync('tanstack-router-server.mjs', code.replace(/^import[^;\n]*from\s*"\.[^"]+";?$/gm, ''), {
      module: true,
      compress: true,
      mangle: { toplevel: true },
    })
    expect(minified.errors).toEqual([])
    expect(code.length).toBeLessThan(6 * 1024)
    expect(minified.code.length).toBeLessThan(3.25 * 1024)
    expect(gzipSync(minified.code).length).toBeLessThan(1.75 * 1024)
    expect(code).not.toContain('startViewTransition')
    // Only a server module imports it: no browser entry, island, worker or other server entry reaches it
    const entries = fs
      .readdirSync(distDir, { recursive: true, encoding: 'utf8' })
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => file.endsWith('.mjs') && !/^(?:cli|_chunks)\//.test(file))
      .filter((file) => file !== 'helm/tanstack-router-server.mjs')
    expect(entries).toContain('helm/tanstack-router.mjs')
    for (const entry of entries) expect(fullGraph(entry), entry).not.toContain('helm/tanstack-router-server.mjs')
  })

  it("the histories are under 8.5 KiB minified, 4 KiB gzipped (React Router's 10.25 and 4.75, TanStack Router's 9 and 4.25), with the chunk they share", () => {
    const measure = (entry: string) => {
      // One module: the chunk, then the entry, their relative imports dropped
      const chunk = fileContent('_chunks/library/history.mjs').replace(/^export\s*\{[^}]*\};?$/m, '')
      const code = [chunk, fileContent(entry)].join('\n').replace(/^import[^;\n]*from\s*"\.[^"]+";?$/gm, '')
      const minified = minifySync('history.mjs', code.replaceAll('process.env.NODE_ENV', '"production"'), {
        module: true,
        compress: true,
        mangle: { toplevel: true },
      })
      expect(minified.errors, entry).toEqual([])
      const gzipped = gzipSync(minified.code).length
      console.log(
        `    📄 ${entry} (+ history chunk): ${formatKB(minified.code.length)} minified (${formatKB(gzipped)} gzip)`,
      )
      return { minified: minified.code.length, gzipped }
    }
    // ~6.9 KB and ~3.1 KB (vue-router), ~9.9 KB and ~4.4 KB (React Router): the page history, the normalizers. React
    // Router's was ~7.9 KB and ~3.6 KB with the server's hydration data, under 8.5 and 4 KiB; raised for what the
    // server rendered beyond its loaders' data (~1.9 KB minified, ~0.8 KB gzipped): the errors its boundaries caught
    // made again, the server's data answering a `lazy` route's first load in place of its loaders, and the start
    // holding the island's hydration and keeping the app live (a redirect of its first loaders a page navigation)
    // TanStack Router's ~8.3 KB and ~3.8 KB: its history, the prepared tree (the elsewhere route, the root rendering
    // nothing there), the server's matches hydrated through TanStack's own `hydrate`, the start's hold
    const limits = {
      'helm/vue-router.mjs': [8.5, 4],
      'helm/react-router.mjs': [10.25, 4.75],
      'helm/tanstack-router.mjs': [9, 4.25],
    } as const
    for (const [entry, [minifiedLimit, gzipLimit]] of Object.entries(limits)) {
      const { minified, gzipped } = measure(entry)
      expect(minified, entry).toBeLessThan(minifiedLimit * 1024)
      expect(gzipped, entry).toBeLessThan(gzipLimit * 1024)
    }
    expect(fileSize('helm/vue-router.mjs')).toBeLessThan(3 * 1024)
    // (9 KiB until the page's commit waited for what React renders)
    expect(fileSize('helm/react-router.mjs')).toBeLessThan(9.25 * 1024)
    expect(fileSize('helm/tanstack-router.mjs')).toBeLessThan(7 * 1024)
  })

  it('the core, its bindings, the adapters, Lighthouse and the island never reach vue-router, React Router or TanStack Router, nor the histories', () => {
    for (const entry of [
      'helm/index.mjs',
      'helm/vue.mjs',
      'helm/react.mjs',
      'helm/preact.mjs',
      'helm/svelte.mjs',
      'helm/solid.mjs',
      'helm/lit.mjs',
      'navigator/index.mjs',
      'navigator/vue.mjs',
      'navigator/react.mjs',
      'navigator/preact.mjs',
      'navigator/svelte.mjs',
      'navigator/solid.mjs',
      'navigator/lit.mjs',
      'lighthouse/index.mjs',
      'lighthouse/vue.mjs',
      'lighthouse/react.mjs',
      'lighthouse/preact.mjs',
      'lighthouse/svelte.mjs',
      'lighthouse/solid.mjs',
      'lighthouse/lit.mjs',
      'island/index.mjs',
    ]) {
      const graph = fullGraph(entry)
      const imports = graph.flatMap(packageImports)
      expect(imports, entry).not.toContain('vue-router')
      expect(imports, entry).not.toContain('react-router')
      expect(
        imports.filter((name) => name.startsWith('@tanstack/')),
        entry,
      ).toEqual([])
      expect(graph, entry).not.toContain('_chunks/library/history.mjs')
      expect(graph, entry).not.toContain('helm/tanstack-router.mjs')
    }
  })

  it('the adapters, the navigator entry, Lighthouse and the island never load Helm: an app that does not route does not get it', () => {
    for (const entry of [
      'navigator/index.mjs',
      'navigator/vue.mjs',
      'navigator/react.mjs',
      'navigator/preact.mjs',
      'navigator/svelte.mjs',
      'navigator/solid.mjs',
      'navigator/lit.mjs',
      'lighthouse/index.mjs',
      'lighthouse/vue.mjs',
      'lighthouse/react.mjs',
      'lighthouse/preact.mjs',
      'lighthouse/svelte.mjs',
      'lighthouse/solid.mjs',
      'lighthouse/lit.mjs',
      'island/index.mjs',
    ]) {
      const graph = fullGraph(entry)
      expect(graph.flatMap(packageImports), entry).not.toContain('mariner-fe/helm')
      expect(graph, entry).not.toContain('helm/index.mjs')
      for (const file of graph) {
        expect(fileContent(file), `${entry}: ${file}`).not.toContain('startViewTransition')
        // (the Vue adapter hands an app's vue-router to its Helm history, when it has one: no Helm on its own)
        expect(fileContent(file), `${entry}: ${file}`).not.toMatch(/mariner\.helm(?!\.history")/)
      }
    }
  })

  it('runs the built Helm core: one runtime on globalThis, its protocol and version, a table, a route handle, the route beacon', async () => {
    const key = Symbol.for('mariner.helm')
    const holder = globalThis as Record<symbol, unknown>
    Reflect.deleteProperty(holder, key)
    try {
      const helm = (await import(path.join(distDir, 'helm/index.mjs'))) as typeof import('../helm/index')
      expect(holder[key]).toBeUndefined()
      const routes = helm.registerRoutes('shop', { product: '/shop/:id', files: '/files/:path*' })
      expect(routes.href('product', { id: 'a b' })).toBe('/shop/a%20b')
      expect(routes.href('files', { path: 'x/y' })).toBe('/files/x/y')
      expect(routes.match('/shop/7')).toEqual({ name: 'product', params: { id: '7' }, search: '', data: undefined })
      expect(helm.href('shop:product', { id: '1' })).toBe('/shop/1')
      // The route's handle, from any app: its pattern and URL; no page, so no match
      const product = helm.forApp('cart').helm('shop:product')
      expect(product).toMatchObject({ key: 'shop:product', app: 'shop', name: 'product', pattern: '/shop/:id' })
      expect(product.href({ id: '2' })).toBe('/shop/2')
      expect(product.get()).toBeNull()
      // No page here (Node): no route, and nothing to navigate
      expect(helm.currentRoute()).toMatchObject({ path: null, type: 'load' })
      expect(() => helm.navigate('/shop/1')).toThrow('no page to navigate')
      const { version } = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8')) as {
        version: string
      }
      expect(holder[key]).toMatchObject({ protocol: 1, version })
      expect(helm.inspect().tables()).toEqual([
        { app: 'shop', live: false, routes: { product: '/shop/:id', files: '/files/:path*' } },
      ])
      // The route is a beacon of the page's Lighthouse, owned by mariner
      const lighthouse = holder[Symbol.for('mariner.lighthouse')] as {
        inspect(): { beacons(): { key: string; owners: string[] | null }[] }
      }
      expect(lighthouse.inspect().beacons()).toContainEqual(
        expect.objectContaining({ key: 'mariner:helm', owners: ['mariner'] }),
      )
    } finally {
      Reflect.deleteProperty(holder, key)
    }
  })

  it('runs the built histories in Node: by the package’s names, their tables registered with its core, a URL that is not the app’s', () => {
    // In a Node of its own: the histories import the core as `mariner-fe/helm` (here an alias for the source), the
    // package's own dist by its exports, one runtime for all
    const script = `
      const vueRouter = await import('mariner-fe/helm/vue-router')
      const reactRouter = await import('mariner-fe/helm/react-router')
      const core = await import('mariner-fe/helm')
      const history = vueRouter.createHelmHistory({ app: 'docs', base: '/docs', routes: { page: '/:slug' } })
      const router = reactRouter.createHelmRouter([{ id: 'item', path: '/shop/:id' }], { app: 'shop' })
      const out = {
        location: history.location,
        href: history.createHref('/intro'),
        elsewhere: vueRouter.elsewhereRoute().name === Symbol.for('mariner:elsewhere'),
        last: router.routes.at(-1).id,
        matches: router.state.matches.map((match) => match.route.id),
        registered: core.registerRoutes(router),
        tables: core.inspect().tables(),
      }
      router.dispose()
      history.destroy()
      console.log(JSON.stringify(out))
    `
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: pkgDir,
      encoding: 'utf-8',
    })
    expect(JSON.parse(output)).toEqual({
      location: '/@mariner-elsewhere',
      href: '/docs/intro',
      elsewhere: true,
      last: 'mariner:elsewhere',
      matches: ['mariner:elsewhere'],
      registered: { table: { item: '/shop/:id' }, issues: [] },
      tables: [
        { app: 'docs', live: false, routes: { page: '/docs/:slug' } },
        { app: 'shop', live: false, routes: { item: '/shop/:id' } },
      ],
    })
  })

  it('the preview panel is self-contained too: sail dev and sail serve --preview serve it as one file', () => {
    const code = fileContent('preview/index.mjs')
    expect(packageImports('preview/index.mjs')).toEqual([])
    expect(relativeImports('preview/index.mjs')).toEqual({ static: [], dynamic: [] })
    expect(code).not.toMatch(/^\s*import\s/m)
    expect(code).toContain('mariner-preview-panel')
    // Not an entry of the package: no declarations, not in exports
    expect(fileExists('preview/index.d.mts')).toBe(false)
    // Readable (dev only): 17 KiB with server rendering's states (hydrated, the render's time, failures, the toggle)
    expect(fileSize('preview/index.mjs')).toBeLessThan(17 * 1024)
  })

  it('the overlay is self-contained as well: sail dev serves it, sail build --overlay writes it', () => {
    const code = fileContent('overlay/index.mjs')
    expect(packageImports('overlay/index.mjs')).toEqual([])
    expect(relativeImports('overlay/index.mjs')).toEqual({ static: [], dynamic: [] })
    expect(code).not.toMatch(/^\s*import\s/m)
    expect(code).toContain('mariner-dev-overlay')
    expect(fileExists('overlay/index.d.mts')).toBe(false)
    // ~18.3 KiB unminified (readable where it is served): Helm's section (~2.5 KiB) took it past 16 KiB. A page
    // loads it only when the overlay opens (Alt+Shift+M, ?mariner-overlay), never otherwise
    expect(fileSize('overlay/index.mjs')).toBeLessThan(20 * 1024)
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
    // The Nuxt module's template: code it writes into Nuxt's build dir, importing Nuxt's composables from its alias
    const nuxtTemplate = `"import { navigateTo, useAsyncData, useHead, useRequestEvent } from '#imports'"`
    expect(fileContent('nuxt/index.mjs')).toContain(nuxtTemplate)
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        const code = () => fs.readFileSync(full, 'utf-8').replace(nuxtTemplate, '')
        if (entry.isDirectory()) walk(full)
        else if (entry.name.endsWith('.mjs') && /(?:from|import)\s*\(?\s*["']#/.test(code()))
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
      expect(missing.stderr).toContain('--framework vue|react|preact|svelte|solid|lit|vanilla')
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
        fleets: { widgets: { apps: ['widget'], mode: 'isolated' } },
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
      'escapeHtml',
    ]) {
      expect(dts, name).toMatch(new RegExp(`\\b${name}\\b`))
    }
    expect(fileContent('navigator/vue.d.mts')).toContain('createVueNavigator')
    expect(fileContent('navigator/react.d.mts')).toContain('createReactNavigator')
    // Server rendering (experimental): the contract's `render` and `hydrate`, their types from every entry
    for (const entry of ['index', 'vue', 'react', 'vue-server', 'react-server']) {
      const declarations = fileContent(`navigator/${entry}.d.mts`)
      for (const name of ['RenderContext', 'RenderResult']) expect(declarations, `${entry}: ${name}`).toContain(name)
    }
    expect(fileContent('navigator/vue-server.d.mts')).toMatch(/createVueNavigator: typeof createVueNavigator/)
    expect(fileContent('navigator/react-server.d.mts')).toMatch(/createReactNavigator: typeof createReactNavigator/)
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
      'defineBeacon',
      'Beacon',
      'StateBeacon',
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

  it('Helm types: the global route map and event, the API and its types; the bindings name the core by its package', () => {
    const dts = fileContent('helm/index.d.mts')
    for (const name of [
      'declare global',
      'interface MarinerRoutes',
      "'mariner-helm:navigate'",
      'ParamsOf',
      'RouteMatch',
      'Routes',
      'Helm',
      'HelmRuntime',
      'HelmInspector',
      'PendingNavigation',
      'LinkParams',
      'RouteHandle',
      'HandleMatch',
      'defineRoutes',
      'helm',
      'registerRoutes',
      'setHelmBase',
      'HelmErrorDetail',
    ]) {
      expect(dts, name).toContain(name)
    }
    for (const binding of ['vue', 'react']) {
      const types = fileContent(`helm/${binding}.d.mts`)
      expect(types, binding).toMatch(/from ["']mariner-fe\/helm["']/)
      for (const name of ['useHelm', 'useHelmNavigate', 'useLeaveGuard', 'HelmLink', 'HelmLinkProps'])
        expect(types, `${binding}: ${name}`).toContain(name)
    }
    // What the adapters dispatch: Helm's error joins the union
    expect(fileContent('navigator/index.d.mts')).toContain('HelmErrorDetail')
    // registerRoutes(router), and what it gives
    for (const name of ['RoutedRouter', 'RouterRoutes', 'RouteIssue', 'AskOptions']) expect(dts, name).toContain(name)
  })

  it("the histories' types: their router's own types, nothing of Mariner's but what they declare", () => {
    const vue = fileContent('helm/vue-router.d.mts')
    expect(vue).toMatch(/from ["']vue-router["']/)
    for (const name of [
      'createHelmHistory',
      'elsewhereRoute',
      'pageGuardsFirst',
      'HelmHistoryOptions',
      'RouterHistory',
    ])
      expect(vue, name).toContain(name)
    const server = fileContent('helm/react-router-server.d.mts')
    expect(server).toMatch(/from ["']react-router["']/)
    for (const name of ['createHelmRouter', 'createHelmHistory', 'elsewhereRoute', 'pageGuardsFirst', 'DataRouter'])
      expect(server, name).toContain(name)
    const react = fileContent('helm/react-router.d.mts')
    expect(react).toMatch(/from ["']react-router["']/)
    for (const name of [
      'createHelmRouter',
      'createHelmHistory',
      'elsewhereRoute',
      'pageGuardsFirst',
      'HelmRouterOptions',
      'HelmHistoryOptions',
      'ReactRouterHistory',
      'DataRouter',
    ])
      expect(react, name).toContain(name)
    const tanstack = fileContent('helm/tanstack-router.d.mts')
    expect(tanstack).toMatch(/from ["']@tanstack\/react-router["']/)
    for (const name of [
      'createHelmRouter',
      'createHelmHistory',
      'pageGuardsFirst',
      'HelmRouterOptions',
      'HelmHistoryOptions',
    ])
      expect(tanstack, name).toContain(name)
    const tanstackServer = fileContent('helm/tanstack-router-server.d.mts')
    expect(tanstackServer).toMatch(/from ["']@tanstack\/react-router["']/)
    for (const name of ['createHelmRouter', 'createHelmHistory', 'pageGuardsFirst', 'HelmRouterOptions'])
      expect(tanstackServer, name).toContain(name)
    // The declarations name no chunk of Mariner's own: what an app's TypeScript sees is the public API
    for (const types of [vue, react, tanstack]) expect(types).not.toMatch(/from ["']\.\.?\//)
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
    expect(fileExists('navigator/vue-server.d.mts')).toBe(true)
    expect(fileExists('navigator/react-server.d.mts')).toBe(true)
    expect(fileExists('island/index.d.mts')).toBe(true)
    expect(fileExists('lighthouse/index.d.mts')).toBe(true)
    expect(fileExists('lighthouse/vue.d.mts')).toBe(true)
    expect(fileExists('lighthouse/react.d.mts')).toBe(true)
    expect(fileExists('helm/index.d.mts')).toBe(true)
    expect(fileExists('helm/vue.d.mts')).toBe(true)
    expect(fileExists('helm/react.d.mts')).toBe(true)
    expect(fileExists('helm/vue-router.d.mts')).toBe(true)
    expect(fileExists('helm/react-router.d.mts')).toBe(true)
    expect(fileExists('helm/react-router-server.d.mts')).toBe(true)
    expect(fileExists('helm/tanstack-router.d.mts')).toBe(true)
    expect(fileExists('helm/tanstack-router-server.d.mts')).toBe(true)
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
  /**
   * The dependencies the handler's Node-free code imports, plain JavaScript a Workers bundle takes as it is: its caches
   * (lru-cache: its default build reaches `node:diagnostics_channel` only by a dynamic import that may fail), the
   * request's cookies, SHA-256 and HMAC
   */
  const PORTABLE_PACKAGES = ['@noble/hashes/hmac.js', '@noble/hashes/sha2.js', 'cookie-es', 'lru-cache']
  const notPortable = (name: string) => !PORTABLE_PACKAGES.includes(name)

  it('mariner-fe/server and mariner-fe/nitro carry no CLI code', () => {
    for (const entry of [
      'server/index.mjs',
      'nitro/index.mjs',
      'nitro/runtime.mjs',
      'nitro/preview.mjs',
      'nitro/render.mjs',
      'nitro/proxy.mjs',
      'nitro/upgrade.mjs',
    ]) {
      const graph = fullGraph(entry)
      expect(graph.filter(cliCode), entry).toEqual([])
      const packages = new Set(graph.flatMap(packageImports))
      for (const name of CLI_PACKAGES) expect(packages, `${entry}: ${name}`).not.toContain(name)
      for (const file of graph) expect(fileContent(file), `${entry}: ${file}`).not.toContain('createBuildServer')
    }
  })

  it("the handler imports no Node module until a dir on disk, the preview pages or the proxy's client need one", () => {
    const graph = staticGraph('server/index.mjs')
    console.log(
      `    📄 mariner-fe/server at startup: ${formatKB(graph.reduce((sum, file) => sum + fileSize(file), 0))}`,
    )
    expect(graph.flatMap(packageImports).filter((name) => name.startsWith('node:'))).toEqual([])
    // node-files, preview-fetch and the proxy's client on Node (node-fetch, over undici): dynamic imports (of the entry,
    // or of a chunk it loads: `createMarinerHandler` is a chunk `mariner-fe/express` shares)
    const lazy = graph.flatMap((file) => relativeImports(file).dynamic)
    expect(lazy.some((file) => fileContent(file).includes('node:fs'))).toBe(true)
    expect(lazy.some((file) => packageImports(file).includes('undici'))).toBe(true)
    expect(graph.flatMap(packageImports)).not.toContain('undici')
  })

  it('the Nitro runtime imports nothing of Node, not even lazily (Workers bundle all of it)', () => {
    const graph = fullGraph('nitro/runtime.mjs')
    expect(graph.flatMap((file) => relativeImports(file).dynamic)).toEqual([])
    for (const file of graph) {
      expect(packageImports(file).filter(notPortable), file).toEqual([])
      expect(fileContent(file), file).not.toMatch(/["']node:/)
    }
  })

  it("the Nitro module's render service and proxy import nothing of Node but the render scope's node:async_hooks, lazily", () => {
    for (const entry of ['nitro/render.mjs', 'nitro/proxy.mjs']) {
      const graph = fullGraph(entry)
      console.log(
        `    📄 ${entry} with what it may load: ${formatKB(graph.reduce((sum, file) => sum + fileSize(file), 0))}`,
      )
      // The scoped runtimes' cores, mariner-fe's own (the server build bundles them), and the portable packages
      const packages = new Set(graph.flatMap(packageImports))
      expect(
        [...packages].filter(
          (name) => name !== 'mariner-fe/lighthouse' && name !== 'mariner-fe/helm' && notPortable(name),
        ),
      ).toEqual([])
      // A Workers bundle takes it with nodejs_compat (Nitro's cloudflare presets), else globalThis.AsyncLocalStorage
      const lazyNode = graph.flatMap((file) =>
        [...fileContent(file).matchAll(/import\(\s*["'](node:[^"']+)["']\s*\)/g)].map((match) => match[1]),
      )
      expect([...new Set(lazyNode)], entry).toEqual(entry === 'nitro/render.mjs' ? ['node:async_hooks'] : [])
      for (const file of graph) expect(fileContent(file), `${entry}: ${file}`).not.toMatch(/["']node:(?!async_hooks)/)
    }
    // The proxy never loads the render service itself: the handler hands it the service
    expect(fullGraph('nitro/proxy.mjs')).not.toContain('nitro/render.mjs')
  })

  it("the tunnel of a site's WebSockets is an entry of its own: node:http and node:https, and no other Nitro entry reaches it", () => {
    const graph = fullGraph('nitro/upgrade.mjs')
    expect([...new Set(graph.flatMap(packageImports).filter(notPortable))].sort()).toEqual(['node:http', 'node:https'])
    for (const entry of ['nitro/runtime.mjs', 'nitro/render.mjs', 'nitro/proxy.mjs']) {
      expect(fullGraph(entry), entry).not.toContain('nitro/upgrade.mjs')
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
      'createMarinerRenderer',
      'MarinerRendererOptions',
      'RenderIslandsInput',
      'RenderIslandsResult',
      'ServerModuleLoader',
      'streamedMarkup',
      'inOrderMarkup',
      'InOrderIsland',
      'embeddedCargo',
      'RenderStreamStart',
      'RenderedApp',
      'MarinerProxyOptions',
      'ProxyMode',
      'PROXY_MODES',
      'RenderCallOptions',
    ]) {
      expect(fileContent('server/index.d.mts'), name).toContain(name)
    }
    expect(fileContent('nitro/index.d.mts')).toContain('MarinerNitroOptions')
  })

  it('exports the Express middleware (experimental): Express never imported, the streamed pages loaded on demand', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    expect(pkg.exports['./express']).toEqual({
      types: './dist/express/index.d.mts',
      import: './dist/express/index.mjs',
    })
    expect(pkg.peerDependenciesMeta.express).toEqual({ optional: true })
    for (const name of [
      'mariner',
      'islandTag',
      'cargoScript',
      'MarinerExpressOptions',
      'MarinerLocals',
      'IslandTagOptions',
    ]) {
      expect(fileContent('express/index.d.mts'), name).toContain(name)
    }
    const graph = staticGraph('express/index.mjs')
    for (const file of graph) expect(packageImports(file), file).not.toContain('express')
    // The proxy's streamed pages and the node adapter are lazy: a buffered page needs neither
    const lazy = ['_chunks/library/proxy.mjs', '_chunks/library/node-adapter.mjs']
    for (const file of lazy) expect(fileContent(file)).toBeTruthy()
    expect(graph.filter((file) => lazy.includes(file))).toEqual([])
    expect(fullGraph('express/index.mjs')).toEqual(expect.arrayContaining(lazy))
  })

  it('exports the Next.js entries (experimental): the components server only, the Pages Router’s React only, the proxy’s without a renderer', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    for (const entry of ['pages', 'proxy']) {
      expect(pkg.exports[`./next/${entry}`]).toEqual({
        types: `./dist/next/${entry}.d.mts`,
        import: `./dist/next/${entry}.mjs`,
      })
    }
    // Next's edge runtime resolves `edge-light`: the same API over HTTP only
    expect(pkg.exports['./next']).toEqual({
      types: './dist/next/index.d.mts',
      'edge-light': './dist/next/edge.mjs',
      import: './dist/next/index.mjs',
    })
    expect(Object.keys(pkg.exports['./next'])).toEqual(['types', 'edge-light', 'import'])
    expect(fullGraph('next/edge.mjs').some((file) => fileContent(file).includes('createRenderService'))).toBe(false)
    expect(
      fullGraph('next/edge.mjs')
        .flatMap(packageImports)
        .filter((name) => name.startsWith('node:') || name === 'lru-cache'),
    ).toEqual([])
    expect(pkg.peerDependenciesMeta.next).toEqual({ optional: true })
    for (const name of ['createMariner', 'MarinerNextOptions', 'MarinerIslandProps', 'MarinerPageData', 'IslandView']) {
      expect(fileContent('next/index.d.mts'), name).toContain(name)
    }
    expect(fileContent('next/pages.d.mts')).toContain('MarinerIsland')
    expect(fileContent('next/proxy.d.mts')).toContain('marinerProxy')
    const packagesOf = (entry: string) => [...new Set(staticGraph(entry).flatMap(packageImports))].sort()
    // Next leaves the package to Node: its own modules by their files (no exports map in next). Over HTTP it loads no
    // renderer and no `node:` module (an edge route can take it); the renderer in process (`dist`) is a dynamic import
    expect(packagesOf('next/index.mjs')).toEqual(expect.arrayContaining(['next/headers.js', 'react', 'cookie-es']))
    expect(packagesOf('next/index.mjs').filter((name) => name.startsWith('node:') || name === 'lru-cache')).toEqual([])
    expect(staticGraph('next/index.mjs').some((file) => fileContent(file).includes('createRenderService'))).toBe(false)
    expect(fullGraph('next/index.mjs').some((file) => fileContent(file).includes('createRenderService'))).toBe(true)
    // In the browser's bundle of a Pages Router page: React and nothing else, no scanner, no renderer
    expect(packagesOf('next/pages.mjs')).toEqual(['react'])
    expect(
      staticGraph('next/pages.mjs')
        .map((file) => fileContent(file).length)
        .reduce((a, b) => a + b),
    ).toBeLessThan(5 * 1024)
    // The proxy is built apart from the pages: no React, no renderer
    expect(packagesOf('next/proxy.mjs')).toEqual([
      '@noble/hashes/hmac.js',
      '@noble/hashes/sha2.js',
      'cookie-es',
      'next/server.js',
    ])
    expect(fullGraph('next/proxy.mjs').some((file) => fileContent(file).includes('createRenderService'))).toBe(false)
  })

  it('exports the Nuxt module (experimental): the module and the server never take Vue, the component only Vue', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    expect(pkg.exports['./nuxt']).toEqual({ types: './dist/nuxt/index.d.mts', import: './dist/nuxt/index.mjs' })
    expect(pkg.peerDependenciesMeta.nuxt).toEqual({ optional: true })
    for (const name of ['MarinerNuxtOptions', 'MarinerIslandComponent', 'MarinerIslandProps', 'NuxtServerOptions']) {
      expect(fileContent('nuxt/index.d.mts'), name).toContain(name)
    }
    for (const name of ['createNuxtServer', 'marinerNitroPlugin', 'marinerServeHandler']) {
      expect(fileContent('nuxt/server.d.mts'), name).toContain(name)
    }
    // An edge preset (Nitro's Cloudflare presets resolve `workerd`, Vercel's and Netlify's edge `edge-light`) gets the
    // same plugin over HTTP only: no renderer, no `node:` module, and no `typeof window` (Nitro's Workers build replaces
    // that text, in strings too)
    expect(pkg.exports['./nuxt/server']).toEqual({
      types: './dist/nuxt/server.d.mts',
      workerd: './dist/nuxt/server-edge.mjs',
      'edge-light': './dist/nuxt/server-edge.mjs',
      import: './dist/nuxt/server.mjs',
    })
    const edge = fullGraph('nuxt/server-edge.mjs')
    expect(edge.some((file) => fileContent(file).includes('createRenderService'))).toBe(false)
    expect(edge.some((file) => fileContent(file).includes('typeof window'))).toBe(false)
    expect(edge.flatMap(packageImports).filter((name) => name.startsWith('node:') || name === 'lru-cache')).toEqual([])
    const packagesOf = (entry: string) => [...new Set(staticGraph(entry).flatMap(packageImports))].sort()
    // The module runs as Nuxt builds: it imports nothing of Nuxt, Nitro, h3 or Vue
    expect(packagesOf('nuxt/index.mjs').filter((name) => !name.startsWith('node:'))).toEqual([])
    // The server, in Nitro's build (left to Node): no Vue; over HTTP no renderer and no `node:` module, the renderer in
    // process (`dist`) a dynamic import
    expect(packagesOf('nuxt/server.mjs')).toEqual(expect.arrayContaining(['cookie-es']))
    expect(packagesOf('nuxt/server.mjs').filter((name) => name.startsWith('node:') || name === 'lru-cache')).toEqual([])
    expect(staticGraph('nuxt/server.mjs').some((file) => fileContent(file).includes('createRenderService'))).toBe(false)
    expect(fullGraph('nuxt/server.mjs').some((file) => fileContent(file).includes('createRenderService'))).toBe(true)
    expect(packagesOf('nuxt/server.mjs').filter((name) => /^(vue|nuxt|h3|nitropack)\b/.test(name))).toEqual([])
    // The component, in the app's bundle (browser and server): Vue and nothing else, a few KB
    expect(packagesOf('nuxt/runtime/component.mjs')).toEqual(['vue'])
    const component = staticGraph('nuxt/runtime/component.mjs')
    expect(component.some((file) => fileContent(file).includes('createRenderService'))).toBe(false)
    expect(component.map((file) => fileContent(file).length).reduce((a, b) => a + b)).toBeLessThan(6 * 1024)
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

  it('renders an ssr app of a dist dir through the built renderer (server rendering, experimental)', async () => {
    type Renderer = {
      renderIslands: (input: { islands: { app: string; props?: object }[] }) => Promise<{
        islands: { html?: string; attributes: Record<string, string>; error?: string }[]
      }>
    }
    const { createMarinerRenderer } = (await import(path.join(distDir, 'server/index.mjs'))) as {
      createMarinerRenderer: (options: { dist: string }) => Renderer
    }
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'mariner-pkg-renderer-'))
    try {
      fs.mkdirSync(path.join(dir, 'app1'))
      fs.writeFileSync(path.join(dir, 'app1/navigator.js'), 'export const navigator = {}\n')
      fs.writeFileSync(
        path.join(dir, 'app1/server-abcd1234.mjs'),
        'export const navigator = { render: async (props) => ({ html: `<p>${props.name}</p>` }) }\n',
      )
      fs.writeFileSync(
        path.join(dir, 'app1/mariner-manifest.json'),
        JSON.stringify({
          version: 1,
          name: 'app1',
          entry: 'navigator.js',
          exports: ['navigator'],
          files: [],
          integrity: {},
          navigators: [],
          shared: {},
          cargo: null,
          links: 'pinned',
          ssr: { server: 'server-abcd1234.mjs', css: [] },
        }),
      )
      const result = await createMarinerRenderer({ dist: dir }).renderIslands({
        islands: [{ app: 'app1', props: { name: 'built' } }],
      })
      expect(result.islands[0]).toMatchObject({
        html: '<p>built</p>',
        attributes: { src: '/app1/navigator.js', ssr: '' },
      })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('streams a call over HTTP through the built handler: each app its line as it finishes, then the end line', async () => {
    type Handler = ((request: Request) => Promise<Response>) & { close: () => void }
    const { createMarinerHandler, toNodeListener } = (await import(path.join(distDir, 'server/index.mjs'))) as {
      createMarinerHandler: (options: { dist: string; render: boolean }) => Handler
      toNodeListener: (handler: Handler) => http.RequestListener
    }
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'mariner-pkg-stream-'))
    const app = (name: string, delay: number) => {
      fs.mkdirSync(path.join(dir, name))
      fs.writeFileSync(path.join(dir, name, 'navigator.js'), 'export const navigator = {}\n')
      fs.writeFileSync(
        path.join(dir, name, 'server-abcd1234.mjs'),
        `export const navigator = { render: async (props) => { await new Promise((r) => setTimeout(r, ${delay})); return { html: '<p>' + props.name + '</p>' } } }\n`,
      )
      fs.writeFileSync(
        path.join(dir, name, 'mariner-manifest.json'),
        JSON.stringify({
          version: 1,
          name,
          entry: 'navigator.js',
          exports: ['navigator'],
          files: [],
          integrity: {},
          navigators: [],
          shared: {},
          cargo: null,
          links: 'pinned',
          ssr: { server: 'server-abcd1234.mjs', css: [] },
        }),
      )
    }
    app('slow', 600)
    app('fast', 0)
    const handler = createMarinerHandler({ dist: dir, render: true })
    const server = http.createServer(toNodeListener(handler))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as { port: number }
      const started = performance.now()
      const response = await fetch(`http://127.0.0.1:${port}/_mariner/render`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
        body: JSON.stringify({
          islands: [
            { app: 'slow', props: { name: 'late' }, id: 's1' },
            { app: 'fast', props: { name: 'soon' }, id: 'f1' },
          ],
        }),
      })
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8')
      // Each line as it comes off the socket, with when it came
      const lines: { line: { type: string; app?: string; markup?: string; head?: string }; at: number }[] = []
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
      let rest = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        rest += value
        let end: number
        while ((end = rest.indexOf('\n')) >= 0) {
          lines.push({ line: JSON.parse(rest.slice(0, end)), at: performance.now() - started })
          rest = rest.slice(end + 1)
        }
      }
      expect(lines.map(({ line }) => line.app ?? line.type)).toEqual(['start', 'fast', 'slow', 'end'])
      // The start line first, before any render (the modules to preload), then the fast app's long before the slow
      // app finishes
      const start = lines.shift()!
      expect(start.line).toEqual({
        type: 'start',
        head: '<link rel="modulepreload" href="/slow/navigator.js">\n<link rel="modulepreload" href="/fast/navigator.js">',
      })
      expect(start.at).toBeLessThan(lines[1]!.at - 300)
      expect(lines[0]!.at).toBeLessThan(lines[1]!.at - 300)
      expect(lines[0]!.line.markup).toBe(
        '<template data-mariner-result="fast"><template data-mariner-island="f1" src="/fast/navigator.js" ssr><p>soon</p></template></template><mariner-swap hidden></mariner-swap>',
      )
      expect(lines[1]!.line.markup).toContain('<p>late</p>')
    } finally {
      await new Promise((resolve) => server.close(resolve))
      handler.close()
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
      // A file (`./fleet.schema.json`), or one per condition
      const entry = typeof value === 'string' ? { default: value } : (value as Record<string, string>)
      for (const [condition, filePath] of Object.entries(entry)) {
        // A pattern (`./navigator/svelte/*.svelte`, Svelte's components): its dir holds files it matches
        if (filePath.includes('*')) {
          const [dir, suffix] = [path.dirname(filePath), path.basename(filePath).replace('*', '')]
          const matched = fs.readdirSync(path.join(pkgDir, dir)).filter((file) => file.endsWith(suffix))
          expect(matched, `exports["${key}"].${condition} → ${filePath} should match files`).not.toEqual([])
          continue
        }
        const fullPath = path.join(pkgDir, filePath)
        expect(fs.existsSync(fullPath), `exports["${key}"].${condition} → ${filePath} should exist`).toBe(true)
      }
    }
  })

  it('exports the adapters, the island runtime, Lighthouse and Helm as entries of their own', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    expect(Object.keys(pkg.exports)).toEqual(
      expect.arrayContaining([
        './navigator',
        './navigator/vue',
        './navigator/vue/server',
        './navigator/react',
        './navigator/react/server',
        './navigator/preact',
        './navigator/preact/server',
        './navigator/svelte',
        './navigator/svelte/server',
        './navigator/svelte/*.svelte',
        './navigator/solid',
        './navigator/solid/server',
        './navigator/lit',
        './navigator/lit/server',
        './island',
        './lighthouse',
        './lighthouse/vue',
        './lighthouse/react',
        './lighthouse/preact',
        './lighthouse/svelte',
        './lighthouse/solid',
        './lighthouse/lit',
        './helm',
        './helm/vue',
        './helm/react',
        './helm/preact',
        './helm/svelte',
        './helm/svelte/*.svelte',
        './helm/solid',
        './helm/lit',
        './helm/vue-router',
        './helm/react-router',
        './helm/react-router/server',
        './helm/tanstack-router',
        './helm/tanstack-router/server',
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
    for (const name of [
      'vue',
      'react',
      'react-dom',
      'preact',
      'preact-render-to-string',
      'svelte',
      'solid-js',
      '@solidjs/web',
      'lit',
      '@lit-labs/ssr-client',
      '@lit-labs/ssr',
      'vue-router',
      'react-router',
      '@tanstack/react-router',
    ]) {
      expect(pkg.peerDependencies[name], name).toBeDefined()
      expect(pkg.peerDependenciesMeta[name], name).toEqual({ optional: true })
    }
  })

  it("the routers: optional peers, exact devDependencies; React Router's range narrow (its UNSAFE createRouter)", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    // vue-router: its public RouterHistory interface, unchanged since 4.0
    expect(pkg.peerDependencies['vue-router']).toBe('^4.0.0 || ^5.0.0')
    // React Router: the minor createHelmRouter mirrors createBrowserRouter of (react-router.test.ts checks it)
    expect(pkg.peerDependencies['react-router']).toBe('~8.5.3')
    // TanStack Router: the minor its router's options and hydration were written against (tanstack-router.test.ts)
    expect(pkg.peerDependencies['@tanstack/react-router']).toBe('~1.171.0')
    for (const name of ['vue-router', 'react-router', '@tanstack/react-router'])
      expect(pkg.devDependencies[name], name).toMatch(/^\d+\.\d+\.\d+$/)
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
