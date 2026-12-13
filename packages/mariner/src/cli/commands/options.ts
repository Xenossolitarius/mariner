import { InvalidArgumentError, Option, type Command } from 'commander'
import type { ConfigEnv } from 'vite'
import { normalizeOrigin } from '../../server/dev/origin'
import { releaseIdProblem } from '../../server/releases/ids'

/**
 * Environment variables for option defaults (a flag still wins). `SAIL_`, not `MARINER_`: `MARINER_` is
 * the apps' Vite `envPrefix`, and Vite copies every `MARINER_*` variable of the process environment into
 * each app's `import.meta.env`, so CLI settings under that prefix would leak into app code. They are read
 * from the shell environment only, never from the apps' `.env` files.
 */
export const ENV = {
  fleet: 'SAIL_FLEET',
  mode: 'SAIL_MODE',
  rootBase: 'SAIL_ROOT_BASE',
  port: 'SAIL_PORT',
  hostname: 'SAIL_HOSTNAME',
  publicUrl: 'SAIL_PUBLIC_URL',
  dist: 'SAIL_DIST',
  threads: 'SAIL_THREADS',
  open: 'SAIL_OPEN',
  origin: 'SAIL_ORIGIN',
  release: 'SAIL_RELEASE',
  cargo: 'SAIL_CARGO',
  /** `sail dev --no-ssr`'s default: `0`, `false`, `off` or `no` turn server rendering in the preview pages off */
  ssr: 'SAIL_SSR',
  /** `sail serve --render-origin`: the origin the render service's islands load from */
  renderOrigin: 'SAIL_RENDER_ORIGIN',
  /** `sail serve --render-timeout`: how long a call of the render service may take, in ms */
  renderTimeout: 'SAIL_RENDER_TIMEOUT',
  /** `sail serve --render-cache`: the render cache's size in each process (`off`: none) */
  renderCache: 'SAIL_RENDER_CACHE',
  /** `sail serve --render-threads`: how many worker threads render in each process */
  renderThreads: 'SAIL_RENDER_THREADS',
  /** `sail serve --cache-store`: a cache store the processes share (`redis://…`, `fs:<dir>`) */
  cacheStore: 'SAIL_CACHE_STORE',
  /** `sail serve --proxy`, `sail dev --proxy`: the site's origin Mariner stands in front of */
  proxy: 'SAIL_PROXY',
  /** `--proxy-mode`: `buffered`, `in-order` or `any-order` */
  proxyMode: 'SAIL_PROXY_MODE',
  /** `--proxy-base`: the pages' Helm base */
  proxyBase: 'SAIL_PROXY_BASE',
  /** `sail serve --proxy-cache`: the proxy's cache of whole pages in each process (`off`: none) */
  proxyCache: 'SAIL_PROXY_CACHE',
  /** `sail serve --workers`: how many processes serve the port (`auto`: one per core) */
  workers: 'SAIL_WORKERS',
  /** `sail serve --warm`: what the server imports before `/_mariner/ready` says ready (`none`, `modules`, `render`) */
  warm: 'SAIL_WARM',
  /** `sail serve --socket`, `sail dev --socket`: a Unix domain socket's path to listen on */
  socket: 'SAIL_SOCKET',
  /** `--socket-mode`: the socket file's mode, octal (default `660`) */
  socketMode: 'SAIL_SOCKET_MODE',
  /** `--socket-buffer`: the size the socket's connections' buffers are raised to (default `128k`; `off`: the system's) */
  socketBuffer: 'SAIL_SOCKET_BUFFER',
  /** Not an option's default: the secret `sail serve --overrides` checks overrides with, `sail releases sign` signs with */
  overrideSecret: 'SAIL_OVERRIDE_SECRET',
  /** Not an option's default: the secret callers of `sail serve --render`'s endpoint send (`Authorization: Bearer`) */
  renderSecret: 'SAIL_RENDER_SECRET',
} as const

/** The environment variables that hold secrets: read by the commands themselves, never an option's default */
export const SECRET_ENV: string[] = [ENV.overrideSecret, ENV.renderSecret]

/**
 * `--rootBase` as every command uses it: a path segment without surrounding slashes
 * (`/cdn/` → `cdn`), since URLs are built as `/${rootBase}/…` and files go to `dist/${rootBase}`
 */
export const normalizeRootBase = (value: string) => value.trim().replace(/^\/+|\/+$/g, '')

/** `--release <id>` (and `SAIL_RELEASE`): letters, digits, `.`, `_` and `-` (a git sha, `pr-123`, `v1.4.0`) */
export const parseReleaseId = (value: string) => {
  const id = value.trim()
  const problem = releaseIdProblem(id)
  if (problem) throw new InvalidArgumentError(`${problem}.`)
  return id
}

/** `--port`: a whole number from 1 to 65535 */
export const parsePort = (value: string) => {
  const port = Number(value.trim())
  if (!/^\d+$/.test(value.trim()) || port < 1 || port > 65535) {
    throw new InvalidArgumentError('A port is a whole number from 1 to 65535.')
  }
  return port
}

/** `--render-timeout` (and `SAIL_RENDER_TIMEOUT`): milliseconds, a whole number from 1 */
export const parseTimeout = (value: string) => {
  const ms = Number(value.trim())
  if (!/^\d+$/.test(value.trim()) || ms < 1) {
    throw new InvalidArgumentError('A timeout is a whole number of milliseconds from 1.')
  }
  return ms
}

/** Binary units a size may end with (`64m`: 64 MiB) */
const SIZE_UNITS: Record<string, number> = { '': 1, b: 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }

/**
 * `--render-cache` (and `SAIL_RENDER_CACHE`): a size in bytes, or a number with `k`, `m` or `g` (`kb`, `kib`, … too:
 * binary units), at least 1 KiB; `off` (`none`, `false`, `no`, `0`): no cache
 */
export const parseCacheSize = (value: string): number | false => {
  const trimmed = value.trim().toLowerCase()
  if (/^(off|none|false|no|0)$/.test(trimmed)) return false
  const match = /^(\d+(?:\.\d+)?)\s*([kmg]?)(?:i?b)?$/.exec(trimmed)
  const bytes = match ? Math.floor(Number(match[1]) * SIZE_UNITS[match[2]!]!) : Number.NaN
  if (!(bytes >= 1024)) {
    throw new InvalidArgumentError(
      'A cache size is a number of bytes from 1024, or with k, m or g (64m: 64 MiB), or off.',
    )
  }
  return bytes
}

/** `--threads`: a whole number from 1 */
export const parseThreads = (value: string) => {
  const threads = Number(value.trim())
  if (!/^\d+$/.test(value.trim()) || threads < 1) throw new InvalidArgumentError('Threads is a whole number from 1.')
  return threads
}

/**
 * `--workers` (and `SAIL_WORKERS`): a whole number from 1, or `auto` (one per core the process may use:
 * `os.availableParallelism()`, resolved when the server starts)
 */
export const parseWorkers = (value: string): number | 'auto' => {
  const trimmed = value.trim()
  if (/^auto$/i.test(trimmed)) return 'auto'
  const workers = Number(trimmed)
  if (!/^\d+$/.test(trimmed) || workers < 1) {
    throw new InvalidArgumentError('Workers is a whole number from 1, or auto (one per core).')
  }
  return workers
}

/** `--navigator app1,app2`, also repeated (`-n app1 -n app2`): the names, each once */
export const parseNames = (value: string, previous?: string[]) => [
  ...new Set([
    ...(previous ?? []),
    ...value
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean),
  ]),
]

/**
 * `--open [url]` (and `SAIL_OPEN`): the page to open in the browser. A URL (`http://localhost:8080/`) or a
 * path on the dev server (`/`); `true` (no value, `1`, `true`) means the dev index page; `0`/`false` none
 */
export const parseOpen = (value: string): string | boolean => {
  const trimmed = value.trim()
  if (/^(|1|true|yes)$/i.test(trimmed)) return true
  if (/^(0|false|no)$/i.test(trimmed)) return false
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed
  try {
    const url = new URL(trimmed)
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href
  } catch {
    // Not a URL: the error below
  }
  throw new InvalidArgumentError('A URL (http://localhost:8080/) or a path on the dev server (/), or none.')
}

/** `--origin` (and `SAIL_ORIGIN`): an http(s) origin, without a path (`http://192.168.1.20:3000`) */
export const parseOrigin = (value: string) => {
  try {
    return normalizeOrigin(value)
  } catch (error) {
    throw new InvalidArgumentError((error as Error).message)
  }
}

/**
 * `--proxy <origin>` (and `SAIL_PROXY`): an origin, or `unix:` and the site's socket (`unix:/run/site.sock`; made absolute
 * and checked for this platform when the command runs: `steps/socket.ts` `siteOrigin`)
 */
export const parseProxyOrigin = (value: string) =>
  value.trim().startsWith('unix:') ? `unix:${value.trim().slice(5).trim()}` : parseOrigin(value)

/** Which apps a server command runs, and how: the options dev, build and generate share */
export type SelectionOptions = {
  fleet?: string | true
  all?: true
  navigator?: string[]
  mode?: string
  rootBase?: string
  yes?: true
}

/** The Vite command and mode a server command discovers and loads the apps with */
export const commandEnv = (command: 'dev' | 'build' | 'generate', mode?: string): ConfigEnv =>
  command === 'build'
    ? { command: 'build', mode: mode ?? 'production' }
    : { command: 'serve', mode: mode ?? 'development' }

const rootBaseOption = (description: string) =>
  new Option('-b, --rootBase <base>', description).env(ENV.rootBase).argParser(normalizeRootBase)

/** The options of `SelectionOptions`, on a server command */
export const selectionOptions = (command: Command) =>
  command
    .addOption(
      new Option('-f, --fleet [fleet]', 'Run the apps of a fleet from the fleet config (pick one without a name)').env(
        ENV.fleet,
      ),
    )
    .option('-a, --all', 'Select every app (with --fleet: grouped by that fleet)')
    .addOption(new Option('-m, --mode <mode>', 'Vite mode (loads .env.<mode>)').env(ENV.mode))
    .option('-n, --navigator <names>', 'Select apps by name: app1, or app1,app2', parseNames)
    .addOption(rootBaseOption('Base path the navigators are served from'))

/** `--rootBase` with a default, for the commands that read a build (serve, map) */
export const rootBaseDefaultOption = (command: Command, description: string) =>
  command.addOption(rootBaseOption(description).default(''))

export const portOption = (command: Command, defaultPort: number) =>
  command.addOption(new Option('-p, --port <port>', 'Port').env(ENV.port).argParser(parsePort).default(defaultPort))

export const hostnameOption = (command: Command, defaultHostname: string) =>
  command.addOption(new Option('-h, --hostname <hostname>', 'Hostname').env(ENV.hostname).default(defaultHostname))

/** `--origin` (dev): where browsers reach the dev server, when the hostname is not it */
export const originOption = (command: Command) =>
  command.addOption(
    new Option(
      '--origin <url>',
      'Where browsers reach the dev server, for its URLs (default: the hostname; 0.0.0.0 and :: give the network address)',
    )
      .env(ENV.origin)
      .argParser(parseOrigin),
  )

export const threadsOption = (command: Command) =>
  command.addOption(
    new Option('-t, --threads <num>', 'Number of parallel threads').env(ENV.threads).argParser(parseThreads),
  )

export const publicUrlOption = (command: Command, description: string) =>
  command.addOption(new Option('--public-url <url>', description).env(ENV.publicUrl))

export const openOption = (command: Command) =>
  command.addOption(
    new Option(
      '-o, --open [url]',
      'Open your host page (a URL, or a path on the dev server) when ready; none: the dev index',
    )
      .env(ENV.open)
      .argParser(parseOpen),
  )

export const distOption = (command: Command, description = 'Dist directory') =>
  command.addOption(new Option('--dist <dir>', description).env(ENV.dist).default('dist'))

/**
 * `sail serve --render` (server rendering, experimental; no env var for the flag, as the other on/off flags) with
 * `--render-origin <url>`, `--render-timeout <ms>`, `--render-cache <size>` and `--render-threads <n>` (the render
 * service's, which the proxy
 * and the preview pages use too). `SAIL_RENDER_SECRET` (a value) is read from the environment only: a flag would show
 * in the process list
 */
export const renderOptions = (command: Command) =>
  command
    .option(
      '--render',
      `Answer POST /_mariner/render, the render service: a backend's server asks for its page's islands of ssr apps (experimental; off by default; callers send Authorization: Bearer with ${ENV.renderSecret} set)`,
    )
    .addOption(
      new Option(
        '--render-origin <url>',
        "With --render: the origin the browser loads the apps from (the islands' src, the CSS links); default root-relative URLs",
      )
        .env(ENV.renderOrigin)
        .argParser(parseOrigin),
    )
    .addOption(
      new Option('--render-timeout <ms>', 'With --render: how long a call may take (default 3000)')
        .env(ENV.renderTimeout)
        .argParser(parseTimeout),
    )
    .addOption(
      new Option(
        '--render-cache <size>',
        "The render service's cache of islands' renders, for the apps whose config keeps them (ssr: { cache }), in each process: a size (default 64m) or off",
      )
        .env(ENV.renderCache)
        .argParser(parseCacheSize),
    )
    .addOption(
      new Option(
        '--render-threads <n>',
        "Render in n worker threads in each process (the render service's: --render, --proxy, --preview): a render that never ends is stopped at its timeout, its thread replaced; a call's apps render on several threads at once",
      )
        .env(ENV.renderThreads)
        .argParser(parseThreads),
    )

/**
 * `--warm` (and `SAIL_WARM`): `none`, `modules` or `render`, in any case (the handler's `WarmLevel`; spelled out here so
 * the CLI's startup code does not load the handler)
 */
export const parseWarm = (value: string): 'none' | 'modules' | 'render' => {
  const level = value.trim().toLowerCase()
  if (level === 'none' || level === 'modules' || level === 'render') return level
  throw new InvalidArgumentError('Warm is none, modules or render.')
}

/** `sail serve --warm <level>`: what each process imports before `/_mariner/ready` says ready */
export const warmOption = (command: Command) =>
  command.addOption(
    new Option(
      '--warm <level>',
      "Before /_mariner/ready says ready: modules (default: every live and canary release's cargo and server modules imported), render (each ssr app also rendered once, its cargo run once) or none",
    )
      .env(ENV.warm)
      .argParser(parseWarm),
  )

/**
 * `sail serve --workers <n>`: n processes answer the port (node:cluster), each with the whole server; none, or 1, is
 * one process, as without it
 */
export const workersOption = (command: Command) =>
  command.addOption(
    new Option(
      '--workers <n>',
      'Processes serving the port, each the whole server (node:cluster; auto: one per core; default 1: this process alone)',
    )
      .env(ENV.workers)
      .argParser(parseWorkers),
  )

/**
 * `--socket <path>`, `--socket-mode <mode>` and `--socket-buffer <size>` (and `SAIL_SOCKET`, `SAIL_SOCKET_MODE`,
 * `SAIL_SOCKET_BUFFER`): a Unix domain socket for callers on this host. `description` says what it answers there
 * (`sail serve`: the whole server; `sail dev`: the render and page endpoints). Taken as text: `steps/socket.ts`
 * `socketSettings` checks them when the command runs
 */
export const socketOptions = (command: Command, description: string) =>
  command
    .addOption(new Option('--socket <path>', description).env(ENV.socket))
    .addOption(new Option('--socket-mode <mode>', "The socket file's mode, octal (default 660)").env(ENV.socketMode))
    .addOption(
      new Option(
        '--socket-buffer <size>',
        "The socket's buffers raised to at least <size> (default 128k; off: the system's)",
      ).env(ENV.socketBuffer),
    )

/** `--proxy-base` (and `SAIL_PROXY_BASE`): a path from the site's root (`/shop`), its trailing slash dropped */
export const parsePageBase = (value: string) => {
  const base = value.trim().replace(/\/+$/, '')
  if (base && !/^\/[^?#]*$/.test(base)) throw new InvalidArgumentError('A path from the site root, such as /shop.')
  return base
}

/** `--prerender-base`, of `sail build --prerender` and `sail dev`. No env var: what a build writes is the command's */
export const prerenderBaseOption = (command: Command, description: string) =>
  command.addOption(new Option('--prerender-base <path>', description).argParser(parsePageBase))

/**
 * `sail serve --proxy <origin>` and `sail dev --proxy <origin>` (server rendering, experimental): Mariner in front of
 * the site, with `--proxy-mode` and `--proxy-base`, each with its variable (`SAIL_PROXY`, `SAIL_PROXY_MODE`,
 * `SAIL_PROXY_BASE`), and `--island-redirects` and `--island-actions` (no variables, as the other on/off flags)
 */
export const proxyOptions = (command: Command) =>
  command
    .addOption(
      new Option(
        '--proxy <origin>',
        "Stand in front of the site at <origin> (or unix:<path>): every path outside /{rootBase}/ goes there, its pages' ssr islands rendered here (experimental; needs --rootBase)",
      )
        .env(ENV.proxy)
        .argParser(parseProxyOrigin),
    )
    .addOption(
      new Option(
        '--proxy-mode <mode>',
        'With --proxy: how a page goes out when its Mariner-Stream header says nothing (default buffered)',
      )
        .env(ENV.proxyMode)
        .choices(['buffered', 'in-order', 'any-order']),
    )
    .addOption(
      new Option(
        '--proxy-base <path>',
        "With --proxy: the pages' Helm base when their Mariner-Base header says nothing",
      )
        .env(ENV.proxyBase)
        .argParser(parsePageBase),
    )
    .option(
      '--island-redirects',
      'With --proxy: a buffered page whose island redirects while it renders is a 302 to its target',
    )
    .option(
      '--island-actions',
      "With --proxy: a form of an app's (React Router's <Form>) sent before the app runs runs its route's action here",
    )

/**
 * `sail serve --proxy-cache <size>` (and `SAIL_PROXY_CACHE`): the proxy's cache of whole pages in each process, a size
 * or off (`sail dev --proxy` keeps none)
 */
export const proxyCacheOption = (command: Command) =>
  command.addOption(
    new Option(
      '--proxy-cache <size>',
      'With --proxy: its cache of whole pages the site lets shared caches keep (public or s-maxage) and whose apps keep their renders (ssr: { cache }), in each process: a size (default 64m) or off',
    )
      .env(ENV.proxyCache)
      .argParser(parseCacheSize),
  )

/**
 * `--json` (sail build): stdout is the JSON report, everything else goes to stderr. No `SAIL_JSON`: it
 * changes what stdout means, which belongs on the command line next to the pipe that reads it
 */
export const jsonOption = (command: Command, description: string) => command.option('--json', description)

/** `--yes`, on every command that can prompt */
export const yesOption = (command: Command, description = 'Never prompt: take the last choices, or the defaults') =>
  command.option('-y, --yes', description)

/** `SAIL_SSR` turns a default off: `0`, `false`, `off` or `no` (any case); anything else, or none, leaves it on */
export const envTurnsOff = (value: string | undefined) =>
  value !== undefined && /^(?:0|false|off|no)$/i.test(value.trim())
