import path from 'node:path'
import { withOwnModules } from '../releases/record-shape'
import { readRecords, releaseDir } from '../releases/records'
import type { ReleaseRecord } from '../releases/types'
import { readAppManifests } from '../shared/shared-dir'
import { placePrerendered } from './files'

/**
 * An app's prerendered HTML with a release live: the release's files, each loading the release's module (`withShared`:
 * its own, pinned to its build's shared packages). A release without any: none stay
 */
export const writeLivePrerendered = (distRoot: string, record: ReleaseRecord, withShared = false) =>
  placePrerendered({
    manifest: record.manifest,
    from: releaseDir(distRoot, record.app, record.id),
    to: path.join(distRoot, record.app),
    entry: (withShared ? withOwnModules(record) : record).manifest.entry,
  })

/**
 * After a link renamed modules: every release's prerendered HTML loads its module by the name it has now, and so does
 * each live app's. Nothing is rendered again
 */
export const settlePrerendered = async (distRoot: string) => {
  const records = readRecords(distRoot)
  for (const record of [...records.values()].flat()) {
    if (!record.manifest.ssr?.prerendered) continue
    const dir = releaseDir(distRoot, record.app, record.id)
    await placePrerendered({ manifest: record.manifest, from: dir, to: dir, entry: record.manifest.entry })
  }
  for (const manifest of readAppManifests(distRoot)) {
    if (!manifest.ssr?.prerendered) continue
    const record = records.get(manifest.name)?.find(({ id }) => id === manifest.release?.id)
    if (record) await writeLivePrerendered(distRoot, record, manifest.ownPins === true)
    else {
      const dir = path.join(distRoot, manifest.name)
      await placePrerendered({ manifest, from: dir, to: dir, entry: manifest.entry })
    }
  }
}
