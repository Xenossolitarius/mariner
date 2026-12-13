import { type Command, Option, program } from 'commander'
import type { ProxyMode } from '../../server/proxy/options'
import { addOpposites } from '../settings'
import { addExamples } from './help'
import {
  distOption,
  ENV,
  hostnameOption,
  portOption,
  proxyCacheOption,
  proxyOptions,
  renderOptions,
  rootBaseDefaultOption,
  socketOptions,
  warmOption,
  workersOption,
  yesOption,
} from './options'

export type ServeCommandOptions = {
  port: number
  hostname: string
  rootBase: string
  dist: string
  preview?: true
  /** `--overrides`: testers pick releases (off by default) */
  overrides?: true
  /** `--release-index`: `/_mariner/releases` for `sail check --against <url>` (off by default) */
  releaseIndex?: true
  /** `--render`: the render service's endpoint, `POST /_mariner/render` (server rendering, experimental; off by default) */
  render?: true
  /** `--render-origin <url>`: the origin the rendered islands load from (their `src`, the head's URLs) */
  renderOrigin?: string
  /** `--render-timeout <ms>`: how long a call (and a proxied page's renders) may take (default 3000) */
  renderTimeout?: number
  /** `--render-cache <size|off>`: the render service's cache of islands' renders, in bytes, or none (default 64 MiB) */
  renderCache?: number | false
  /** `--render-threads <n>`: the render service in n worker threads in each process */
  renderThreads?: number
  /** `--cache-store <spec>`: a cache store the processes share behind their render and page caches (`redis://…`, `fs:<dir>`) */
  cacheStore?: string
  /** `--proxy <origin>`: Mariner in front of the site (server rendering, experimental; off by default) */
  proxy?: string
  /** `--proxy-mode <mode>`: a page's mode when its `Mariner-Stream` header says nothing (default `buffered`) */
  proxyMode?: ProxyMode
  /** `--proxy-base <path>`: the pages' Helm base when their `Mariner-Base` header says nothing */
  proxyBase?: string
  /** `--island-redirects`: an island's redirect is its page's, a `302` (buffered pages; off by default) */
  islandRedirects?: boolean
  /** `--island-actions`: an app's form sent before it runs in the browser runs its route's action (off by default) */
  islandActions?: boolean
  /** `--proxy-cache <size|off>`: the proxy's cache of whole pages in each process (default 64 MiB) */
  proxyCache?: number | false
  /** `--workers <n|auto>`: processes serving the port (node:cluster); none or 1: this process alone */
  workers?: number | 'auto'
  /** `--warm <level>`: what the server imports before `/_mariner/ready` says ready (default `modules`) */
  warm?: 'none' | 'modules' | 'render'
  /**
   * `--socket <path>`: the server on a Unix domain socket, for callers on this host; alone unless `--port` (or
   * `SAIL_PORT`) is given too
   */
  socket?: string
  /** `--socket-mode <mode>`: the socket file's mode (default 660), checked when the command runs */
  socketMode?: string
  /** `--socket-buffer <size>`: its connections' buffers raised to at least this (default 128k; `off`) */
  socketBuffer?: string
  yes?: true
}

/** The action, loaded when the command runs (`serve-run.ts`) */
export const serve = async (options: ServeCommandOptions, command: Command) =>
  (await import('./serve-run')).serve(options, command)

const command = program.command('serve').description('Serve built Micro Frontends with server-side cargo')
portOption(command, 3000)
hostnameOption(command, 'localhost')
rootBaseDefaultOption(command, 'Base path for serving')
distOption(command)
command.option(
  '--preview',
  'Also serve preview pages of the built apps at /{rootBase}/_preview (off by default: a production server)',
)
// No env var, as the other on/off flags; SAIL_OVERRIDE_SECRET (a value) is read from the environment only
command.option(
  '--overrides',
  `Let testers pick releases: the Mariner-Release header, the /_mariner/override cookie, ?mariner= in the import map (off by default; with ${ENV.overrideSecret} set, only values sail releases sign made)`,
)
command.option(
  '--release-index',
  "Answer /_mariner/releases: each app's live release, canary and kept releases (names and declarations, no cargo), for sail check --against <url> (off by default)",
)
renderOptions(command)
command.addOption(
  new Option(
    '--cache-store <spec>',
    "A cache store the processes share behind their render caches and the proxy's page caches: redis://host:port or fs:<dir> (needs unstorage)",
  ).env(ENV.cacheStore),
)
proxyOptions(command)
proxyCacheOption(command)
workersOption(command)
warmOption(command)
socketOptions(
  command,
  'Listen on a Unix domain socket at <path>, for a backend on this host; there alone unless --port is given',
)
yesOption(command)
addOpposites(command)
addExamples(command, [
  ['sail serve', 'dist/ on http://localhost:3000'],
  ['sail serve --preview', 'with a preview page per app, in mariner.host.html when there is one'],
  ['sail serve -p 4200 --dist ./build-output', 'another port and directory'],
  ['sail serve --rootBase mfe', 'a build made with --rootBase mfe'],
  ['sail serve --overrides', 'testers pick releases (a staging server)'],
  [`${ENV.overrideSecret}=… sail serve --overrides`, 'only signed overrides (sail releases sign)'],
  ['sail serve --release-index', 'sail check --against <url> sees canaries and releases'],
  [`${ENV.renderSecret}=… sail serve --render`, 'the render service for a backend (server rendering, experimental)'],
  ['sail serve --rootBase mfe --proxy http://localhost:8000', 'in front of the site, its ssr islands rendered here'],
  ['sail serve --render --workers auto', 'one process per core, sharing the port'],
  ['sail serve --render --warm render', '/_mariner/ready says ready once each ssr app rendered once'],
  ['sail serve --render --socket /run/mariner.sock -p 3000', 'on a Unix socket and on port 3000'],
]).action(serve)
