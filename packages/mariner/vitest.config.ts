import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const svelteManifest = createRequire(import.meta.url).resolve('svelte/package.json')
const svelteRoot = path.dirname(svelteManifest)
const svelteExports = (
  JSON.parse(readFileSync(svelteManifest, 'utf8')) as {
    exports: Record<string, string | { browser?: string; default?: string }>
  }
).exports

/** A module of Svelte's package as a browser (`browser`) or a server (`default`) takes it */
const svelteFile = (id: string, browser: boolean) => {
  const entry = svelteExports[id === 'svelte' ? '.' : `./${id.slice('svelte/'.length)}`]
  const file = typeof entry === 'object' ? (browser && entry.browser) || entry.default : entry
  return file ? path.join(svelteRoot, file) : null
}

/** A module rendering on the server inside a client environment: the server entry, and what it renders (`?server`) */
const SERVER_SIDE = /(\?server$|[\\/]navigator[\\/]svelte-server\.ts$)/
/** The modules of Mariner's that a server-side module takes for the server too: the components, and the bindings */
const SERVER_TOO = /([\\/]src[\\/](navigator[\\/]svelte-app|lighthouse[\\/]svelte|helm[\\/]svelte)\.ts|\.svelte)$/

/**
 * The Svelte components Mariner ships as their source (`src/navigator/svelte/`, `src/helm/svelte/`), compiled as an
 * app's Svelte compiles them: for the browser in a test's client environment (jsdom), for the server in a node one.
 * In a client environment the server entry (`svelte-server.ts`) and the components it renders (`X.svelte?server`)
 * are compiled for the server too, with Svelte's server modules (and the Svelte bindings they import: `?server`
 * copies), so a jsdom test hydrates what the server entry rendered. Only Svelte's modules, `.svelte` files and those
 * imports: no other module's resolution changes
 */
const svelteComponents = (): Plugin => ({
  name: 'mariner-test-svelte',
  enforce: 'pre',
  async resolveId(id, importer) {
    if (this.environment?.config.consumer !== 'client') return null
    const serverSide = importer !== undefined && SERVER_SIDE.test(importer)
    // Svelte's own modules as a browser takes them (Vitest resolves them as Node would), or a server
    if (/^svelte(\/|$)/.test(id)) return svelteFile(id, !serverSide)
    if (!serverSide || id.startsWith('\0')) return null
    const resolved = await this.resolve(id, importer, { skipSelf: true })
    return resolved && SERVER_TOO.test(resolved.id) ? `${resolved.id}?server` : resolved
  },
  async transform(code, id) {
    const server = id.endsWith('.svelte?server')
    if (!server && !id.endsWith('.svelte')) return null
    const { compile } = await import('svelte/compiler')
    const generate = server || this.environment?.config.consumer === 'server' ? 'server' : 'client'
    const { js } = compile(code, { filename: id.replace(/\?server$/, ''), generate, dev: true })
    return { code: js.code, map: js.map }
  },
})

/** Where a package's `exports` send `subpath` for `conditions` (Node's walk: the first key it knows, in order) */
const exportFile = (manifest: string, subpath: string, conditions: string[]) => {
  const { exports } = JSON.parse(readFileSync(manifest, 'utf8')) as { exports: Record<string, unknown> }
  const pick = (entry: unknown): string | undefined => {
    if (typeof entry === 'string') return entry
    if (!entry || typeof entry !== 'object') return undefined
    for (const [key, value] of Object.entries(entry)) {
      if (key === 'default' || key === 'import' || conditions.includes(key)) {
        const found = pick(value)
        if (found) return found
      }
    }
    return undefined
  }
  const file = pick(exports[subpath])
  return file ? path.join(path.dirname(manifest), file) : null
}

const packageRequire = createRequire(import.meta.url)
/** Solid's packages (`@solidjs/signals`: solid-js's own dependency, found from there) */
const SOLID_PACKAGE = /^(solid-js|@solidjs\/web|@solidjs\/signals)(\/.*)?$/
/** A package's `package.json` as Node finds the package from `from` (Solid's exports leave out `./package.json`) */
const manifestFrom = (from: string, name: string) => {
  const found = createRequire(from)
    .resolve.paths(name)
    ?.map((dir) => path.join(dir, name, 'package.json'))
    .find((file) => existsSync(file))
  if (!found) throw new Error(`mariner tests: ${name} is not installed`)
  // pnpm's own place: the package's dependencies are found from there
  return realpathSync(found)
}
const solidManifest = (name: string) =>
  name === '@solidjs/signals'
    ? manifestFrom(manifestFrom(import.meta.filename, 'solid-js'), name)
    : manifestFrom(import.meta.filename, name)
type SolidCompiler = {
  transform(code: string, options: Record<string, unknown>): { code: string; map?: string | null }
}
/** Solid's compiler: a dependency of `@solidjs/vite-plugin` (the apps' plugin), loaded from there */
const solidCompiler = () =>
  createRequire(packageRequire.resolve('@solidjs/vite-plugin'))('@solidjs/compiler') as SolidCompiler

/** A module rendering on the server inside a client environment: the server entry, what it renders, Solid's server */
const SOLID_SERVER_SIDE =
  /(\?server$|[\\/]navigator[\\/]solid-server\.ts$|[\\/](solid-js|@solidjs[\\/]web)[\\/]dist[\\/]server)/
/** The modules of Mariner's that a server-side module takes for the server too: the adapter's, the bindings */
const SOLID_SERVER_TOO =
  /([\\/]src[\\/](navigator[\\/]solid(-app|-tree|-island)?|lighthouse[\\/]solid|helm[\\/]solid)\.ts|[\\/]solid-js[\\/]dist[\\/]internal\.js|\.jsx)$/

/**
 * The Solid tests' components (`solid-fixtures/*.jsx`), compiled by Solid's compiler as an app's `@solidjs/vite-plugin`
 * with `ssr: true` compiles them: hydratable DOM output in a test's client environment (jsdom), server output for
 * `X.jsx?server`. Solid's packages resolve to their browser builds there (development: Vitest resolves them as Node
 * would, to the server's), and for the server entry (`solid-server.ts`), what it renders and Solid's server modules to
 * the server's (Mariner's Solid modules and `solid-js/internal` as `?server` copies), so a jsdom test hydrates what the
 * server entry rendered. Only Solid's modules, `.jsx` files and those imports: no other module's resolution changes
 */
const solidComponents = (): Plugin => ({
  name: 'mariner-test-solid',
  enforce: 'pre',
  async resolveId(id, importer) {
    if (this.environment?.config.consumer !== 'client') return null
    const serverSide = importer !== undefined && SOLID_SERVER_SIDE.test(importer)
    const solid = SOLID_PACKAGE.exec(id)
    if (solid) {
      const manifest = solidManifest(solid[1]!)
      const file = exportFile(manifest, `.${solid[2] ?? ''}`, [serverSide ? 'node' : 'browser', 'development'])
      return file && serverSide && SOLID_SERVER_TOO.test(file) ? `${file}?server` : file
    }
    if (!serverSide || id.startsWith('\0')) return null
    const resolved = await this.resolve(id, importer, { skipSelf: true })
    return resolved && SOLID_SERVER_TOO.test(resolved.id) ? `${resolved.id}?server` : resolved
  },
  transform(code, id) {
    const server = id.endsWith('.jsx?server')
    if (!server && !id.endsWith('.jsx')) return null
    const { code: compiled, map } = solidCompiler().transform(code, {
      filename: id.replace(/\?server$/, ''),
      generate: server || this.environment?.config.consumer === 'server' ? 'ssr' : 'dom',
      hydratable: true,
      moduleName: '@solidjs/web',
      dev: true,
      sourceMap: true,
    })
    return { code: compiled, map: map ?? null }
  },
})

/** Lit's packages, each with a browser build and a build for servers (`node/`: `isServer` true, the DOM shim) */
const LIT_PACKAGE =
  /^(lit|lit-html|lit-element|@lit\/reactive-element|@lit-labs\/ssr-client|@lit-labs\/ssr-dom-shim)(\/.*)?$/

/**
 * Lit's packages in a test's client environment (jsdom) as a browser takes them (Vitest resolves them as Node would:
 * their builds for servers, which never touch the DOM): the `browser` and `development` files of their exports, each
 * package found from the module importing it (pnpm's places). The server's tests (`// @vitest-environment node`) keep
 * Node's resolution, the builds a server module bundles
 */
const litPackages = (): Plugin => ({
  name: 'mariner-test-lit',
  enforce: 'pre',
  resolveId(id, importer) {
    if (this.environment?.config.consumer !== 'client') return null
    const lit = LIT_PACKAGE.exec(id)
    if (!lit) return null
    const from = importer && path.isAbsolute(importer) ? importer.split('?')[0]! : import.meta.filename
    return exportFile(manifestFrom(from, lit[1]!), `.${lit[2] ?? ''}`, ['browser', 'development'])
  },
})

export default defineConfig({
  plugins: [svelteComponents(), solidComponents(), litPackages()],
  resolve: {
    // The Lighthouse and Helm bindings (and the Helm core) import their cores by package name (kept external
    // in the build): the source here
    alias: [
      {
        find: /^mariner-fe\/lighthouse$/,
        replacement: fileURLToPath(new URL('./src/lighthouse/index.ts', import.meta.url)),
      },
      {
        find: /^mariner-fe\/helm$/,
        replacement: fileURLToPath(new URL('./src/helm/index.ts', import.meta.url)),
      },
      // The Svelte components import the navigator entry by name, the Svelte entries the components by theirs
      {
        find: /^mariner-fe\/navigator$/,
        replacement: fileURLToPath(new URL('./src/navigator/index.ts', import.meta.url)),
      },
      {
        find: /^mariner-fe\/(navigator|helm)\/svelte\/(\w+\.svelte)$/,
        replacement: fileURLToPath(new URL('./src/$1/svelte/$2', import.meta.url)),
      },
    ],
  },
  test: {
    server: {
      deps: {
        inline: [
          /[\\/]svelte[\\/]/,
          /[\\/](solid-js|@solidjs[\\/](web|signals))[\\/]/,
          /[\\/](lit|lit-html|lit-element|@lit[\\/]reactive-element|@lit-labs[\\/](ssr|ssr-client|ssr-dom-shim))[\\/]/,
        ],
      },
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        '**/*.test.ts',
        '**/*.d.ts',
        '**/__integration__/**',
        '**/__build-integration__/**',
        '**/index.ts',
        'src/cli/main.ts',
        'src/cli/commands/**',
        'src/server/build/worker.ts',
        'src/server/generate-types/worker.ts',
        'src/server/worker-pool.ts',
        'src/setup/types.ts',
      ],
    },
  },
})
