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

export default defineBuildConfig({
  entries: [
    // Library entries (consumed by user code) — with declarations. The navigator adapters are entries of
    // their own (`mariner-fe/navigator/vue`, `/react`), each importing its framework: `mariner-fe/navigator`,
    // bundled into every app, imports none. Their server entries (`/vue/server`, `/react/server`: server rendering,
    // experimental) are the only modules importing a server renderer (`vue/server-renderer`, `react-dom/server`,
    // external: the app's own), so the browser's adapters never load one. The island (`mariner-fe/island`, also served as
    // `mariner-island.js`) is a browser module importing nothing: it shares no code with the other entries. So is
    // the Lighthouse core (`mariner-fe/lighthouse`, alien-signals bundled in); its bindings (`/vue`, `/react`)
    // import it by that name, external, so an app's bindings use the app's copy (or the page's shared one). Helm,
    // the page router (`mariner-fe/helm`), imports only the Lighthouse core, by that name (its route is a beacon), and
    // its bindings import it by its own name, so the adapters, which import neither, never load it. The histories
    // (`/vue-router`, `/react-router`) import the core by that name too, and their router (vue-router only its types;
    // React Router its UNSAFE `createRouter`, there alone), external: the app's own. React Router's server entry
    // (`/react-router/server`, server rendering, experimental) imports its static handler and router, and the
    // browser history's entry for `createHelmHistory`: no browser module imports it.
    // `mariner-fe/server` is the serve handler (no CLI code; Node's modules only in the chunks it loads for a
    // dir on disk or the preview); `mariner-fe/nitro` the Nitro module, whose virtual modules import
    // `dist/nitro/runtime.mjs` (no Node module, not even lazily: Workers) and, on a Node preset with the
    // preview pages, `dist/nitro/preview.mjs` into the server build, and with `render` or `proxy`
    // `dist/nitro/render.mjs` and `dist/nitro/proxy.mjs`, lazily (entries, so they keep those names)
    {
      type: 'bundle',
      input: [
        'src/index.ts',
        'src/navigator/index.ts',
        'src/navigator/vue.ts',
        'src/navigator/vue-server.ts',
        'src/navigator/react.ts',
        'src/navigator/react-server.ts',
        'src/island/index.ts',
        'src/lighthouse/index.ts',
        'src/lighthouse/vue.ts',
        'src/lighthouse/react.ts',
        'src/helm/index.ts',
        'src/helm/vue.ts',
        'src/helm/react.ts',
        'src/helm/vue-router.ts',
        'src/helm/react-router.ts',
        'src/helm/react-router-server.ts',
        'src/server/plugins/index.ts',
        'src/server/index.ts',
        'src/nitro/index.ts',
        'src/nitro/runtime.ts',
        'src/nitro/preview.ts',
        'src/nitro/render.ts',
        'src/nitro/proxy.ts',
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
          'vue-router',
          'react-router',
          /^nitro(\/|$)/,
          'mariner-fe/lighthouse',
          'mariner-fe/helm',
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
