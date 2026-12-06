import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type AppManifest, contentHash, createPointerSource, subresourceIntegrity } from '../build/navigator-output'
import { linkDist } from '../link/link'
import type { SharedPackageManifest } from '../shared/types'
import { listedFiles } from './files'
import { pruneDist } from './prune'
import { adoptLiveReleases, livesWithShared, recordReleases } from './record'
import { currentRelease, indexReleases, readIndexFile, readRecord } from './records'
import { promoteRelease, promoteSharedRelease, ReleaseError, setCanary } from './restore'
import {
  adoptSharedReleases,
  isPackageName,
  readPackageManifest,
  readSharedRecord,
  readSharedRecords,
  recordSharedReleases,
  restoreSharedRelease,
  sharedReleaseIndex,
  sharedReleaseMissingFiles,
} from './shared-releases'

// A synthetic linked dist dir: app1 imports vue from `_shared/vue@3/`, and each "build" writes the package's
// module again (the earlier ones stay, as a build leaves them), links the dir and records the releases

let dist: string
const at = (file: string) => path.join(dist, file)
const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true })
  fs.writeFileSync(at(file), typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n')
}
const read = (file: string) => fs.readFileSync(at(file), 'utf8')
const json = <T>(file: string) => JSON.parse(read(file)) as T
const exists = (file: string) => fs.existsSync(at(file))
const time = (minutes: number) => new Date(Date.UTC(2026, 11, 6, 10, minutes))

const VUE_1 = 'export const ref = (value) => ({ value })\n'
const VUE_2 = 'export const ref = (value) => ({ value, two: true })\n'
const appCode = (n: number) => `import { ref } from "/_shared/vue@3/index.js"\nexport const navigator = ref(${n})\n`

/** What the shared build writes for vue@3: its module (content-hashed) and its manifest, with no release */
const buildVue = (code: string, version: string, links: 'pinned' | 'pointer' = 'pinned') => {
  const file = `vue@3/index-${contentHash(code)}.js`
  write(`_shared/${file}`, code)
  if (links === 'pointer') write('_shared/vue@3/index.js', createPointerSource(path.basename(file), []))
  write('_shared/vue@3/mariner-package.json', {
    name: 'vue',
    version,
    line: '3',
    pointers: links === 'pointer' ? { vue: 'vue@3/index.js' } : {},
    entries: { vue: file },
    apps: ['app1'],
    files: [file],
    integrity: { [file]: subresourceIntegrity(code) },
    links,
  } satisfies SharedPackageManifest)
  return file
}

/** What an app build writes: navigator.js, the code, importing vue by its stable URL (the link step pins it) */
const buildApp = (code: string) => {
  write('app1/navigator.js', code)
  write('app1/mariner-manifest.json', {
    version: 1,
    name: 'app1',
    entry: 'navigator.js',
    exports: ['navigator'],
    files: [],
    integrity: { 'navigator.js': subresourceIntegrity(code) },
    navigators: [],
    shared: { 'vue@3': { name: 'vue', range: '^3', version: '3.5.0', line: '3', specifiers: ['vue'] } },
    cargo: null,
    links: 'pinned',
    pins: {},
  } satisfies AppManifest)
}

/** A build as `sail build` runs it: the live releases adopted, the apps and packages built, linked, recorded */
const build = async (
  options: { vue: string; version: string; app?: number; id?: string; promote?: boolean },
  minutes: number,
) => {
  const now = time(minutes)
  const served = listedFiles(dist)
  const withShared = livesWithShared(dist, ['app1'])
  const previous = exists('app1/mariner-manifest.json')
    ? await adoptLiveReleases(dist, ['app1'])
    : new Map([['app1', null]])
  const previousShared = await adoptSharedReleases(dist, now)
  buildVue(options.vue, options.version)
  if (options.app !== undefined) buildApp(appCode(options.app))
  await linkDist({ distRoot: dist, mode: 'pinned', served })
  const shared = await recordSharedReleases({ distRoot: dist, id: options.id, now, previous: previousShared })
  const apps =
    options.app === undefined
      ? []
      : await recordReleases(
          { distRoot: dist, id: options.id, promote: options.promote !== false, now, withShared },
          ['app1'],
          previous,
        )
  await indexReleases(dist)
  return { shared, apps }
}

/** The vue module app1's live navigator.js imports */
const vueOfApp = () => /from "\/_shared\/(vue@3\/index-[\w-]{8}\.js)"/.exec(read('app1/navigator.js'))?.[1]

beforeEach(() => {
  dist = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-shared-releases-')))
})
afterEach(() => {
  fs.rmSync(dist, { recursive: true, force: true })
})

describe('recordSharedReleases', () => {
  it("records each build of a package once, live, and the release it replaced; the package's manifest names it", async () => {
    const one = await build({ vue: VUE_1, version: '3.5.0', app: 1, id: 's1' }, 0)
    expect(one.shared).toEqual([{ package: 'vue@3', id: 's1', recorded: true, previous: null }])
    expect(readPackageManifest(dist, 'vue@3')!.release).toEqual({ id: 's1', at: time(0).toISOString() })
    expect(readSharedRecord(dist, 'vue@3', 's1')).toMatchObject({
      version: 1,
      package: 'vue@3',
      id: 's1',
      at: time(0).toISOString(),
      live: time(0).toISOString(),
      // The manifest as built and linked, without the release it names
      manifest: { name: 'vue', version: '3.5.0', entries: { vue: `vue@3/index-${contentHash(VUE_1)}.js` } },
    })
    expect(readSharedRecord(dist, 'vue@3', 's1')!.manifest.release).toBeUndefined()

    // The same package built again: no new release (whatever the id), the live one stays
    const same = await build({ vue: VUE_1, version: '3.5.0', app: 2 }, 5)
    expect(same.shared).toEqual([{ package: 'vue@3', id: 's1', recorded: false, previous: 's1' }])

    // Another build of it: a new release (its id the time and a hash of its entries), the one before replaced
    const two = await build({ vue: VUE_2, version: '3.5.1', app: 3 }, 10)
    const id = two.shared[0].id
    expect(id).toMatch(/^20261206-101000-[0-9a-f]{8}$/)
    expect(two.shared).toEqual([{ package: 'vue@3', id, recorded: true, previous: 's1' }])
    expect(readSharedRecord(dist, 'vue@3', 's1')!.replaced).toBe(time(10).toISOString())
    expect(readPackageManifest(dist, 'vue@3')!.release!.id).toBe(id)

    // Built as an earlier release was: that release goes live again under its id
    const back = await build({ vue: VUE_1, version: '3.5.0', app: 4 }, 20)
    expect(back.shared).toEqual([{ package: 'vue@3', id: 's1', recorded: false, previous: id }])
    expect(readSharedRecord(dist, 'vue@3', id)!.replaced).toBe(time(20).toISOString())
    expect([...readSharedRecords(dist).get('vue@3')!].map((record) => record.id)).toEqual(['s1', id])
  })

  it('notes in each app release the shared releases it pins (own), the index lists the packages', async () => {
    await build({ vue: VUE_1, version: '3.5.0', app: 1, id: 'v1' }, 0)
    const record = readRecord(dist, 'app1', 'v1')!
    const vue = `/_shared/vue@3/index-${contentHash(VUE_1)}.js`
    expect(record.own).toEqual({
      entry: record.manifest.entry,
      files: record.manifest.files,
      integrity: record.manifest.integrity,
      pins: { '/_shared/vue@3/index.js': vue },
      shared: { 'vue@3': 'v1' },
    })
    await build({ vue: VUE_2, version: '3.5.1', app: 2, id: 'v2' }, 10)
    expect(readIndexFile(dist)!.shared).toEqual({
      'vue@3': {
        current: 'v2',
        releases: [
          { id: 'v2', at: time(10).toISOString(), live: time(10).toISOString(), packageVersion: '3.5.1' },
          {
            id: 'v1',
            at: time(0).toISOString(),
            live: time(0).toISOString(),
            replaced: time(10).toISOString(),
            packageVersion: '3.5.0',
          },
        ],
      },
    })
    expect(sharedReleaseIndex(dist)['vue@3'].current).toBe('v2')
  })

  it('reads scoped packages one dir down; a package is a name with an @ after its first character', async () => {
    write('_releases/_shared/@vue/shared@3/s1/release.json', {
      version: 1,
      package: '@vue/shared@3',
      id: 's1',
      at: time(0).toISOString(),
      manifest: { name: '@vue/shared', version: '3.5.0', line: '3', entries: {}, files: [] },
    })
    // Not a record of that release: left out
    write('_releases/_shared/@vue/shared@3/s2/release.json', { version: 1, package: 'vue@3', id: 's2' })
    expect([...readSharedRecords(dist).keys()]).toEqual(['@vue/shared@3'])
    expect(
      readSharedRecords(dist)
        .get('@vue/shared@3')!
        .map((record) => record.id),
    ).toEqual(['s1'])
    expect(isPackageName('vue@3')).toBe(true)
    expect(isPackageName('@vue/shared@3')).toBe(true)
    expect(isPackageName('app1')).toBe(false)
    expect(isPackageName('@vue')).toBe(false)
  })
})

describe('promoteSharedRelease', () => {
  it('puts the release back for every app and release: their modules import its build again', async () => {
    await build({ vue: VUE_1, version: '3.5.0', app: 1, id: 'v1' }, 0)
    await build({ vue: VUE_2, version: '3.5.1', app: 2, id: 'v2' }, 10)
    const one = `vue@3/index-${contentHash(VUE_1)}.js`
    const two = `vue@3/index-${contentHash(VUE_2)}.js`
    expect(vueOfApp()).toBe(two)
    const beforeEntry = readRecord(dist, 'app1', 'v2')!.manifest.entry

    const result = await promoteSharedRelease({ distRoot: dist, pkg: 'vue@3', id: 'v1', now: time(30) })
    expect(result).toMatchObject({ package: 'vue@3', id: 'v1', previous: 'v2' })
    expect(result.relinked).toContain('app1/navigator.js')
    expect(readPackageManifest(dist, 'vue@3')).toMatchObject({
      version: '3.5.0',
      entries: { vue: one },
      release: { id: 'v1', at: time(0).toISOString() },
    })
    expect(vueOfApp()).toBe(one)
    // The release of app1 is linked to it too (renamed: its bytes changed); the module pages loaded stays
    const entry = readRecord(dist, 'app1', 'v2')!.manifest.entry
    expect(entry).not.toBe(beforeEntry)
    expect(read(`app1/${entry}`)).toContain(`/_shared/${one}`)
    expect(exists(`app1/${beforeEntry}`)).toBe(true)
    expect(readSharedRecord(dist, 'vue@3', 'v2')!.replaced).toBe(time(30).toISOString())
    expect(readIndexFile(dist)!.shared!['vue@3'].current).toBe('v1')
    // The shared index follows
    expect(json<{ packages: { version: string }[] }>('_shared/mariner-shared.json').packages[0].version).toBe('3.5.0')
  })

  it('refuses a release the dir lacks, or whose files are gone, and changes nothing', async () => {
    await build({ vue: VUE_1, version: '3.5.0', app: 1, id: 'v1' }, 0)
    await build({ vue: VUE_2, version: '3.5.1', app: 2, id: 'v2' }, 10)
    const one = `vue@3/index-${contentHash(VUE_1)}.js`
    fs.rmSync(at(`_shared/${one}`))
    const before = read('app1/navigator.js')
    expect(sharedReleaseMissingFiles(dist, readSharedRecord(dist, 'vue@3', 'v1')!)).toEqual([`_shared/${one}`])
    const refused = promoteSharedRelease({ distRoot: dist, pkg: 'vue@3', id: 'v1' })
    await expect(refused).rejects.toBeInstanceOf(ReleaseError)
    await expect(refused).rejects.toMatchObject({ missing: [`_shared/${one}`] })
    await expect(promoteSharedRelease({ distRoot: dist, pkg: 'vue@3', id: 'nope' })).rejects.toThrow(
      'vue@3 has no release "nope"',
    )
    expect(read('app1/navigator.js')).toBe(before)
    expect(readPackageManifest(dist, 'vue@3')!.release!.id).toBe('v2')
  })

  it('with pointers (--import-map): its pointer names its entry again', async () => {
    const one = buildVue(VUE_1, '3.5.0', 'pointer')
    await recordSharedReleases({ distRoot: dist, id: 's1', now: time(0) })
    const two = buildVue(VUE_2, '3.5.1', 'pointer')
    await recordSharedReleases({ distRoot: dist, id: 's2', now: time(10) })
    expect(read('_shared/vue@3/index.js')).toContain(path.basename(two))
    await restoreSharedRelease(dist, readSharedRecord(dist, 'vue@3', 's1')!, time(20))
    expect(read('_shared/vue@3/index.js')).toBe(createPointerSource(path.basename(one), []))
    expect(readPackageManifest(dist, 'vue@3')!.release!.id).toBe('s1')
  })
})

describe('promoteRelease --with-shared', () => {
  it("puts an app release back with the shared modules of its build; the link step leaves it so, a build doesn't", async () => {
    await build({ vue: VUE_1, version: '3.5.0', app: 1, id: 'v1' }, 0)
    await build({ vue: VUE_2, version: '3.5.1', app: 2, id: 'v2' }, 10)
    const one = `vue@3/index-${contentHash(VUE_1)}.js`
    const two = `vue@3/index-${contentHash(VUE_2)}.js`

    // By default the release goes back on the dir's shared packages: one copy of vue per page
    await promoteRelease({ distRoot: dist, app: 'app1', id: 'v1', now: time(20) })
    expect(vueOfApp()).toBe(two)
    expect(json<AppManifest>('app1/mariner-manifest.json').ownPins).toBeUndefined()

    // --with-shared: with the modules of its build, marked so
    await promoteRelease({ distRoot: dist, app: 'app1', id: 'v1', withShared: true, now: time(30) })
    expect(vueOfApp()).toBe(one)
    const manifest = json<AppManifest>('app1/mariner-manifest.json')
    expect(manifest).toMatchObject({
      ownPins: true,
      release: { id: 'v1' },
      pins: { '/_shared/vue@3/index.js': `/_shared/${one}` },
    })
    expect(livesWithShared(dist, ['app1'])).toEqual(new Set(['app1']))
    const linked = await linkDist({ distRoot: dist, mode: 'pinned' })
    expect(vueOfApp()).toBe(one)
    expect(linked).toMatchObject({ apps: [], ownPins: ['app1'] })

    // A build that keeps the live release (--no-promote) keeps it so; a promoted one links the app as built
    await build({ vue: VUE_2, version: '3.5.1', app: 3, id: 'v3', promote: false }, 40)
    expect(currentRelease(dist, 'app1')).toBe('v1')
    expect(vueOfApp()).toBe(one)
    await build({ vue: VUE_2, version: '3.5.1', app: 4, id: 'v4' }, 50)
    expect(vueOfApp()).toBe(two)
    expect(json<AppManifest>('app1/mariner-manifest.json').ownPins).toBeUndefined()
  })

  it('refuses a release that pins no shared package', async () => {
    buildApp('export const navigator = 1\n')
    await recordReleases({ distRoot: dist, id: 'v1', promote: true, now: time(0) }, ['app1'], new Map())
    await expect(promoteRelease({ distRoot: dist, app: 'app1', id: 'v1', withShared: true })).rejects.toThrow(
      'pins no shared package',
    )
  })
})

describe('prune', () => {
  it('keeps the shared releases a kept app release pins, and the live and newest; deletes the rest', async () => {
    const VUE_3 = 'export const ref = (value) => ({ value, three: true })\n'
    await build({ vue: VUE_1, version: '3.5.0', app: 1, id: 'v1' }, 0)
    await build({ vue: VUE_2, version: '3.5.1', id: 's2' }, 10)
    await build({ vue: VUE_3, version: '3.5.2', app: 3, id: 'v3' }, 20)
    // app1's v1 (its canary: kept) pins vue@3 v1 as built; s2 is neither live, nor the newest, nor pinned
    await setCanary({ distRoot: dist, app: 'app1', id: 'v1', share: 10 })
    const later = new Date('2099-01-01T00:00:00Z')
    const report = await pruneDist({ distRoot: dist, keep: 2, graceMs: 0, now: later, dryRun: true })
    expect(report.sharedKept).toEqual([
      { package: 'vue@3', id: 'v1', why: ['pinned'] },
      { package: 'vue@3', id: 's2', why: ['latest'] },
      { package: 'vue@3', id: 'v3', why: ['live', 'latest', 'pinned'] },
    ])
    const pruned = await pruneDist({ distRoot: dist, keep: 1, graceMs: 0, now: later })
    expect(pruned.sharedReleases).toEqual([{ package: 'vue@3', id: 's2' }])
    expect(pruned.files).toContain(`_shared/vue@3/index-${contentHash(VUE_2)}.js`)
    expect(exists(`_shared/vue@3/index-${contentHash(VUE_2)}.js`)).toBe(false)
    expect(exists(`_shared/vue@3/index-${contentHash(VUE_1)}.js`)).toBe(true)
    expect(exists('_releases/_shared/vue@3/s2')).toBe(false)
    expect(readSharedRecord(dist, 'vue@3', 'v1')).not.toBeNull()
    // What the canary runs as built is there
    for (const file of readRecord(dist, 'app1', 'v1')!.own!.files) expect(exists(`app1/${file}`)).toBe(true)
    expect(exists(`app1/${readRecord(dist, 'app1', 'v1')!.own!.entry}`)).toBe(true)
  })
})
