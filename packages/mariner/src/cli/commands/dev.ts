import { program } from 'commander'
import { portOption, selectionOptions, type SelectionOptions } from './options'
import { SERVER_READY, STARTING_DEV_SERVER } from '../messages'
import { configure } from '../steps/configure'
import { createDevServer, DEV_SERVER_DEFAULTS } from '../../server/dev'

type DevCommandOptions = SelectionOptions & { port: number; hostname: string; https?: true; debug?: true }

portOption(
  selectionOptions(program.command('dev', { isDefault: true }).description('Serve Micro Frontends')),
  DEV_SERVER_DEFAULTS.port,
)
  .option('-h, --hostname <hostname>', 'Specify a hostname', DEV_SERVER_DEFAULTS.hostname)
  .option('--https', 'Use a HTTPS server')
  .option('-d, --debug', 'Log every request routed to an app')
  .action(async (options: DevCommandOptions) => {
    const env = { command: 'serve', mode: options.mode ?? 'development' } as const
    const apps = await configure(env, options)

    console.log(STARTING_DEV_SERVER)
    const { url, bases } = await createDevServer({
      ...apps,
      env,
      rootBase: options.rootBase,
      port: options.port,
      hostname: options.hostname,
      https: options.https,
      debug: options.debug,
    })
    console.log(SERVER_READY(url, bases))
  })
