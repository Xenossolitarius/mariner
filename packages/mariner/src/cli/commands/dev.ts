import { program, type Command } from 'commander'
import { DEV_SERVER_DEFAULTS } from '../../server/dev/defaults'
import { SERVER_SOURCE, SHARED_SOURCE } from '../../server/dev/events'
import type { AppSelection } from '../../server/options'
import type { ProxyMode } from '../../server/proxy/options'
import { CliError } from '../errors'
import { createLivePrinter } from '../live/log'
import { STARTING_DEV_SERVER } from '../messages'
import { createSession, handOver } from '../prompt/session'
import { addOpposites, fromConfig, settingsFor, workspaceConfig } from '../settings'
import { configure } from '../steps/configure'
import { exit } from '../steps/exit'
import { resolvePort } from '../steps/port'
import { ui } from '../ui'
import { addExamples } from './help'
import {
  commandEnv,
  ENV,
  envTurnsOff,
  hostnameOption,
  openOption,
  originOption,
  portOption,
  prerenderBaseOption,
  proxyOptions,
  selectionOptions,
  socketOptions,
  yesOption,
  type SelectionOptions,
} from './options'

export type DevCommandOptions = SelectionOptions & {
  port: number
  hostname: string
  origin?: string
  https?: true
  debug?: true
  /** `--no-types`: false */
  types?: boolean
  /** `--no-ssr`: false */
  ssr?: boolean
  open?: string | boolean
  /**
   * `--proxy <origin>` (experimental): Mariner in front of the site, with `--proxy-mode`, `--proxy-base`,
   * `--island-redirects` and `--island-actions`
   */
  proxy?: string
  proxyMode?: ProxyMode
  proxyBase?: string
  islandRedirects?: boolean
  islandActions?: boolean
  /** `--prerender-base <path>`: the path the pages including a prerendered file are under, as the build's */
  prerenderBase?: string
  /**
   * `--socket <path>`: the render and page endpoints on a Unix domain socket too, with `--socket-mode` and
   * `--socket-buffer` (checked when the command runs)
   */
  socket?: string
  socketMode?: string
  socketBuffer?: string
}

/** Every label the dev console may print: the apps, the shared fleets, `_shared` and the server's own */
export const consoleLabels = (apps: AppSelection) => [
  ...apps.projects.map((project) => project.mariner!),
  ...(apps.fleetGroups ?? []).filter((group) => group.mode === 'shared').map((group) => group.name),
  ...(apps.projects.some((project) => project.configFile?.config?.shared) ? [SHARED_SOURCE] : []),
  SERVER_SOURCE,
]

const typeScriptApps = (apps: AppSelection) =>
  apps.projects.filter((project) => !project.isJs).map((project) => project.mariner!)

export const dev = async (options: DevCommandOptions, command: Command) => {
  // The proxy hands the site every path outside the root: the root cannot be the whole site
  const proxyOnly = [
    ...(options.proxyMode && !fromConfig(command, 'proxyMode') ? ['--proxy-mode'] : []),
    ...(options.proxyBase !== undefined && !fromConfig(command, 'proxyBase') ? ['--proxy-base'] : []),
    ...(options.islandRedirects && !fromConfig(command, 'islandRedirects') ? ['--island-redirects'] : []),
    ...(options.islandActions && !fromConfig(command, 'islandActions') ? ['--island-actions'] : []),
  ]
  if (options.proxy ? !options.rootBase : proxyOnly.length > 0) {
    const { OPTIONS_UNUSED, PROXY_NEEDS_ROOT_BASE } = await import('../messages/serve')
    if (options.proxy) throw new CliError(PROXY_NEEDS_ROOT_BASE)
    ui.warn(OPTIONS_UNUSED(proxyOnly, 'the proxy', '--proxy <origin>'))
  }
  // A site on a Unix socket (`--proxy unix:<path>`) and a Unix socket for the render and page endpoints (`--socket`):
  // checked, the socket claimed, before anything starts
  const { proxy: proxyOrigin, socket } =
    [options.socket, options.socketMode, options.socketBuffer].some((flag) => flag !== undefined) ||
    options.proxy?.startsWith('unix:')
      ? await (await import('../steps/socket')).socketSettings(options)
      : { proxy: options.proxy, socket: undefined }
  const session = createSession(command, options)
  const env = commandEnv('dev', options.mode)
  let apps = await configure(env, options, session)
  const port = await resolvePort(session, options.port, options.hostname)

  handOver(session, command, STARTING_DEV_SERVER)
  // Vite and the dev server load only now: the CLI starts without them (shell completion runs on every Tab)
  const [{ createDevServer }, { startDevConsole }, { reselect, startedSelection }] = await Promise.all([
    import('../../server/dev'),
    import('../live/dev-console'),
    import('../live/reselect'),
  ])
  const printer = createLivePrinter({ labels: consoleLabels(apps) })
  const server = await createDevServer({
    ...apps,
    env,
    rootBase: options.rootBase,
    port,
    hostname: options.hostname,
    origin: options.origin,
    https: options.https,
    requestLog: options.debug,
    types: options.types !== false,
    // The flag, else SAIL_SSR (a flag without a value takes none from the environment), else the workspace's config
    ssr: options.ssr !== false && (command.getOptionValueSource('ssr') === 'cli' || !envTurnsOff(process.env[ENV.ssr])),
    ...(proxyOrigin && {
      proxy: {
        origin: proxyOrigin,
        ...(options.proxyMode && { mode: options.proxyMode }),
        ...(options.proxyBase !== undefined && { base: options.proxyBase }),
        ...(options.islandRedirects && { islandRedirects: true }),
        ...(options.islandActions && { islandActions: true }),
      },
    }),
    ...(options.prerenderBase !== undefined && { prerenderBase: options.prerenderBase }),
    ...(socket && { socket }),
    // next dev and nuxt dev on this machine find it (mariner-fe/next and mariner-fe/nuxt in development)
    note: true,
    onEvent: printer.event,
  })
  // With a socket, SIGTERM exits as Ctrl+C does (Node's default ends the process with no `exit` event): the file goes
  if (socket) process.once('SIGTERM', exit)

  // `r` selects again as the run started: the flags, or what the prompts chose
  const workspace = await workspaceConfig()
  const settings = workspace?.config ? settingsFor('dev', workspace.config) : {}
  const selection = startedSelection(
    options,
    session.answers,
    apps.projects.map((project) => project.mariner!),
    apps.fleetGroups !== undefined,
  )
  startDevConsole(server, {
    printer,
    open: options.open,
    typeApps: () => typeScriptApps(apps),
    generateTypes: () => server.generateTypes(),
    reselect: async () => {
      const next = await reselect(env, selection, settings)
      // The new Vite servers log as they start: pad to the labels of both selections meanwhile
      printer.setLabels([...consoleLabels(apps), ...consoleLabels(next.selection)])
      return next
    },
    onRestarted: (next) => {
      apps = next
      printer.setLabels(consoleLabels(apps))
    },
  })
}

// The default command: `sail` with options but no command runs it (`sail --all`)
const command = program.command('dev', { isDefault: true }).description('Serve Micro Frontends')
selectionOptions(command)
portOption(command, DEV_SERVER_DEFAULTS.port)
hostnameOption(command, DEV_SERVER_DEFAULTS.hostname)
originOption(command)
proxyOptions(command)
socketOptions(
  command,
  'Also answer the render and page endpoints on a Unix domain socket at <path>, for a backend on this host',
)
command
  .option('--https', 'Serve over HTTPS with a self-signed certificate')
  .option('-d, --debug', 'Log every request the dev server answers (l toggles it)')
  .option('--no-types', "Leave .mariner/mariner.d.ts alone when a TypeScript app's files change (t still generates)")
  .option(
    '--no-ssr',
    `Render the preview pages' islands of apps built with ssr: true in the browser only (env: ${ENV.ssr}=0; a page's ?ssr=1 still renders)`,
  )
prerenderBaseOption(
  command,
  "The path of the pages that include {app}/prerendered/{name}.html (/shop), which the apps' routes match below and link with (experimental)",
)
openOption(command)
yesOption(command)
addOpposites(command)
addExamples(command, [
  ['sail dev', 'pick the fleet and apps (in a terminal)'],
  ['sail dev --all', 'every app, each on its own Vite server'],
  ['sail dev --all --fleet shared-vue', 'every app, the shared-vue fleet on one Vite server'],
  ['sail dev -n app1,app2 -p 3001', 'two apps on port 3001'],
  ['sail dev --all --hostname 0.0.0.0', 'reachable from other devices, at the network address'],
  ['sail dev --all --open http://localhost:5500/', 'and open your host page in the browser'],
  [
    'sail dev --all --rootBase mfe --proxy http://localhost:8000',
    "in front of your site: its pages' ssr islands rendered",
  ],
  ['sail dev --yes', 'the apps picked last time, without prompts'],
]).action(dev)
