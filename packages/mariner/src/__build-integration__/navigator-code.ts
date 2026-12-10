import fs from 'node:fs/promises'
import path from 'node:path'
import type { AppManifest } from '../server/build/navigator-output'
import type { ReleaseRecord } from '../server/releases/types'

// The code of a built navigator is the module the app manifest names as its entry: navigator.js itself
// (linked, the default), or the content-hashed module navigator.js re-exports (`--import-map`).

export const readAppManifest = async (appDir: string): Promise<AppManifest> =>
  JSON.parse(await fs.readFile(path.join(appDir, 'mariner-manifest.json'), 'utf-8'))

export const navigatorEntryPath = async (appDir: string) => path.join(appDir, (await readAppManifest(appDir)).entry)

export const readNavigatorCode = async (appDir: string) => fs.readFile(await navigatorEntryPath(appDir), 'utf-8')

/** A content-hashed module (or its map), as builds and the link step name them: `navigator-A1b2C3d4.js` */
const HASHED_MODULE = /-[\w-]{8}\.js(\.map)?$/

/**
 * What an app's dir holds for its release history rather than its live build. `sail build` records a release per
 * build in `_releases/{app}/{id}/release.json`; a dist dir the tests built has none, so nothing here:
 * - `copies`: each release's copy of navigator.js (`navigator-[hash].js`, what a rollback puts back): its entry as
 *   linked now and, when a later build re-linked it (a shared package changed), the entry as built (`own.entry`,
 *   what `sail rollback --with-shared` puts back)
 * - `files`: those copies and every other file a release lists (its chunks and assets, as linked and as built), and
 *   the content-hashed modules no manifest or release lists any more (one the link step renamed, kept for pages
 *   that loaded it until `sail link --prune`), less what the live manifest lists
 */
export const releaseHistory = async (appDir: string): Promise<{ copies: string[]; files: Set<string> }> => {
  const recordsDir = path.join(appDir, '..', '_releases', path.basename(appDir))
  const ids = await fs.readdir(recordsDir).catch(() => [] as string[])
  const records = (
    await Promise.all(
      ids.map((id) =>
        fs
          .readFile(path.join(recordsDir, id, 'release.json'), 'utf-8')
          .then((text) => JSON.parse(text) as ReleaseRecord)
          .catch(() => null),
      ),
    )
  ).filter((record) => record !== null)
  if (records.length === 0) return { copies: [], files: new Set() }

  const copies = [
    ...new Set(records.flatMap((record) => [record.manifest.entry, ...(record.own ? [record.own.entry] : [])])),
  ]
  const listed = new Set(
    records.flatMap((record) => [
      record.manifest.entry,
      ...record.manifest.files,
      ...(record.own ? [record.own.entry, ...record.own.files] : []),
    ]),
  )
  const live = await readAppManifest(appDir)
  const liveFiles = new Set([live.entry, ...live.files])
  const unlisted = (await fs.readdir(appDir)).filter(
    (file) => HASHED_MODULE.test(file) && !listed.has(file) && !liveFiles.has(file),
  )
  return {
    copies: copies.sort(),
    files: new Set([...listed, ...unlisted].filter((file) => !liveFiles.has(file))),
  }
}
