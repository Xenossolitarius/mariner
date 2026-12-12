import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES, HASHED_ISLAND } from '../../constants'
import { readIslandRecord } from '../island'
import { importSpecifiers, loadParser } from '../link/specifiers'
import { prerenderedUses } from '../prerender/files'
import { readAppManifests, readSharedPackageManifests } from '../shared/shared-dir'
import { urlBase } from '../utils/paths'
import { manifestFiles } from './files'
import { DEFAULT_GRACE, DEFAULT_KEEP, parseDuration } from './prune-options'
import { readCanary, readRecords, releaseDir } from './records'
import { refreshAfterReleases } from './restore'
import { packageKey, readSharedRecords, sharedRecordFile } from './shared-releases'
import type { ReleaseRecord, SharedReleaseRecord } from './types'

export { DEFAULT_GRACE, DEFAULT_KEEP, parseDuration } from './prune-options'

/**
 * A Mariner content-hashed module (`name-[hash].js`, as Rolldown and the link step name them; an `ssr` app's server
 * module `server-[hash].mjs`), or its map
 */
const HASHED_MODULE = /-[\w-]{8}\.m?js(\.map)?$/

export type PruneOptions = {
  /** `dist/{rootBase}`, linked (`sail link --prune` links it first) */
  distRoot: string
  rootBase?: string
  /** Releases kept per app, newest first by build time (besides the live one and a canary). Default 5 */
  keep?: number
  /** Nothing built, live or stopped being needed within this many milliseconds goes. Default 7 days */
  graceMs?: number
  /** Work out what would go, and delete nothing */
  dryRun?: boolean
  now?: Date
}

/** Why a release is kept (`pinned`: a shared release a kept app release pins, `own`) */
export type KeptReason = 'live' | 'canary' | 'latest' | 'grace' | 'pinned'

export type PruneReport = {
  dryRun: boolean
  keep: number
  graceMs: number
  /** The releases kept, with why */
  kept: { app: string; id: string; why: KeptReason[] }[]
  /** The releases whose records go (`_releases/{app}/{id}/`) */
  releases: { app: string; id: string }[]
  /** The shared releases kept, with why (per package as per app, and those a kept release pins) */
  sharedKept: { package: string; id: string; why: KeptReason[] }[]
  /** The shared releases whose records go (`_releases/_shared/{package}/{id}/`) */
  sharedReleases: { package: string; id: string }[]
  /** The files that go, relative to the dist dir */
  files: string[]
  /** Their size, in bytes */
  bytes: number
  /**
   * Files nothing needs any more that stopped being needed within the grace period (by their time): they
   * go in a later prune
   */
  held: string[]
}

const posix = path.posix

/** Every file under a dir of the dist dir, relative to the dist dir (`.vite/` left out) */
const walk = (distRoot: string, dir: string): string[] => {
  const absolute = path.join(distRoot, dir)
  if (!fs.existsSync(absolute)) return []
  const files: string[] = []
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    const relative = posix.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== '.vite') files.push(...walk(distRoot, relative))
    } else if (entry.isFile()) files.push(relative)
  }
  return files
}

/** The releases an app keeps: its live one, its canary, the newest `keep` by build time and any within the grace period */
const keptReleases = (
  records: { id: string; at: string; live?: string; replaced?: string }[],
  live: string | null,
  canary: string | null,
  keep: number,
  since: string,
) => {
  const newest = [...records].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
  const kept = new Map<string, KeptReason[]>()
  const add = (id: string, why: KeptReason) => kept.set(id, [...(kept.get(id) ?? []), why])
  for (const record of newest) {
    if (record.id === live) add(record.id, 'live')
    if (record.id === canary) add(record.id, 'canary')
  }
  newest.slice(0, keep).forEach((record) => add(record.id, 'latest'))
  for (const record of newest) {
    const last = [record.at, record.live, record.replaced]
      .filter((time): time is string => !!time)
      .sort()
      .at(-1)!
    if (last >= since) add(record.id, 'grace')
  }
  return kept
}

/**
 * `sail link --prune`: deletes what Mariner wrote into a linked dist dir that nothing kept needs. Kept: per
 * app, the live release, a canary, the newest `keep` releases and any built or live within the grace
 * period; per shared package, the same (the live release, the newest `keep`, the grace period) and every
 * release a kept app release pins as built (`own`); every file one of them or a live app lists, the shared
 * packages' current files, and every module of the dir those import. What goes: the other content-hashed modules (and their maps) of the app dirs and
 * of `chunks/`, files a manifest or a record lists that nothing kept needs, the other files of `_shared/`, the
 * island runtime's copies before the current one (`mariner-island-[hash].js`), and the records of the releases
 * not kept. A file is deleted only once it is older than the grace period
 * (by its time: a build, link or rollback marks a file when it stops listing it). Nothing else is touched:
 * no page, static asset, `index.html` or unknown file
 */
export const pruneDist = async (options: PruneOptions): Promise<PruneReport> => {
  const { distRoot } = options
  const keep = options.keep ?? DEFAULT_KEEP
  const graceMs = options.graceMs ?? parseDuration(DEFAULT_GRACE)!
  const now = options.now ?? new Date()
  const since = new Date(now.getTime() - graceMs)
  const base = urlBase(options.rootBase)

  const manifests = readAppManifests(distRoot).filter((manifest) => manifest.entry)
  const records = readRecords(distRoot)
  const sharedDir = path.join(distRoot, FILES.sharedDir)
  const packages = readSharedPackageManifests(sharedDir)

  // The releases each app keeps
  const kept: PruneReport['kept'] = []
  const gone: ReleaseRecord[] = []
  for (const [app, list] of records) {
    const live = manifests.find((manifest) => manifest.name === app)?.release?.id ?? null
    const ids = keptReleases(list, live, readCanary(distRoot, app)?.release ?? null, keep, since.toISOString())
    for (const record of list) {
      const why = ids.get(record.id)
      if (why) kept.push({ app, id: record.id, why })
      else gone.push(record)
    }
  }

  // What is needed: what the live apps, the kept releases and the shared packages list, and what it imports
  const needed = new Set<string>()
  const queue: string[] = []
  const need = (file: string) => {
    if (needed.has(file)) return
    needed.add(file)
    if (file.endsWith('.js')) queue.push(file)
  }
  for (const manifest of manifests) {
    need(`${manifest.name}/${FILES.navigator}.js`)
    manifestFiles(manifest.name, manifest).forEach(need)
    // What its prerendered HTML loads: the stylesheet of another app it imports, of the build it was rendered with
    prerenderedUses(distRoot, path.join(distRoot, manifest.name), manifest, base).forEach(need)
  }
  // The shared releases each package keeps: as an app's, and those a kept release pins as built (`own`)
  const sharedRecords = readSharedRecords(distRoot)
  const pinnedShared = new Set<string>()
  for (const { app, id } of kept) {
    const record = records.get(app)!.find((one) => one.id === id)!
    manifestFiles(app, record.manifest).forEach(need)
    prerenderedUses(distRoot, releaseDir(distRoot, app, id), record.manifest, base).forEach(need)
    if (record.own) {
      manifestFiles(app, record.own).forEach(need)
      for (const [pkg, shared] of Object.entries(record.own.shared)) pinnedShared.add(`${pkg}\0${shared}`)
    }
  }
  const sharedKept: PruneReport['sharedKept'] = []
  const sharedGone: SharedReleaseRecord[] = []
  for (const [pkg, list] of sharedRecords) {
    const live = packages.find((manifest) => packageKey(manifest) === pkg)?.release?.id ?? null
    const ids = keptReleases(list, live, null, keep, since.toISOString())
    for (const record of list) {
      const why = ids.get(record.id) ?? []
      if (pinnedShared.has(`${pkg}\0${record.id}`)) why.push('pinned')
      if (why.length === 0) {
        sharedGone.push(record)
        continue
      }
      sharedKept.push({ package: pkg, id: record.id, why })
      for (const file of record.manifest.files) need(posix.normalize(`${FILES.sharedDir}/${file}`))
    }
  }
  for (const manifest of packages) {
    for (const file of manifest.files) need(posix.normalize(`${FILES.sharedDir}/${file}`))
    for (const pointer of Object.values(manifest.pointers ?? {})) need(`${FILES.sharedDir}/${pointer}`)
  }
  const parser = await loadParser()
  while (queue.length > 0) {
    const file = queue.pop()!
    const absolute = path.join(distRoot, file)
    if (!fs.existsSync(absolute)) continue
    let specifiers: string[]
    try {
      specifiers = importSpecifiers(parser, file, await fsp.readFile(absolute, 'utf8')).map((ref) => ref.value)
    } catch {
      continue // not a module Mariner can read: what it imports stays unknown, nothing is deleted for it
    }
    for (const specifier of specifiers) {
      let target: string | undefined
      if (specifier.startsWith(`${base}/`) && !specifier.startsWith('//')) target = specifier.slice(base.length + 1)
      else if (specifier.startsWith('./') || specifier.startsWith('../')) {
        target = posix.join(posix.dirname(file), specifier)
      }
      if (target && !target.startsWith('..') && fs.existsSync(path.join(distRoot, target))) need(target)
    }
  }
  for (const file of [...needed]) needed.add(`${file}.map`)
  // The island runtime's current copy (`mariner-island.json`); the copies before it go like hashed modules
  const island = readIslandRecord(distRoot)
  if (island) for (const file of [island.file, island.map]) if (file) needed.add(file)

  // What Mariner wrote: the files a manifest or a record lists, the content-hashed modules of the app
  // dirs and `chunks/`, everything in `_shared/` but its manifests and pointers
  const listed = new Set<string>()
  for (const manifest of manifests) manifestFiles(manifest.name, manifest).forEach((file) => listed.add(file))
  for (const list of records.values()) {
    for (const record of list) manifestFiles(record.app, record.manifest).forEach((file) => listed.add(file))
  }
  const appDirs = new Set([...manifests.map((manifest) => manifest.name), ...records.keys()])
  const candidates = new Set<string>()
  for (const dir of [...appDirs, 'chunks']) {
    for (const file of walk(distRoot, dir)) {
      if (HASHED_MODULE.test(posix.basename(file)) || listed.has(file)) candidates.add(file)
    }
  }
  for (const file of listed) if (file.startsWith('chunks/') || appDirs.has(file.split('/')[0])) candidates.add(file)
  for (const name of fs.existsSync(distRoot) ? fs.readdirSync(distRoot) : []) {
    if (HASHED_ISLAND.test(name)) candidates.add(name)
  }
  for (const file of walk(distRoot, FILES.sharedDir)) {
    const name = posix.basename(file)
    if (name === FILES.sharedManifest || name === FILES.sharedPackageManifest) continue
    // A pointer (a stable name): the link step and the shared build look after those
    if (name.endsWith('.js') && !HASHED_MODULE.test(name)) continue
    candidates.add(file)
  }

  const files: string[] = []
  const held: string[] = []
  let bytes = 0
  for (const file of [...candidates].sort()) {
    if (needed.has(file)) continue
    const stat = fs.statSync(path.join(distRoot, file), { throwIfNoEntry: false })
    if (!stat?.isFile()) continue
    if (stat.mtime > since) {
      held.push(file)
      continue
    }
    files.push(file)
    bytes += stat.size
  }

  // A release goes with its record when none of its files is held (otherwise a later prune takes both)
  const heldSet = new Set(held)
  const releases = gone
    .filter(
      (record) =>
        ![
          ...manifestFiles(record.app, record.manifest),
          ...(record.own ? manifestFiles(record.app, record.own) : []),
        ].some((file) => heldSet.has(file)),
    )
    .map((record) => ({ app: record.app, id: record.id }))
  const sharedReleases = sharedGone
    .filter(
      (record) => !record.manifest.files.some((file) => heldSet.has(posix.normalize(`${FILES.sharedDir}/${file}`))),
    )
    .map((record) => ({ package: record.package, id: record.id }))
  const report: PruneReport = {
    dryRun: !!options.dryRun,
    keep,
    graceMs,
    kept,
    releases,
    sharedKept,
    sharedReleases,
    files,
    bytes,
    held,
  }
  if (options.dryRun) return report

  for (const file of files) await fsp.rm(path.join(distRoot, file), { force: true })
  for (const { app, id } of releases) await fsp.rm(releaseDir(distRoot, app, id), { recursive: true, force: true })
  for (const { package: pkg, id } of sharedReleases) {
    await fsp.rm(path.dirname(sharedRecordFile(distRoot, pkg, id)), { recursive: true, force: true })
  }
  await removeEmptyDirs(sharedDir, false)
  await removeEmptyDirs(path.join(distRoot, FILES.releasesDir), false)
  await refreshAfterReleases(distRoot, options.rootBase)
  return report
}

/** Removes the empty dirs under a dir (and the dir itself, with `self`): package dirs a prune emptied */
const removeEmptyDirs = async (dir: string, self: boolean): Promise<boolean> => {
  if (!fs.existsSync(dir)) return true
  let empty = true
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && (await removeEmptyDirs(path.join(dir, entry.name), true))) continue
    empty = false
  }
  if (empty && self) await fsp.rmdir(dir)
  return empty
}
