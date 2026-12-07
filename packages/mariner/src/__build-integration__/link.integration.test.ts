import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { BuildReport } from '../server/build/events'
import type { IslandRecord } from '../server/island'
import type { AppManifest } from '../server/build/navigator-output'
import { linkDist } from '../server/link/link'
import { importSpecifiers, loadParser, type Parser } from '../server/link/specifiers'
import type { SharedPackageManifest } from '../server/shared/types'

// The link step on the real playground, through the built CLI (`pnpm build` first): `sail build --all`
// (linked), `sail build --all --import-map` (pointers and the import map, as before linking), and
// `sail link` / `sail map` on a dist dir merged from separate builds. Each writes under its own root base
// in the repo's dist/ (the playground's apps build from the workspace), removed afterwards.

const pkgDir = path.resolve(__dirname, '../..')
const monorepoRoot = path.resolve(pkgDir, '../..')
const distDir = path.join(monorepoRoot, 'dist')
const ROOT_BASES = ['it-linked', 'it-live', 'it-merge', 'it-merge-a', 'it-merge-b', 'it-moved']

const sail = (args: string[]) =>
  spawnSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), ...args], {
    cwd: monorepoRoot,
    encoding: 'utf-8',
    timeout: 120_000,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1' },
  })

const build = (args: string[]) => {
  const result = sail(['build', ...args, '--json'])
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout) as BuildReport
}

/** Every file under a dir, relative to it, with `/` */
const filesOf = (dir: string) =>
  (fs.readdirSync(dir, { recursive: true }) as string[])
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => fs.statSync(path.join(dir, file)).isFile())
    .sort()

const readJson = <T>(file: string) => JSON.parse(fs.readFileSync(file, 'utf-8')) as T

const islandOf = (dir: string) => fs.readFileSync(path.join(dir, 'mariner-island.js'), 'utf-8')
const VERSION = readJson<{ version: string }>(path.join(pkgDir, 'package.json')).version
/** Lighthouse's core in `_shared/` (app1 and app3 import it: the playground's cart) */
const CORE = `mariner-fe@${VERSION.split('.')[0]}`

/**
 * The `<mariner-island>` runtime `sail build` writes: mariner-fe's minified build with a banner naming its
 * version, at `mariner-island.js` and `mariner-island-[hash].js` (the same bytes, the map's comment naming the
 * hashed map), and the record `mariner-island.json` with its integrity
 */
const expectIsland = (dir: string, version = VERSION) => {
  const record = readJson<IslandRecord>(path.join(dir, 'mariner-island.json'))
  expect(record).toEqual({
    version: 1,
    mariner: version,
    file: expect.stringMatching(/^mariner-island-[\w-]{8}\.js$/),
    integrity: expect.stringMatching(/^sha384-/),
    map: `${record.file}.map`,
  })
  const stable = islandOf(dir)
  expect(fs.readFileSync(path.join(dir, record.file), 'utf-8')).toBe(stable)
  expect(record.integrity).toBe(`sha384-${crypto.createHash('sha384').update(stable).digest('base64')}`)
  expect(stable.split('\n')[0]).toBe(`/*! mariner-island.js · mariner-fe ${version} */`)
  expect(stable.endsWith(`\n//# sourceMappingURL=${record.file}.map\n`)).toBe(true)
  if (version === VERSION) {
    const minified = fs.readFileSync(path.join(pkgDir, 'dist/island/mariner-island.js'), 'utf-8')
    expect(stable).toContain(minified)
  }
  expect(readJson<{ mappings: string }>(path.join(dir, record.map!)).mappings.startsWith(';')).toBe(true)
  return record
}

/** A runtime of another mariner-fe copied into a dir, as its own build would have written it */
const foreignIsland = (dir: string, version: string) => {
  const code = `/*! mariner-island.js · mariner-fe ${version} */\nexport const runtime = ${JSON.stringify(version)};\n`
  const file = `mariner-island-${crypto.createHash('sha256').update(code).digest('base64url').slice(0, 8)}.js`
  fs.writeFileSync(path.join(dir, file), code)
  return file
}

/** A content-hashed module name: `index-[hash].js` */
const HASHED = /-[\w-]{8}\.js$/
const POINTER = /^export \* from "\.\/[^"]+-[\w-]{8}\.js"\n/

let parser: Parser

beforeAll(async () => {
  parser = await loadParser()
  for (const rootBase of ROOT_BASES) fs.rmSync(path.join(distDir, rootBase), { recursive: true, force: true })
})

afterAll(() => {
  for (const rootBase of ROOT_BASES) fs.rmSync(path.join(distDir, rootBase), { recursive: true, force: true })
})

/** Every import specifier of every JavaScript module of a built dir, with the file it is in */
const importsOf = (dir: string) =>
  filesOf(dir)
    .filter((file) => file.endsWith('.js'))
    .flatMap((file) =>
      importSpecifiers(parser, file, fs.readFileSync(path.join(dir, file), 'utf-8')).map((ref) => ({
        file,
        specifier: ref.value,
      })),
    )

describe('sail build (linked, the default)', () => {
  const dir = path.join(distDir, 'it-linked')
  let report: BuildReport

  beforeAll(() => {
    report = build(['--all', '--rootBase', 'it-linked'])
  }, 120_000)

  it('reports the link step, and writes only the names-only import map', () => {
    expect(report).toMatchObject({
      ok: true,
      links: 'pinned',
      link: { status: 'linked', mode: 'pinned' },
      importMap: null,
    })
    expect(report.link.pinned).toBeGreaterThan(5)
    // vue, pinia, react, react-dom and Lighthouse's core
    expect(report.link.packages).toBe(5)
    expect(fs.existsSync(path.join(dir, 'importmap.json'))).toBe(false)
    // navigator:<app> for host pages (no pointers, no integrity): nothing the code needs; and mariner-fe/lighthouse
    // and mariner-fe/helm (the playground's routing apps), the pinned cores, for a host page's own module
    const map = fs.readFileSync(path.join(dir, 'importmap.js'), 'utf-8')
    expect(map).toMatch(/^\/\/ mariner-import-map: names-only\n/)
    const core = readJson<SharedPackageManifest>(path.join(dir, `_shared/${CORE}/mariner-package.json`))
    expect(map.split('\n').filter((line) => line.includes('_shared'))).toEqual([
      `  imports["mariner-fe/lighthouse"] = new URL("_shared/${core.entries['mariner-fe/lighthouse']}", dir).href`,
      `  imports["mariner-fe/helm"] = new URL("_shared/${core.entries['mariner-fe/helm']}", dir).href`,
    ])
  })

  it('no built module imports a stable _shared URL: every one names a hashed module the dir has', () => {
    const shared = importsOf(dir).filter(({ specifier }) => specifier.startsWith('/it-linked/_shared/'))
    expect(shared.length).toBeGreaterThan(5)
    for (const { file, specifier } of shared) {
      expect(specifier, file).toMatch(HASHED)
      expect(fs.existsSync(path.join(dir, specifier.slice('/it-linked/'.length))), `${file}: ${specifier}`).toBe(true)
    }
  })

  it('navigator.js is the code; the shared dir has no pointers', () => {
    for (const app of ['app1', 'app2', 'app3', 'shared', 'lazy']) {
      const manifest = readJson<AppManifest>(path.join(dir, app, 'mariner-manifest.json'))
      expect(manifest).toMatchObject({ entry: 'navigator.js', links: 'pinned' })
      expect(manifest).not.toHaveProperty('pointer')
      expect(manifest.files).not.toContain('navigator.js')
      expect(fs.readFileSync(path.join(dir, app, 'navigator.js'), 'utf-8')).not.toMatch(POINTER)
      // The one navigator-[hash].js is the release's copy of navigator.js (what a rollback puts back)
      const [release] = readJson<{ apps: Record<string, { releases: { entry: string }[] }> }>(
        path.join(dir, '_releases/mariner-releases.json'),
      ).apps[app].releases
      expect(filesOf(path.join(dir, app)).filter((file) => /^navigator-/.test(file))).toEqual([release.entry])
      expect(fs.readFileSync(path.join(dir, app, release.entry), 'utf-8')).toBe(
        fs.readFileSync(path.join(dir, app, 'navigator.js'), 'utf-8'),
      )
    }
    const sharedModules = filesOf(path.join(dir, '_shared')).filter((file) => file.endsWith('.js'))
    expect(sharedModules.length).toBeGreaterThan(4)
    for (const file of sharedModules) expect(file).toMatch(HASHED)
  })

  it('writes the <mariner-island> runtime next to the apps, minified, hashed and versioned (the link step leaves it alone)', () => {
    const record = expectIsland(dir)
    expect(importsOf(dir).filter(({ file }) => file.startsWith('mariner-island'))).toEqual([])
    // The names-only map notes it for the page, and each app's manifest the mariner-fe that built it
    const map = fs.readFileSync(path.join(dir, 'importmap.js'), 'utf-8')
    expect(map).toContain(JSON.stringify({ file: record.file, integrity: record.integrity, version: VERSION }))
    expect(readJson<AppManifest>(path.join(dir, 'app1/mariner-manifest.json')).mariner).toBe(VERSION)
  })

  it('other apps are imported by their stable navigator.js, never pinned', () => {
    const app1 = fs.readFileSync(path.join(dir, 'app1/navigator.js'), 'utf-8')
    expect(app1).toContain('"/it-linked/shared/navigator.js"')
    expect(app1).toContain('/it-linked/lazy/navigator.js')
  })

  it('records what each app and package pins, and a second link changes nothing', async () => {
    const app1 = readJson<AppManifest>(path.join(dir, 'app1/mariner-manifest.json'))
    const vue = readJson<SharedPackageManifest>(path.join(dir, '_shared/vue@3/mariner-package.json'))
    const core = readJson<SharedPackageManifest>(path.join(dir, `_shared/${CORE}/mariner-package.json`))
    expect(app1.pins).toEqual({
      '/it-linked/_shared/vue@3/index.js': `/it-linked/_shared/${vue.entries.vue}`,
      [`/it-linked/_shared/${CORE}/lighthouse.js`]: `/it-linked/_shared/${core.entries['mariner-fe/lighthouse']}`,
    })
    const pinia = readJson<SharedPackageManifest>(path.join(dir, '_shared/pinia@4/mariner-package.json'))
    expect(pinia.pins).toEqual({ '/it-linked/_shared/vue@3/index.js': `/it-linked/_shared/${vue.entries.vue}` })

    const again = await linkDist({ distRoot: dir, rootBase: 'it-linked', dryRun: true })
    expect(again).toMatchObject({
      changed: [],
      renamed: {},
      missingShared: {},
      missingNavigators: {},
      missingFiles: [],
    })
  })
})

describe('sail build --import-map (pointers, as before linking)', () => {
  const dir = path.join(distDir, 'it-live')
  let report: BuildReport

  beforeAll(() => {
    report = build(['--all', '--import-map', '--rootBase', 'it-live'])
  }, 120_000)

  it('reports the import map; the link step changes nothing', () => {
    expect(report).toMatchObject({
      ok: true,
      links: 'pointer',
      link: { status: 'linked', mode: 'pointer', pinned: 0, relinked: 0 },
      importMap: { status: 'written', path: 'dist/it-live/importmap.json' },
    })
  })

  it('navigator.js is a pointer to navigator-[hash].js, and the code imports the stable URLs', () => {
    for (const app of ['app1', 'app2', 'app3', 'shared', 'lazy']) {
      const manifest = readJson<AppManifest>(path.join(dir, app, 'mariner-manifest.json'))
      expect(manifest).toMatchObject({ pointer: 'navigator.js', links: 'pointer', pins: {} })
      expect(manifest.entry).toMatch(/^navigator-[\w-]{8}\.js$/)
      expect(manifest.files[0]).toBe(manifest.entry)
      expect(fs.readFileSync(path.join(dir, app, 'navigator.js'), 'utf-8')).toBe(
        `export * from "./${manifest.entry}"\n`,
      )
    }
    const shared = importsOf(dir).filter(({ specifier }) => specifier.startsWith('/it-live/_shared/'))
    expect(shared.length).toBeGreaterThan(5)
    for (const { file, specifier } of shared) {
      // The code imports pointers; only a pointer imports its own hashed module, and only by file
      expect(specifier, file).not.toMatch(HASHED)
      expect(fs.readFileSync(path.join(dir, specifier.slice('/it-live/'.length)), 'utf-8')).toMatch(POINTER)
    }
  })

  it('the shared dir has a pointer per entry, and the import map maps every pointer to its hashed module', () => {
    const map = readJson<{ imports: Record<string, string>; integrity: Record<string, string> }>(
      path.join(dir, 'importmap.json'),
    )
    const vue = readJson<SharedPackageManifest>(path.join(dir, '_shared/vue@3/mariner-package.json'))
    expect(vue.pointers).toEqual({ vue: 'vue@3/index.js' })
    expect(map.imports['/it-live/_shared/vue@3/index.js']).toBe(`/it-live/_shared/${vue.entries.vue}`)
    const app1 = readJson<AppManifest>(path.join(dir, 'app1/mariner-manifest.json'))
    expect(map.imports['navigator:app1']).toBe(`/it-live/app1/${app1.entry}`)
    expect(map.imports['/it-live/app1/navigator.js']).toBe(`/it-live/app1/${app1.entry}`)
    expect(map.integrity[`/it-live/app1/${app1.entry}`]).toBe(app1.integrity[app1.entry])
    expect(Object.keys(map.imports)).toHaveLength(report.importMap!.entries)
  })

  it('writes the <mariner-island> runtime too; the import map does not map it, its script notes it for the page', () => {
    const record = expectIsland(dir)
    const map = readJson<{ imports: Record<string, string> }>(path.join(dir, 'importmap.json'))
    expect(Object.keys(map.imports).some((url) => url.includes('mariner-island'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'importmap.js'), 'utf-8')).toContain(`"file":"${record.file}"`)
  })

  it('sail map writes the map again, and keeps a newer island runtime the dir has (its banner)', () => {
    const newer = foreignIsland(dir, '99.0.0')
    const { status, stdout, stderr } = sail(['map', '--rootBase', 'it-live'])
    expect(status, stderr).toBe(0)
    expect(stdout).toContain('Import map written to dist/it-live/importmap.json and importmap.js')
    expect(`${stdout}${stderr}`).toContain('Wrote dist/it-live/mariner-island.js (mariner-fe 99.0.0, was')
    expect(readJson<IslandRecord>(path.join(dir, 'mariner-island.json'))).toMatchObject({
      mariner: '99.0.0',
      file: newer,
    })
    expect(islandOf(dir)).toContain('export const runtime = "99.0.0"')
    expect(fs.readFileSync(path.join(dir, 'importmap.js'), 'utf-8')).toContain(`"file":"${newer}"`)
    // Again: it keeps it, and says so
    const again = sail(['map', '--rootBase', 'it-live'])
    expect(`${again.stdout}${again.stderr}`).toContain(
      `Kept dist/it-live/mariner-island.js from mariner-fe 99.0.0 (newer than this sail's ${VERSION})`,
    )
  })
})

describe('sail link and sail map on a merged dist dir', () => {
  const merged = path.join(distDir, 'it-merge')

  it('sail map refuses a linked dir', () => {
    build(['-n', 'js-test', '--rootBase', 'it-merge'])
    const { status, stderr } = sail(['map', '--rootBase', 'it-merge'])
    expect(status).toBe(1)
    expect(stderr).toContain(
      'dist/it-merge is linked (1 app or shared package): its code imports the shared packages by their hashed URLs',
    )
    expect(stderr).toContain('sail build --import-map')
    expect(fs.existsSync(path.join(merged, 'importmap.json'))).toBe(false)
  }, 120_000)

  it('sail link refuses a dir that lacks what an app imports, and writes nothing', () => {
    fs.rmSync(merged, { recursive: true, force: true })
    // app1 imports the shared and lazy navigators, which this build does not have
    build(['-n', 'app1', '--rootBase', 'it-merge'])
    const before = filesOf(merged)
    const { status, stderr } = sail(['link', '--rootBase', 'it-merge'])
    expect(status).toBe(1)
    expect(stderr).toContain('Nothing linked')
    expect(stderr).toContain('navigator "lazy" is imported by app1 but is not in the dist dir')
    expect(filesOf(merged)).toEqual(before)
  }, 120_000)

  it('links builds of separate jobs copied into one dir, and a second run changes nothing', () => {
    // Job A (an --import-map build of app1), job B (a linked build of shared, lazy and js-test): the same
    // root base, each into a dir of its own, then copied into one
    fs.rmSync(merged, { recursive: true, force: true })
    build(['-n', 'app1', '--import-map', '--rootBase', 'it-merge'])
    fs.renameSync(merged, path.join(distDir, 'it-merge-a'))
    build(['-n', 'shared,lazy,js-test', '--rootBase', 'it-merge'])
    fs.renameSync(merged, path.join(distDir, 'it-merge-b'))
    fs.cpSync(path.join(distDir, 'it-merge-a'), merged, { recursive: true })
    fs.cpSync(path.join(distDir, 'it-merge-b'), merged, { recursive: true })
    // Each job wrote the island runtime; a dir put together by hand may lack it
    expectIsland(path.join(distDir, 'it-merge-a'))
    for (const name of fs.readdirSync(merged)) if (name.startsWith('mariner-island')) fs.rmSync(path.join(merged, name))

    const { status, stdout, stderr } = sail(['link', '--rootBase', 'it-merge'])

    expect(status, stderr).toBe(0)
    expect(stdout).toMatch(/Linked dist\/it-merge: \d+ imports pinned, \d+ modules rewritten/)
    expect(`${stdout}${stderr}`).toContain(`Wrote dist/it-merge/mariner-island.js (mariner-fe ${VERSION})`)
    expectIsland(merged)
    expect(stderr).toContain(
      'replaced the import map an --import-map build left (importmap.json, importmap.js) with the names-only importmap.js',
    )
    const shared = importsOf(merged).filter(({ specifier }) => specifier.startsWith('/it-merge/_shared/'))
    for (const { file, specifier } of shared) expect(specifier, file).toMatch(HASHED)
    // app1 keeps the layout it was built with (a pointer and its hashed module), now linked
    const app1 = readJson<AppManifest>(path.join(merged, 'app1/mariner-manifest.json'))
    expect(app1).toMatchObject({ pointer: 'navigator.js', links: 'pinned' })
    expect(Object.keys(app1.pins ?? {}).sort()).toEqual([
      `/it-merge/_shared/${CORE}/lighthouse.js`,
      '/it-merge/_shared/vue@3/index.js',
    ])
    const index = readJson<{ packages: { name: string }[] }>(path.join(merged, '_shared/mariner-shared.json'))
    expect(index.packages.map((pkg) => pkg.name).sort()).toEqual(['mariner-fe', 'pinia', 'vue'])

    const again = sail(['link', '--rootBase', 'it-merge'])
    expect(again.status, again.stderr).toBe(0)
    expect(again.stdout).toContain('dist/it-merge is linked: nothing to change')
    expect(`${again.stdout}${again.stderr}`).not.toContain('mariner-island.js')
  }, 120_000)

  it('sail link keeps the newest island runtime of the merged builds, and warns about apps built by a newer mariner-fe', () => {
    const before = readJson<IslandRecord>(path.join(merged, 'mariner-island.json'))
    // Another job's build, by mariner-fe 99.0.0: its hashed runtime copied in, an app it built claims 99.1.0
    const newer = foreignIsland(merged, '99.0.0')
    const manifestFile = path.join(merged, 'js-test/mariner-manifest.json')
    fs.writeFileSync(manifestFile, JSON.stringify({ ...readJson<AppManifest>(manifestFile), mariner: '99.1.0' }))

    const { status, stdout, stderr } = sail(['link', '--rootBase', 'it-merge'])
    expect(status, stderr).toBe(0)
    const said = `${stdout}${stderr}`
    expect(said).toContain('Wrote dist/it-merge/mariner-island.js (mariner-fe 99.0.0, was')
    expect(said).toContain(
      'dist/it-merge/mariner-island.js is mariner-fe 99.0.0, older than what built js-test (99.1.0): run sail link with mariner-fe 99.1.0 or later',
    )
    expect(readJson<IslandRecord>(path.join(merged, 'mariner-island.json')).file).toBe(newer)
    // The copy that was current stays for the pages that hold its URL (sail link --prune deletes it later)
    expect(fs.existsSync(path.join(merged, before.file))).toBe(true)
    expect(fs.readFileSync(path.join(merged, 'importmap.js'), 'utf-8')).toContain(`"file":"${newer}"`)
  }, 120_000)

  it('sail link names the imports of a linked dir copied under another root base, and writes nothing', () => {
    // The dir sail build linked for /it-merge/, copied to be served at /it-moved/: its code still imports
    // /it-merge/_shared/…, which the new base does not have
    const moved = path.join(distDir, 'it-moved')
    fs.rmSync(moved, { recursive: true, force: true })
    fs.cpSync(merged, moved, { recursive: true })
    const before = Object.fromEntries(filesOf(moved).map((file) => [file, fs.readFileSync(path.join(moved, file))]))

    const { status, stderr } = sail(['link', '--rootBase', 'it-moved'])

    expect(status).toBe(1)
    expect(stderr).toContain('Nothing linked')
    expect(stderr).toMatch(
      /app1 loads \/it-merge\/_shared\/vue@3\/index-[\w-]{8}\.js, outside \/it-moved\/, where this dist dir is served: it was built for another --rootBase \(build it again with --rootBase it-moved\)/,
    )
    expect(stderr).not.toContain('loads the shared')
    expect(stderr).not.toContain('is not in the shared dir')
    expect(Object.fromEntries(filesOf(moved).map((file) => [file, fs.readFileSync(path.join(moved, file))]))).toEqual(
      before,
    )
    fs.rmSync(moved, { recursive: true, force: true })
  }, 120_000)
})
