import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import type { AppManifest } from '../build/navigator-output'
import { readAppManifests, readSharedPackageManifests } from '../shared/shared-dir'
import { BUILT_CARGO } from '../../constants/built-cargo'
import { prerenderedFiles } from '../prerender/files'
import { builtCargoIn } from '../utils/built-cargo'
import { urlBase } from '../utils/paths'
import { readRecords, recordFile } from './records'
import { readSharedRecords } from './shared-releases'
import type { ReleaseRecord } from './types'

const posix = path.posix

/** The files an app manifest lists (its entry and `files`), relative to the dist dir */
export const manifestFiles = (dir: string, manifest: Pick<AppManifest, 'entry' | 'files'>) =>
  [...new Set([manifest.entry, ...manifest.files])].map((file) => posix.normalize(`${dir}/${file}`))

/**
 * Every file a Mariner manifest of the dist dir lists, relative to it: each app's (entry and `files`), each
 * release's (and its own modules, `own`), each shared package's and each of their releases'. What a build, a
 * link or a rollback stops listing is a file a page may still load for a while (see {@link touchUnlisted})
 */
export const listedFiles = (distRoot: string) => {
  const files = new Set<string>()
  for (const manifest of readAppManifests(distRoot)) {
    if (manifest.entry) for (const file of manifestFiles(manifest.name, manifest)) files.add(file)
  }
  for (const records of readRecords(distRoot).values()) {
    for (const record of records) {
      for (const file of manifestFiles(record.app, record.manifest)) files.add(file)
      if (record.own) for (const file of manifestFiles(record.app, record.own)) files.add(file)
    }
  }
  const shared = [
    ...readSharedPackageManifests(path.join(distRoot, FILES.sharedDir)),
    ...[...readSharedRecords(distRoot).values()].flat().map((record) => record.manifest),
  ]
  for (const manifest of shared) {
    for (const file of manifest.files) files.add(posix.normalize(`${FILES.sharedDir}/${file}`))
  }
  return files
}

/**
 * Marks the files no manifest lists any more (listed in `before`, not now) with the time they stopped being
 * listed, and their sourcemaps: `sail link --prune` keeps a file for its grace period from then, as a
 * browser still running the code it belonged to may load it. Resolves with the files marked
 */
export const touchUnlisted = async (distRoot: string, before: Set<string>, now = new Date()) => {
  const after = listedFiles(distRoot)
  const touched: string[] = []
  for (const file of before) {
    if (after.has(file)) continue
    for (const candidate of [file, `${file}.map`]) {
      const absolute = path.join(distRoot, candidate)
      if (!fs.existsSync(absolute)) continue
      await fsp.utimes(absolute, now, now)
      touched.push(candidate)
    }
  }
  return touched.sort()
}

/** A hashed `_shared` URL a module pins, as a file of the dist dir (null: not a `_shared` URL of this dir) */
const sharedFileOfUrl = (url: string, rootBase: string | undefined) => {
  const prefix = `${urlBase(rootBase)}/${FILES.sharedDir}/`
  return url.startsWith(prefix) ? `${FILES.sharedDir}/${url.slice(prefix.length)}` : null
}

/**
 * The files a release needs that the dist dir does not have, relative to it: its entry, the chunks and
 * assets it lists, the shared modules it pins, the shared packages it loads (by their manifest), the cargo
 * of a release `sail serve` runs it for (runtime, inline) and its prerendered HTML. Empty: it can go live
 */
export const releaseMissingFiles = (distRoot: string, record: ReleaseRecord, rootBase?: string) => {
  const needed = new Set(manifestFiles(record.app, record.manifest))
  for (const url of Object.values(record.manifest.pins ?? {})) {
    const file = sharedFileOfUrl(url, rootBase)
    if (file) needed.add(file)
  }
  for (const usage of Object.values(record.manifest.shared ?? {})) {
    needed.add(`${FILES.sharedDir}/${usage.name}@${usage.line}/${FILES.sharedPackageManifest}`)
  }
  const missing = [...needed].filter((file) => !fs.existsSync(path.join(distRoot, file)))
  // Its built cargo, by either name (`cargo.js` in a release an earlier mariner-fe recorded); missing: the name a
  // build writes
  const dir = path.dirname(recordFile(distRoot, record.app, record.id))
  if (record.cargo && !builtCargoIn(dir)) {
    missing.push(path.relative(distRoot, path.join(dir, BUILT_CARGO)).split(path.sep).join('/'))
  }
  for (const file of prerenderedFiles(record.manifest)) {
    if (!fs.existsSync(path.join(dir, file))) {
      missing.push(path.relative(distRoot, path.join(dir, file)).split(path.sep).join('/'))
    }
  }
  return missing.sort()
}
