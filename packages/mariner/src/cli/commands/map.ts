import { program } from 'commander'
import path from 'node:path'
import {
  composeImportMap,
  normalizePublicUrl,
  importMapProblems,
  importMapWarnings,
  writeImportMap,
} from '../../server/import-map/import-map'
import { indexSharedDir } from '../../server/shared/shared-dir'
import { IMPORT_MAP_WRITTEN, IMPORT_MAP_PROBLEMS, IMPORT_MAP_WARNINGS, INVALID_OPTION } from '../messages'
import { normalizeRootBase } from './shared/server'

program
  .command('map')
  .description('Write the import map (importmap.json, importmap.js) for built Micro Frontends')
  .option('-b, --rootBase <base>', 'Base path the navigators are served from', normalizeRootBase, '')
  .option('--public-url <url>', 'Origin the files are served from (https://cdn.example.com)')
  .option('--dist <dir>', 'Dist directory', 'dist')
  .action(async (options: { rootBase: string; publicUrl?: string; dist: string }) => {
    const distRoot = path.resolve(options.dist, options.rootBase)
    let result: ReturnType<typeof composeImportMap>
    try {
      normalizePublicUrl(options.publicUrl) // a bad URL fails before anything is written
      // A dist dir merged from separate builds: index the shared packages it now holds
      await indexSharedDir(distRoot)
      result = composeImportMap({ distRoot, rootBase: options.rootBase, publicUrl: options.publicUrl })
    } catch (error) {
      console.error(INVALID_OPTION((error as Error).message))
      process.exitCode = 1
      return
    }
    if (result.apps.length === 0) {
      console.error(INVALID_OPTION(`No built navigators in ${distRoot}: run sail build first`))
      process.exitCode = 1
      return
    }
    const problems = importMapProblems(result)
    if (problems.length > 0) {
      console.error(IMPORT_MAP_PROBLEMS(problems))
      process.exitCode = 1
      return
    }
    const warnings = importMapWarnings(result)
    if (warnings.length > 0) console.warn(IMPORT_MAP_WARNINGS(warnings))
    await writeImportMap(distRoot, result.map)
    console.log(IMPORT_MAP_WRITTEN(path.relative(process.cwd(), distRoot) || '.', result))
  })
