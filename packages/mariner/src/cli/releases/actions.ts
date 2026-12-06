import fs from 'node:fs'
import path from 'node:path'
import { CliError } from '../errors'
import { NO_BUILD, NO_BUILD_HINT } from '../messages'
import {
  ALREADY_LIVE,
  CANARY_ROLLED_BACK,
  NO_OVERRIDE_SECRET,
  NO_OVERRIDE_SECRET_HINT,
  SIGN_UNKNOWN_RELEASE,
  SIGNED_OVERRIDE,
  CANARY_SET,
  CANARY_STOPPED,
  NO_PREVIOUS_RELEASE,
  NO_PREVIOUS_RELEASE_HINT,
  NO_RELEASES,
  NO_RELEASES_HINT,
  NOTHING_TO_PRUNE,
  PROMOTED,
  PRUNE_LIST,
  PRUNED,
  RELEASE_FILES_MISSING,
  RELEASE_FILES_MISSING_HINT,
  RELEASES_LIST,
  ROLLED_BACK,
  UNKNOWN_APP,
  UNKNOWN_PACKAGE,
  UNKNOWN_RELEASE,
  UNKNOWN_RELEASE_HINT,
  SHARED_ALREADY_LIVE,
  SHARED_NO_CANARY,
  SHARED_NO_CANARY_HINT,
  SHARED_PROMOTED,
  SHARED_ROLLED_BACK,
  WITH_SHARED_CANARY,
  WITH_SHARED_PACKAGE,
} from '../messages/releases'
import { ENV } from '../commands/options'
import { ui, writeStdout } from '../ui'

// What sail releases, rollback and promote and sail link --prune do: a chunk of its own, loaded when one of
// them runs (the commands and their options are registered in commands/releases.ts and commands/link.ts)

export type DistOptions = { rootBase: string; dist: string }

/** The shared dir's name, as `sail releases _shared` takes it */
const SHARED_DIR = '_shared'

/** What `sail rollback` and `sail promote` take besides the dir: `--with-shared` (an app's own pinned packages) */
export type RestoreOptions = DistOptions & { withShared?: true }

/** `vue@3`, `@vue/shared@3`: a shared package (an app's name has no `@`); `_shared`: every one */
const isPackage = (name: string) => name.lastIndexOf('@') > 0

/** The dist dir a command works on: `{dist}/{rootBase}`, which must exist */
const distDir = (options: DistOptions) => {
  const distRoot = path.resolve(options.dist, options.rootBase)
  const dir = path.relative(process.cwd(), distRoot) || '.'
  if (!fs.existsSync(distRoot)) throw new CliError(NO_BUILD(dir), NO_BUILD_HINT)
  return { distRoot, dir }
}

/** An app of the dir with its releases: a `CliError` naming the apps there are otherwise */
const appReleases = async (distRoot: string, dir: string, app: string) => {
  const { readRecords, currentRelease } = await import('../../server/releases/records')
  const records = readRecords(distRoot)
  const list = records.get(app)
  if (!list) {
    const { knownApp } = await import('../../server/releases/restore')
    if (knownApp(distRoot, app)) throw new CliError(NO_RELEASES(dir, app), NO_RELEASES_HINT)
    throw new CliError(UNKNOWN_APP(dir, app, [...records.keys()]), NO_RELEASES_HINT)
  }
  return { records: list, live: currentRelease(distRoot, app) }
}

/** A shared package of the dir with its releases: a `CliError` naming the packages there are otherwise */
const packageReleases = async (distRoot: string, dir: string, pkg: string) => {
  const { readSharedRecords, readPackageManifest } = await import('../../server/releases/shared-releases')
  const records = readSharedRecords(distRoot)
  const list = records.get(pkg)
  if (!list) throw new CliError(UNKNOWN_PACKAGE(dir, pkg, [...records.keys()]), NO_RELEASES_HINT)
  return { records: list, live: readPackageManifest(distRoot, pkg)?.release?.id ?? null }
}

/** A shared release goes live for every app: `sail rollback vue@3 [id]`, `sail promote vue@3 <id>` */
const restoreShared = async (
  distRoot: string,
  dir: string,
  pkg: string,
  id: string | undefined,
  options: RestoreOptions & { canary?: number },
  done: typeof SHARED_ROLLED_BACK,
) => {
  if (options.withShared) throw new CliError(WITH_SHARED_PACKAGE, UNKNOWN_RELEASE_HINT)
  if (options.canary !== undefined) throw new CliError(SHARED_NO_CANARY, SHARED_NO_CANARY_HINT)
  const { records, live } = await packageReleases(distRoot, dir, pkg)
  const { previousRelease } = await import('../../server/releases/records')
  const target = id ?? previousRelease(records, live)?.id
  if (target === undefined) throw new CliError(NO_PREVIOUS_RELEASE(pkg, live), NO_PREVIOUS_RELEASE_HINT)
  if (!records.some((record) => record.id === target)) {
    throw new CliError(
      UNKNOWN_RELEASE(
        pkg,
        target,
        records.map((record) => record.id),
      ),
      UNKNOWN_RELEASE_HINT,
    )
  }
  if (target === live) {
    ui.outro(SHARED_ALREADY_LIVE(pkg, target))
    return
  }
  const { promoteSharedRelease } = await import('../../server/releases/restore')
  try {
    const result = await promoteSharedRelease({ distRoot, rootBase: options.rootBase || undefined, pkg, id: target })
    ui.outro(done(pkg, target, result.previous))
  } catch (error) {
    throw await releaseFailure(error)
  }
}

/** A failed rollback or promote: the files it lacks, or why */
const releaseFailure = async (error: unknown) => {
  const { ReleaseError } = await import('../../server/releases/restore')
  if (!(error instanceof ReleaseError)) return error
  return error.missing.length > 0
    ? new CliError(RELEASE_FILES_MISSING(error.message, error.missing), RELEASE_FILES_MISSING_HINT)
    : new CliError(error.message, UNKNOWN_RELEASE_HINT)
}

/** `sail releases [app]`: each app's releases (or one app's), newest first; `--json` for scripts */
export const releases = async (app: string | undefined, options: DistOptions & { json?: true }) => {
  const { distRoot, dir } = distDir(options)
  const { releaseIndex, readRecords } = await import('../../server/releases/records')
  const { releaseMissingFiles } = await import('../../server/releases/files')
  const { readSharedRecords, sharedReleaseMissingFiles } = await import('../../server/releases/shared-releases')
  const index = releaseIndex(distRoot)
  // `_shared`: every shared package's; `vue@3`: one package's; an app's name: that app's
  if (app === SHARED_DIR || (app !== undefined && isPackage(app))) {
    index.apps = {}
    if (app !== SHARED_DIR) {
      if (!index.shared?.[app]) await packageReleases(distRoot, dir, app) // throws: no such package
      index.shared = { [app]: index.shared![app] }
    }
    if (!index.shared) throw new CliError(NO_RELEASES(dir, SHARED_DIR), NO_RELEASES_HINT)
  } else if (app !== undefined) {
    if (!index.apps[app]) await appReleases(distRoot, dir, app) // throws: no such app, or none
    index.apps = { [app]: index.apps[app] }
    delete index.shared
  }
  // What each release lacks (it cannot go live without it)
  const missing: Record<string, string[]> = {}
  for (const [name, list] of readRecords(distRoot)) {
    if (!index.apps[name]) continue
    for (const record of list) {
      const files = releaseMissingFiles(distRoot, record, options.rootBase || undefined)
      if (files.length > 0) missing[`${name}@${record.id}`] = files
    }
  }
  // A shared package's, by package and release
  const sharedMissing: Record<string, Record<string, string[]>> = {}
  for (const [pkg, list] of readSharedRecords(distRoot)) {
    if (!index.shared?.[pkg]) continue
    for (const record of list) {
      const files = sharedReleaseMissingFiles(distRoot, record)
      if (files.length > 0) (sharedMissing[pkg] ??= {})[record.id] = files
    }
  }
  if (options.json) {
    writeStdout(`${JSON.stringify({ ...index, missing, sharedMissing }, null, 2)}\n`)
    return
  }
  if (Object.keys(index.apps).length === 0 && !index.shared) throw new CliError(NO_RELEASES(dir), NO_RELEASES_HINT)
  ui.outro(RELEASES_LIST(index, missing, sharedMissing))
}

/**
 * `sail rollback <app> [id]`: the app goes back to a release by rewriting its own files from it. Without an
 * id: while a canary runs, the canary stops (the live release stays); otherwise the release live before
 */
export const rollback = async (app: string, id: string | undefined, options: RestoreOptions) => {
  const { distRoot, dir } = distDir(options)
  if (isPackage(app)) return restoreShared(distRoot, dir, app, id, options, SHARED_ROLLED_BACK)
  const withShared = options.withShared === true
  const { records, live } = await appReleases(distRoot, dir, app)
  const { previousRelease, readCanary } = await import('../../server/releases/records')
  const { promoteRelease, setCanary } = await import('../../server/releases/restore')
  const canary = readCanary(distRoot, app)
  if (id === undefined && canary && !withShared) {
    await setCanary({ distRoot, rootBase: options.rootBase || undefined, app, id: canary.release, share: 0 })
    ui.outro(CANARY_ROLLED_BACK(app, canary.release, live))
    return
  }
  const target = id ?? previousRelease(records, live)?.id
  if (target === undefined) throw new CliError(NO_PREVIOUS_RELEASE(app, live), NO_PREVIOUS_RELEASE_HINT)
  if (!records.some((record) => record.id === target)) {
    throw new CliError(
      UNKNOWN_RELEASE(
        app,
        target,
        records.map((record) => record.id),
      ),
      UNKNOWN_RELEASE_HINT,
    )
  }
  if (target === live && !canary && (await ownPinsLive(distRoot, app)) === withShared) {
    ui.outro(ALREADY_LIVE(app, target))
    return
  }
  try {
    const result = await promoteRelease({
      distRoot,
      rootBase: options.rootBase || undefined,
      app,
      id: target,
      withShared,
    })
    const previous = result.previous === target ? null : result.previous
    ui.outro(
      ROLLED_BACK(app, target, previous, result.canaryStopped, await pinnedShared(distRoot, app, target, withShared)),
    )
  } catch (error) {
    throw await releaseFailure(error)
  }
}

/** The app's live release runs with the shared packages of its build (`--with-shared`) */
const ownPinsLive = async (distRoot: string, app: string) => {
  const { readAppManifest } = await import('../../server/releases/records')
  return readAppManifest(distRoot, app)?.ownPins === true
}

/** With `--with-shared`: the shared releases the release runs with (`vue@3 s1`), for the line */
const pinnedShared = async (distRoot: string, app: string, id: string, withShared: boolean) => {
  if (!withShared) return []
  const { readRecord } = await import('../../server/releases/records')
  return Object.entries(readRecord(distRoot, app, id)?.own?.shared ?? {}).map(([pkg, shared]) => `${pkg} ${shared}`)
}

/**
 * `sail promote <app> <id>`: the release goes live (and the app's canary ends). `--canary <percent>`:
 * the release is a canary for that share of users instead (`sail serve`); `--canary 0` stops it
 */
export const promote = async (app: string, id: string, options: RestoreOptions & { canary?: number }) => {
  const { distRoot, dir } = distDir(options)
  if (isPackage(app)) return restoreShared(distRoot, dir, app, id, options, SHARED_PROMOTED)
  const withShared = options.withShared === true
  if (withShared && options.canary !== undefined) throw new CliError(WITH_SHARED_CANARY, UNKNOWN_RELEASE_HINT)
  const { records, live } = await appReleases(distRoot, dir, app)
  if (!records.some((record) => record.id === id)) {
    throw new CliError(
      UNKNOWN_RELEASE(
        app,
        id,
        records.map((record) => record.id),
      ),
      UNKNOWN_RELEASE_HINT,
    )
  }
  const { promoteRelease, setCanary } = await import('../../server/releases/restore')
  const rootBase = options.rootBase || undefined
  try {
    if (options.canary !== undefined) {
      const result = await setCanary({ distRoot, rootBase, app, id, share: options.canary })
      ui.outro(
        options.canary > 0
          ? CANARY_SET(app, id, options.canary)
          : CANARY_STOPPED(app, result.previous?.release ?? null),
      )
      return
    }
    const result = await promoteRelease({ distRoot, rootBase, app, id, withShared })
    ui.outro(PROMOTED(app, id, live, result.canaryStopped, await pinnedShared(distRoot, app, id, withShared)))
  } catch (error) {
    throw await releaseFailure(error)
  }
}

/** What `sail releases sign` takes: `expires` in ms from now */
export type SignOptions = DistOptions & { expires: number; json?: true }

/**
 * `sail releases sign <app> <id>`: an override value signed with `SAIL_OVERRIDE_SECRET`, good until
 * `--expires` from now, for `sail serve --overrides` run with the same secret: the `Mariner-Release` header's
 * value and the override endpoint's link. A release the dir does not have is signed with a warning
 */
export const sign = async (app: string, id: string, options: SignOptions, now = Date.now()) => {
  const secret = process.env[ENV.overrideSecret]
  if (!secret) throw new CliError(NO_OVERRIDE_SECRET, NO_OVERRIDE_SECRET_HINT)
  const distRoot = path.resolve(options.dist, options.rootBase)
  if (fs.existsSync(distRoot)) {
    const { readRecord } = await import('../../server/releases/records')
    if (!readRecord(distRoot, app, id))
      ui.warn(SIGN_UNKNOWN_RELEASE(path.relative(process.cwd(), distRoot) || '.', app, id))
  }
  const { signOverride } = await import('../../server/releases/signing')
  const expires = Math.floor((now + options.expires) / 1000)
  const value = signOverride(secret, app, id, expires)
  const root = options.rootBase ? `/${options.rootBase}` : ''
  const signed = {
    app,
    id,
    expires: new Date(expires * 1000).toISOString(),
    value: `${app}@${value}`,
    header: `Mariner-Release: ${app}@${value}`,
    endpoint: `${root}/_mariner/override?${encodeURIComponent(app)}=${encodeURIComponent(value)}&return=<page>`,
  }
  if (options.json) writeStdout(`${JSON.stringify(signed, null, 2)}\n`)
  else ui.outro(SIGNED_OVERRIDE(signed))
  return signed
}

/** What `sail link --prune` takes */
export type PruneOptions = { rootBase: string; keep?: number; grace?: number; dryRun?: true; json?: true }

/** `--prune`: what nothing kept needs goes (or, `--dry-run`, is listed); `--json` prints the plan */
export const pruneStep = async (options: PruneOptions, distRoot: string, dir: string) => {
  const { pruneDist } = await import('../../server/releases/prune')
  const report = await pruneDist({
    distRoot,
    rootBase: options.rootBase || undefined,
    keep: options.keep,
    graceMs: options.grace,
    dryRun: !!options.dryRun,
  })
  if (options.json) {
    writeStdout(`${JSON.stringify(report, null, 2)}\n`)
    return
  }
  if (report.files.length === 0 && report.releases.length === 0 && report.sharedReleases.length === 0) {
    ui.outro(NOTHING_TO_PRUNE(dir, report))
    return
  }
  ui.step(PRUNE_LIST(report))
  ui.outro(PRUNED(dir, report))
}
