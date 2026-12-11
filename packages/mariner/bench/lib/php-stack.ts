import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BENCH_DIR, CLI, DIST, LARAVEL_SOCKET, REPO_ROOT, RENDER_SECRET, ROOT, ROOT_BASE, WORKSPACE } from './config'
import { fetchOnce } from './load'
import { HEAVY_ROWS, ROW_WORK } from './pages.mjs'
import { start, waitFor, type Server } from './processes'
import { profileEnv, withConnectionCounter, type ServerOptions } from './servers'

// Laravel as a production site runs it, for Laravel's scenarios (scenarios/laravel.ts): nginx in front of PHP-FPM (a fixed pool of
// children, OPcache on, timestamps not checked), Laravel's workbench (integrations/laravel: the package's preview page)
// as `composer preview` has it plus the bench's heavy page, and `sail serve --render --proxy` beside it. Everything in a
// dir of the system's temp dir (`mariner-bench-php`), written again for each run: nginx's and PHP-FPM's configs, logs
// and pids (never the global ones under /opt/homebrew/etc), a copy of Testbench's Laravel skeleton (so its caches and
// compiled views stay there), and Testbench's working path (the bench's testbench.yaml, routes and views). The repo's
// files are only read: the package's vendor dir is linked, the preview's routes are required, its view linked

/** The stack's ports (4990–4999: the other scenarios keep 4970–4989) */
export const PHP_PORTS = {
  /** nginx: Laravel through PHP-FPM */
  nginx: 4990,
  /** `sail serve --render --proxy http://localhost:4990 --workers <n>`: Laravel's render service, and Mariner in front */
  mariner: 4991,
  /** Laravel under Octane with FrankenPHP (`startOctaneStack`: the Laravel stack's integration test, no scenario) */
  octane: 4992,
  /** Caddy's admin endpoint in FrankenPHP (Octane's `--admin-port`) */
  octaneAdmin: 4993,
} as const

export const PHP_DIR = path.join(os.tmpdir(), 'mariner-bench-php')
const SKELETON = path.join(PHP_DIR, 'skeleton')
const AUTOLOAD = path.join(PHP_DIR, 'autoload')
const WORK = path.join(PHP_DIR, 'work')
const NGINX_DIR = path.join(PHP_DIR, 'nginx')
const FPM_DIR = path.join(PHP_DIR, 'fpm')
const SOCKET = path.join(FPM_DIR, 'php-fpm.sock')
const TEMPLATES = path.join(BENCH_DIR, 'servers/php')
const LARAVEL_DIR = path.join(REPO_ROOT, 'integrations/laravel')
const SKELETON_SOURCE = path.join(LARAVEL_DIR, 'vendor/orchestra/testbench-core/laravel')

/** A static file nginx answers itself: part of the idle probe */
export const STATIC_PATH = '/bench.txt'

/**
 * PHP-FPM's children by default: a static pool sized as for a box of its own, about one child per core (10 here: 4
 * performance, 6 efficiency) less room for nginx, Mariner and k6 on the same machine. A child is busy for the whole
 * request, waiting on a render call too, so this is also the most pages Laravel has in flight
 */
export const DEFAULT_CHILDREN = 8

/** The dev key of the package's testbench.yaml (public, in the repo): Laravel's cookies and sessions need one */
const APP_KEY = 'base64:54XoQqwvhAJECEXv+nS7xC33d0+lA2UbIcnvVWFASRg='

/**
 * OPcache as production runs it: on, the files' timestamps never checked (the code does not change while the stack
 * runs; it starts again each run), room for Laravel's classes. On the command line: Homebrew's php.ini stays as it is
 */
const OPCACHE = [
  'opcache.enable=1',
  'opcache.validate_timestamps=0',
  'opcache.memory_consumption=256',
  'opcache.interned_strings_buffer=32',
  'opcache.max_accelerated_files=32531',
  'realpath_cache_ttl=600',
]

const which = (name: string) => {
  const found = spawnSync('/usr/bin/which', [name], { encoding: 'utf8' })
  return found.status === 0 ? found.stdout.trim() : undefined
}

/** PHP-FPM's binary: BENCH_PHP_FPM, else Homebrew's (sbin is not on every PATH), else the PATH's */
const phpFpm = () =>
  [process.env.BENCH_PHP_FPM, '/opt/homebrew/sbin/php-fpm', '/usr/local/sbin/php-fpm', which('php-fpm')].find(
    (file) => !!file && fs.existsSync(file),
  )

/** nginx's binary: BENCH_NGINX, else the PATH's, else Homebrew's */
const nginx = () =>
  [process.env.BENCH_NGINX, which('nginx'), '/opt/homebrew/bin/nginx', '/usr/local/bin/nginx'].find(
    (file) => !!file && fs.existsSync(file),
  )

/**
 * Why the stack cannot run here (the scenarios are then skipped); `build: false` for a caller with a render service of
 * its own (the Laravel stack's integration test), which needs no bench build
 */
export const phpStackMissing = ({ build = true }: { build?: boolean } = {}) => {
  if (!phpFpm()) return 'no php-fpm (BENCH_PHP_FPM, /opt/homebrew/sbin/php-fpm or the PATH)'
  if (!nginx()) return 'no nginx (brew install nginx, or BENCH_NGINX)'
  if (!fs.existsSync(path.join(SKELETON_SOURCE, 'public/index.php')))
    return 'integrations/laravel/vendor is missing (composer install there)'
  if (build && !fs.existsSync(path.join(DIST, ROOT_BASE, 'mariner-island.js')))
    return 'no bench build (run the bench once)'
  return undefined
}

/**
 * FrankenPHP's binary, for Octane: BENCH_FRANKENPHP, else the PATH's, else `$TMPDIR/mariner-frankenphp/frankenphp`
 * (Homebrew has no formula and its tap needs `brew trust`: the release's binary, as Octane's `octane:install` fetches
 * it, `https://github.com/php/frankenphp/releases`)
 */
export const frankenPhp = () =>
  [process.env.BENCH_FRANKENPHP, which('frankenphp'), path.join(os.tmpdir(), 'mariner-frankenphp/frankenphp')].find(
    (file) => !!file && fs.existsSync(file),
  )

/** Why Octane cannot run here: no FrankenPHP, or no Octane in the package's dev dependencies */
export const octaneMissing = () => {
  if (!frankenPhp()) return 'no FrankenPHP (BENCH_FRANKENPHP, the PATH or $TMPDIR/mariner-frankenphp/frankenphp)'
  if (!fs.existsSync(path.join(LARAVEL_DIR, 'vendor/laravel/octane/bin/frankenphp-worker.php')))
    return 'no laravel/octane in integrations/laravel/vendor (composer install there)'
  if (!which('php')) return "no php on the PATH (Testbench runs Octane's command)"
  return undefined
}

/** The versions in the stack, for the report */
export const phpStackVersions = () => {
  const fpm = spawnSync(phpFpm()!, ['-v'], { encoding: 'utf8' }).stdout.split('\n')[0] ?? ''
  const web = spawnSync(nginx()!, ['-v'], { encoding: 'utf8' }).stderr.trim()
  return { phpFpm: fpm.trim(), nginx: web.replace(/^nginx version: /, '') }
}

let reuses: boolean | undefined
/**
 * Whether the stack's PHP keeps the package's connections to Mariner between requests: PHP 8.5+, whose
 * `curl_share_init_persistent()` the package uses when it is there (`mariner.reuse_connections`, on by default; off
 * with `BENCH_PHP_REUSE=0`), one share per PHP-FPM child; before it, each render call opens a connection and closes it
 * with the request. The CPU window counts them either way (`{id}.connections`)
 */
export const phpReusesConnections = () => {
  if (reuses !== undefined) return reuses
  if (!phpFpm() || process.env.BENCH_PHP_REUSE === '0') return (reuses = false)
  const version = /PHP (\d+)\.(\d+)/.exec(spawnSync(phpFpm()!, ['-v'], { encoding: 'utf8' }).stdout ?? '')
  return (reuses = !!version && Number(version[1]) * 100 + Number(version[2]) >= 805)
}

const fill = (template: string, values: Record<string, string | number>) =>
  fs
    .readFileSync(path.join(TEMPLATES, template), 'utf8')
    .replace(/\{\{(\w+)\}\}/g, (all, name: string) => (name in values ? String(values[name]) : all))

/**
 * The package's vendor dir with Composer's optimized autoloader, as a production deploy makes it (`composer install
 * --optimize-autoloader`: a class map of every class, so loading one checks no file), built in the temp dir: each
 * package linked, Composer's own files copied and dumped there; the repo's vendor dir is only read. Undefined without
 * Composer (the repo's vendor dir as it is)
 */
const optimizedVendor = () => {
  const composer = which('composer')
  if (!composer) return undefined
  const source = path.join(LARAVEL_DIR, 'vendor')
  const vendor = path.join(AUTOLOAD, 'vendor')
  fs.mkdirSync(vendor, { recursive: true })
  for (const file of ['composer.json', 'composer.lock'])
    if (fs.existsSync(path.join(LARAVEL_DIR, file)))
      fs.copyFileSync(path.join(LARAVEL_DIR, file), path.join(AUTOLOAD, file))
  for (const dir of ['src', 'tests'])
    if (fs.existsSync(path.join(LARAVEL_DIR, dir)))
      fs.symlinkSync(path.join(LARAVEL_DIR, dir), path.join(AUTOLOAD, dir))
  for (const entry of fs.readdirSync(source)) {
    const from = path.join(source, entry)
    const to = path.join(vendor, entry)
    if (entry === 'composer') fs.cpSync(from, to, { recursive: true })
    else if (entry === 'autoload.php') fs.copyFileSync(from, to)
    else fs.symlinkSync(from, to)
  }
  const dumped = spawnSync(
    composer,
    ['dump-autoload', '--optimize', '--no-scripts', '--no-interaction', '--working-dir', AUTOLOAD],
    { encoding: 'utf8' },
  )
  if (dumped.status !== 0)
    throw new Error(`composer dump-autoload --optimize failed:\n${dumped.stdout}${dumped.stderr}`)
  return vendor
}

/**
 * The temp dir, written again: Testbench's skeleton copied (no vendor dir, no storage files, no caches), the working
 * path (the bench's testbench.yaml, the package's composer.json linked, the workbench's routes: the preview's required,
 * the heavy page's added; its views: the preview's linked, the heavy page's), nginx's and PHP-FPM's dirs. Both link the
 * vendor dir: optimizedVendor()'s (`optimizeAutoloader`, the default), else the package's. `routes`: PHP added at the
 * end of the routes file (the Laravel stack's test pages); `octane`: Octane's provider registered and its FrankenPHP
 * worker file written (`startOctaneStack`). The bench's scenarios pass neither
 */
export const preparePhpStack = ({
  optimizeAutoloader = true,
  routes = '',
  octane = false,
}: { optimizeAutoloader?: boolean; routes?: string; octane?: boolean } = {}) => {
  fs.rmSync(PHP_DIR, { recursive: true, force: true })
  const vendor = (optimizeAutoloader && optimizedVendor()) || path.join(LARAVEL_DIR, 'vendor')
  fs.cpSync(SKELETON_SOURCE, SKELETON, {
    recursive: true,
    filter: (source) => {
      const relative = path.relative(SKELETON_SOURCE, source)
      if (relative === 'vendor' || relative === '.env') return false
      const stat = fs.lstatSync(source)
      if (stat.isDirectory()) return true
      // Compiled views, logs, sessions, the package manifests and config caches: made again here
      return !relative.startsWith('storage/') && !relative.startsWith(`bootstrap${path.sep}cache${path.sep}`)
    },
  })
  fs.symlinkSync(vendor, path.join(SKELETON, 'vendor'))
  fs.mkdirSync(path.join(SKELETON, 'bootstrap/cache'), { recursive: true })
  for (const dir of [
    'app',
    'framework/cache/data',
    'framework/sessions',
    'framework/testing',
    'framework/views',
    'logs',
  ])
    fs.mkdirSync(path.join(SKELETON, 'storage', dir), { recursive: true })
  fs.writeFileSync(path.join(SKELETON, 'public', STATIC_PATH.slice(1)), 'mariner bench\n')

  fs.mkdirSync(path.join(WORK, 'workbench/routes'), { recursive: true })
  fs.mkdirSync(path.join(WORK, 'workbench/resources/views'), { recursive: true })
  fs.writeFileSync(
    path.join(WORK, 'testbench.yaml'),
    fill('testbench.yaml', {
      skeleton: SKELETON,
      octaneProvider: octane ? '\n  - Laravel\\Octane\\OctaneServiceProvider' : '',
    }),
  )
  if (octane) fs.writeFileSync(path.join(SKELETON, 'public/frankenphp-worker.php'), OCTANE_WORKER)
  fs.symlinkSync(vendor, path.join(WORK, 'vendor'))
  fs.symlinkSync(path.join(LARAVEL_DIR, 'composer.json'), path.join(WORK, 'composer.json'))
  fs.writeFileSync(
    path.join(WORK, 'workbench/routes/web.php'),
    fill('routes.php', {
      previewRoutes: path.join(LARAVEL_DIR, 'workbench/routes/web.php'),
      rows: HEAVY_ROWS,
      work: ROW_WORK,
      extraRoutes: routes,
    }),
  )
  fs.symlinkSync(
    path.join(LARAVEL_DIR, 'workbench/resources/views/mariner-preview.blade.php'),
    path.join(WORK, 'workbench/resources/views/mariner-preview.blade.php'),
  )
  fs.copyFileSync(
    path.join(TEMPLATES, 'mariner-bench-heavy.blade.php'),
    path.join(WORK, 'workbench/resources/views/mariner-bench-heavy.blade.php'),
  )
  for (const dir of ['tmp/client_body', 'tmp/fastcgi', 'tmp/proxy', 'tmp/uwsgi', 'tmp/scgi'])
    fs.mkdirSync(path.join(NGINX_DIR, dir), { recursive: true })
  fs.mkdirSync(FPM_DIR, { recursive: true })
}

/**
 * The worker file Octane's FrankenPHP server runs (its stub, `public/frankenphp-worker.php`, which Octane writes only
 * when there is none), plus what a Testbench skeleton needs: its `bootstrap/app.php` finds the working path (the
 * testbench.yaml, the workbench) through the constant `TESTBENCH_WORKING_PATH`, which its `bootstrap/autoload.php`
 * defines for `public/index.php` from the environment and Octane's worker never loads. A Laravel app needs none of it
 */
const OCTANE_WORKER = `<?php

if (! defined('TESTBENCH_WORKING_PATH') && is_string(getenv('TESTBENCH_WORKING_PATH'))) {
    define('TESTBENCH_WORKING_PATH', getenv('TESTBENCH_WORKING_PATH'));
}

$_SERVER['APP_BASE_PATH'] = $_ENV['APP_BASE_PATH'] ?? $_SERVER['APP_BASE_PATH'] ?? __DIR__.'/..';
$_SERVER['APP_PUBLIC_PATH'] = $_ENV['APP_PUBLIC_PATH'] ?? $_SERVER['APP_PUBLIC_PATH'] ?? __DIR__;

require __DIR__.'/../vendor/laravel/octane/bin/frankenphp-worker.php';
`

/**
 * Laravel's environment, all of it (the pool clears the rest): production, the render service on `marinerPort`, and
 * `extra` over it (the package's form: `MARINER_PAGE_FORM`)
 */
const laravelEnv = (marinerPort: number, extra: Record<string, string> = {}): Record<string, string> => ({
  TESTBENCH_WORKING_PATH: WORK,
  APP_ENV: 'production',
  APP_DEBUG: 'false',
  APP_KEY,
  SESSION_DRIVER: 'array',
  CACHE_STORE: 'array',
  LOG_CHANNEL: 'single',
  MARINER_RENDER_URL: `http://localhost:${marinerPort}${ROOT}/_mariner/render`,
  MARINER_RENDER_SECRET: RENDER_SECRET,
  MARINER_RENDER_TIMEOUT: '5',
  MARINER_PREVIEW_DEV: `http://localhost:${marinerPort}${ROOT}`,
  MARINER_PREVIEW_ROOT: ROOT,
  // BENCH_PHP_REUSE=0: a connection per render call, as before PHP 8.5 (what reusing them is worth)
  ...(process.env.BENCH_PHP_REUSE === '0' && { MARINER_REUSE_CONNECTIONS: 'false' }),
  ...extra,
})

// Laravel's config and routes are not cached (`php artisan optimize` in production): under Testbench a cached config
// makes the providers skip `mergeConfigFrom` while Testbench's own configuration loader reads the config dir, not the
// cache, so the package's `mariner` config would be empty; and the workbench registers its routes in a closure once the
// app booted. Each request reads the config files (OPcache keeps them compiled): a little more PHP per page than a
// production site, the same in every mode

export type PhpStack = {
  fpm: Server
  nginx: Server
  children: number
  /** Laravel's own log (the skeleton copy's): what failed, after a run */
  laravelLog: () => string
  stop: () => Promise<void>
}

const answers = (port: number, requestPath: string, includes?: string) => async () => {
  const answer = await fetchOnce(port, { path: requestPath })
  return answer.status === 200 && (!includes || answer.body.includes(includes))
}

/**
 * PHP-FPM (a static pool of `children`, on a unix socket) and nginx (its port), started from the prepared dir (call
 * preparePhpStack first); ready once nginx answers its file and Laravel a page with no render call
 */
export const startPhpStack = async ({
  children = DEFAULT_CHILDREN,
  marinerPort = PHP_PORTS.mariner,
  nginxWorkers = 2,
  gzip = false,
  env: extra = {},
}: {
  children?: number
  marinerPort?: number
  nginxWorkers?: number
  /** nginx compresses HTML for a client that accepts gzip, as Forge's config does (the bench's scenarios: off) */
  gzip?: boolean
  /** Laravel's environment over the stack's own (`MARINER_PAGE_FORM`: the package's form) */
  env?: Record<string, string>
} = {}): Promise<PhpStack> => {
  const env = Object.entries(laravelEnv(marinerPort, extra))
    .map(([name, value]) => `env[${name}] = "${value}"`)
    .join('\n')
  const fpmConf = path.join(FPM_DIR, 'php-fpm.conf')
  fs.writeFileSync(fpmConf, fill('php-fpm.conf', { prefix: FPM_DIR, socket: SOCKET, children, env }))
  fs.rmSync(SOCKET, { force: true })
  const fpm = start(
    `php-fpm (${children} children)`,
    phpFpm()!,
    ['-F', '-y', fpmConf, '-p', FPM_DIR, ...OPCACHE.flatMap((setting) => ['-d', setting])],
    { cwd: FPM_DIR, env: { PATH: process.env.PATH } },
  )
  await waitFor(fpm, 'its socket', async () => fs.existsSync(SOCKET), 15_000)

  const nginxConf = path.join(NGINX_DIR, 'nginx.conf')
  fs.writeFileSync(
    nginxConf,
    fill('nginx.conf', {
      prefix: NGINX_DIR,
      port: PHP_PORTS.nginx,
      root: path.join(SKELETON, 'public'),
      socket: SOCKET,
      workers: nginxWorkers,
      gzip: gzip ? 'gzip on;\n  gzip_comp_level 5;\n  gzip_min_length 256;\n  gzip_vary on;' : '',
    }),
  )
  const web = start(
    'nginx',
    nginx()!,
    ['-p', `${NGINX_DIR}/`, '-c', nginxConf, '-e', path.join(NGINX_DIR, 'error.log')],
    { cwd: NGINX_DIR, env: { PATH: process.env.PATH } },
  )
  try {
    await waitFor(web, 'its file', answers(PHP_PORTS.nginx, STATIC_PATH), 15_000)
    await waitFor(web, 'a Laravel page', answers(PHP_PORTS.nginx, '/?ssr=0', '</html>'), 30_000)
  } catch (error) {
    await Promise.all([web.stop(), fpm.stop()])
    const log = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').slice(-4000) : '')
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nphp-fpm: ${fpm.output()}\n` +
        `php errors: ${log(path.join(FPM_DIR, 'php-errors.log'))}\nnginx: ${log(path.join(NGINX_DIR, 'error.log'))}\n` +
        `laravel: ${log(path.join(SKELETON, 'storage/logs/laravel.log'))}`,
      { cause: error },
    )
  }
  const laravelLog = path.join(SKELETON, 'storage/logs/laravel.log')
  return {
    fpm,
    nginx: web,
    children,
    laravelLog: () => (fs.existsSync(laravelLog) ? fs.readFileSync(laravelLog, 'utf8') : ''),
    stop: async () => {
      await web.stop()
      await fpm.stop()
    },
  }
}

/**
 * `sail serve --render --proxy http://localhost:4990 --workers <n>` on its port and on LARAVEL_SOCKET over the bench
 * build: Laravel's render service (Laravel in front, over the port; the `socket-` setup over the socket) and Mariner
 * in front of Laravel, at once; with `profile`, the profiling agent preloaded; with `socketBuffer`, the socket's
 * `--socket-buffer` (`socket-os-`: `off`)
 */
export const startMarinerServer = async (workers: number, { profile, cli = CLI, socketBuffer }: ServerOptions = {}) => {
  const server = start(
    `sail serve --workers ${workers}${socketBuffer ? ` --socket-buffer ${socketBuffer}` : ''} ` +
      `(Laravel${cli !== CLI ? ', saved build' : ''})`,
    process.execPath,
    [
      cli,
      'serve',
      '--rootBase',
      ROOT_BASE,
      '--dist',
      DIST,
      '--port',
      String(PHP_PORTS.mariner),
      '--render',
      '--proxy',
      `http://localhost:${PHP_PORTS.nginx}`,
      '--workers',
      String(workers),
      '--socket',
      LARAVEL_SOCKET,
      ...(socketBuffer ? ['--socket-buffer', socketBuffer] : []),
    ],
    {
      cwd: WORKSPACE,
      env: {
        ...process.env,
        CI: '1',
        NO_COLOR: '1',
        NODE_ENV: 'production',
        SAIL_RENDER_SECRET: RENDER_SECRET,
        // The connections PHP's render calls open to it, and the ones it opens to nginx: counted in each CPU window
        ...withConnectionCounter(profileEnv(profile)),
      },
    },
  )
  await waitFor(
    server,
    'its import map',
    async () =>
      (workers === 1 || server.output().includes(`workers: ${workers}`)) &&
      answers(PHP_PORTS.mariner, `${ROOT}/importmap.js`)(),
  )
  return server
}

export type OctaneStack = {
  octane: Server
  workers: number
  /** Laravel's own log (the skeleton copy's) */
  laravelLog: () => string
  stop: () => Promise<void>
}

/** Where Octane notes its server's pids (`storage/logs/octane-server-state.json` in the skeleton copy) */
const octaneState = () => path.join(SKELETON, 'storage/logs/octane-server-state.json')

/**
 * Laravel under Octane with FrankenPHP on PHP_PORTS.octane (call preparePhpStack({ octane: true }) first): Octane's own
 * command, `vendor/bin/testbench octane:frankenphp`, with its Caddyfile (which compresses every answer for a client
 * that accepts it: `encode zstd br gzip`), `workers` FrankenPHP workers and the environment PHP-FPM's pool gets; Caddy's
 * files in the temp dir. Ready once Laravel answers a page with no render call. Stopping it stops FrankenPHP too (Octane
 * traps SIGTERM; its state file's pid is signalled after, in case)
 */
export const startOctaneStack = async ({
  workers = 2,
  marinerPort = PHP_PORTS.mariner,
  env = {},
}: {
  workers?: number
  marinerPort?: number
  /** Laravel's environment over the stack's own (`MARINER_PAGE_FORM`: the package's form) */
  env?: Record<string, string>
} = {}): Promise<OctaneStack> => {
  const binary = frankenPhp()!
  const caddy = path.join(PHP_DIR, 'caddy')
  fs.mkdirSync(caddy, { recursive: true })
  fs.rmSync(octaneState(), { force: true })
  const octane = start(
    `Octane (FrankenPHP, ${workers} workers)`,
    which('php')!,
    [
      path.join(WORK, 'vendor/bin/testbench'),
      'octane:frankenphp',
      '--host=127.0.0.1',
      `--port=${PHP_PORTS.octane}`,
      `--admin-port=${PHP_PORTS.octaneAdmin}`,
      `--workers=${workers}`,
      '--max-requests=1000',
      '--log-level=WARN',
    ],
    {
      cwd: WORK,
      env: {
        ...laravelEnv(marinerPort, env),
        PATH: `${path.dirname(binary)}:${process.env.PATH}`,
        HOME: caddy,
        XDG_DATA_HOME: caddy,
        XDG_CONFIG_HOME: caddy,
      },
    },
  )
  const stopFrankenPhp = () => {
    try {
      const { state } = JSON.parse(fs.readFileSync(octaneState(), 'utf8')) as { state?: { masterProcessId?: number } }
      if (state?.masterProcessId) process.kill(state.masterProcessId, 'SIGTERM')
    } catch {
      // No state file, or FrankenPHP already gone
    }
  }
  try {
    await waitFor(octane, 'a Laravel page', answers(PHP_PORTS.octane, '/?ssr=0', '</html>'), 60_000)
  } catch (error) {
    await octane.stop()
    stopFrankenPhp()
    throw error
  }
  const laravelLog = path.join(SKELETON, 'storage/logs/laravel.log')
  return {
    octane,
    workers,
    laravelLog: () => (fs.existsSync(laravelLog) ? fs.readFileSync(laravelLog, 'utf8') : ''),
    stop: async () => {
      await octane.stop()
      stopFrankenPhp()
    },
  }
}
