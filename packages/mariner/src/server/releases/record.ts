import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readJsonSync } from '../../utils/json'
import { type AppManifest, contentHash, servesCargo, subresourceIntegrity } from '../build/navigator-output'
import { inlineSourceMap, SOURCEMAP_COMMENT } from '../link/sourcemap'
import { builtCargoIn, removeBuiltCargo } from '../utils/built-cargo'
import { placePrerendered } from '../prerender/files'
import { removeLiveFiles, writeLiveFiles } from './restore'
import {
  defaultReleaseId,
  readAppManifest,
  readCanary,
  readRecord,
  releaseDir,
  writeCanary,
  writeRecord,
} from './records'
import { readPackageManifest } from './shared-releases'
import type { OwnPins, ReleaseRecord } from './types'

const NAVIGATOR = `${FILES.navigator}.js`

/**
 * A linked app's `navigator.js` as a release keeps it: a copy named after its content (`navigator-[hash].js`,
 * the hash as the link step takes it: without the sourcemap comment), its sourcemap comment and map file
 * following the name. Written when the dir does not have it yet; resolves with its name and code
 */
const copyEntry = async (appDir: string) => {
  const code = await fsp.readFile(path.join(appDir, NAVIGATOR), 'utf8')
  const name = `${FILES.navigator}-${contentHash(code.replace(SOURCEMAP_COMMENT, ''))}.js`
  const mapped = SOURCEMAP_COMMENT.test(code) && !inlineSourceMap(code)
  const copy = mapped ? code.replace(SOURCEMAP_COMMENT, `\n//# sourceMappingURL=${name}.map\n`) : code
  const file = path.join(appDir, name)
  if ((await fsp.readFile(file, 'utf8').catch(() => null)) !== copy) await fsp.writeFile(file, copy)
  const map = path.join(appDir, `${NAVIGATOR}.map`)
  if (mapped && fs.existsSync(map) && !fs.existsSync(`${file}.map`)) {
    const source = readJsonSync<{ file?: string }>(map)
    if (source) await fsp.writeFile(`${file}.map`, JSON.stringify({ ...source, file: name }))
    else await fsp.copyFile(map, `${file}.map`)
  }
  return { name, code: copy }
}

/**
 * The manifest a release keeps, from the app's as built and linked: the entry by its content-hashed name
 * (a linked app's `navigator.js`, or an inline cargo app's, copied as `navigator-[hash].js`), listed in `files`;
 * no pointer, no `release`. An inline cargo app's copy has no integrity: what pages load is `navigator.js`
 * with the request's data, never the copy
 */
export const releaseManifest = async (distRoot: string, manifest: AppManifest) => {
  const { pointer: _pointer, release: _release, ...rest } = manifest
  const appDir = path.join(distRoot, manifest.name)
  if (manifest.entry !== NAVIGATOR) {
    // --import-map: the entry is the content-hashed module the pointer names
    const code = await fsp.readFile(path.join(appDir, manifest.entry))
    return { manifest: rest, code }
  }
  const { name, code } = await copyEntry(appDir)
  const { [NAVIGATOR]: _hash, ...integrity } = manifest.integrity
  return {
    manifest: {
      ...rest,
      entry: name,
      files: [name, ...manifest.files.filter((file) => file !== name)],
      integrity: manifest.cargo === 'inline' ? integrity : { [name]: subresourceIntegrity(code), ...integrity },
    },
    code,
  }
}

/** The shared package a `_shared` URL is of (`/cdn/_shared/vue@3/index.js` → `vue@3`); null for another URL */
const packageOfUrl = (url: string) => {
  const at = url.indexOf(`/${FILES.sharedDir}/`)
  if (at === -1) return null
  const parts = url.slice(at + FILES.sharedDir.length + 2).split('/')
  return parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

/**
 * What a release pins as its build linked it, and the shared releases those files are (`sail rollback
 * --with-shared` puts them back). None for a release that pins no shared package, or loads them by pointers
 */
const ownPins = (distRoot: string, manifest: AppManifest): OwnPins | undefined => {
  const pins = manifest.pins ?? {}
  if (manifest.links !== 'pinned' || Object.keys(pins).length === 0) return undefined
  const shared: Record<string, string> = {}
  for (const stable of Object.keys(pins)) {
    const pkg = packageOfUrl(stable)
    const id = pkg ? readPackageManifest(distRoot, pkg)?.release?.id : undefined
    if (pkg && id) shared[pkg] = id
  }
  return { entry: manifest.entry, files: manifest.files, integrity: manifest.integrity, pins, shared }
}

/** `own`, for a record (nothing when it pins no shared package) */
const withOwnPins = (distRoot: string, manifest: AppManifest) => {
  const own = ownPins(distRoot, manifest)
  return own ? { own } : {}
}

/** The same code and files: a build that changed nothing in the app records no new release */
const sameOutput = (a: AppManifest, b: AppManifest) =>
  a.entry === b.entry && [...a.files].sort().join('\n') === [...b.files].sort().join('\n')

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

export type RecordOptions = {
  distRoot: string
  /** `--release <id>`; default: the build's time and a hash of the code */
  id?: string
  /** The release goes live (default); `--no-promote`: the one live before stays live */
  promote: boolean
  now: Date
  /**
   * The apps live before the build with their own shared modules (`sail rollback --with-shared`,
   * {@link livesWithShared}): `--no-promote` keeps them so
   */
  withShared?: ReadonlySet<string>
}

export type RecordedRelease = {
  name: string
  id: string
  /** A record was written (false: the output is the live release's, recorded before) */
  recorded: boolean
  /** It is the app's live release now */
  live: boolean
  /** The release live before the build (null: none recorded) */
  previous: string | null
}

/**
 * Before a build: an app the dir has live without a record (built before releases, or with `--no-release`)
 * is recorded as it is, so `sail rollback` can go back to it and `--no-promote` can keep it live. Its time is
 * its manifest's. Resolves with each app's live release (null: the app has none)
 */
export const adoptLiveReleases = async (distRoot: string, apps: string[]) => {
  const live = new Map<string, string | null>()
  for (const app of apps) {
    const manifest = readAppManifest(distRoot, app)
    if (!manifest?.entry || !fs.existsSync(path.join(distRoot, app, NAVIGATOR))) {
      live.set(app, null)
      continue
    }
    const current = manifest.release?.id ?? null
    if (current !== null && readRecord(distRoot, app, current)) {
      live.set(app, current)
      continue
    }
    try {
      const at = fs.statSync(path.join(distRoot, app, FILES.manifest)).mtime
      const kept = await releaseManifest(distRoot, manifest)
      const record: ReleaseRecord = {
        version: 1,
        app,
        id: current ?? defaultReleaseId(at, kept.code),
        at: at.toISOString(),
        live: at.toISOString(),
        ...(servesCargo(manifest) && builtCargoIn(path.join(distRoot, app)) !== null && { cargo: true }),
        ...withOwnPins(distRoot, kept.manifest),
        manifest: kept.manifest,
      }
      await saveRecord(distRoot, record)
      await fsp.writeFile(
        path.join(distRoot, app, FILES.manifest),
        json({ ...manifest, release: { id: record.id, at: record.at } }),
      )
      live.set(app, record.id)
    } catch {
      // Not readable as an app (files missing): there is nothing to go back to
      live.set(app, null)
    }
  }
  return live
}

/**
 * Writes a record and, for a release whose cargo `sail serve` runs (runtime, inline), its cargo next to it, under
 * the name the app's dir has it (`cargo.mjs`; `cargo.js` when adopting a dir an earlier mariner-fe built). The
 * prerendered HTML of a live app adopted goes with it; a build's is rendered after its release is recorded, so one
 * recorded again under its id starts without
 */
const saveRecord = async (distRoot: string, record: ReleaseRecord) => {
  await writeRecord(distRoot, record)
  const cargo = record.cargo ? builtCargoIn(path.join(distRoot, record.app)) : null
  if (cargo) {
    const dir = releaseDir(distRoot, record.app, record.id)
    await removeBuiltCargo(dir)
    await fsp.copyFile(cargo, path.join(dir, path.basename(cargo)))
  }
  await placePrerendered({
    manifest: record.manifest,
    from: path.join(distRoot, record.app),
    to: releaseDir(distRoot, record.app, record.id),
    entry: record.manifest.entry,
  })
}

/** The apps live with their own shared modules (`sail rollback --with-shared`): their manifest says `ownPins` */
export const livesWithShared = (distRoot: string, apps: string[]) =>
  new Set(apps.filter((app) => readAppManifest(distRoot, app)?.ownPins === true))

/**
 * After a build's link step: records a release of each app built (`previous`: each app's live release
 * before the build, from {@link adoptLiveReleases}). Promoted (the default), the new release is live and
 * the app's canary ends; with `promote: false` the release live before goes back (an app that had none
 * loses its `navigator.js` and manifest: only overrides load the new release)
 */
export const recordReleases = async (
  options: RecordOptions,
  apps: string[],
  previous: Map<string, string | null>,
): Promise<RecordedRelease[]> => {
  const { distRoot, now } = options
  const at = now.toISOString()
  const recorded: RecordedRelease[] = []
  for (const app of apps) {
    const manifest = readAppManifest(distRoot, app)
    if (!manifest?.entry) continue
    const before = previous.get(app) ?? null
    const kept = await releaseManifest(distRoot, manifest)
    const beforeRecord = before === null ? null : readRecord(distRoot, app, before)
    // `--no-promote` keeps an app live with its own shared modules so
    const keepOwn = !options.promote && options.withShared?.has(app) === true

    // The build changed nothing: the live release stays, recorded once
    if (options.id === undefined && beforeRecord && sameOutput(beforeRecord.manifest, kept.manifest)) {
      await writeLiveFiles(distRoot, beforeRecord, keepOwn)
      recorded.push({ name: app, id: before!, recorded: false, live: true, previous: before })
      continue
    }

    const id = options.id ?? defaultReleaseId(now, kept.code)
    const record: ReleaseRecord = {
      version: 1,
      app,
      id,
      at,
      // Built again under the live release's id, it stays live
      ...((options.promote || before === id) && { live: options.promote ? at : (beforeRecord?.live ?? at) }),
      ...(servesCargo(manifest) && builtCargoIn(path.join(distRoot, app)) !== null && { cargo: true }),
      ...withOwnPins(distRoot, kept.manifest),
      manifest: kept.manifest,
    }
    await saveRecord(distRoot, record)

    if (options.promote) {
      if (beforeRecord && before !== id) await writeRecord(distRoot, { ...beforeRecord, replaced: at })
      await fsp.writeFile(path.join(distRoot, app, FILES.manifest), json({ ...manifest, release: { id, at } }))
      if (readCanary(distRoot, app)) await writeCanary(distRoot, app, null)
    } else {
      const back = before === null ? null : before === id ? record : readRecord(distRoot, app, before)
      if (back) await writeLiveFiles(distRoot, back, keepOwn)
      else await removeLiveFiles(distRoot, app)
    }
    recorded.push({ name: app, id, recorded: true, live: options.promote || before === id, previous: before })
  }
  return recorded
}
