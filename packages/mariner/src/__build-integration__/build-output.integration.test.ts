import './production-env'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { buildNavigator } from '../server/build/build'
import { linkDist } from '../server/link/link'
import { buildSharedDeps } from '../server/shared/build-shared'
import { getMarinerSetup } from '../setup'
import type { ServerOptions } from '../server/options'
import type { MarinerProject } from '../setup'
import fs from 'node:fs/promises'
import path from 'node:path'
import { readNavigatorCode } from './navigator-code'

// Deep validation of build output: manifest content, CSS injection, assets, cross-app imports.
// Requires mariner-fe to be built first.

const monorepoRoot = path.resolve(__dirname, '../../../..')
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

  // Only build if dist doesn't exist yet (may be built by another test file)
  // _shared/mariner-shared.json is written last: it marks a complete build
  const distExists = await fs.stat(path.join(distDir, '_shared', 'mariner-shared.json')).catch(() => null)
  if (!distExists) {
    await fs.rm(distDir, { recursive: true, force: true }).catch(() => {})
    const setup = await getMarinerSetup({ command: 'build', mode: 'production' })
    allProjects = setup.projects.filter((p) => p.isValid)
    const opts = makeServerOptions(allProjects)
    for (const project of allProjects) {
      await buildNavigator(opts, project)
    }
    await buildSharedDeps({ distRoot: distDir, mode: 'production', projects: allProjects })
    // As sail build: navigator.js is the code, its imports of shared packages pinned to their hashed modules
    await linkDist({ distRoot: distDir })
  } else {
    const setup = await getMarinerSetup({ command: 'build', mode: 'production' })
    allProjects = setup.projects.filter((p) => p.isValid)
  }
}, 120000)

afterAll(() => {
  process.chdir(originalCwd)
  // Don't clean dist — other test files may still need it
})

describe('build output deep validation', () => {
  describe('manifest.json content', () => {
    it('manifest entries reference actual files on disk', async () => {
      for (const app of ['app1', 'app3', 'shared']) {
        const manifestPath = path.join(distDir, app, '.vite', 'manifest.json')
        const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf-8'))

        for (const entry of Object.values(manifest) as Array<{ file: string }>) {
          const filePath = path.join(distDir, app, entry.file)
          const stat = await fs.stat(filePath)
          expect(stat.isFile(), `${app}/${entry.file} referenced in manifest should exist`).toBe(true)
        }
      }
    })

    it('manifest has navigator entry as the main input', async () => {
      const manifestPath = path.join(distDir, 'shared', '.vite', 'manifest.json')
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf-8'))

      // There should be a navigator entry
      const entries = Object.keys(manifest)
      const navEntry = entries.find((e) => e.includes('navigator'))
      expect(navEntry).toBeDefined()

      const navData = manifest[navEntry!] as { file: string; isEntry: boolean }
      expect(navData.isEntry).toBe(true)
      expect(navData.file).toBe('navigator.js')
    })
  })

  describe('CSS injection', () => {
    it('app1 navigator.js contains injected CSS (no separate CSS files)', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app1'))
      // cssInjectedByJs inlines CSS via document.head.appendChild
      expect(code).toContain('document.head')
      expect(code).toContain('appendChild')
    })

    it('app2 navigator.js contains injected CSS', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app2'))
      expect(code).toContain('document.head')
    })

    it('shared navigator.js contains injected CSS (shared has style.css)', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'shared'))
      // shared/src/index.ts imports ./style.css
      expect(code).toContain('document.head')
    })
  })

  describe('asset hashing', () => {
    it('app2 has its imported image as a hashed file, and its public file as is', async () => {
      const files = await fs.readdir(path.join(distDir, 'app2'))
      // Mariner.png (8 KB) is emitted as name-HASH.ext; vue.svg (under Vite's 4 KiB limit) is inlined;
      // public/vite.svg is copied unchanged
      expect(files.filter((f) => /^Mariner-[\w-]{8}\.png$/.test(f))).toHaveLength(1)
      expect(files.some((f) => f.startsWith('vue'))).toBe(false)
      expect(files).toContain('vite.svg')
    })

    it('app3 has hashed SVG assets', async () => {
      const files = await fs.readdir(path.join(distDir, 'app3'))
      expect(files.filter((f) => /^react-[\w-]{8}\.svg$/.test(f))).toHaveLength(1)
    })

    it('asset references in navigator.js are relative to the module', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app2'))
      // A navigator runs on pages of other origins: URLs resolve against the module, not the page
      expect(code).toMatch(/new URL\(\s*[`"']Mariner-[\w-]{8}\.png[`"'],\s*import\.meta\.url\s*\)/)
      expect(code).toContain('data:image/svg+xml')
    })
  })

  describe('cross-app import externalization', () => {
    it('app1 externalizes navigator:shared and navigator:lazy', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app1'))
      expect(code).toContain('/shared/navigator.js')
      // app1's HelloWorld.vue has dynamic import('navigator:lazy')
      expect(code).toContain('/lazy/navigator.js')
    })

    it('app2 externalizes navigator:shared and navigator:js-test', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app2'))
      expect(code).toContain('/shared/navigator.js')
      expect(code).toContain('/js-test/navigator.js')
    })

    it('shared has no navigator imports (leaf node)', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'shared'))
      expect(code).not.toContain('/navigator.js')
    })

    it('js-test has no navigator imports (leaf node)', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'js-test'))
      expect(code).not.toContain('/navigator.js')
    })
  })

  describe('rootBase build', () => {
    const rootBase = 'my-cdn'

    beforeAll(async () => {
      const project = allProjects.find((p) => p.mariner === 'app1')!
      const opts = makeServerOptions(allProjects, rootBase)
      await buildNavigator(opts, project)
    }, 30000)

    // Its own dir: removed when the tests are done, so dist/ is left as sail build writes it
    afterAll(() => fs.rm(path.join(distDir, rootBase), { recursive: true, force: true }))

    it('outputs to dist/{rootBase}/{appname}/', async () => {
      const stat = await fs.stat(path.join(distDir, rootBase, 'app1'))
      expect(stat.isDirectory()).toBe(true)
    })

    it('navigator imports include rootBase prefix', async () => {
      const code = await readNavigatorCode(path.join(distDir, rootBase, 'app1'))
      expect(code).toContain(`/${rootBase}/shared/navigator.js`)
    })

    it('asset URLs need no rootBase: they are relative to the module', async () => {
      const code = await readNavigatorCode(path.join(distDir, rootBase, 'app1'))
      expect(code).toMatch(/new URL\(\s*[`"']vite\.svg[`"'],\s*import\.meta\.url\s*\)/)
      expect(code).not.toContain(`/${rootBase}/app1/`)
    })
  })
})
