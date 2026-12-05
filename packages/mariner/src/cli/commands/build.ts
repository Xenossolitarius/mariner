import { program } from 'commander'
import { options as serverOptions } from './shared/server'
import { STARTING_BUILD, INVALID_OPTION } from '../messages'
import { normalizePublicUrl } from '../../server/import-map/import-map'
import { configure } from '../steps/configure'
import { createServer } from '../../server'

serverOptions(program.command('build'))
  .description('Build Micro Frontends')
  .option('--ssr', 'Build for SSR mode (cargo runs per-request on the serve server)')
  .option('--public-url <url>', 'Origin the files are served from (https://cdn.example.com), for the import map')
  .action(async (options) => {
    try {
      normalizePublicUrl(options.publicUrl) // a bad URL fails now, not after the build
    } catch (error) {
      console.error(INVALID_OPTION((error as Error).message))
      process.exitCode = 1
      return
    }

    const serverOptions = await configure({
      command: 'build',
      mode: options.mode || 'production',
      ...options,
    })

    console.log(STARTING_BUILD)
    await createServer(serverOptions)
  })
