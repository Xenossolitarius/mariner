import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Nitro, NitroModule } from 'nitro/types'
import {
  cargoModule,
  filesModule,
  mariner,
  routeOptions,
  routeRuleWarnings,
  runsAsServer,
  scanDist,
  SERVER_MODULES_WARNING_SIZE,
  serverModulesModule,
  serverModulesSizeWarning,
  webSocketsOf,
} from './index'
import { marinerPackage } from '../utils/package-root'

// The Nitro module at build time: what it reads of a dist dir, the virtual modules it writes, its options

let root: string
const write = (file: string, content: string | Uint8Array) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), content)
}

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-nitro-')))
  write('dist/cdn/app1/navigator.js', 'export const navigator = {}\n')
  write('dist/cdn/app1/mariner-manifest.json', '{}')
  write('dist/cdn/app1/cargo.js', 'export const cargo = () => 1\n')
  write('dist/cdn/app1/logo.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe]))
  write('dist/cdn/app1/lib/cargo.js', 'not a cargo: deeper than an app dir\n')
  write('dist/cdn/importmap.js', '// mariner-import-map: names-only\n')
  write('dist/cdn/_releases/mariner-releases.json', '{}')
  write('dist/cdn/_releases/app1/canary.json', '{"release":"v1","share":10}')
  write('dist/cdn/_releases/app1/v1/release.json', '{}')
  write('dist/cdn/_releases/app1/v1/cargo.js', 'export const cargo = () => 0\n')
  write('dist/cdn/_releases/app1/v1/navigator-11111111.js', 'export {}\n')
})

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('scanDist', () => {
  it('takes what the handler reads, every cargo as code, and a release`s cargo by its tag alone', () => {
    const scanned = scanDist(path.join(root, 'dist/cdn'))
    const byPath = Object.fromEntries(scanned.files.map((file) => [file.path, file]))
    expect(Object.keys(byPath)).toEqual([
      '_releases/app1/canary.json',
      '_releases/app1/v1/cargo.js',
      '_releases/app1/v1/release.json',
      'app1/cargo.js',
      'app1/lib/cargo.js',
      'app1/logo.png',
      'app1/mariner-manifest.json',
      'app1/navigator.js',
      'importmap.js',
    ])
    expect(scanned.cargo).toEqual(['_releases/app1/v1/cargo.js', 'app1/cargo.js'])
    expect(byPath['app1/navigator.js']).toEqual({
      path: 'app1/navigator.js',
      size: 28,
      etag: crypto.createHash('sha256').update('export const navigator = {}\n').digest('base64url').slice(0, 8),
      content: 'text',
    })
    expect(byPath['app1/logo.png'].content).toBe('bytes')
    expect(byPath['_releases/app1/v1/cargo.js'].content).toBeNull()
  })

  it("takes a build's cargo.mjs and an earlier build's cargo.js alike, each by the name it has", () => {
    write('dist/mixed/app1/navigator.js', 'export const navigator = {}\n')
    write('dist/mixed/app1/cargo.mjs', 'export const cargo = () => 2\n')
    write('dist/mixed/app1/lib/cargo.mjs', 'not a cargo: deeper than an app dir\n')
    write('dist/mixed/_releases/app1/v1/release.json', '{}')
    write('dist/mixed/_releases/app1/v1/cargo.js', 'export const cargo = () => 1\n')
    write('dist/mixed/_releases/app1/v2/release.json', '{}')
    write('dist/mixed/_releases/app1/v2/cargo.mjs', 'export const cargo = () => 2\n')
    const dir = path.join(root, 'dist/mixed')
    const scanned = scanDist(dir)
    expect(scanned.cargo).toEqual(['_releases/app1/v1/cargo.js', '_releases/app1/v2/cargo.mjs', 'app1/cargo.mjs'])
    const byPath = Object.fromEntries(scanned.files.map((file) => [file.path, file]))
    expect(byPath['_releases/app1/v2/cargo.mjs'].content).toBeNull()
    expect(byPath['app1/cargo.mjs'].content).toBe('text')
    expect(byPath['app1/lib/cargo.mjs'].content).toBe('text')
    expect(cargoModule(dir, scanned)).toContain('"app1/cargo.mjs": cargo2,')
  })

  it("leaves out an ssr app's server modules and their maps (the handler answers 404), live and released", () => {
    const manifest = (files: string[], server?: string) =>
      JSON.stringify({ files, ...(server && { ssr: { server, css: ['style-Cc00Cc00.css'] } }) })
    write('dist/ssr/shop/navigator.js', 'export const navigator = {}\n')
    write(
      'dist/ssr/shop/mariner-manifest.json',
      manifest(['style-Cc00Cc00.css', 'server-Ss00Ss00.mjs'], 'server-Ss00Ss00.mjs'),
    )
    write('dist/ssr/shop/style-Cc00Cc00.css', '.a{}')
    write('dist/ssr/shop/server-Ss00Ss00.mjs', 'export {}\n')
    write('dist/ssr/shop/server-Ss00Ss00.mjs.map', '{}')
    write('dist/ssr/shop/server-Old0Old0.mjs', 'export {}\n')
    write(
      'dist/ssr/_releases/shop/v0/release.json',
      JSON.stringify({ manifest: JSON.parse(manifest([], 'server-Rel0Rel0.mjs')) }),
    )
    write('dist/ssr/shop/server-Rel0Rel0.mjs', 'export {}\n')
    // A chunk named server-[hash].mjs that an app's manifest lists is the browser's
    write('dist/ssr/plain/navigator.js', 'export const navigator = {}\n')
    write('dist/ssr/plain/mariner-manifest.json', manifest(['server-Chunk000.mjs']))
    write('dist/ssr/plain/server-Chunk000.mjs', 'export {}\n')

    const files = scanDist(path.join(root, 'dist/ssr')).files.map((file) => file.path)

    expect(files).toEqual([
      '_releases/shop/v0/release.json',
      'plain/mariner-manifest.json',
      'plain/navigator.js',
      'plain/server-Chunk000.mjs',
      'shop/mariner-manifest.json',
      'shop/navigator.js',
      'shop/style-Cc00Cc00.css',
    ])
  })

  it('with serverModules: every server module the dir names by its tag, the live and canary ones bundled with live', () => {
    const manifest = (server: string) => JSON.stringify({ files: [server], ssr: { server, css: [] } })
    write('dist/render/shop/navigator.js', 'export const navigator = {}\n')
    write('dist/render/shop/mariner-manifest.json', manifest('server-Live0000.mjs'))
    write('dist/render/shop/server-Live0000.mjs', 'export const navigator = {}\n')
    write('dist/render/shop/server-Live0000.mjs.map', '{}')
    write('dist/render/shop/server-Canary00.mjs', 'export {}\n')
    write('dist/render/shop/server-Old00000.mjs', 'export {}\n')
    write('dist/render/shop/server-Leftover.mjs', 'export {}\n')
    write('dist/render/_releases/shop/canary.json', '{"release":"v2","share":10}')
    write(
      'dist/render/_releases/shop/v1/release.json',
      JSON.stringify({ manifest: JSON.parse(manifest('server-Old00000.mjs')) }),
    )
    write(
      'dist/render/_releases/shop/v2/release.json',
      JSON.stringify({ manifest: JSON.parse(manifest('server-Canary00.mjs')) }),
    )
    write(
      'dist/render/_releases/shop/v3/release.json',
      JSON.stringify({ manifest: JSON.parse(manifest('server-Live0000.mjs')) }),
    )
    const dir = path.join(root, 'dist/render')
    const paths = (scanned: ReturnType<typeof scanDist>) => (scanned.serverModules ?? []).map((file) => file.path)
    // Without: none, as before
    const none = scanDist(dir)
    expect(none.serverModules).toBeUndefined()
    expect(none.files.map((file) => file.path).filter((file) => file.includes('server-'))).toEqual([])
    // all: every one a manifest or record names (no map, no leftover), listed by its tag with no content
    const all = scanDist(dir, { serverModules: 'all' })
    expect(paths(all)).toEqual(['shop/server-Canary00.mjs', 'shop/server-Live0000.mjs', 'shop/server-Old00000.mjs'])
    const listed = all.files.filter((file) => file.path.includes('server-'))
    expect(listed.map((file) => [file.path, file.content])).toEqual([
      ['shop/server-Canary00.mjs', null],
      ['shop/server-Live0000.mjs', null],
      ['shop/server-Old00000.mjs', null],
    ])
    // live: the live release's and the canary's (the module's canary option over the dir's)
    expect(paths(scanDist(dir, { serverModules: 'live' }))).toEqual([
      'shop/server-Canary00.mjs',
      'shop/server-Live0000.mjs',
    ])
    expect(paths(scanDist(dir, { serverModules: 'live', canary: { shop: null } }))).toEqual([
      'shop/server-Live0000.mjs',
    ])
    // Listed by its tag either way (the render service checks it is there; the import says it is not in the build)
    expect(scanDist(dir, { serverModules: 'live' }).files.filter((file) => file.path.includes('server-'))).toHaveLength(
      3,
    )

    const module = serverModulesModule(dir, all)
    expect(module).toContain(
      `"shop/server-Live0000.mjs": () => import(${JSON.stringify(path.join(dir, 'shop/server-Live0000.mjs'))}),`,
    )
    expect(serverModulesModule(dir, none)).toBe('export const serverModules = {\n}\n')
  })

  it('says when the server modules it bundles grow past the threshold', () => {
    const scanned = (size: number) => ({
      files: [],
      cargo: [],
      serverModules: [
        { path: 'a/server-A.mjs', size },
        { path: 'b/server-B.mjs', size },
      ],
    })
    expect(serverModulesSizeWarning(scanned(SERVER_MODULES_WARNING_SIZE / 2), 'all')).toBeNull()
    expect(serverModulesSizeWarning(scanned(SERVER_MODULES_WARNING_SIZE / 2 + 1), 'all')).toMatch(
      /bundles 2 server modules \(10\.0 MiB before compression\): every kept release's\. serverModules: 'live'/,
    )
    expect(serverModulesSizeWarning(scanned(SERVER_MODULES_WARNING_SIZE), 'live')).toMatch(
      /^\[mariner\] The server build bundles 2 server modules \(20\.0 MiB before compression\)\. A Workers bundle/,
    )
  })

  it('writes the virtual modules: lazy imports of the files, static imports of the cargo', () => {
    const dir = path.join(root, 'dist/cdn')
    const scanned = scanDist(dir)
    const files = filesModule(dir, scanned)
    expect(files).toContain(
      `"app1/navigator.js": { size: 28, etag: ${JSON.stringify(scanned.files.find((file) => file.path === 'app1/navigator.js')!.etag)}, load: () => import(${JSON.stringify(`text:${path.join(dir, 'app1/navigator.js')}`)}) },`,
    )
    expect(files).toContain(`import(${JSON.stringify(`bytes:${path.join(dir, 'app1/logo.png')}`)})`)
    expect(files).toMatch(/"_releases\/app1\/v1\/cargo\.js": \{ size: \d+, etag: "[\w-]{8}" \},/)
    const cargo = cargoModule(dir, scanned)
    expect(cargo).toContain(`import * as cargo0 from ${JSON.stringify(path.join(dir, '_releases/app1/v1/cargo.js'))}`)
    expect(cargo).toContain('"app1/cargo.js": cargo1,')
  })
})

describe('routeOptions', () => {
  it('maps the module`s options to the route handler`s', () => {
    // A Node server warms as it starts (modules); elsewhere the platform owns readiness
    expect(routeOptions({}, { rootDir: root, node: true })).toEqual({ overrides: false, warm: 'modules' })
    expect(routeOptions({ warm: 'render' }, { rootDir: root, node: true }).warm).toBe('render')
    expect(routeOptions({ warm: 'render' }, { rootDir: root, node: false }).warm).toBe('none')
    // The render cache: the handler's default on a server, a smaller one in an isolate, or the option's
    expect(routeOptions({ render: true }, { rootDir: root, node: true }).renderCache).toBeUndefined()
    expect(routeOptions({ render: true }, { rootDir: root, node: false }).renderCache).toEqual({
      maxSize: 8 * 1024 * 1024,
    })
    expect(routeOptions({ proxy: 'http://site', renderCache: false }, { rootDir: root, node: false }).renderCache).toBe(
      false,
    )
    expect(routeOptions({ renderCache: false }, { rootDir: root, node: true }).renderCache).toBeUndefined()
    // The proxy's page cache: the handler's default on a server, a smaller one in an isolate, or the option's
    expect(routeOptions({ proxy: 'http://site' }, { rootDir: root, node: true }).proxy).toBe('http://site')
    expect(routeOptions({ proxy: 'http://site' }, { rootDir: root, node: false }).proxy).toEqual({
      origin: 'http://site',
      cache: { maxSize: 8 * 1024 * 1024 },
    })
    expect(
      routeOptions({ proxy: { origin: 'http://site', cache: false } }, { rootDir: root, node: false }).proxy,
    ).toEqual({ origin: 'http://site', cache: false })
    expect(
      routeOptions(
        {
          rootBase: 'cdn',
          overrides: true,
          overrideSecret: 's',
          canary: { app1: null },
          cors: false,
          releaseIndex: true,
        },
        { rootDir: root, node: false, cacheDefaults: { varies: ['mariner-release'], maxAge: 10 } as never },
      ),
    ).toEqual({
      rootBase: 'cdn',
      overrides: true,
      overrideSecret: 's',
      canary: { app1: null },
      releaseIndex: true,
      cacheDefaults: { varies: ['mariner-release'] },
      warm: 'none',
    })
  })

  it('serves the preview pages on Node presets only, with the template against rootDir', () => {
    const preview = routeOptions({ preview: true }, { rootDir: root, node: true }).preview
    expect(preview).toEqual({
      template: path.join(root, 'mariner.host.html'),
      panel: expect.stringMatching(/preview[\\/]index\.mjs$/),
    })
    expect(
      routeOptions({ preview: { template: 'host/page.html' } }, { rootDir: root, node: true }).preview,
    ).toMatchObject({
      template: path.join(root, 'host/page.html'),
    })
    expect(routeOptions({ preview: true }, { rootDir: root, node: false }).preview).toBeUndefined()
  })

  it('passes render and proxy on, with the scope of the server modules', () => {
    expect(
      routeOptions(
        { rootBase: 'cdn', render: { timeout: 900 }, proxy: { origin: 'http://site.test', mode: 'in-order' } },
        { rootDir: root, node: true },
      ),
    ).toEqual({
      rootBase: 'cdn',
      overrides: false,
      render: { timeout: 900 },
      proxy: { origin: 'http://site.test', mode: 'in-order' },
      serverModulesScope: 'all',
      warm: 'modules',
    })
    expect(routeOptions({ render: true, serverModules: 'live' }, { rootDir: root, node: false })).toEqual({
      overrides: false,
      render: true,
      serverModulesScope: 'live',
      renderCache: { maxSize: 8 * 1024 * 1024 },
      warm: 'none',
    })
  })
})

describe('routeRuleWarnings', () => {
  it('says which rules over Mariner`s URLs set what Mariner keeps, or answer CORS with it', () => {
    const rules = {
      '/cdn/**': { headers: { 'Cache-Control': 'public, max-age=600', 'x-team': 'a' } },
      '/cdn/app1/**': { cors: { origin: ['https://host.test'] } },
      '/cdn/app2/cargo-data.js': { cache: { maxAge: 60 } },
      '/api/**': { headers: { 'cache-control': 'no-store' }, cors: true },
      '/cdn/app3/**': { cors: false },
      // Revalidated on every load: a CDN that keeps .js files without a Cache-Control keeps none of these
      '/cdn/app4/cargo-data.js': { headers: { 'cache-control': 'private, no-cache' } },
    }
    const warnings = routeRuleWarnings(rules, { rootBase: 'cdn' })
    expect(warnings).toEqual([
      expect.stringContaining('Route rule /cdn/** sets Cache-Control'),
      expect.stringContaining('Route rule /cdn/app1/** answers CORS, and so does Mariner: set cors: false'),
    ])
    expect(routeRuleWarnings(rules, { rootBase: 'cdn', cors: false })).toHaveLength(1)
    // Without a rootBase, Mariner has every URL (a no-store rule is safe anywhere)
    expect(routeRuleWarnings(rules, {})).toHaveLength(3)
  })
})

describe('routeRuleWarnings, with the proxy', () => {
  it("says which rules over the site's paths cache a page for others or keep the release cookies from the render", () => {
    const rules = {
      '/**': { headers: { 'x-frame-options': 'DENY' } },
      '/shop/**': { cache: { maxAge: 60 } },
      '/blog/**': { swr: 60 },
      '/docs/**': { cache: { maxAge: 60, allowCookies: ['session', 'mariner_seed'] } },
      '/news/**': { cache: { maxAge: 60, varies: ['cookie'] } },
      '/promo/**': { headers: { 'cache-control': 'public, max-age=3600' } },
      '/private/**': { headers: { 'cache-control': 'private, no-cache' }, cache: false },
      '/cdn/app1/cargo-data.js': { cache: { maxAge: 60 } },
    }
    const warnings = routeRuleWarnings(rules, { rootBase: 'cdn', proxy: true })
    expect(warnings).toEqual([
      expect.stringContaining(
        'Route rule /shop/** caches the pages Mariner proxies without keying the mariner_seed cookie',
      ),
      expect.stringContaining(
        'Route rule /blog/** caches the pages Mariner proxies without keying the mariner_seed cookie',
      ),
      expect.stringContaining('Route rule /promo/** sets Cache-Control on the pages Mariner proxies'),
    ])
    expect(warnings[0]).toContain('Name mariner_seed in allowCookies.')
    // With overrides, the release cookie and header too
    const overridden = routeRuleWarnings(rules, { rootBase: 'cdn', proxy: true, overrides: true })
    expect(overridden.find((warning) => warning.includes('/docs/**'))).toContain(
      'without keying the mariner_release cookie, the mariner-release header',
    )
    expect(overridden.find((warning) => warning.includes('/news/**'))).toContain(
      'without keying the mariner-release header',
    )
    // Nitro's cache defaults count as the rule's
    expect(
      routeRuleWarnings(
        { '/shop/**': { cache: { maxAge: 60 } } },
        { rootBase: 'cdn', proxy: true, cacheDefaults: { allowCookies: ['mariner_seed'] } },
      ),
    ).toEqual([])
    // Without the proxy the site's paths are not Mariner's
    expect(routeRuleWarnings(rules, { rootBase: 'cdn' })).toEqual([])
  })
})

describe('mariner (the module)', () => {
  const setup = (module: NitroModule, node = true, preset = node ? 'node-server' : 'cloudflare-module', more = {}) => {
    const warnings: string[] = []
    const nitro = {
      options: {
        rootDir: root,
        node,
        preset,
        // As Nitro resolves a preset's entry: its runtime's path, no extension
        entry: path.join('/nitro/dist/presets', preset, 'runtime', preset),
        virtual: {},
        handlers: [],
        plugins: [],
        cache: {},
        features: {},
        experimental: {},
        ...more,
      },
      logger: { warn: (message: string) => warnings.push(message) },
      hooks: { hook: () => {} },
    } as unknown as Nitro
    ;(module.setup as (nitro: Nitro) => void)(nitro)
    return {
      options: nitro.options as unknown as {
        virtual: Record<string, () => string>
        handlers: unknown[]
        plugins: string[]
        features: { websocket?: boolean }
      },
      warnings,
    }
  }

  it('mounts the middleware and the handler on the rootBase, with its virtual modules', () => {
    const { options, warnings } = setup(mariner({ rootBase: 'cdn', preview: true }), false)
    expect(options.handlers).toEqual([
      { route: '/cdn/**', handler: '#mariner/middleware', middleware: true },
      { route: '/cdn/**', handler: '#mariner/handler' },
    ])
    expect(Object.keys(options.virtual)).toEqual([
      '#mariner/files',
      '#mariner/cargo',
      '#mariner/handler',
      '#mariner/middleware',
    ])
    expect(warnings).toEqual([expect.stringContaining('preview needs a Node preset')])
    // No preview module in a build that has no preview
    expect(options.virtual['#mariner/handler']()).not.toContain('loadPreview')
    // The probes and the render endpoint get no CORS; no plugin off Node
    expect(options.virtual['#mariner/middleware']()).toContain(
      'createMarinerMiddleware({"cors":true,"plainPaths":["/cdn/_mariner/health","/cdn/_mariner/ready"]})',
    )
    expect(options.plugins).toEqual([])
    expect(options.virtual['#mariner/handler']()).toContain('"warm":"none"')
    expect(options.virtual['#mariner/files']()).toContain('"app1/navigator.js"')
  })

  it('imports the preview module on a Node preset with preview, and says when there is no build', () => {
    const { options } = setup(mariner({ rootBase: 'cdn', preview: true }))
    expect(options.virtual['#mariner/handler']()).toMatch(/loadPreview: \(\) => import\(".*nitro[\\/]preview\.mjs"\)/)
    const missing = setup(mariner({ dist: 'nowhere' }))
    expect(missing.options.handlers).toEqual([
      { route: '/**', handler: '#mariner/middleware', middleware: true },
      { route: '/**', handler: '#mariner/handler' },
    ])
    expect(() => missing.options.virtual['#mariner/files']()).toThrow(/No build at .*nowhere: run sail build first/)
  })

  it('on a Node preset: a plugin starts the handler (warming) when the server starts; warm is checked', () => {
    const { options, warnings } = setup(mariner({ rootBase: 'cdn', warm: 'render' }))
    expect(options.plugins).toEqual(['#mariner/plugin'])
    expect(options.virtual['#mariner/plugin']()).toBe(
      [
        `import { createMarinerPlugin } from ${JSON.stringify(path.join(marinerPackage().root, 'dist', 'nitro', 'runtime.mjs'))}`,
        'import route from "#mariner/handler"',
        'export default createMarinerPlugin(route)',
        '',
      ].join('\n'),
    )
    expect(options.virtual['#mariner/handler']()).toContain('"warm":"render"')
    expect(warnings).toEqual([])
    expect(setup(mariner({ warm: 'render' }), false).warnings).toEqual([
      expect.stringContaining('warm applies to presets whose server listens itself'),
    ])
    expect(() => setup(mariner({ warm: 'all' as never }))).toThrow('[mariner] warm: none, modules, render, got "all"')
  })

  it('warms nothing on a serverless Node preset: the platform owns readiness (no plugin, /ready as /health)', () => {
    const lambda = setup(mariner({ rootBase: 'cdn', warm: 'modules' }), true, 'aws-lambda')
    expect(lambda.options.plugins).toEqual([])
    expect(lambda.options.virtual['#mariner/handler']()).toContain('"warm":"none"')
    expect(lambda.warnings).toEqual([expect.stringContaining('warm applies to presets whose server listens itself')])
    for (const preset of ['node-cluster', 'node-middleware', 'bun', 'deno-server']) {
      expect(setup(mariner({ rootBase: 'cdn' }), preset !== 'deno-server', preset).options.plugins).toEqual([
        '#mariner/plugin',
      ])
    }
  })

  it('runsAsServer: the presets whose server listens itself, by their runtime', () => {
    expect(runsAsServer('/n/dist/presets/node/runtime/node-server')).toBe(true)
    expect(runsAsServer('/n/dist/presets/node/runtime/node-cluster.mjs')).toBe(true)
    expect(runsAsServer('/n/dist/presets/deno/runtime/deno-server')).toBe(true)
    expect(runsAsServer('/n/dist/presets/aws-lambda/runtime/aws-lambda')).toBe(false)
    expect(runsAsServer('/n/dist/presets/vercel/runtime/vercel.{format}')).toBe(false)
    expect(runsAsServer('/n/dist/presets/standard/runtime/server')).toBe(false)
    expect(runsAsServer(undefined)).toBe(false)
  })

  it('with an origin: bundles no files, only the cargo of a local build (none, and says so, without one)', () => {
    const { options } = setup(
      mariner({ rootBase: 'cdn', origin: 'https://static.test/cdn/', originHeaders: { 'X-Key': 'k' } }),
    )
    expect(options.virtual['#mariner/files']()).toBe('export const files = {\n}\n')
    expect(options.virtual['#mariner/cargo']()).toContain('"app1/cargo.js": cargo1,')
    expect(options.virtual['#mariner/handler']()).toContain(
      '"rootBase":"cdn","origin":"https://static.test/cdn/","originHeaders":{"X-Key":"k"}',
    )
    const none = setup(mariner({ dist: 'nowhere', origin: 'https://static.test/' }))
    expect(none.options.virtual['#mariner/files']()).toBe('export const files = {\n}\n')
    expect(none.options.virtual['#mariner/cargo']()).toBe('export const cargo = {\n}\n')
    expect(none.warnings).toEqual([expect.stringContaining('runtime and inline cargo of the origin')])
  })

  it('with render: bundles the server modules, imports the render part lazily, leaves the endpoint to the backend', () => {
    write('dist/rendered/shop/navigator.js', 'export const navigator = {}\n')
    write(
      'dist/rendered/shop/mariner-manifest.json',
      JSON.stringify({ files: ['server-Ssr00000.mjs'], ssr: { server: 'server-Ssr00000.mjs', css: [] } }),
    )
    write('dist/rendered/shop/server-Ssr00000.mjs', 'export const navigator = {}\n')
    const { options, warnings } = setup(mariner({ dist: 'dist/rendered', render: true }))
    expect(warnings).toEqual([])
    expect(options.handlers).toEqual([
      { route: '/**', handler: '#mariner/middleware', middleware: true },
      { route: '/**', handler: '#mariner/handler' },
    ])
    expect(options.virtual['#mariner/server-modules']()).toContain('"shop/server-Ssr00000.mjs": () => import(')
    const handler = options.virtual['#mariner/handler']()
    expect(handler).toContain('import { serverModules } from "#mariner/server-modules"')
    // The proxy's part too: the page endpoint is the proxy's buffered page over a posted one
    expect(handler).toMatch(
      /files, cargo, serverModules, loadRender: \(\) => import\(".*nitro[\\/]render\.mjs"\), loadProxy: \(\) => import\(".*nitro[\\/]proxy\.mjs"\) \}\)/,
    )
    expect(options.virtual['#mariner/middleware']()).toContain(
      'createMarinerMiddleware({"cors":true,"plainPaths":["/_mariner/render","/_mariner/page","/_mariner/health","/_mariner/ready"]})',
    )
    // Without render or proxy: no server modules, no render part
    const plain = setup(mariner({ dist: 'dist/rendered' }))
    expect(Object.keys(plain.options.virtual)).not.toContain('#mariner/server-modules')
    expect(plain.options.virtual['#mariner/handler']()).not.toContain('loadRender')
  })

  it("with proxy: the handler on every path, the middleware on Mariner's, both parts; checked when the server is built", () => {
    const { options } = setup(mariner({ rootBase: 'cdn', proxy: 'http://site.test' }))
    expect(options.handlers).toEqual([
      { route: '/cdn/**', handler: '#mariner/middleware', middleware: true },
      { route: '/**', handler: '#mariner/handler' },
    ])
    const handler = options.virtual['#mariner/handler']()
    expect(handler).toContain('"proxy":"http://site.test","serverModulesScope":"all"')
    expect(handler).toMatch(/loadRender: .*render\.mjs.*loadProxy: \(\) => import\(".*nitro[\\/]proxy\.mjs"\)/)
    expect(options.virtual['#mariner/middleware']()).toContain('createMarinerMiddleware({"cors":true,"plainPaths":')

    expect(() => setup(mariner({ proxy: 'http://site.test' }))).toThrow('[mariner] The proxy needs a rootBase')
    expect(() => setup(mariner({ rootBase: 'cdn', proxy: 'http://site.test/shop' }))).toThrow(
      '[mariner] proxy.origin: an origin has no path',
    )
    expect(() =>
      setup(mariner({ rootBase: 'cdn', proxy: { origin: 'http://site.test', fetch: fetch } as never })),
    ).toThrow('[mariner] proxy.fetch cannot go into the server build')
    // A site on a Unix socket is Node's client's (sail serve, createMarinerHandler): the module's fetch cannot reach it
    expect(() => setup(mariner({ rootBase: 'cdn', proxy: 'unix:/run/site.sock' }))).toThrow(
      '[mariner] proxy.origin unix:/run/site.sock: the Nitro module asks the site with fetch',
    )
    expect(() => setup(mariner({ rootBase: 'cdn', render: true, serverModules: 'some' as never }))).toThrow(
      '[mariner] serverModules: all or live',
    )
    // Workers without Node's compatibility: every render would fail
    const off = setup(mariner({ rootBase: 'cdn', render: true }), false, 'cloudflare-module', {
      cloudflare: { nodeCompat: false },
    })
    expect(off.warnings).toEqual([expect.stringContaining('cloudflare.nodeCompat is off')])
    expect(setup(mariner({ rootBase: 'cdn', render: true }), false).warnings).toEqual([])
  })

  it('webSocketsOf: how a preset`s server takes the site`s WebSockets, by its runtime', () => {
    expect(webSocketsOf('/n/dist/presets/node/runtime/node-server')).toBe('tunnel')
    expect(webSocketsOf('/n/dist/presets/node/runtime/node-cluster.mjs')).toBe('tunnel')
    expect(webSocketsOf('/n/dist/presets/cloudflare/runtime/cloudflare-module')).toBe('platform')
    expect(webSocketsOf('/n/dist/presets/cloudflare/runtime/cloudflare-pages')).toBe('platform')
    for (const runtime of ['node/runtime/node-middleware', 'bun/runtime/bun', 'deno/runtime/deno-server']) {
      expect(webSocketsOf(`/n/dist/presets/${runtime}`)).toBe('frames')
    }
    expect(webSocketsOf('/n/dist/presets/_nitro/runtime/nitro-dev')).toBe('any')
    expect(webSocketsOf('/n/dist/presets/vercel/runtime/vercel.{format}')).toBeUndefined()
    expect(webSocketsOf(undefined)).toBeUndefined()
  })

  it("with proxy: the site's WebSockets, the way the preset's server takes them, unless the config turns them off", () => {
    const proxied = (preset: string, more = {}, module = mariner({ rootBase: 'cdn', proxy: 'http://site.test' })) => {
      const { options } = setup(module, preset !== 'cloudflare-module', preset, more)
      return { features: options.features, handler: options.virtual['#mariner/handler']!() }
    }
    const tunnel = /loadUpgrade: \(\) => import\(".*nitro[\\/]upgrade\.mjs"\)/
    const crossws = /import \{ createWebSocketProxy \} from ".*crossws/

    const node = proxied('node-server')
    expect(node.features.websocket).toBe(true)
    expect(node.handler).toContain('webSockets: true')
    expect(node.handler).toMatch(tunnel)
    expect(node.handler).not.toContain('crossws')

    const worker = proxied('cloudflare-module')
    expect(worker.features.websocket).toBe(true)
    expect(worker.handler).toContain('webSockets: true')
    expect(worker.handler).not.toMatch(tunnel)
    expect(worker.handler).not.toContain('crossws')

    const middleware = proxied('node-middleware')
    expect(middleware.handler).toMatch(crossws)
    expect(middleware.handler).toContain('webSockets: true, createWebSocketProxy')
    expect(middleware.handler).not.toMatch(tunnel)

    const dev = proxied('nitro-dev')
    expect(dev.handler).toMatch(crossws)
    expect(dev.handler).toMatch(tunnel)

    // crossws is Nitro's dependency, not the project's: the file the preset's own runtime imports
    const entry = path.join(
      fs.realpathSync(path.join(marinerPackage().root, 'node_modules/nitro')),
      'dist/presets/node/runtime/node-middleware',
    )
    expect(proxied('node-middleware', { entry }).handler).toMatch(
      /import \{ createWebSocketProxy \} from ".*crossws[\\/]+dist[\\/]+index\.mjs"/,
    )

    // The config's own word, in either place Nitro reads it: kept
    const off = proxied('node-server', { features: { websocket: false } })
    expect(off.features.websocket).toBe(false)
    expect(off.handler).not.toContain('webSockets')
    const experimental = proxied('node-server', { experimental: { websocket: true } })
    expect(experimental.features.websocket).toBeUndefined()
    expect(experimental.handler).toContain('webSockets: true')

    // A preset that takes none, and a module without the proxy: nothing turned on
    const lambda = proxied('aws-lambda')
    expect(lambda.features.websocket).toBeUndefined()
    expect(lambda.handler).not.toContain('webSockets')
    const render = proxied('node-server', {}, mariner({ rootBase: 'cdn', render: true }))
    expect(render.features.websocket).toBeUndefined()
    expect(render.handler).not.toContain('webSockets')
  })

  it('with an origin and render: the local build`s server modules, none (and says so) without one', () => {
    const { options } = setup(mariner({ rootBase: 'cdn', origin: 'https://static.test/cdn/', render: true }))
    expect(options.virtual['#mariner/files']()).toBe('export const files = {\n}\n')
    expect(options.virtual['#mariner/server-modules']()).toBe('export const serverModules = {\n}\n')
    const none = setup(mariner({ dist: 'nowhere', origin: 'https://static.test/', render: true }))
    expect(none.options.virtual['#mariner/server-modules']()).toBe('export const serverModules = {\n}\n')
    expect(none.warnings).toEqual([expect.stringContaining('and no server modules: no island is rendered')])
  })

  it('names a storage mount as a cache`s store: useKV in the handler, a warning for a mount the config lacks', () => {
    const named = setup(
      mariner({ rootBase: 'cdn', render: true, renderCache: { store: 'renders' } }),
      true,
      'node-server',
      {
        storage: {},
      },
    )
    expect(named.warnings).toEqual([expect.stringContaining('the cache store "renders" is no storage mount')])
    const handler = named.options.virtual['#mariner/handler']()
    expect(handler).toContain(`import { useKV } from 'nitro/kv'`)
    expect(handler).toContain(', storage: useKV })')
    expect(handler).toContain('"renderCache":{"store":"renders"}')
    // A mount of the config, the page cache's too: no warning
    const mounted = setup(
      mariner({
        rootBase: 'cdn',
        proxy: { origin: 'http://site', cache: { store: 'pages' } },
        renderCache: { store: 'renders' },
      }),
      true,
      'node-server',
      { storage: { renders: { driver: 'redis' } }, dev: true, devStorage: { pages: { driver: 'memory' } } },
    )
    expect(mounted.warnings).toEqual([])
    expect(mounted.options.virtual['#mariner/handler']()).toContain('storage: useKV')
    // No store named: no import of Nitro's storage
    expect(setup(mariner({ rootBase: 'cdn', render: true })).options.virtual['#mariner/handler']()).not.toContain(
      'nitro/kv',
    )
    // A store is a mount's name, never a spec or an object
    expect(() => setup(mariner({ rootBase: 'cdn', render: true, renderCache: { store: 'redis://x' } }))).toThrow(
      '[mariner] renderCache.store: the name of a Nitro storage mount',
    )
    expect(() =>
      setup(mariner({ rootBase: 'cdn', proxy: { origin: 'http://site', cache: { store: {} as never } } })),
    ).toThrow('proxy.cache.store: the name of a Nitro storage mount')
  })
})
