import { InvalidArgumentError, program } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import { FILES } from '../../constants'
import { indexSharedDir } from '../../server/shared/shared-dir'
import { CliError } from '../errors'
import {
  ALREADY_LINKED,
  LINK_PROBLEMS,
  LINK_PROBLEMS_HINT,
  LINK_WARNINGS,
  LINKED_DIST,
  NO_BUILD,
  NO_BUILD_HINT,
  NO_BUILT_NAVIGATORS,
  INVALID_GRACE,
  INVALID_KEEP,
  PRUNE_OPTIONS_HINT,
  PRUNE_OPTIONS_WITHOUT_PRUNE,
} from '../messages'
import { DEFAULT_GRACE, DEFAULT_KEEP, parseDuration } from '../../server/releases/prune-options'
import { ui } from '../ui'
import { addExamples } from './help'
import { distOption, jsonOption, rootBaseDefaultOption } from './options'

export type LinkCommandOptions = {
  rootBase: string
  dist: string
  prune?: true
  keep?: number
  grace?: number
  dryRun?: true
  json?: true
  /** `--overrides`/`--no-overrides`: whether `importmap.js` carries the releases for `?mariner=` (default: as it did) */
  overrides?: boolean
  /** `--overlay`/`--no-overlay`: whether the dir has the overlay (default: as its `importmap.js` did) */
  overlay?: boolean
}

/** `--keep <n>`: releases kept per app, a whole number from 1 */
export const parseKeep = (value: string) => {
  const keep = Number(value.trim())
  if (!/^\d+$/.test(value.trim()) || keep < 1) throw new InvalidArgumentError(INVALID_KEEP)
  return keep
}

/** `--grace <duration>`: `7d`, `12h`, `30m`, `0` → milliseconds */
export const parseGrace = (value: string) => {
  const ms = parseDuration(value)
  if (ms === undefined) throw new InvalidArgumentError(INVALID_GRACE)
  return ms
}

/**
 * `sail link`: the link step of `sail build` over a dist dir merged from separate builds. Every import of a
 * shared package names its content-hashed module (the releases the dir keeps included); a dir that is linked
 * already does not change. Then the release index and, in a linked dir, the names-only `importmap.js` are
 * written again. Nothing is written when an app imports a navigator or a shared module the dir does not have.
 * `--prune`: then deletes what nothing kept needs (`--dry-run`: lists it)
 */
export const link = async (options: LinkCommandOptions) => {
  const distRoot = path.resolve(options.dist, options.rootBase)
  const dir = path.relative(process.cwd(), distRoot) || '.'
  if (!fs.existsSync(distRoot)) throw new CliError(NO_BUILD(dir), NO_BUILD_HINT)
  if (!options.prune && (options.dryRun || options.json || options.keep !== undefined || options.grace !== undefined)) {
    throw new CliError(PRUNE_OPTIONS_WITHOUT_PRUNE, PRUNE_OPTIONS_HINT)
  }

  // A chunk of its own: the other commands do not load it
  const { linkDist, linkProblems, linkWarnings } = await import('../../server/link/link')
  // A dist dir merged from separate builds: index the shared packages it now holds
  if (!options.dryRun) await indexSharedDir(distRoot)
  const check = await linkDist({ distRoot, rootBase: options.rootBase, dryRun: true })
  if (check.apps.length === 0 && check.ownPins.length === 0 && check.releases.length === 0) {
    throw new CliError(NO_BUILT_NAVIGATORS(distRoot), NO_BUILD_HINT)
  }
  const problems = linkProblems(check)
  if (problems.length > 0) throw new CliError(LINK_PROBLEMS(problems), LINK_PROBLEMS_HINT)

  // --prune --dry-run: what a prune would delete from the dir as it is (nothing is written, not even the link)
  if (options.dryRun) return (await import('../releases/actions')).pruneStep(options, distRoot, dir)

  const { listedFiles, touchUnlisted } = await import('../../server/releases/files')
  const listed = listedFiles(distRoot)
  // Read before the link: it replaces an --import-map build's map
  const { importMapOverlay, importMapOverrides } = await import('../../server/import-map/names-only')
  const overrides = options.overrides ?? importMapOverrides(distRoot)
  const overlay = options.overlay ?? importMapOverlay(distRoot)
  // What the merged builds listed may have been served: a module renamed now stays for the pages that have it
  const result = await linkDist({ distRoot, rootBase: options.rootBase, served: listed })
  const warnings = linkWarnings(result)
  if (warnings.length > 0) ui.warn(LINK_WARNINGS(warnings))
  // Not linked (no app imports it): the newest runtime of the merged builds' and this sail's. A chunk of its own
  const { ensureIsland, ensureOverlay } = await import('../steps/island')
  await ensureIsland(distRoot, dir)
  await ensureOverlay(distRoot, dir, overlay)
  // A dir with a release history: each shared package's build as linked is a release (one recorded before goes
  // live again under its id)
  if (fs.existsSync(path.join(distRoot, FILES.releasesDir))) {
    const { recordSharedReleases } = await import('../../server/releases/shared-releases')
    await recordSharedReleases({ distRoot, now: new Date() })
  }
  // The release history of the merged dir, and its import map (linked: the names-only one)
  const { refreshAfterReleases } = await import('../../server/releases/restore')
  await refreshAfterReleases(distRoot, options.rootBase || undefined, { overrides, overlay })
  await touchUnlisted(distRoot, listed)
  const changed = result.changed.length > 0 || result.pointersRemoved.length > 0 || result.removedImportMap
  const line = changed ? LINKED_DIST(dir, result) : ALREADY_LINKED(dir, result)
  if (!options.prune) {
    ui.outro(line)
    return
  }
  if (!options.json) ui.step(line)
  await (await import('../releases/actions')).pruneStep(options, distRoot, dir)
}

const command = program
  .command('link')
  .description('Link built Micro Frontends to the shared dependencies of their dist dir (sail build does it)')
rootBaseDefaultOption(command, 'Base path the navigators are served from')
distOption(command)
command.option(
  '--prune',
  'Then delete what nothing kept needs: old releases, and files no kept release or live app loads',
)
command.option(
  '--keep <n>',
  `With --prune: releases kept per app, newest first (default ${DEFAULT_KEEP}; the live one and a canary always)`,
  parseKeep,
)
command.option(
  '--grace <duration>',
  `With --prune: keep what was built, live or needed within this long (default ${DEFAULT_GRACE}; 12h, 30m, 0)`,
  parseGrace,
)
command.option('--dry-run', 'With --prune: list what it would delete, and change nothing')
command.option(
  '--overrides',
  "importmap.js carries the releases, so ?mariner=<app>@<release> picks one (default: as the dir's map did)",
)
command.option('--no-overrides', 'importmap.js carries no releases and ignores ?mariner=')
command.option(
  '--overlay',
  "Write mariner-overlay.js; importmap.js opens it on Alt+Shift+M or ?mariner-overlay (default: as the dir's map did)",
)
command.option('--no-overlay', 'Remove mariner-overlay.js; importmap.js has no overlay')
jsonOption(command, 'With --prune: print the plan (kept releases, what goes) as JSON on stdout')
addExamples(command, [
  ['sail link', 'link dist/ (after copying builds into it)'],
  ['sail link --dist dist --rootBase mfe', 'a merged dist, served from /mfe/'],
  ['sail link --prune --dry-run', 'what a prune would delete'],
  ['sail link --prune --keep 10 --grace 14d', 'delete what is older and not needed'],
  ['sail link --no-overrides', 'turn ?mariner= off in a dir built with --overrides'],
  ['sail link --no-overlay', 'take the overlay off a dir built with --overlay'],
]).action(link)
