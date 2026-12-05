import { program } from 'commander'
import { selectionOptions, threadsOption, type SelectionOptions } from './options'
import { STARTING_BUILD, INVALID_OPTION } from '../messages'
import { normalizePublicUrl } from '../../server/import-map/import-map'
import { configure } from '../steps/configure'
import { createBuildServer } from '../../server/build'

type BuildCommandOptions = SelectionOptions & { ssr?: true; publicUrl?: string; threads?: number }

threadsOption(selectionOptions(program.command('build')))
  .description('Build Micro Frontends')
  .option('--ssr', 'Build for SSR mode (cargo runs per-request on the serve server)')
  .option(
    '--public-url <url>',
    'Origin the files are served from (https://cdn.example.com), for the import map and CSS asset URLs',
  )
  .action(async (options: BuildCommandOptions) => {
    try {
      normalizePublicUrl(options.publicUrl) // a bad URL fails now, not after the build
    } catch (error) {
      console.error(INVALID_OPTION((error as Error).message))
      process.exitCode = 1
      return
    }

    const env = { command: 'build', mode: options.mode ?? 'production' } as const
    const apps = await configure(env, options)

    console.log(STARTING_BUILD)
    await createBuildServer({
      ...apps,
      env,
      rootBase: options.rootBase,
      ssr: options.ssr,
      publicUrl: options.publicUrl,
      threads: options.threads,
    })
  })
