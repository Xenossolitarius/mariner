import { program } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import {
  composeImportMap,
  importMapProblems,
  importMapWarnings,
  writeImportMap,
} from '../../server/import-map/import-map'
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

export const map = async (options: { rootBase: string; publicUrl?: string; dist: string }) => {
  const distRoot = path.resolve(options.dist, options.rootBase)
  checkPublicUrl(options.publicUrl) // a bad URL fails before anything is written
  if (!fs.existsSync(distRoot))
    throw new CliError(NO_BUILD(path.relative(process.cwd(), distRoot) || '.'), NO_BUILD_HINT)
  // Linked code names the hashed modules itself: a map would redirect nothing it loads
  const { linkModes } = await import('../../server/link/link')
  const { pinned } = linkModes(distRoot)
  if (pinned.length > 0)
    throw new CliError(MAP_PINNED(path.relative(process.cwd(), distRoot) || '.', pinned), MAP_PINNED_HINT)

  // A dist dir merged from separate builds: index the shared packages it now holds
  await indexSharedDir(distRoot)
  const result = composeImportMap({ distRoot, rootBase: options.rootBase, publicUrl: options.publicUrl })

  if (result.apps.length === 0) throw new CliError(NO_BUILT_NAVIGATORS(distRoot), NO_BUILD_HINT)
  const problems = importMapProblems(result)
  if (problems.length > 0) throw new CliError(IMPORT_MAP_PROBLEMS(problems), IMPORT_MAP_PROBLEMS_HINT)

  const warnings = importMapWarnings(result)
  if (warnings.length > 0) ui.warn(IMPORT_MAP_WARNINGS(warnings))
  await writeImportMap(distRoot, result.map)
  ui.outro(IMPORT_MAP_WRITTEN(path.relative(process.cwd(), distRoot) || '.', result))
}

const command = program
  .command('map')
  .description('Write the import map (importmap.json, importmap.js) for Micro Frontends built with --import-map')
rootBaseDefaultOption(command, 'Base path the navigators are served from')
publicUrlOption(command, 'Origin the files are served from (https://cdn.example.com)')
distOption(command)
addExamples(command, [
  ['sail map', 'the map for dist/'],
  ['sail map --dist dist --rootBase mfe --public-url https://cdn.example.com', 'a merged dist, served from a CDN'],
]).action(map)
