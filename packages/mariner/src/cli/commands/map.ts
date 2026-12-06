import { program } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import { indexSharedDir } from '../../server/shared/shared-dir'
import { CliError } from '../errors'
import {
  IMPORT_MAP_PROBLEMS,
  IMPORT_MAP_PROBLEMS_HINT,
  IMPORT_MAP_WARNINGS,
  IMPORT_MAP_WRITTEN,
  MAP_PINNED,
  MAP_PINNED_HINT,
  NO_BUILD,
  NO_BUILD_HINT,
  NO_BUILT_NAVIGATORS,
} from '../messages'
import { ui } from '../ui'
import { checkPublicUrl } from './build'
import { addExamples } from './help'
import { distOption, publicUrlOption, rootBaseDefaultOption } from './options'

export type MapCommandOptions = {
  rootBase: string
  publicUrl?: string
  dist: string
  /** `--overrides`/`--no-overrides`: whether `importmap.js` carries the releases for `?mariner=` (default: as it did) */
  overrides?: boolean
  /** `--overlay`/`--no-overlay`: whether the dir has the overlay (default: as its `importmap.js` did) */
  overlay?: boolean
}

export const map = async (options: MapCommandOptions) => {
  const distRoot = path.resolve(options.dist, options.rootBase)
  checkPublicUrl(options.publicUrl) // a bad URL fails before anything is written
  if (!fs.existsSync(distRoot))
    throw new CliError(NO_BUILD(path.relative(process.cwd(), distRoot) || '.'), NO_BUILD_HINT)
  // Linked code names the hashed modules itself: a map would redirect nothing it loads
  const { linkModes } = await import('../../server/link/link')
  const { pinned } = linkModes(distRoot)
  if (pinned.length > 0)
    throw new CliError(MAP_PINNED(path.relative(process.cwd(), distRoot) || '.', pinned), MAP_PINNED_HINT)

  // A dist dir merged from separate builds: index the shared packages and the releases it now holds
  await indexSharedDir(distRoot)
  const { indexReleases } = await import('../../server/releases/records')
  await indexReleases(distRoot)
  // A chunk of its own (with the release records it reads): the other commands start without it
  const { composeImportMap, importMapProblems, importMapWarnings, writeImportMap } =
    await import('../../server/import-map/import-map')
  const result = composeImportMap({ distRoot, rootBase: options.rootBase, publicUrl: options.publicUrl })

  if (result.apps.length === 0) throw new CliError(NO_BUILT_NAVIGATORS(distRoot), NO_BUILD_HINT)
  const problems = importMapProblems(result)
  if (problems.length > 0) throw new CliError(IMPORT_MAP_PROBLEMS(problems), IMPORT_MAP_PROBLEMS_HINT)

  const warnings = importMapWarnings(result)
  if (warnings.length > 0) ui.warn(IMPORT_MAP_WARNINGS(warnings))
  const dir = path.relative(process.cwd(), distRoot) || '.'
  const { importMapOverlay, importMapOverrides } = await import('../../server/import-map/names-only')
  const overlay = options.overlay ?? importMapOverlay(distRoot)
  // The map notes the island runtime: written first. A chunk of its own
  const { ensureIsland, ensureOverlay } = await import('../steps/island')
  await ensureIsland(distRoot, dir)
  await ensureOverlay(distRoot, dir, overlay)
  await writeImportMap(distRoot, result.map, {
    overrides: options.overrides ?? importMapOverrides(distRoot),
    overlay,
    rootBase: options.rootBase,
  })
  ui.outro(IMPORT_MAP_WRITTEN(path.relative(process.cwd(), distRoot) || '.', result))
}

const command = program
  .command('map')
  .description('Write the import map (importmap.json, importmap.js) for Micro Frontends built with --import-map')
rootBaseDefaultOption(command, 'Base path the navigators are served from')
publicUrlOption(command, 'Origin the files are served from (https://cdn.example.com)')
distOption(command)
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
addExamples(command, [
  ['sail map', 'the map for dist/'],
  ['sail map --dist dist --rootBase mfe --public-url https://cdn.example.com', 'a merged dist, served from a CDN'],
]).action(map)
