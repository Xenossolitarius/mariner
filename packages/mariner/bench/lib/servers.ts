import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fetchOnce } from './load'
import {
  APPS,
  BENCH_DIR,
  CLI,
  CONNECTIONS_DIR,
  DIST,
  PKG_DIR,
  PORTS,
  RENDER_SECRET,
  RENDER_SOCKET,
  ROOT,
  ROOT_BASE,
  SLOW_DELAY,
  WORKSPACE,
} from './config'
import { start, waitFor, type Server } from './processes'

// The servers under test, each a child process started on first use and kept for the run (stopAll ends them)

const once = <T>(make: () => Promise<T>) => {
  let made: Promise<T> | undefined
  return () => (made ??= make())
}

/**
 * With BENCH_SERVER_SPIN_MS (bench-only, to check that the bench catches a slower server): the preload that makes every
 * request cost that much more CPU, for the servers under test (not the site, not k6)
 */
const slowdown = (): Record<string, string> =>
  Number(process.env.BENCH_SERVER_SPIN_MS) > 0
    ? { NODE_OPTIONS: `--import=${pathToFileURL(path.join(BENCH_DIR, 'servers/slowdown.mjs')).href}` }
    : {}

/** A production server's environment: no colors, no prompts */
const productionEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  ...process.env,
  CI: '1',
  NO_COLOR: '1',
  NODE_ENV: 'production',
  ...extra,
})

/** A server under test's: the production one, and the slowdown when asked */
const serverEnv = (extra: Record<string, string> = {}) => productionEnv({ ...slowdown(), ...extra })

const answers = (port: number, path: string, includes?: string) => async () => {
  const answer = await fetchOnce(port, { path })
  return answer.status === 200 && (!includes || answer.body.includes(includes))
}

const sailServe = (name: string, port: number, extra: string[], env: Record<string, string> = {}, cli = CLI) => {
  const server = start(
    name,
    process.execPath,
    [cli, 'serve', '--rootBase', ROOT_BASE, '--dist', DIST, '--port', String(port), ...extra],
    { cwd: WORKSPACE, env: serverEnv(env) },
  )
  return server
}

/** The bench's site (servers/site.mjs) on its port */
export const site = once(async () => {
  const server = start(
    'site',
    process.execPath,
    [
      path.join(BENCH_DIR, 'servers/site.mjs'),
      '--port',
      String(PORTS.site),
      '--root',
      ROOT,
      '--slow',
      String(SLOW_DELAY),
    ],
    { env: productionEnv() },
  )
  await waitFor(server, 'its JSON', answers(PORTS.site, '/data.json'))
  return server
})

/**
 * A Nitro project in the workspace (`nitro/`, `nitro-cluster/`): the module over the bench build, in front of the
 * site, built with `preset` again when the bench build, the package or the config changed; returns its entry
 */
const nitroProject = (dir: string, preset: string) => {
  const options = { dist: DIST, rootBase: ROOT_BASE, proxy: `http://localhost:${PORTS.site}` }
  const config = `import { defineConfig } from 'nitro'
import { mariner } from 'mariner-fe/nitro'

export default defineConfig({
  compatibilityDate: '2026-12-01',
  // Nothing installed into the workspace on demand (an install would drop its linked packages)
  deps: { install: false },
  modules: [mariner(${JSON.stringify(options)})],
})
`
  const stamp = createHash('sha256')
    .update(config)
    .update(preset)
    .update(fs.readFileSync(path.join(WORKSPACE, '.bench-stamp'), 'utf8'))
    .digest('hex')
  const stampFile = path.join(dir, '.bench-stamp')
  const entry = path.join(dir, '.output/server/index.mjs')
  if (!fs.existsSync(entry) || !fs.existsSync(stampFile) || fs.readFileSync(stampFile, 'utf8') !== stamp) {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      `{ "name": "mariner-bench-${path.basename(dir)}", "private": true, "type": "module" }\n`,
    )
    fs.symlinkSync(fs.realpathSync(path.join(PKG_DIR, 'node_modules/nitro')), path.join(dir, 'node_modules/nitro'))
    fs.symlinkSync(PKG_DIR, path.join(dir, 'node_modules/mariner-fe'))
    fs.writeFileSync(path.join(dir, 'nitro.config.mjs'), config)
    const built = spawnSync(
      process.execPath,
      [path.join(dir, 'node_modules/nitro/dist/cli/index.mjs'), 'build', '--preset', preset],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, CI: '1', NO_COLOR: '1' } },
    )
    if (built.status !== 0) throw new Error(`nitro build --preset ${preset} failed:\n${built.stdout}\n${built.stderr}`)
    fs.writeFileSync(stampFile, stamp)
  }
  return entry
}

/** Builds the Nitro projects when they are not built for this bench build (before a scenario's budget starts) */
export const prepareNitro = () => {
  nitroProject(path.join(WORKSPACE, 'nitro'), 'node')
  nitroProject(path.join(WORKSPACE, 'nitro-cluster'), 'node-cluster')
}

/** The Nitro module's proxy, node preset (one process), on its port */
export const nitroServer = async () => {
  await site()
  const dir = path.join(WORKSPACE, 'nitro')
  const server = start('nitro', process.execPath, [nitroProject(dir, 'node')], {
    cwd: dir,
    env: serverEnv({ PORT: String(PORTS.nitro), HOST: 'localhost' }),
  })
  await waitFor(server, 'a rendered page', answers(PORTS.nitro, '/three', 'data-testid="tides-status"'))
  return server
}

/**
 * The Nitro module's proxy, node-cluster preset: `workers` processes (NITRO_CLUSTER_WORKERS) on its port, ready once
 * each said it started and a page came back rendered
 */
export const nitroClusterServer = async (workers: number) => {
  await site()
  const dir = path.join(WORKSPACE, 'nitro-cluster')
  const server = start(`nitro (node-cluster, ${workers})`, process.execPath, [nitroProject(dir, 'node-cluster')], {
    cwd: dir,
    env: serverEnv({ PORT: String(PORTS.nitroCluster), HOST: 'localhost', NITRO_CLUSTER_WORKERS: String(workers) }),
  })
  const page = answers(PORTS.nitroCluster, '/three', 'data-testid="tides-status"')
  await waitFor(
    server,
    `${workers} workers`,
    async () => server.output().includes(`Worker #${workers} started`) && page(),
  )
  return server
}

export type ProfileAgent = { dir: string; cell: string; intervalUs: number }

/** The profiling agent preloaded into every process of a server (the workers inherit NODE_OPTIONS), and its settings */
export const profileEnv = (profile: ProfileAgent | undefined): Record<string, string> => {
  const agent = profile ? `--import=${pathToFileURL(path.join(BENCH_DIR, 'lib/profile-agent.mjs')).href}` : ''
  const options = [slowdown().NODE_OPTIONS, agent].filter(Boolean).join(' ')
  return {
    ...(options && { NODE_OPTIONS: options }),
    ...(profile && {
      BENCH_PROFILE_DIR: profile.dir,
      BENCH_PROFILE_CELL: profile.cell,
      BENCH_PROFILE_INTERVAL_US: String(profile.intervalUs),
    }),
  }
}

/**
 * `env` with the connection counter preloaded too (servers/connections.mjs, after what NODE_OPTIONS holds): what a CPU
 * window's `{id}.connections` reads (lib/connections.ts)
 */
export const withConnectionCounter = (env: Record<string, string>): Record<string, string> => ({
  ...env,
  NODE_OPTIONS: [env.NODE_OPTIONS, `--import=${pathToFileURL(path.join(BENCH_DIR, 'servers/connections.mjs')).href}`]
    .filter(Boolean)
    .join(' '),
  BENCH_CONNECTIONS_DIR: CONNECTIONS_DIR,
})

/** How a server under test starts: the profiling agent in it, the CLI it runs (`bench:ab`'s variants; the package's) */
/**
 * A server's options: the profiling agent, another build's CLI (`bench:ab`), and the socket's buffers (`socketBuffer`:
 * `--socket-buffer`, `off` for the system's; Mariner's default when not given)
 */
export type ServerOptions = { profile?: ProfileAgent; cli?: string; socketBuffer?: string }

/**
 * Mariner's server under test, started and not waited for: `sail serve --render --proxy <site> --workers <n>` over the
 * bench build (Mariner's scenarios on its port; the startup scenarios on theirs); with `profile`, the profiling agent in
 * every process of it, started and stopped by SIGUSR2
 */
export const spawnCapacityServer = (
  workers: number,
  { port = PORTS.capacity, profile, cli }: ServerOptions & { port?: number } = {},
) =>
  sailServe(
    `sail serve --workers ${workers}${cli && cli !== CLI ? ' (saved build)' : ''}`,
    port,
    ['--render', '--proxy', `http://localhost:${PORTS.site}`, '--workers', String(workers)],
    { SAIL_RENDER_SECRET: RENDER_SECRET, ...profileEnv(profile) },
    cli,
  )

/** Mariner's server under test (spawnCapacityServer), ready once every worker listens and a page came back rendered */
export const capacityServer = async (workers: number, options: ServerOptions = {}) => {
  await site()
  const server = spawnCapacityServer(workers, options)
  const page = answers(PORTS.capacity, '/three', 'data-testid="tides-status"')
  await waitFor(
    server,
    'a rendered page',
    async () => (workers === 1 || server.output().includes(`workers: ${workers}`)) && page(),
  )
  return server
}

/**
 * Mariner behind a backend (scenarios/backends.ts): `sail serve --render --workers <n>` over the bench build, no
 * proxy, on its port and on RENDER_SOCKET (a `-socket` client's calls): the render and page endpoints (the bench's
 * secret), the island runtime and the apps' files; the connection counter preloaded (what the backend's calls open,
 * over either). Ready once every worker listens and answers a file
 */
export const renderServer = async (workers: number, { profile, cli, socketBuffer }: ServerOptions = {}) => {
  const server = sailServe(
    `sail serve --render --workers ${workers}${socketBuffer ? ` --socket-buffer ${socketBuffer}` : ''}` +
      `${cli && cli !== CLI ? ' (saved build)' : ''}`,
    PORTS.render,
    [
      '--render',
      '--workers',
      String(workers),
      '--socket',
      RENDER_SOCKET,
      ...(socketBuffer ? ['--socket-buffer', socketBuffer] : []),
    ],
    { SAIL_RENDER_SECRET: RENDER_SECRET, ...withConnectionCounter(profileEnv(profile)) },
    cli,
  )
  const file = answers(PORTS.render, `${ROOT}/importmap.js`)
  await waitFor(
    server,
    'its files',
    async () => (workers === 1 || server.output().includes(`workers: ${workers}`)) && file(),
  )
  return server
}

/**
 * `sail dev --proxy` on the bench's workspace (the apps' sources, its own Vite caches) in front of the site; its
 * render endpoint too. Ready once a page went through rendered (the first server render of each app takes seconds)
 */
export const devServer = async () => {
  await site()
  const server = start(
    'sail dev --proxy',
    process.execPath,
    [
      CLI,
      'dev',
      '-n',
      APPS.join(','),
      '--port',
      String(PORTS.dev),
      '--rootBase',
      ROOT_BASE,
      '--no-types',
      '--proxy',
      `http://localhost:${PORTS.site}`,
    ],
    {
      cwd: WORKSPACE,
      env: { ...process.env, CI: '1', NO_COLOR: '1', NODE_ENV: undefined, SAIL_SSR: undefined, SAIL_PROXY: undefined },
    },
  )
  const rendered = async () => {
    const answer = await fetchOnce(PORTS.dev, { path: '/three' })
    return APPS.every((app) => answer.body.includes(`data-testid="${app}-status"`))
  }
  await waitFor(server, 'a rendered page', rendered, 120_000)
  return server
}

export type { Server }
