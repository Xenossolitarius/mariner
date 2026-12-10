import './production-env'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { buildNavigator } from '../server/build/build'
import { linkDist } from '../server/link/link'
import { buildSharedDeps } from '../server/shared/build-shared'
import { generateTypes } from '../server/generate-types/generate-types'
import { generateMarinerTypeFile } from '../server/generate-types/combine'
import { getMarinerSetup } from '../setup'
import type { ServerOptions } from '../server/options'
import type { MarinerProject } from '../setup'
import fs from 'node:fs/promises'
import path from 'node:path'
import { readNavigatorCode, releaseHistory } from './navigator-code'

// Snapshot tests for generated files.
// Requires mariner-fe to be built first (pnpm --filter mariner-fe build).
// Run `pnpm test:integration -- -u` to update snapshots.

const monorepoRoot = path.resolve(__dirname, '../../../..')
const distDir = path.join(monorepoRoot, 'dist')
const testGenRoot = path.join(monorepoRoot, '.mariner-test-snap')
const marinerDir = path.join(testGenRoot, '.mariner')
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

/** Strip content hashes from asset filenames: `logo-A1b2C3d4.png` → `logo-[hash].png` */
function normalizeHashes(str: string): string {
  return str.replace(/-[A-Za-z0-9_-]{8}\.(png|jpg|jpeg|svg|gif|webp|ico|woff2?|ttf|eot|mp3|mp4)/g, '-[hash].$1')
}

/** Strip chunk hashes: `navigator-A1b2C3d4.js` → `navigator-[hash].js` */
function normalizeChunkHashes(str: string): string {
  return str.replace(/-[A-Za-z0-9_-]{8}\.js(?!\w)/g, '-[hash].js')
}

/** Normalize a manifest.json: replace hash values in filenames */
function normalizeManifest(manifest: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(manifest)) {
    const entry = value as Record<string, unknown>
    normalized[key] = {
      ...entry,
      file: typeof entry.file === 'string' ? normalizeChunkHashes(normalizeHashes(entry.file)) : entry.file,
      css: Array.isArray(entry.css) ? entry.css.map((c: string) => normalizeHashes(c)) : entry.css,
      ...(Array.isArray(entry.assets) ? { assets: entry.assets.map((a: string) => normalizeHashes(a)) } : {}),
    }
  }
  return normalized
}

/**
 * The module's interface, independent of minification: the specifiers it imports (statically or
 * dynamically) and the names it exports
 */
function extractModuleInterface(code: string): { imports: string[]; exports: string[] } {
  // Lighthouse's core is on mariner-fe's own major (`_shared/mariner-fe@2/`): the snapshots outlive a version bump
  const imports = [...code.matchAll(/\b(?:from|import)\s*\(?\s*["'`]([^"'`]+)["'`]/g)].map((match) =>
    normalizeHashes(normalizeChunkHashes(match[1])).replace(/\/mariner-fe@\d+\//, '/mariner-fe@[major]/'),
  )
  const exports = [...code.matchAll(/\bexport\s*\{([^}]*)\}/g)].flatMap((match) =>
    match[1].split(',').map((part) =>
      part
        .trim()
        .split(/\s+as\s+/)
        .pop()!,
    ),
  )
  return { imports: [...new Set(imports)].sort(), exports: [...new Set(exports)].filter(Boolean).sort() }
}

beforeAll(async () => {
  originalCwd = process.cwd()
  process.chdir(monorepoRoot)

  // Build if needed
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

  // Generate types into a temp dir so real .mariner/ is never touched
  const dtsExists = await fs.stat(path.join(marinerDir, 'mariner.d.ts')).catch(() => null)
  if (!dtsExists) {
    await fs.rm(testGenRoot, { recursive: true, force: true }).catch(() => {})
    await fs.mkdir(testGenRoot, { recursive: true })
    process.chdir(testGenRoot)
    const allValid = allProjects
    const tsProjects = allValid.filter((p) => !p.isJs)
    const opts = makeServerOptions(allValid)
    for (const project of tsProjects) {
      await generateTypes(opts, project)
    }
    await generateMarinerTypeFile()
    process.chdir(monorepoRoot)
  }
}, 180000)

afterAll(async () => {
  process.chdir(originalCwd)
  await fs.rm(testGenRoot, { recursive: true, force: true }).catch(() => {})
})

describe('snapshot tests', () => {
  describe('mariner.d.ts type definitions', () => {
    it('matches snapshot', async () => {
      const content = await fs.readFile(path.join(marinerDir, 'mariner.d.ts'), 'utf-8')
      expect(content).toMatchSnapshot()
    })
  })

  describe('manifest.json structure', () => {
    it('shared manifest matches snapshot', async () => {
      const manifest = JSON.parse(await fs.readFile(path.join(distDir, 'shared', '.vite', 'manifest.json'), 'utf-8'))
      expect(normalizeManifest(manifest)).toMatchSnapshot()
    })

    it('app1 manifest matches snapshot', async () => {
      const manifest = JSON.parse(await fs.readFile(path.join(distDir, 'app1', '.vite', 'manifest.json'), 'utf-8'))
      expect(normalizeManifest(manifest)).toMatchSnapshot()
    })

    it('app3 manifest matches snapshot', async () => {
      const manifest = JSON.parse(await fs.readFile(path.join(distDir, 'app3', '.vite', 'manifest.json'), 'utf-8'))
      expect(normalizeManifest(manifest)).toMatchSnapshot()
    })

    it('app2 manifest matches snapshot', async () => {
      const manifest = JSON.parse(await fs.readFile(path.join(distDir, 'app2', '.vite', 'manifest.json'), 'utf-8'))
      expect(normalizeManifest(manifest)).toMatchSnapshot()
    })

    it('lazy manifest matches snapshot', async () => {
      const manifest = JSON.parse(await fs.readFile(path.join(distDir, 'lazy', '.vite', 'manifest.json'), 'utf-8'))
      expect(normalizeManifest(manifest)).toMatchSnapshot()
    })

    it('js-test manifest matches snapshot', async () => {
      const manifest = JSON.parse(await fs.readFile(path.join(distDir, 'js-test', '.vite', 'manifest.json'), 'utf-8'))
      expect(normalizeManifest(manifest)).toMatchSnapshot()
    })
  })

  describe('navigator.js import/export structure', () => {
    it('app1 imports match snapshot (vue + shared + lazy)', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app1'))
      expect(extractModuleInterface(code)).toMatchSnapshot()
    })

    it('app2 imports match snapshot (vue + shared + js-test)', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app2'))
      expect(extractModuleInterface(code)).toMatchSnapshot()
    })

    it('app3 imports match snapshot (React)', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'app3'))
      expect(extractModuleInterface(code)).toMatchSnapshot()
    })

    it('shared imports match snapshot (leaf — no navigators)', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'shared'))
      expect(extractModuleInterface(code)).toMatchSnapshot()
    })

    it('lazy imports match snapshot (leaf — no navigators)', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'lazy'))
      expect(extractModuleInterface(code)).toMatchSnapshot()
    })

    it('js-test imports match snapshot (leaf — no navigators)', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'js-test'))
      expect(extractModuleInterface(code)).toMatchSnapshot()
    })

    it('envs imports match snapshot (leaf — no navigators)', async () => {
      const code = await readNavigatorCode(path.join(distDir, 'envs'))
      expect(extractModuleInterface(code)).toMatchSnapshot()
    })
  })

  describe('dist file listing per app', () => {
    // The live build's files, without the release history `sail build` keeps (a dist dir these tests built has none):
    // the releases' copies of navigator.js and their files as linked and as built, what no manifest lists any more
    const listing = async (app: string) => {
      const history = await releaseHistory(path.join(distDir, app))
      return (await fs.readdir(path.join(distDir, app)))
        .filter((file) => !history.files.has(file))
        .sort()
        .map(normalizeHashes)
        .map(normalizeChunkHashes)
    }

    it('shared file listing matches snapshot', async () => {
      expect(await listing('shared')).toMatchSnapshot()
    })

    it('app1 file listing matches snapshot', async () => {
      expect(await listing('app1')).toMatchSnapshot()
    })

    it('app3 file listing matches snapshot', async () => {
      expect(await listing('app3')).toMatchSnapshot()
    })

    it('lazy file listing matches snapshot', async () => {
      expect(await listing('lazy')).toMatchSnapshot()
    })
  })
})
