import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import {
  appOutputStats,
  cargoWarning,
  errorMessage,
  gzipSize,
  importMapAppWarnings,
  linkAppWarnings,
  missingFileWarnings,
  reportTotals,
  viteWarning,
} from './report'
import type { AppBuildReport } from './events'
import type { LinkResult } from '../link/link'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-report-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('appOutputStats', () => {
  it("measures the entry module (size, gzip size) and the hashed files of an app's manifest", async () => {
    const entry = 'export const navigator = {};\n'.repeat(40)
    fs.writeFileSync(path.join(dir, 'navigator-abc.js'), entry)
    fs.writeFileSync(path.join(dir, 'chunk-def.js'), 'x'.repeat(100))
    fs.writeFileSync(
      path.join(dir, 'mariner-manifest.json'),
      JSON.stringify({
        entry: 'navigator-abc.js',
        files: ['navigator-abc.js', 'chunk-def.js', 'gone-123.js'],
        cargo: 'inline',
      }),
    )

    expect(await appOutputStats(dir)).toEqual({
      entry: { file: 'navigator-abc.js', bytes: entry.length, gzip: gzipSync(entry, { level: 9 }).length },
      files: 3,
      // A listed file that is missing counts nothing
      bytes: entry.length + 100,
      // And how it gets its cargo
      cargo: 'inline',
    })
  })

  it('counts a linked navigator.js, the entry that is not in files, once', async () => {
    fs.writeFileSync(path.join(dir, 'navigator.js'), 'export const navigator = {}\n')
    fs.writeFileSync(path.join(dir, 'lazy-def.js'), 'x'.repeat(10))
    fs.writeFileSync(
      path.join(dir, 'mariner-manifest.json'),
      JSON.stringify({ entry: 'navigator.js', files: ['lazy-def.js'], links: 'pinned' }),
    )
    expect(await appOutputStats(dir)).toMatchObject({ entry: { file: 'navigator.js', bytes: 28 }, files: 2, bytes: 38 })
  })

  it('leaves the declarations out (sail build --types): no page loads them', async () => {
    fs.writeFileSync(path.join(dir, 'navigator.js'), 'export const navigator = {}\n')
    fs.writeFileSync(path.join(dir, 'navigator-aaaaaaaa.d.ts'), 'x'.repeat(500))
    fs.writeFileSync(
      path.join(dir, 'mariner-manifest.json'),
      JSON.stringify({ entry: 'navigator.js', files: ['navigator-aaaaaaaa.d.ts'], links: 'pinned' }),
    )
    expect(await appOutputStats(dir)).toMatchObject({ files: 1, bytes: 28 })
  })

  it("leaves an ssr app's server module and its map out (no page loads them), not its CSS file", async () => {
    fs.writeFileSync(path.join(dir, 'navigator.js'), 'export const navigator = {}\n')
    fs.writeFileSync(path.join(dir, 'server-aaaaaaaa.mjs'), 'x'.repeat(5000))
    fs.writeFileSync(path.join(dir, 'style-bbbbbbbb.css'), 'x'.repeat(10))
    fs.writeFileSync(
      path.join(dir, 'mariner-manifest.json'),
      JSON.stringify({
        entry: 'navigator.js',
        files: ['style-bbbbbbbb.css', 'server-aaaaaaaa.mjs'],
        ssr: { server: 'server-aaaaaaaa.mjs', css: ['style-bbbbbbbb.css'] },
      }),
    )
    expect(await appOutputStats(dir)).toMatchObject({ files: 2, bytes: 38 })
    // Its own field: the build line names it
    expect((await appOutputStats(dir)).server).toEqual({ file: 'server-aaaaaaaa.mjs', bytes: 5000 })
  })

  it('has no server module when the manifest names one the dir lacks, or none', async () => {
    fs.writeFileSync(path.join(dir, 'navigator.js'), 'export const navigator = {}\n')
    fs.writeFileSync(
      path.join(dir, 'mariner-manifest.json'),
      JSON.stringify({ entry: 'navigator.js', files: [], ssr: { server: 'server-gone.mjs', css: [] } }),
    )
    expect(await appOutputStats(dir)).not.toHaveProperty('server')
    fs.writeFileSync(path.join(dir, 'mariner-manifest.json'), JSON.stringify({ entry: 'navigator.js', files: [] }))
    expect(await appOutputStats(dir)).not.toHaveProperty('server')
  })

  it('has no entry and no files without a manifest', async () => {
    expect(await appOutputStats(path.join(dir, 'missing'))).toEqual({ entry: null, files: 0, bytes: 0, cargo: null })
  })
})

describe('gzipSize', () => {
  it('is the size at gzip level 9, as Vite reports it', async () => {
    const text = 'abc'.repeat(1000)
    expect(await gzipSize(text)).toBe(gzipSync(text, { level: 9 }).length)
  })
})

describe('warnings and errors', () => {
  it('are plain text', () => {
    expect(errorMessage(new Error('\x1b[31m[UNRESOLVED_IMPORT]\x1b[39m Could not resolve\n'))).toBe(
      '[UNRESOLVED_IMPORT] Could not resolve',
    )
    expect(errorMessage('boom')).toBe('boom')
    expect(viteWarning('\n\x1b[33m(!) Some chunks are larger than 500 kB\x1b[39m\n')).toEqual({
      code: 'vite',
      message: '(!) Some chunks are larger than 500 kB',
    })
    expect(cargoWarning(12, 'API down')).toEqual({
      code: 'cargo',
      message: 'cargo failed in 12 ms, useCargo() returns null: API down',
    })
  })
})

describe('importMapAppWarnings', () => {
  it("names each app's missing navigators, missing shared packages and range mismatches", () => {
    const warnings = importMapAppWarnings({
      missingNavigators: { shared: ['app1', 'app2'] },
      missingShared: { 'react@19': ['app2'] },
      rangeMismatches: [{ app: 'app1', key: 'vue@3', name: 'vue', range: '^2', version: '3.5.47' }],
    })

    expect(warnings.map(({ app, warning }) => [app, warning.code])).toEqual([
      ['app1', 'missing-navigator'],
      ['app2', 'missing-navigator'],
      ['app2', 'missing-shared'],
      ['app1', 'shared-range'],
    ])
    expect(warnings[0].warning.message).toBe('imports navigator:shared, which is not in the dist dir (build it too)')
    expect(warnings[2].warning.message).toBe('loads the shared react@19, which is not in the shared dir')
    expect(warnings[3].warning.message).toContain('app1 accepts vue "^2", but the shared vue@3 is 3.5.47')
  })
})

describe('linkAppWarnings', () => {
  it("adds the files the dir lacks and the shared packages that import each other to the link's findings", () => {
    const result = {
      missingNavigators: {},
      missingShared: { 'pinia@3': ['app1'] },
      outsideBase: { '/_shared/vue@3/index-Aaaaaaaa.js': ['app2'] },
      base: '/mfe/',
      rangeMismatches: [],
      missingFileOwners: { 'chunks/common-x.js': ['app1', 'app2'] },
      cycles: [['a@1', 'b@1'], ['self@1']],
    } as unknown as LinkResult
    const missing = (app: string) => ({
      app,
      warning: {
        code: 'missing-file',
        message: `its manifest lists chunks/common-x.js, which is not in the dist dir (build ${app} again)`,
      },
    })
    expect(missingFileWarnings(result)).toEqual([missing('app1'), missing('app2')])
    expect(linkAppWarnings(result)).toEqual([
      {
        app: 'app1',
        warning: { code: 'missing-shared', message: 'loads the shared pinia@3, which is not in the shared dir' },
      },
      {
        app: 'app2',
        warning: {
          code: 'missing-shared',
          message:
            'loads /_shared/vue@3/index-Aaaaaaaa.js, outside /mfe/, where this dist dir is served: it was built for another --rootBase (build it again with --rootBase mfe)',
        },
      },
      missing('app1'),
      missing('app2'),
      {
        app: 'a@1',
        warning: { code: 'link-cycle', message: 'imports b@1 in a cycle: those imports keep the pointer URL' },
      },
      {
        app: 'b@1',
        warning: { code: 'link-cycle', message: 'imports a@1 in a cycle: those imports keep the pointer URL' },
      },
      {
        app: 'self@1',
        warning: { code: 'link-cycle', message: 'imports itself in a cycle: those imports keep the pointer URL' },
      },
    ])
  })
})

describe('reportTotals', () => {
  const app = (status: AppBuildReport['status'], warnings = 0): AppBuildReport => ({
    name: 'app',
    status,
    ms: 1,
    entry: null,
    files: 0,
    bytes: 0,
    warnings: Array.from({ length: warnings }, () => ({ code: 'vite' as const, message: 'w' })),
  })

  it("counts the apps, every warning (the apps' and the build's) and the errors (failed apps and steps)", () => {
    expect(reportTotals([app('built', 2), app('failed'), app('built')], [{ code: 'vite', message: 'w' }], 1)).toEqual({
      apps: 3,
      built: 2,
      failed: 1,
      warnings: 3,
      errors: 2,
    })
  })
})
