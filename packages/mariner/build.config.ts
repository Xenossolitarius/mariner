import fs from 'node:fs'
import path from 'node:path'
import { defineBuildConfig } from 'obuild/config'
import { minifySync } from 'rolldown/utils'

// license: obuild now strips comments from bundled code, so THIRD-PARTY-LICENSES.md is where the
// bundled dependencies' licenses ship; keep it a plain, readable file instead of the default .gz

/**
 * The bundles are built one after the other into the same dist/, and obuild names every chunk
 * `_chunks/[name].mjs`: a chunk of a later bundle with the name of an earlier one's (both have a
 * `worker-pool` chunk once the CLI loads the build lazily) would overwrite it. The library's and the
 * workers' chunks (and the preview panel's and the dev overlay's, which have none) get folders of their own; the CLI's stay in
 * `_chunks/` (and its libraries in `_chunks/libs/`)
 */
let bundle: 'library' | 'workers' | 'preview' | 'overlay' | 'cli' = 'library'
const bundleOf = (input: unknown) => {
  const files = JSON.stringify(input)
  if (/cli[\\/]+index\.ts/.test(files)) return 'cli'
  if (/preview[\\/]+index\.ts/.test(files)) return 'preview'
  if (/overlay[\\/]+index\.ts/.test(files)) return 'overlay'
  return /worker\.ts/.test(files) ? 'workers' : 'library'
}

/**
 * The island runtime as pages load it from a build (`sail build` copies it to `mariner-island.js` and
 * `mariner-island-[hash].js`): `dist/island/index.mjs` (the `mariner-fe/island` entry, readable: an app's
 * bundler minifies it, `sail dev` serves it) minified, with a sourcemap back to it (its text included). No
 * banner and no `sourceMappingURL` comment: `sail build` adds both, with the version and the hashed name
 */
/** mariner-fe's version, for the Lighthouse runtime's `version` (the publish workflow sets it before the build) */
const pkgVersion = (
  JSON.parse(fs.readFileSync(new URL('package.json', import.meta.url), 'utf8')) as { version: string }
).version

/**
 * obuild puts every module of `node_modules` in a `_chunks/libs/` chunk. alien-signals is the Lighthouse core's
 * (`dist/lighthouse/index.mjs`), which imports nothing at all: it stays in the entry
 */
const inEntry = /[\\/]node_modules[\\/]alien-signals[\\/]/

/**
 * Svelte's components (`MarinerRoot`, `MarinerIsland`, `HelmLink`) as their source with their declarations, beside the
 * entries that import them by the package's name (`mariner-fe/navigator/svelte/*.svelte`, `mariner-fe/helm/svelte/
 * *.svelte`): an app's Svelte compiles them as its own, for the browser or the server
 */
const copySvelteComponents = (pkgDir: string) => {
  for (const area of ['navigator', 'helm']) {
    const from = path.join(pkgDir, 'src', area, 'svelte')
    const to = path.join(pkgDir, 'dist', area, 'svelte')
    fs.mkdirSync(to, { recursive: true })
    for (const file of fs.readdirSync(from)) {
      if (file.endsWith('.svelte') || file.endsWith('.svelte.d.ts'))
        fs.copyFileSync(path.join(from, file), path.join(to, file))
    }
  }
}

const minifyIsland = (pkgDir: string) => {
  const dir = path.join(pkgDir, 'dist', 'island')
  const result = minifySync('index.mjs', fs.readFileSync(path.join(dir, 'index.mjs'), 'utf8'), {
    module: true,
    compress: true,
    mangle: { toplevel: true },
    sourcemap: true,
  })
  if (result.errors.length > 0 || !result.map) {
    throw new Error(`mariner-island.js: ${result.errors.map((error) => error.message).join('; ') || 'no sourcemap'}`)
  }
  fs.writeFileSync(path.join(dir, 'mariner-island.js'), `${result.code.trimEnd()}\n`)
  const map = { ...result.map, file: 'mariner-island.js', sources: ['mariner-fe/island/index.mjs'] }
  fs.writeFileSync(path.join(dir, 'mariner-island.js.map'), JSON.stringify(map))
}

/**
 * Helm's pattern code as the library's server entries use it (`server/helm/match.ts`: which app has a page at a URL): a
 * copy of their own. Shared with `helm/index.ts`, Rolldown would move it into a chunk, and Helm's core, which every
 * page loads, would be two files
 */
const SERVER_PATTERN = '?server'
const serverPatterns = {
  name: 'mariner:server-patterns',
  resolveId(source: string, importer: string | undefined) {
    if (source !== '../../helm/pattern' || !importer || !/[\\/]server[\\/]helm[\\/]match\.ts$/.test(importer))
      return null
    return `${path.resolve(path.dirname(importer), source)}.ts${SERVER_PATTERN}`
  },
  load(id: string) {
    if (!id.endsWith(SERVER_PATTERN)) return null
    return { code: fs.readFileSync(id.slice(0, -SERVER_PATTERN.length), 'utf8'), moduleType: 'ts' as const }
  },
}

/** `fleet.schema.json` in the bundles without its descriptions, most of its text: they are for editors */
const bundledSchema = {
  name: 'mariner:bundled-schema',
  load(id: string) {
    if (!id.endsWith('fleet.schema.json')) return null
    const schema: unknown = JSON.parse(fs.readFileSync(id, 'utf8'), (key, value: unknown) =>
      key === 'description' && typeof value === 'string' ? undefined : value,
    )
    return { code: JSON.stringify(schema), moduleType: 'json' as const }
  },
}

/** The externals the library imports for their side effects alone: kept */
const SIDE_EFFECT_EXTERNALS = new Set(['@lit-labs/ssr-client/lit-element-hydrate-support.js'])

export default defineBuildConfig({
  entries: [
    // Library entries (consumed by user code) — with declarations. The navigator adapters are entries of
    // their own (`mariner-fe/navigator/vue`, `/react`, `/preact`, `/svelte`, `/solid`, `/lit`), each importing its
    // framework: `mariner-fe/navigator`, bundled into every app, imports none. Their server entries (`/vue/server`,
    // `/react/server`, `/preact/server`, `/svelte/server`, `/solid/server`, `/lit/server`: server rendering,
    // experimental) are the only modules importing a server renderer (`vue/server-renderer`, `react-dom/server`,
    // `preact-render-to-string`, `svelte/server`, `@lit-labs/ssr`, external: the app's own; Solid's `renderToStream`,
    // the server build of `@solidjs/web` an app's server build resolves), so the browser's adapters never load one. Svelte's components
    // (`MarinerRoot`, `MarinerIsland`, `HelmLink`) ship as their source (`end`: copied into `dist/navigator/svelte/`
    // and `dist/helm/svelte/`), which the app's Svelte compiles: the entries import them by the package's name. The island (`mariner-fe/island`, also served as `mariner-island.js`) is a
    // browser module importing nothing: it shares no code with the other entries. So is the Lighthouse core
    // (`mariner-fe/lighthouse`, alien-signals bundled in); its bindings (`/vue`, `/react`, `/preact`)
    // import it by that name, external, so an app's bindings use the app's copy (or the page's shared one). Helm,
    // the page router (`mariner-fe/helm`), imports only the Lighthouse core, by that name (its route is a beacon), and
    // its bindings import it by its own name, so the adapters, which import neither, never load it. The histories
    // (`/vue-router`, `/react-router`) import the core by that name too, and their router (vue-router only its types;
    // React Router its UNSAFE `createRouter`, there alone), external: the app's own. React Router's server entry
    // (`/react-router/server`, server rendering, experimental) imports its static handler and router, and the
    // browser history's entry for `createHelmHistory`: no browser module imports it. TanStack Router's
    // (`/tanstack-router`, `/tanstack-router/server`) alike: `@tanstack/react-router` (and its `/ssr/client` for the
    // browser's hydration) external, the server entry importing the browser's.
    // `mariner-fe/server` is the serve handler (no CLI code; Node's modules only in the chunks it loads for a
    // dir on disk or the preview); `mariner-fe/nitro` the Nitro module, whose virtual modules import
    // `dist/nitro/runtime.mjs` (no Node module, not even lazily: Workers) and, on a Node preset with the
    // preview pages, `dist/nitro/preview.mjs` into the server build, and with `render` or `proxy`
    // `dist/nitro/render.mjs` and `dist/nitro/proxy.mjs`, lazily (entries, so they keep those names). A render thread
    // (`createMarinerRenderer({ threads })`, `sail serve --render-threads`) runs `dist/server/render/thread.mjs`.
    // `mariner-fe/express` (server rendering, experimental) is the Express middleware: it never imports Express, and
    // loads the proxy's streamed pages and the node adapter only for a page it streams (or the build it serves).
    // `mariner-fe/next` (experimental) is Next.js's: the Server Components and `pageIslands` (server only: Next leaves
    // the package to Node; `next/edge` the same over HTTP only, the export's `edge-light` condition: Next's edge
    // runtime), `next/pages` the Pages Router's components (React only: in the browser's bundle too),
    // `next/proxy` the proxy's helper (`next/server.js`, no renderer); `next/headers.js` and `next/server.js` external.
    // `mariner-fe/nuxt` (experimental) is the Nuxt module (build time: it imports nothing of Nuxt), `nuxt/server` the
    // Nitro plugin and handler it writes into the server build (Nitro leaves it to Node; `nuxt/server-edge` the same
    // over HTTP only, the export's `workerd` and `edge-light` conditions: an edge preset), `nuxt/runtime/component` the
    // component's factory (Vue only: the app's bundle takes it, by its file, from the template the module writes)
    {
      type: 'bundle',
      input: [
        'src/index.ts',
        'src/navigator/index.ts',
        'src/navigator/vue.ts',
        'src/navigator/vue-server.ts',
        'src/navigator/react.ts',
        'src/navigator/react-server.ts',
        'src/navigator/preact.ts',
        'src/navigator/preact-server.ts',
        'src/navigator/svelte.ts',
        'src/navigator/svelte-server.ts',
        'src/navigator/solid.ts',
        'src/navigator/solid-server.ts',
        'src/navigator/lit.ts',
        'src/navigator/lit-server.ts',
        'src/island/index.ts',
        'src/lighthouse/index.ts',
        'src/lighthouse/vue.ts',
        'src/lighthouse/react.ts',
        'src/lighthouse/preact.ts',
        'src/lighthouse/svelte.ts',
        'src/lighthouse/solid.ts',
        'src/lighthouse/lit.ts',
        'src/helm/index.ts',
        'src/helm/vue.ts',
        'src/helm/react.ts',
        'src/helm/preact.ts',
        'src/helm/svelte.ts',
        'src/helm/solid.ts',
        'src/helm/lit.ts',
        'src/helm/vue-router.ts',
        'src/helm/react-router.ts',
        'src/helm/react-router-server.ts',
        'src/helm/tanstack-router.ts',
        'src/helm/tanstack-router-server.ts',
        'src/server/plugins/index.ts',
        'src/server/index.ts',
        'src/server/render/thread.ts',
        'src/nitro/index.ts',
        'src/nitro/runtime.ts',
        'src/nitro/preview.ts',
        'src/nitro/render.ts',
        'src/nitro/proxy.ts',
        'src/nitro/upgrade.ts',
        'src/express/index.ts',
        'src/next/index.ts',
        'src/next/edge.ts',
        'src/next/pages.ts',
        'src/next/proxy.ts',
        'src/nuxt/index.ts',
        'src/nuxt/server.ts',
        'src/nuxt/server-edge.ts',
        'src/nuxt/runtime/component.ts',
      ],
      dts: true,
      license: { gzip: false },
      rolldown: {
        external: [
          'vite',
          'defu',
          'vue',
          'vue/server-renderer',
          'react',
          'react-dom/client',
          'react-dom/server',
          /^preact(\/|$)/,
          'preact-render-to-string',
          /^svelte(\/|$)/,
          /^solid-js(\/|$)/,
          /^@solidjs\/web(\/|$)/,
          // Lit, and its server renderer and hydration (the app's own)
          /^lit(-html|-element)?(\/|$)/,
          /^@lit\/reactive-element(\/|$)/,
          /^@lit-labs\/ssr(-client|-dom-shim)?(\/|$)/,
          // Svelte's components, as their source: the app's Svelte compiles them
          /^mariner-fe\/(navigator|helm)\/svelte\/\w+\.svelte$/,
          'vue-router',
          'react-router',
          // TanStack Router (`@tanstack/react-router` and its `/ssr/client`): the app's own
          /^@tanstack\/react-router(\/|$)/,
          /^nitro(\/|$)/,
          /^next(\/|$)/,
          'mariner-fe/lighthouse',
          'mariner-fe/helm',
          // A cache store shared between processes (`sail serve --cache-store`): the project's own, never bundled
          /^unstorage(\/|$)/,
          'ioredis',
        ],
        transform: { define: { __MARINER_VERSION__: JSON.stringify(pkgVersion) } },
      },
    },
    // Workers (internal, no types needed)
    {
      type: 'bundle',
      input: ['src/server/build/worker.ts', 'src/server/generate-types/worker.ts'],
      dts: false,
      license: { gzip: false },
      rolldown: {
        external: ['vite', 'rolldown', 'rolldown-plugin-dts', 'defu', 'vue', 'react', 'react-dom/client'],
      },
    },
    // The preview panel (internal): a browser module importing nothing, served by `sail dev` and
    // `sail serve --preview` at `/{rootBase}/_preview/@panel.js`
    {
      type: 'bundle',
      input: ['src/preview/index.ts'],
      dts: false,
      license: { gzip: false },
    },
    // The dev overlay (internal): a browser module importing nothing, served by `sail dev` only at
    // `/{rootBase}/mariner-overlay.js` (its importmap.js loads it when the overlay opens). A bundle of its
    // own: it shares helpers with the preview panel, and a shared chunk would be an import
    {
      type: 'bundle',
      input: ['src/overlay/index.ts'],
      dts: false,
      license: { gzip: false },
    },
    // CLI (standalone bundle, inline deps). The server renderers' Lighthouse and Helm (`server/render/runtimes.ts`,
    // `helm-runtime.ts`, in lazy chunks only) import the cores by their names, external: the package's own
    // `dist/lighthouse/index.mjs` and `dist/helm/index.mjs`
    {
      type: 'bundle',
      input: ['src/cli/index.ts'],
      dts: false,
      license: { gzip: false },
      rolldown: {
        external: [
          'mariner-fe/lighthouse',
          'mariner-fe/helm',
          // `--cache-store`'s unstorage (an optional peer) and its Redis client: the project's own, never bundled
          /^unstorage(\/|$)/,
          'ioredis',
          'vite',
          'rolldown',
          'rolldown-plugin-dts',
          'fsevents',
          'node:buffer',
          'node:child_process',
          'node:crypto',
          'node:fs',
          'node:fs/promises',
          'node:http',
          'node:https',
          'node:os',
          'node:path',
          'node:process',
          'node:url',
          'node:worker_threads',
        ],
      },
    },
  ],
  hooks: {
    end(ctx) {
      minifyIsland(ctx.pkgDir)
      copySvelteComponents(ctx.pkgDir)
      // `fleet.config.json`'s schema, for editors (`"$schema": "./node_modules/mariner-fe/dist/fleet.schema.json"`)
      fs.copyFileSync(
        path.join(ctx.pkgDir, 'src/setup/fleet.schema.json'),
        path.join(ctx.pkgDir, 'dist/fleet.schema.json'),
      )
    },
    // obuild keeps every `#…` import external, meant for a package's own "imports" map. mariner-fe has
    // none, so a bundled dependency's internal `#…` import left external breaks the published CLI
    // (ERR_PACKAGE_IMPORT_NOT_DEFINED: chalk's `#ansi-styles` once did). Let Rolldown resolve them
    // through the dependency's own package.json instead; package-build.integration.test.ts checks dist.
    rolldownConfig(config) {
      if (Array.isArray(config.external)) {
        config.external = config.external.filter((rule) => !(rule instanceof RegExp && rule.source === '^#'))
      }
      bundle = bundleOf(config.input)
      // obuild takes every external as free of side effects (`moduleSideEffects: 'no-external'`), so a bare import of
      // one is dropped: Lit's hydration support (`mariner-fe/navigator/lit`'s first import, which patches LitElement
      // as it evaluates) is an import for its side effect alone
      if (bundle === 'library') {
        config.plugins = [serverPatterns, bundledSchema, config.plugins]
        config.treeshake = {
          ...(typeof config.treeshake === 'object' ? config.treeshake : {}),
          moduleSideEffects: (id, external) => !external || SIDE_EFFECT_EXTERNALS.has(id),
        }
      } else if (bundle === 'workers' || bundle === 'cli') config.plugins = [bundledSchema, config.plugins]
    },
    rolldownOutput(config) {
      if (bundle !== 'cli') config.chunkFileNames = `_chunks/${bundle}/[name].mjs`
      if (bundle === 'library' && typeof config.codeSplitting === 'object') {
        for (const group of config.codeSplitting.groups ?? []) {
          const { test } = group
          if (test instanceof RegExp) group.test = (id: string) => test.test(id) && !inEntry.test(id)
        }
      }
    },
  },
})
