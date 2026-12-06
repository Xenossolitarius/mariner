import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { BuildReport } from '../server/build/events'
import type { AppManifest } from '../server/build/navigator-output'
import type { PruneReport } from '../server/releases/prune'
import type { ReleaseIndex, ReleaseRecord } from '../server/releases/types'

// Releases through the built CLI (`pnpm build` first): two builds of the playground's `envs` app with release
// ids (its MARINER_GLOBAL_MODE, which it exports, tells the builds apart), `sail releases`, `sail rollback`,
// `sail promote`, a build that is not promoted, a dist dir merged from two builds with `sail link`, and
// `sail link --prune` (dry run, then for real). Each under its own root base in the repo's dist/, removed after.

const pkgDir = path.resolve(__dirname, '../..')
const monorepoRoot = path.resolve(pkgDir, '../..')
const distDir = path.join(monorepoRoot, 'dist')
const ROOT_BASES = ['it-releases', 'it-releases-merge', 'it-releases-a', 'it-releases-b', 'it-releases-overlay']
const dir = path.join(distDir, 'it-releases')

const sail = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), ...args], {
    cwd: monorepoRoot,
    encoding: 'utf-8',
    timeout: 120_000,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', ...env },
  })

/** `sail build` of the envs app, its exported value set to `mode` */
const build = (rootBase: string, mode: string, args: string[]) => {
  const result = sail(['build', '-n', 'envs', '--rootBase', rootBase, ...args, '--json'], { MARINER_GLOBAL_MODE: mode })
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout) as BuildReport
}

const readJson = <T>(file: string) => JSON.parse(fs.readFileSync(file, 'utf-8')) as T
const navigatorOf = (root: string, app = 'envs') => fs.readFileSync(path.join(root, app, 'navigator.js'), 'utf-8')
const manifestOf = (root: string, app = 'envs') => readJson<AppManifest>(path.join(root, app, 'mariner-manifest.json'))
const recordOf = (root: string, id: string, app = 'envs') =>
  readJson<ReleaseRecord>(path.join(root, '_releases', app, id, 'release.json'))
const releasesOf = (rootBase: string) => {
  const result = sail(['releases', '--rootBase', rootBase, '--json'])
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout) as ReleaseIndex
}

/** Every file under a dir, relative to it, with `/` */
const filesOf = (root: string) =>
  (fs.readdirSync(root, { recursive: true }) as string[])
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => fs.statSync(path.join(root, file)).isFile())
    .sort()

beforeAll(() => {
  for (const rootBase of ROOT_BASES) fs.rmSync(path.join(distDir, rootBase), { recursive: true, force: true })
})

afterAll(() => {
  for (const rootBase of ROOT_BASES) fs.rmSync(path.join(distDir, rootBase), { recursive: true, force: true })
})

describe('releases through sail build', () => {
  it('records a release of each app a build builds, live, with the history beside the build', () => {
    const report = build('it-releases', 'release-one', ['--release', 'one'])

    expect(report.releases).toMatchObject({
      status: 'recorded',
      promoted: true,
      apps: [{ name: 'envs', id: 'one', recorded: true, live: true, previous: null }],
    })
    expect(navigatorOf(dir)).toContain('release-one')
    expect(manifestOf(dir).release?.id).toBe('one')
    const record = recordOf(dir, 'one')
    expect(record).toMatchObject({ app: 'envs', id: 'one', manifest: { links: 'pinned' } })
    // The release's entry is a copy of navigator.js, under its content hash
    expect(record.manifest.entry).toMatch(/^navigator-[\w-]{8}\.js$/)
    expect(fs.readFileSync(path.join(dir, 'envs', record.manifest.entry), 'utf-8')).toBe(navigatorOf(dir))
    // A linked build's names-only import map (no overrides without --overrides: no release list), and the index
    const map = fs.readFileSync(path.join(dir, 'importmap.js'), 'utf-8')
    expect(map).toMatch(/^\/\/ mariner-import-map: names-only\n/)
    expect(map).not.toContain('mariner-overrides')
    expect(map).not.toContain('var releases')
    expect(map).not.toContain('sessionStorage')
    expect(fs.existsSync(path.join(dir, 'importmap.json'))).toBe(false)
    expect(readJson<ReleaseIndex>(path.join(dir, '_releases/mariner-releases.json')).apps.envs.current).toBe('one')
  }, 120_000)

  it('a second build with another id goes live; sail releases lists both, newest first', () => {
    const report = build('it-releases', 'release-two', ['--release', 'two'])

    expect(report.releases?.apps).toEqual([{ name: 'envs', id: 'two', recorded: true, live: true, previous: 'one' }])
    expect(navigatorOf(dir)).toContain('release-two')
    const index = releasesOf('it-releases')
    expect(index.apps.envs.current).toBe('two')
    expect(index.apps.envs.releases.map((release) => release.id)).toEqual(['two', 'one'])
    expect(recordOf(dir, 'one').replaced).toBeDefined()

    const text = sail(['releases', 'envs', '--rootBase', 'it-releases'])
    expect(text.status, text.stderr).toBe(0)
    expect(text.stdout).toMatch(/● two .* live/)
    expect(text.stdout).toMatch(/○ one /)
  }, 120_000)

  it('sail rollback puts the release before back; sail promote makes one live again', () => {
    const live = fs.readFileSync(path.join(dir, 'envs', recordOf(dir, 'one').manifest.entry), 'utf-8')
    const rollback = sail(['rollback', 'envs', '--rootBase', 'it-releases'])
    expect(rollback.status, rollback.stderr).toBe(0)
    expect(`${rollback.stdout}${rollback.stderr}`).toContain('envs is back on one (was two)')
    expect(navigatorOf(dir)).toBe(live)
    expect(manifestOf(dir).release?.id).toBe('one')
    expect(releasesOf('it-releases').apps.envs.current).toBe('one')

    // Nothing was live before one
    const again = sail(['rollback', 'envs', '--rootBase', 'it-releases'])
    expect(again.status).toBe(1)
    expect(again.stderr).toContain('envs has no release live before one')

    const promote = sail(['promote', 'envs', 'two', '--rootBase', 'it-releases'])
    expect(promote.status, promote.stderr).toBe(0)
    expect(navigatorOf(dir)).toContain('release-two')
    expect(manifestOf(dir).release?.id).toBe('two')
  })

  it('refuses to put a release live whose files the dir lacks, and changes nothing', () => {
    const entry = path.join(dir, 'envs', recordOf(dir, 'one').manifest.entry)
    const kept = `${entry}.kept`
    fs.renameSync(entry, kept)
    try {
      const before = navigatorOf(dir)
      const result = sail(['rollback', 'envs', 'one', '--rootBase', 'it-releases'])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(`envs/${path.basename(entry)}`)
      expect(result.stderr).toContain('Nothing changed')
      expect(navigatorOf(dir)).toBe(before)
      expect(manifestOf(dir).release?.id).toBe('two')
    } finally {
      fs.renameSync(kept, entry)
    }
  })

  it('--no-promote records a release that does not go live; --overrides lists it in the map (?mariner=)', () => {
    const report = build('it-releases', 'release-pr', ['--release', 'pr-1', '--no-promote', '--overrides'])

    expect(report.releases).toMatchObject({ promoted: false, apps: [{ id: 'pr-1', recorded: true, live: false }] })
    expect(navigatorOf(dir)).toContain('release-two')
    expect(manifestOf(dir).release?.id).toBe('two')
    const record = recordOf(dir, 'pr-1')
    expect(record.live).toBeUndefined()
    expect(fs.readFileSync(path.join(dir, 'envs', record.manifest.entry), 'utf-8')).toContain('release-pr')
    const map = fs.readFileSync(path.join(dir, 'importmap.js'), 'utf-8')
    expect(map.split('\n').slice(0, 2)).toEqual(['// mariner-import-map: names-only', '// mariner-overrides: on'])
    expect(map).toContain(`"pr-1":"${record.manifest.entry}"`)
    expect(releasesOf('it-releases').apps.envs.releases.map((release) => release.id)).toEqual(['pr-1', 'two', 'one'])

    // sail link writes the map again: it keeps taking overrides, unless --no-overrides
    const relinked = sail(['link', '--rootBase', 'it-releases'])
    expect(relinked.status, relinked.stderr).toBe(0)
    expect(fs.readFileSync(path.join(dir, 'importmap.js'), 'utf-8')).toContain(`"pr-1":"${record.manifest.entry}"`)
    const link = sail(['link', '--rootBase', 'it-releases', '--no-overrides'])
    expect(link.status, link.stderr).toBe(0)
    expect(fs.readFileSync(path.join(dir, 'importmap.js'), 'utf-8')).not.toContain('var releases')
  }, 120_000)

  it('sail link --prune --dry-run lists what would go and changes nothing; then the prune deletes only that', () => {
    // A host page and a public file in the dir are never Mariner's to delete
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html>')
    fs.writeFileSync(path.join(dir, 'envs/robots.txt'), 'User-agent: *')
    const before = filesOf(dir)
    const oneEntry = `envs/${recordOf(dir, 'one').manifest.entry}`

    const dry = sail([
      'link',
      '--prune',
      '--keep',
      '1',
      '--grace',
      '0',
      '--dry-run',
      '--json',
      '--rootBase',
      'it-releases',
    ])
    expect(dry.status, dry.stderr).toBe(0)
    const plan = JSON.parse(dry.stdout) as PruneReport
    expect(plan.dryRun).toBe(true)
    // two is live, pr-1 the newest; one goes
    expect(plan.kept.map(({ id, why }) => [id, why])).toEqual([
      ['two', ['live']],
      ['pr-1', ['latest']],
    ])
    expect(plan.releases).toEqual([{ app: 'envs', id: 'one' }])
    expect(plan.files).toContain(oneEntry)
    expect(filesOf(dir)).toEqual(before)

    const prune = sail(['link', '--prune', '--keep', '1', '--grace', '0', '--rootBase', 'it-releases'])
    expect(prune.status, prune.stderr).toBe(0)
    expect(`${prune.stdout}${prune.stderr}`).toContain(`- ${oneEntry}`)
    expect(`${prune.stdout}${prune.stderr}`).toMatch(/Deleted from dist\/it-releases: \d+ files? \(.*\) · 1 release/)
    const after = filesOf(dir)
    expect(after).toEqual(
      before.filter((file) => !plan.files.includes(file) && !file.startsWith('_releases/envs/one/')),
    )
    for (const file of ['index.html', 'envs/robots.txt', 'envs/navigator.js', 'importmap.js', 'mariner-island.js']) {
      expect(after).toContain(file)
    }
    for (const id of ['two', 'pr-1']) expect(after).toContain(`envs/${recordOf(dir, id).manifest.entry}`)
    expect(releasesOf('it-releases').apps.envs.releases.map((release) => release.id)).toEqual(['pr-1', 'two'])
    // The kept releases still go live
    const rollback = sail(['promote', 'envs', 'pr-1', '--rootBase', 'it-releases'])
    expect(rollback.status, rollback.stderr).toBe(0)
    expect(navigatorOf(dir)).toContain('release-pr')
  })
})

describe('the overlay of a build (--overlay)', () => {
  it('writes mariner-overlay.js and sets it up in the map; sail link, promote and rollback keep it, --no-overlay takes it off', () => {
    const root = path.join(distDir, 'it-releases-overlay')
    build('it-releases-overlay', 'overlay-one', ['--release', 'o-1', '--overlay'])
    build('it-releases-overlay', 'overlay-two', ['--release', 'o-2', '--no-promote', '--overlay'])
    const overlay = path.join(root, 'mariner-overlay.js')
    const mapOf = () => fs.readFileSync(path.join(root, 'importmap.js'), 'utf-8')
    const historyOf = () =>
      JSON.parse(/^\s*dev\.history = (.*)$/m.exec(mapOf())![1]) as Record<
        string,
        { live: string; recent: { id: string }[] }
      >
    expect(fs.readFileSync(overlay, 'utf-8')).toBe(
      fs.readFileSync(path.join(pkgDir, 'dist/overlay/index.mjs'), 'utf-8'),
    )
    expect(mapOf().split('\n').slice(0, 2)).toEqual(['// mariner-import-map: names-only', '// mariner-overlay: on'])
    expect(historyOf().envs).toMatchObject({ live: 'o-1', recent: [{ id: 'o-2' }, { id: 'o-1' }] })

    // Kept by what writes the map again: a link, a promote, a rollback (with the history as it is then)
    for (const [args, live] of [
      [['link'], 'o-1'],
      [['promote', 'envs', 'o-2'], 'o-2'],
      [['rollback', 'envs'], 'o-1'],
    ] as const) {
      const result = sail([...args, '--rootBase', 'it-releases-overlay'])
      expect(result.status, result.stderr).toBe(0)
      expect(fs.existsSync(overlay), args.join(' ')).toBe(true)
      expect(mapOf(), args.join(' ')).toContain('// mariner-overlay: on')
      expect(historyOf().envs.live, args.join(' ')).toBe(live)
    }

    const off = sail(['link', '--rootBase', 'it-releases-overlay', '--no-overlay'])
    expect(off.status, off.stderr).toBe(0)
    expect(`${off.stdout}${off.stderr}`).toContain('Removed dist/it-releases-overlay/mariner-overlay.js')
    expect(fs.existsSync(overlay)).toBe(false)
    expect(mapOf()).not.toContain('mariner-overlay')
    const on = sail(['link', '--rootBase', 'it-releases-overlay', '--overlay'])
    expect(on.status, on.stderr).toBe(0)
    expect(`${on.stdout}${on.stderr}`).toContain('Wrote dist/it-releases-overlay/mariner-overlay.js')
    expect(mapOf()).toContain('// mariner-overlay: on')
    // A build without --overlay takes it off (the build decides, as with --overrides)
    build('it-releases-overlay', 'overlay-three', ['--release', 'o-3', '--no-promote'])
    expect(fs.existsSync(overlay)).toBe(false)
    expect(mapOf()).not.toContain('mariner-overlay')
  }, 240_000)
})

describe('releases in a dist dir merged with sail link', () => {
  it('indexes the releases of builds of separate jobs copied into one dir', () => {
    const merged = path.join(distDir, 'it-releases-merge')
    // Job A: envs; job B: js-test. The same root base, each into a dir of its own, then copied into one
    build('it-releases-merge', 'merged', ['--release', 'job-a'])
    fs.renameSync(merged, path.join(distDir, 'it-releases-a'))
    const b = sail(['build', '-n', 'js-test', '--rootBase', 'it-releases-merge', '--release', 'job-b', '--json'])
    expect(b.status, b.stderr).toBe(0)
    fs.renameSync(merged, path.join(distDir, 'it-releases-b'))
    fs.cpSync(path.join(distDir, 'it-releases-a'), merged, { recursive: true })
    fs.cpSync(path.join(distDir, 'it-releases-b'), merged, { recursive: true })

    const link = sail(['link', '--rootBase', 'it-releases-merge'])
    expect(link.status, link.stderr).toBe(0)

    const index = releasesOf('it-releases-merge')
    expect(Object.keys(index.apps).sort()).toEqual(['envs', 'js-test'])
    expect(index.apps.envs.current).toBe('job-a')
    expect(index.apps['js-test'].current).toBe('job-b')
    // The names-only map names both apps and notes the release each runs (window.__MARINER__.releases, for the
    // measures and errors); the list of their releases, for ?mariner=, only with --overrides
    const map = fs.readFileSync(path.join(merged, 'importmap.js'), 'utf-8')
    expect(map).toContain('"envs","js-test"')
    expect(map).toContain('var running = {"envs":"job-a","js-test":"job-b"}')
    expect(map).not.toContain('var releases =')
    const withOverrides = sail(['link', '--rootBase', 'it-releases-merge', '--overrides'])
    expect(withOverrides.status, withOverrides.stderr).toBe(0)
    const overridable = fs.readFileSync(path.join(merged, 'importmap.js'), 'utf-8')
    expect(overridable).toMatch(/var releases = .*"job-a"/)
    expect(overridable).toMatch(/var releases = .*"job-b"/)
  }, 240_000)
})
