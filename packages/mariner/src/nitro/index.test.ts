import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Nitro, NitroModule } from 'nitro/types'
import { cargoModule, filesModule, mariner, routeOptions, routeRuleWarnings, scanDist } from './index'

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
    expect(routeOptions({}, { rootDir: root, node: true })).toEqual({ overrides: false })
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

describe('mariner (the module)', () => {
  const setup = (module: NitroModule, node = true) => {
    const warnings: string[] = []
    const nitro = {
      options: { rootDir: root, node, virtual: {}, handlers: [], cache: {} },
      logger: { warn: (message: string) => warnings.push(message) },
    } as unknown as Nitro
    ;(module.setup as (nitro: Nitro) => void)(nitro)
    return {
      options: nitro.options as unknown as { virtual: Record<string, () => string>; handlers: unknown[] },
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
    expect(options.virtual['#mariner/middleware']()).toContain('createMarinerMiddleware({"cors":true})')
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
})
