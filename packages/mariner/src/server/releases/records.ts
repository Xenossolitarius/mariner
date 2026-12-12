import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readJsonSync } from '../../utils/json'
import { entriesIn } from '../../utils/read-dir'
import type { AppManifest } from '../build/navigator-output'
import { releaseTime } from './ids'
import { byTime, canaryOf, isRecordOf } from './record-shape'
import { sharedReleaseIndex } from './shared-releases'
import type { AppReleases, CanaryConfig, ReleaseIndex, ReleaseRecord, ReleaseSummary } from './types'

export { CURRENT, isReleaseId, RELEASE_ID, releaseIdProblem, releaseTime } from './ids'

/** The default id of a release: the build's time and a hash of its code (`20261206-101500-3fa94c1e`) */
export const defaultReleaseId = (date: Date, code: string | Buffer) =>
  `${releaseTime(date)}-${crypto.createHash('sha256').update(code).digest('hex').slice(0, 8)}`

export const releasesDir = (distRoot: string) => path.join(distRoot, FILES.releasesDir)
export const appReleasesDir = (distRoot: string, app: string) => path.join(releasesDir(distRoot), app)
export const releaseDir = (distRoot: string, app: string, id: string) => path.join(appReleasesDir(distRoot, app), id)
export const recordFile = (distRoot: string, app: string, id: string) =>
  path.join(releaseDir(distRoot, app, id), FILES.releaseRecord)
export const canaryFile = (distRoot: string, app: string) => path.join(appReleasesDir(distRoot, app), FILES.canary)
export const indexFile = (distRoot: string) => path.join(releasesDir(distRoot), FILES.releasesIndex)

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

const writeIfChanged = async (file: string, text: string) => {
  if ((await fsp.readFile(file, 'utf8').catch(() => null)) === text) return false
  await fsp.mkdir(path.dirname(file), { recursive: true })
  await fsp.writeFile(file, text)
  return true
}

export const writeRecord = (distRoot: string, record: ReleaseRecord) =>
  writeIfChanged(recordFile(distRoot, record.app, record.id), json(record))

/** One release's record; null when there is none (or it is not one) */
export const readRecord = (distRoot: string, app: string, id: string): ReleaseRecord | null => {
  const record = readJsonSync<ReleaseRecord>(recordFile(distRoot, app, id))
  return isRecordOf(record, app, id) ? record : null
}

/** An app's canary, when it has one that names a release (a share above 0) */
export const readCanary = (distRoot: string, app: string): CanaryConfig | null =>
  canaryOf(readJsonSync<CanaryConfig>(canaryFile(distRoot, app)))

/** Writes an app's canary, or removes it (null, or a share of 0) */
export const writeCanary = async (distRoot: string, app: string, canary: CanaryConfig | null) => {
  const file = canaryFile(distRoot, app)
  if (!canary || canary.share <= 0) {
    await fsp.rm(file, { force: true })
    return
  }
  await writeIfChanged(file, json(canary))
}

/** The app's manifest, as its dir has it */
export const readAppManifest = (distRoot: string, app: string) =>
  readJsonSync<AppManifest>(path.join(distRoot, app, FILES.manifest))

/** The release an app's manifest says is live; null when it names none */
export const currentRelease = (distRoot: string, app: string) => readAppManifest(distRoot, app)?.release?.id ?? null

/** Every record of the dist dir, by app (each app's oldest first) */
export const readRecords = (distRoot: string): Map<string, ReleaseRecord[]> => {
  const records = new Map<string, ReleaseRecord[]>()
  const dir = releasesDir(distRoot)
  if (!fs.existsSync(dir)) return records
  for (const appEntry of entriesIn(dir)) {
    // `_shared`: the shared packages' releases (shared-releases.ts)
    if (!appEntry.isDirectory() || appEntry.name === FILES.sharedDir) continue
    const app = appEntry.name
    const list: ReleaseRecord[] = []
    for (const entry of fs.readdirSync(path.join(dir, app), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const record = readRecord(distRoot, app, entry.name)
      if (record) list.push(record)
    }
    if (list.length > 0) records.set(app, list.sort(byTime))
  }
  return records
}

/** What the index says of a release */
export const releaseSummary = (record: ReleaseRecord): ReleaseSummary => ({
  id: record.id,
  at: record.at,
  ...(record.live && { live: record.live }),
  ...(record.replaced && { replaced: record.replaced }),
  entry: record.manifest.entry,
  links: record.manifest.links ?? 'pointer',
  ...(record.cargo && { cargo: true }),
})

/**
 * The release history of a dist dir, from its records, each app's manifest and canary, and the shared
 * packages' releases (nothing written)
 */
export const releaseIndex = (distRoot: string): ReleaseIndex => {
  const apps: Record<string, AppReleases> = {}
  const records = readRecords(distRoot)
  for (const app of [...records.keys()].sort()) {
    const list = records.get(app)!
    const current = currentRelease(distRoot, app)
    apps[app] = {
      current: current !== null && list.some((record) => record.id === current) ? current : null,
      canary: readCanary(distRoot, app),
      releases: [...list].reverse().map(releaseSummary),
    }
  }
  const shared = sharedReleaseIndex(distRoot)
  return { version: 1, apps, ...(Object.keys(shared).length > 0 && { shared }) }
}

/**
 * Indexes the release history: writes `_releases/mariner-releases.json` from the records (a merged dist dir
 * keeps each app's), and removes it when there are none. Resolves with the index (null: no releases)
 */
export const indexReleases = async (distRoot: string): Promise<ReleaseIndex | null> => {
  const index = releaseIndex(distRoot)
  const file = indexFile(distRoot)
  if (Object.keys(index.apps).length === 0 && !index.shared) {
    await fsp.rm(file, { force: true })
    return null
  }
  await writeIfChanged(file, json(index))
  return index
}

/** The index file as the dir has it (it may be stale in a merged dir): null when there is none */
export const readIndexFile = (distRoot: string) => readJsonSync<ReleaseIndex>(indexFile(distRoot))

/**
 * The release that went live before `current`: the one with the latest `live` time before it (a release that
 * never went live is skipped), else the newest built before it. Undefined when there is none
 */
export const previousRelease = <T extends { id: string; at: string; live?: string }>(
  records: T[],
  current: string | null,
) => {
  const now = records.find((record) => record.id === current)
  const others = records.filter((record) => record.id !== current)
  if (!now) return others.at(-1)
  const since = now.live ?? now.at
  const wentLive = others
    .filter((record) => record.live !== undefined && record.live <= since)
    .sort((a, b) => a.live!.localeCompare(b.live!) || byTime(a, b))
  if (wentLive.length > 0) return wentLive.at(-1)
  return others.filter((record) => byTime(record, now) < 0 && record.live !== undefined).at(-1)
}
