import { program, type Command } from 'commander'
import { createDevServer, DEV_SERVER_DEFAULTS } from '../../server/dev'
import { SERVER_SOURCE, SHARED_SOURCE } from '../../server/dev/events'
import { createTypeGeneratorServer } from '../../server/generate-types'
import type { AppSelection } from '../../server/options'
import { startDevConsole } from '../live/dev-console'
import { createLivePrinter } from '../live/log'
import { STARTING_DEV_SERVER } from '../messages'
import { createSession, handOver } from '../prompt/session'
import { configure } from '../steps/configure'
import { resolvePort } from '../steps/port'
import { addExamples } from './help'
import {
  commandEnv,
  hostnameOption,
  openOption,
  portOption,
  selectionOptions,
  yesOption,
  type SelectionOptions,
} from './options'

export type DevCommandOptions = SelectionOptions & {
  port: number
  hostname: string
  https?: true
  debug?: true
  open?: string | boolean
}

/** Every label the dev console may print: the apps, the shared fleets, `_shared` and the server's own */
export const consoleLabels = (apps: AppSelection) => [
  ...apps.projects.map((project) => project.mariner!),
  ...(apps.fleetGroups ?? []).filter((group) => group.mode === 'shared').map((group) => group.name),
  ...(apps.projects.some((project) => project.configFile?.config?.shared) ? [SHARED_SOURCE] : []),
  SERVER_SOURCE,
]

export const dev = async (options: DevCommandOptions, command: Command) => {
  const session = createSession(command, options)
  const env = commandEnv('dev', options.mode)
  const apps = await configure(env, options, session)
  const port = await resolvePort(session, options.port, options.hostname)

  handOver(session, command, STARTING_DEV_SERVER)
  const printer = createLivePrinter({ labels: consoleLabels(apps) })
  const server = await createDevServer({
    ...apps,
    env,
    rootBase: options.rootBase,
    port,
    hostname: options.hostname,
    https: options.https,
    requestLog: options.debug,
    onEvent: printer.event,
  })

  startDevConsole(server, {
    printer,
    open: options.open,
    typeApps: apps.projects.filter((project) => !project.isJs).map((project) => project.mariner!),
    generateTypes: async (log) => {
      await createTypeGeneratorServer(
        { ...apps, env: commandEnv('generate', options.mode), rootBase: options.rootBase },
        log,
      )
    },
  })
}

// The default command: `sail` with options but no command runs it (`sail --all`)
const command = program.command('dev', { isDefault: true }).description('Serve Micro Frontends')
selectionOptions(command)
portOption(command, DEV_SERVER_DEFAULTS.port)
hostnameOption(command, DEV_SERVER_DEFAULTS.hostname)
command
  .option('--https', 'Serve over HTTPS with a self-signed certificate')
  .option('-d, --debug', 'Log every request the dev server answers (l toggles it)')
openOption(command)
yesOption(command)
addExamples(command, [
  ['sail dev', 'pick the fleet and apps (in a terminal)'],
  ['sail dev --all', 'every app, each on its own Vite server'],
  ['sail dev --all --fleet shared-vue', 'every app, the shared-vue fleet on one Vite server'],
  ['sail dev -n app1,app2 -p 3001', 'two apps on port 3001'],
  ['sail dev --all --open http://localhost:5500/', 'and open your host page in the browser'],
  ['sail dev --yes', 'the apps picked last time, without prompts'],
]).action(dev)
