import './production-env'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { buildNavigator } from '../server/build/build'
import { linkDist } from '../server/link/link'
import { buildSharedDeps } from '../server/shared/build-shared'
import { getMarinerSetup } from '../setup'
import type { ServerOptions } from '../server/options'
import type { MarinerProject } from '../setup'
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { readAppManifest, readNavigatorCode, releaseHistory } from './navigator-code'
import type { SharedManifest } from '../server/shared/types'
import { compatibilityLine } from '../server/shared/packages'
import { LIGHTHOUSE_PACKAGE } from '../lighthouse/exports'

// Calls buildNavigator directly (bypasses WorkerPool which needs built .mjs workers).
// Requires mariner-fe to be built first (pnpm --filter mariner-fe build).

const monorepoRoot = path.resolve(__dirname, '../../../..')
/** Lighthouse's core in `_shared/`: `mariner-fe@{the package's major}` */
const LIGHTHOUSE_CORE = `${LIGHTHOUSE_PACKAGE}@${compatibilityLine(
  JSON.parse(readFileSync(path.resolve(__dirname, '../../package.json'), 'utf-8')).version as string,
)}`
const distDir = path.join(monorepoRoot, 'dist')
let originalCwd: string

let allProjects: MarinerProject[]

function makeServerOptions(projects: MarinerProject[], rootBase = ''): ServerOptions {
  return {
    setup: { projects, global: { fleet: null } },
    projects,
    env: { command: 'build', mode: 'production' },
    rootBase,
  } as ServerOptions
}

beforeAll(async () => {
  originalCwd = process.cwd()
  process.chdir(monorepoRoot)

  const setup = await getMarinerSetup({ command: 'build', mode: 'production' })
  allProjects = setup.projects.filter((p) => p.isValid)

  // Only build if dist doesn't exist yet
  // _shared/mariner-shared.json is written last: it marks a complete build
  const distExists = await fs.stat(path.join(distDir, '_shared', 'mariner-shared.json')).catch(() => null)
  if (!distExists) {
    await fs.rm(distDir, { recursive: true, force: true }).catch(() => {})
    const opts = makeServerOptions(allProjects)
    for (const project of allProjects) {
      await buildNavigator(opts, project)
    }
    await buildSharedDeps({ distRoot: distDir, mode: 'production', projects: allProjects })
    // As sail build: navigator.js is the code, its imports of shared packages pinned to their hashed modules
    await linkDist({ distRoot: distDir })
  }
}, 120000)

afterAll(() => {
  process.chdir(originalCwd)
})

describe('build integration', () => {
  describe('output structure', () => {
    it('creates a dist directory for each valid app', async () => {
      const entries = await fs.readdir(distDir)
      expect(entries).toContain('app1')
      expect(entries).toContain('app3')
      expect(entries).toContain('shared')
      expect(entries).toContain('js-test')
    })

    it('each app has navigator.js entry', async () => {
      for (const app of ['app1', 'app3', 'shared', 'js-test']) {
        const stat = await fs.stat(path.join(distDir, app, 'navigator.js'))
        expect(stat.isFile(), `${app}/navigator.js should exist`).toBe(true)
      }
    })

    it('each app has .vite/manifest.json', async () => {
      for (const app of ['app1', 'app3', 'shared']) {
        const manifestPath = path.join(distDir, app, '.vite', 'manifest.json')
        const content = JSON.parse(await fs.readFile(manifestPath, 'utf-8'))
        expect(Object.keys(content).length, `${app} manifest should have entries`).toBeGreaterThan(0)
      }
    })
  })

  describe('Vue app (app1) — cross-app imports', () => {
    it('externalizes navigator:shared to /shared/navigator.js', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app1'))
      expect(code).toContain('/shared/navigator.js')
      expect(code).not.toContain('navigator:shared')
    })

    it('loads vue from the shared dir instead of bundling it, by its hashed URL (linked)', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app1'))
      expect(code).toMatch(/"\/_shared\/vue@3\/index-[\w-]{8}\.js"/)
      expect(code).not.toContain('"/_shared/vue@3/index.js"')
      expect(code).not.toContain('createRenderer')
    })

    it('produces valid ESM output', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app1'))
      expect(code).toMatch(/import|export/)
    })
  })

  describe('React app (app3)', () => {
    it('produces non-empty navigator.js', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app3'))
      expect(code.length).toBeGreaterThan(100)
    })
  })

  describe('shared (pure TS)', () => {
    it('produces valid ESM navigator.js', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'shared'))
      expect(code).toMatch(/export/)
    })
  })

  describe('js-test (plain JS)', () => {
    it('produces valid ESM navigator.js', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'js-test'))
      expect(code).toMatch(/export/)
    })
  })

  describe('shared dependencies', () => {
    const sharedDir = path.join(distDir, '_shared')
    const readShared = (file: string) => fs.readFile(path.join(sharedDir, file), 'utf-8')
    const sharedManifest = async (): Promise<SharedManifest> => JSON.parse(await readShared('mariner-shared.json'))

    it('builds each shared package once, for every app that shares it', async () => {
      const packages = Object.fromEntries(
        (await sharedManifest()).packages.map((pkg) => [`${pkg.name}@${pkg.line}`, pkg]),
      )
      // and mariner-fe's cores, shared without a `shared` entry: app1 and app3 import Lighthouse's (the playground's
      // cart), Harbor's catalog, header, help, orders and promo Helm's (one build of mariner-fe@{line}, with
      // Lighthouse's entry); chaos, tides and logbook import neither
      expect(Object.keys(packages).sort()).toEqual([LIGHTHOUSE_CORE, 'pinia@4', 'react-dom@19', 'react@19', 'vue@3'])
      expect(packages['vue@3'].apps).toEqual(['app1', 'app2', 'catalog', 'help', 'shared', 'tailwind-vue', 'tides'])
      expect(packages['react@19'].apps).toEqual(['app3', 'chaos', 'logbook', 'orders'])
      expect(packages[LIGHTHOUSE_CORE].apps).toEqual(['app1', 'app3', 'catalog', 'header', 'help', 'orders', 'promo'])
    })

    it('app manifests record what each app loads from the shared dir', async () => {
      const app3 = await readAppManifest(path.join(distDir, 'app3'))
      expect(Object.keys(app3.shared).sort()).toEqual([LIGHTHOUSE_CORE, 'react-dom@19', 'react@19'])
      expect(app3.shared[LIGHTHOUSE_CORE].specifiers).toEqual(['mariner-fe/lighthouse'])
      expect(app3.shared['react@19'].specifiers).toEqual(['react', 'react/jsx-runtime'])
    })

    it('shared packages load each other by their hashed URLs: pinia → vue, react-dom → react', async () => {
      const { packages } = await sharedManifest()
      const entry = (name: string, specifier: string) => packages.find((pkg) => pkg.name === name)!.entries[specifier]
      expect(await readShared(entry('pinia', 'pinia'))).toContain(`"/_shared/${entry('vue', 'vue')}"`)
      expect(await readShared(entry('react-dom', 'react-dom/client'))).toContain(
        `"/_shared/${entry('react', 'react')}"`,
      )
    })

    it('react (CommonJS) is shared with its named exports and its default', async () => {
      const { packages } = await sharedManifest()
      const code = await readShared(packages.find((pkg) => pkg.name === 'react')!.entries.react)
      expect(code).toMatch(/export\s*\{[^}]*\buseState\b/)
      expect(code).toMatch(/export\s*\{[^}]*\bas default\b/)
    })

    it('app3 no longer bundles react', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app3'))
      expect(code).toMatch(/"\/_shared\/react-dom@19\/client-[\w-]{8}\.js"/)
      expect(code).toMatch(/"\/_shared\/react@19\/jsx-runtime-[\w-]{8}\.js"/)
      expect(code.length).toBeLessThan(20 * 1024)
    })

    it('has no pointers (linked): every module of the shared dir is content-hashed', async () => {
      const modules = (await fs.readdir(sharedDir, { recursive: true })).filter((file) => file.endsWith('.js'))
      expect(modules.length).toBeGreaterThan(4)
      for (const file of modules) expect(file).toMatch(/-[\w-]{8}\.js$/)
    })
  })

  describe('naming conventions', () => {
    it('the entry is navigator.js (the code: linked), chunks are [name]-[hash].js', async () => {
      for (const app of ['app1', 'shared']) {
        const files = await fs.readdir(path.join(distDir, app))
        const jsFiles = files.filter((f) => f.endsWith('.js'))
        expect(jsFiles).toContain('navigator.js')
        // navigator-[hash].js: the release history's copies of navigator.js (what a rollback puts back, each
        // release's as linked and as built; none in a dir the tests built), nothing of the live build's
        const history = await releaseHistory(path.join(distDir, app))
        for (const copy of history.copies) expect(jsFiles).toContain(copy)
        const hashed = jsFiles.filter((f) => /^navigator-[\w-]{8}\.js$/.test(f))
        expect(hashed.filter((f) => !history.files.has(f))).toEqual([])
        const manifest = await readAppManifest(path.join(distDir, app))
        expect(manifest.entry).toBe('navigator.js')
        expect(manifest.files.filter((f) => f.startsWith('navigator'))).toEqual([])
        const chunks = jsFiles.filter((f) => f !== 'navigator.js')
        for (const chunk of chunks) {
          // Rolldown hashes are base64url: `_` and `-` too (app1's cargo bakes Date.now(), so they vary per build)
          expect(chunk).toMatch(/-[\w-]{8}\.js$/)
        }
      }
    })
  })
})
