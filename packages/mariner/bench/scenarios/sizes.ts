import fs from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { minifySync } from 'rolldown/utils'
import { APPS, DIST, PKG_DIR, ROOT_BASE } from '../lib/config'
import type { Scenario } from '../lib/scenario'
import { manifestOf } from '../lib/workspace'

// Sizes: what a page downloads (the island runtime the build writes, the Lighthouse and Helm cores as a production
// build minifies them, each app's navigator.js, the shared packages) and what a server loads (each app's server module,
// the package's server, Nitro and proxy graphs). Deterministic: ±1%

const DIST_DIR = path.join(PKG_DIR, 'dist')
const BUILD = path.join(DIST, ROOT_BASE)
/** The island runtime's gzip limit (package-build.integration.test.ts) */
const ISLAND_GZIP_LIMIT = 4 * 1024

const gzip = (code: string | Buffer) => gzipSync(code).length

/** The dist files a module imports (relative specifiers, and the package's own cores by name), statically or not */
const importsOf = (file: string) => {
  const code = fs.readFileSync(path.join(DIST_DIR, file), 'utf8')
  const resolve = (specifier: string) =>
    path.relative(DIST_DIR, path.resolve(path.dirname(path.join(DIST_DIR, file)), specifier))
  const cores = (pattern: RegExp) =>
    [...code.matchAll(pattern)].flatMap((match) =>
      match[1] === 'mariner-fe/lighthouse'
        ? ['lighthouse/index.mjs']
        : match[1] === 'mariner-fe/helm'
          ? ['helm/index.mjs']
          : [],
    )
  return {
    static: [
      ...[...code.matchAll(/^(?:import|export)\s[^;]*?from\s*["'](\.[^"']+)["']/gm)].map((match) => resolve(match[1])),
      ...cores(/^(?:import|export)\s[^;]*?from\s*["'](mariner-fe\/[^"']+)["']/gm),
    ],
    dynamic: [
      ...[...code.matchAll(/import\(\s*["'](\.[^"']+)["']\s*\)/g)].map((match) => resolve(match[1])),
      ...cores(/import\(\s*["'](mariner-fe\/[^"']+)["']\s*\)/g),
    ],
  }
}

/** The bytes of every dist file a module loads: at startup (`static`), or ever (its dynamic imports too) */
const graphBytes = (entry: string, dynamic: boolean) => {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const imports = importsOf(file)
    for (const next of dynamic ? [...imports.static, ...imports.dynamic] : imports.static) visit(next)
  }
  visit(entry)
  let bytes = 0
  for (const file of seen) bytes += fs.statSync(path.join(DIST_DIR, file)).size
  return bytes
}

/** A core as an app's production build (or the shared build) makes it: NODE_ENV replaced, minified */
const minifiedCore = (entry: string) => {
  const readable = fs.readFileSync(path.join(DIST_DIR, entry), 'utf8')
  const production = readable.replaceAll('process.env.NODE_ENV', '"production"')
  const minified = minifySync('index.mjs', production, { module: true, compress: true, mangle: { toplevel: true } })
  if (minified.errors.length) throw new Error(`${entry}: ${minified.errors.map((error) => error.message).join('\n')}`)
  return minified.code
}

export const sizes: Scenario = {
  id: 'sizes',
  title: 'what pages download and servers load',
  servers: [],
  steady: true,
  estimate: () => ({ s: 2, max: 10 }),
  run: async ({ record, log }) => {
    const bytes = (id: string, value: number, gate = true) =>
      record(id, value, { unit: 'B', better: 'lower', kind: 'size', gate })

    const island = fs.readFileSync(path.join(BUILD, 'mariner-island.js'))
    bytes('sizes.island.raw', island.length)
    bytes('sizes.island.gzip', gzip(island))
    log(
      `  island runtime: ${gzip(island)} B gzip, ${ISLAND_GZIP_LIMIT - gzip(island)} B under the 4 KiB limit (with the build's banner)`,
    )

    for (const [name, entry] of [
      ['lighthouse', 'lighthouse/index.mjs'],
      ['helm', 'helm/index.mjs'],
    ] as const) {
      const code = minifiedCore(entry)
      bytes(`sizes.${name}.min`, code.length)
      bytes(`sizes.${name}.gzip`, gzip(code))
    }

    for (const app of APPS) {
      const manifest = manifestOf(app)
      const navigator = fs.readFileSync(path.join(BUILD, app, manifest.entry))
      bytes(`sizes.${app}.navigator.raw`, navigator.length)
      bytes(`sizes.${app}.navigator.gzip`, gzip(navigator))
      if (manifest.ssr) bytes(`sizes.${app}.server.raw`, fs.statSync(path.join(BUILD, app, manifest.ssr.server)).size)
    }

    // The shared packages: a dependency's own weight (shown, not gated: an upgrade changes it on purpose)
    const shared = path.join(BUILD, '_shared')
    for (const dir of fs
      .readdirSync(shared)
      .filter((name) => name.includes('@'))
      .sort()) {
      const hashed = fs.readdirSync(path.join(shared, dir)).filter((file) => file.endsWith('.js'))
      let total = 0
      for (const file of hashed) total += gzip(fs.readFileSync(path.join(shared, dir, file)))
      bytes(`sizes.shared.${dir.replace('@', '-')}.gzip`, total, false)
    }

    bytes('sizes.package.server.startup', graphBytes('server/index.mjs', false))
    bytes('sizes.package.server.all', graphBytes('server/index.mjs', true))
    bytes('sizes.package.nitro-runtime.all', graphBytes('nitro/runtime.mjs', true))
    bytes('sizes.package.nitro-proxy.all', graphBytes('nitro/proxy.mjs', true))
    bytes('sizes.package.nitro-render.all', graphBytes('nitro/render.mjs', true))
  },
}
