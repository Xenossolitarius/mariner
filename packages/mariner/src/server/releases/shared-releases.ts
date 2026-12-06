import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readJsonSync } from '../../utils/json'
import { createPointerSource } from '../build/navigator-output'
import { readSharedPackageManifests } from '../shared/shared-dir'
import type { SharedPackageManifest } from '../shared/types'
import { releaseTime } from './ids'
import { byTime } from './record-shape'
import type { PackageReleases, SharedReleaseRecord, SharedReleaseSummary } from './types'

// Releases of the shared packages (`_releases/_shared/{name}@{line}/{id}/release.json`): each build of a
// package's compatibility line the dir made live, kept so `sail rollback vue@3` can put it back. A package's
// modules are content-hashed in `_shared/{name}@{line}/`, so an earlier build's are still there (until
// `sail link --prune`); its record keeps its manifest, and going back is that manifest put back and every app
// linked to it again

const posix = path.posix

/** `vue@3`, `@vue/shared@3`: a shared package's dir in `_shared/` (an app's name has no `@`) */
export const isPackageName = (name: string) => name.lastIndexOf('@') > 0

/** `{name}@{line}` of a package manifest */
export const packageKey = (manifest: Pick<SharedPackageManifest, 'name' | 'line'>) =>
  `${manifest.name}@${manifest.line}`

export const sharedReleasesDir = (distRoot: string) => path.join(distRoot, FILES.releasesDir, FILES.sharedDir)
export const sharedRecordFile = (distRoot: string, pkg: string, id: string) =>
  path.join(sharedReleasesDir(distRoot), pkg, id, FILES.releaseRecord)
const packageManifestFile = (distRoot: string, pkg: string) =>
  path.join(distRoot, FILES.sharedDir, pkg, FILES.sharedPackageManifest)

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

const writeIfChanged = async (file: string, text: string) => {
  if ((await fsp.readFile(file, 'utf8').catch(() => null)) === text) return false
  await fsp.mkdir(path.dirname(file), { recursive: true })
  await fsp.writeFile(file, text)
  return true
}

/** The JSON of a shared release record is that release's */
const isSharedRecordOf = (record: SharedReleaseRecord | null, pkg: string, id: string): record is SharedReleaseRecord =>
  record?.id === id && record.package === pkg && !!record.manifest?.entries

export const readSharedRecord = (distRoot: string, pkg: string, id: string): SharedReleaseRecord | null => {
  const record = readJsonSync<SharedReleaseRecord>(sharedRecordFile(distRoot, pkg, id))
  return isSharedRecordOf(record, pkg, id) ? record : null
}

export const writeSharedRecord = (distRoot: string, record: SharedReleaseRecord) =>
  writeIfChanged(sharedRecordFile(distRoot, record.package, record.id), json(record))

/** The package dirs under `_releases/_shared/` (`vue@3`, `@vue/shared@3`) */
const recordedPackages = (distRoot: string) => {
  const root = sharedReleasesDir(distRoot)
  if (!fs.existsSync(root)) return []
  const names: string[] = []
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    if (!entry.name.startsWith('@')) names.push(entry.name)
    else {
      for (const scoped of fs.readdirSync(path.join(root, entry.name), { withFileTypes: true })) {
        if (scoped.isDirectory()) names.push(`${entry.name}/${scoped.name}`)
      }
    }
  }
  return names.sort()
}

/** Every shared release of the dist dir, by package (each package's oldest first) */
export const readSharedRecords = (distRoot: string): Map<string, SharedReleaseRecord[]> => {
  const records = new Map<string, SharedReleaseRecord[]>()
  for (const pkg of recordedPackages(distRoot)) {
    const dir = path.join(sharedReleasesDir(distRoot), pkg)
    const list = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => readSharedRecord(distRoot, pkg, entry.name))
      .filter((record): record is SharedReleaseRecord => record !== null)
    if (list.length > 0) records.set(pkg, list.sort(byTime))
  }
  return records
}

/** A package's manifest as the shared dir has it now */
export const readPackageManifest = (distRoot: string, pkg: string) =>
  readJsonSync<SharedPackageManifest>(packageManifestFile(distRoot, pkg))

/** A package's entries in a stable order, as text: what tells its builds apart */
const entriesText = (manifest: SharedPackageManifest) =>
  JSON.stringify(Object.entries(manifest.entries).sort(([a], [b]) => a.localeCompare(b)))

/** The same build of a package: the same entries and files */
const sameBuild = (a: SharedPackageManifest, b: SharedPackageManifest) =>
  entriesText(a) === entriesText(b) &&
  [...a.files].sort((x, y) => x.localeCompare(y)).join('\n') ===
    [...b.files].sort((x, y) => x.localeCompare(y)).join('\n')

/** The default id of a shared release: the time and a hash of its entries (`20261206-101500-3fa94c1e`) */
const defaultSharedId = (date: Date, manifest: SharedPackageManifest) =>
  `${releaseTime(date)}-${crypto.createHash('sha256').update(entriesText(manifest)).digest('hex').slice(0, 8)}`

/** The manifest a record keeps: the package's as built and linked, without the release it names */
const recordedManifest = ({ release: _release, ...manifest }: SharedPackageManifest) => manifest

const writePackageManifest = (distRoot: string, manifest: SharedPackageManifest, record: SharedReleaseRecord) =>
  writeIfChanged(
    packageManifestFile(distRoot, record.package),
    json({ ...recordedManifest(manifest), release: { id: record.id, at: record.at } }),
  )

/** The release a package's manifest names, when its record is there */
const liveRecordOf = (distRoot: string, pkg: string, manifest: SharedPackageManifest | null) => {
  const id = manifest?.release?.id
  return id ? readSharedRecord(distRoot, pkg, id) : null
}

export type RecordedSharedRelease = {
  package: string
  id: string
  /** A record was written (false: this build of the package was recorded before) */
  recorded: boolean
  /** The release live before (null: none) */
  previous: string | null
}

/**
 * Records each package the shared dir has live, as it is: after a build's link step (and `sail link`'s), a
 * build of a package not recorded yet is a new release, live; one recorded before (the same entries and
 * files: unchanged, or built again as an earlier release was) goes live again under its id. `previous`: each
 * package's live release before the build (what the build may have replaced). `id`: `--release`
 */
export const recordSharedReleases = async (options: {
  distRoot: string
  id?: string
  now: Date
  previous?: Map<string, string | null>
}): Promise<RecordedSharedRelease[]> => {
  const { distRoot, now } = options
  const at = now.toISOString()
  const all = readSharedRecords(distRoot)
  const recorded: RecordedSharedRelease[] = []
  for (const manifest of readSharedPackageManifests(path.join(distRoot, FILES.sharedDir))) {
    const pkg = packageKey(manifest)
    const records = all.get(pkg) ?? []
    const before = options.previous?.get(pkg) ?? liveRecordOf(distRoot, pkg, manifest)?.id ?? null
    const same = [
      ...records.filter((record) => record.id === before),
      ...[...records].reverse().filter((record) => record.id !== before),
    ].find((record) => sameBuild(record.manifest, manifest))
    let record: SharedReleaseRecord
    if (same) {
      record = same.live && same.id === before ? same : { ...same, live: same.live ?? at }
      if (record !== same) await writeSharedRecord(distRoot, record)
    } else {
      const id = options.id ?? defaultSharedId(now, manifest)
      record = { version: 1, package: pkg, id, at, live: at, manifest: recordedManifest(manifest) }
      await writeSharedRecord(distRoot, record)
    }
    if (before !== null && before !== record.id) {
      const replaced = readSharedRecord(distRoot, pkg, before)
      if (replaced) await writeSharedRecord(distRoot, { ...replaced, replaced: at })
    }
    await writePackageManifest(distRoot, manifest, record)
    recorded.push({ package: pkg, id: record.id, recorded: !same, previous: before })
  }
  return recorded
}

/**
 * Before a build: each package the dir has live is recorded as it is, so the build may replace it and
 * `sail rollback` can put it back. Resolves with each package's live release
 */
export const adoptSharedReleases = async (distRoot: string, now: Date) => {
  const live = new Map<string, string | null>()
  for (const done of await recordSharedReleases({ distRoot, now })) live.set(done.package, done.id)
  return live
}

/** What the index says of a shared release */
const sharedSummary = (record: SharedReleaseRecord): SharedReleaseSummary => ({
  id: record.id,
  at: record.at,
  ...(record.live && { live: record.live }),
  ...(record.replaced && { replaced: record.replaced }),
  packageVersion: record.manifest.version,
})

/** Each package's releases, for the index (newest first; the live one is the one its manifest names) */
export const sharedReleaseIndex = (distRoot: string): Record<string, PackageReleases> => {
  const index: Record<string, PackageReleases> = {}
  for (const [pkg, list] of readSharedRecords(distRoot)) {
    const current = readPackageManifest(distRoot, pkg)?.release?.id ?? null
    index[pkg] = {
      current: current !== null && list.some((record) => record.id === current) ? current : null,
      releases: [...list].reverse().map(sharedSummary),
    }
  }
  return index
}

/** The files of a shared release the dist dir lacks (relative to it): its modules and its pointers' targets */
export const sharedReleaseMissingFiles = (distRoot: string, record: SharedReleaseRecord) =>
  [...new Set([...record.manifest.files, ...Object.values(record.manifest.entries)])]
    .map((file) => posix.normalize(`${FILES.sharedDir}/${file}`))
    .filter((file) => !fs.existsSync(path.join(distRoot, file)))
    .sort()

/**
 * Puts a shared release's manifest back as the package's (`sail rollback vue@3`, `sail promote vue@3 <id>`),
 * marking it live and the one it replaces replaced. With pointers (`--import-map`), its pointers name its
 * entries again. The caller links the dir (pinned: every app and release imports its modules) and indexes it
 */
export const restoreSharedRelease = async (distRoot: string, record: SharedReleaseRecord, now: Date) => {
  const pkg = record.package
  const current = readPackageManifest(distRoot, pkg)
  const previous = current?.release?.id ?? null
  const at = now.toISOString()
  if (previous !== null && previous !== record.id) {
    const replaced = readSharedRecord(distRoot, pkg, previous)
    if (replaced) await writeSharedRecord(distRoot, { ...replaced, replaced: at })
  }
  const live = record.live ? record : { ...record, live: at }
  if (live !== record) await writeSharedRecord(distRoot, live)
  // Pointers (`--import-map`): each re-exports its entry, with the default export when the entry has one
  const pointers = record.manifest.links === 'pinned' ? {} : (record.manifest.pointers ?? {})
  if (Object.keys(pointers).length > 0) {
    const { hasDefaultExport, loadParser } = await import('../link/specifiers')
    const parser = await loadParser()
    for (const [specifier, pointer] of Object.entries(pointers)) {
      const entry = record.manifest.entries[specifier]
      if (!entry) continue
      const code = await fsp.readFile(path.join(distRoot, FILES.sharedDir, entry), 'utf8')
      const source = createPointerSource(
        posix.relative(posix.dirname(pointer), entry),
        hasDefaultExport(parser, entry, code) ? ['default'] : [],
      )
      await writeIfChanged(path.join(distRoot, FILES.sharedDir, pointer), source)
    }
  }
  // Pointers the build replacing it wrote that this release has not: gone, so nothing loads a module of the other
  for (const pointer of Object.values(current?.pointers ?? {})) {
    if (!Object.values(pointers).includes(pointer)) {
      await fsp.rm(path.join(distRoot, FILES.sharedDir, pointer), { force: true })
    }
  }
  await writePackageManifest(distRoot, record.manifest, live)
  return { package: pkg, id: record.id, previous }
}
