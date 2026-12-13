import type { Command } from 'commander'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MARINER_DIR, PREVIEW_DIR } from '../../constants'
import { modeText } from '../../server/serve/socket-mode'
import { urlBase } from '../../server/utils/paths'
import { onBun } from '../../utils/runtime'
import { CliError } from '../errors'
import { EXITING, NO_BUILD, NO_BUILD_HINT, NO_BUILT_NAVIGATORS } from '../messages'
import {
  OPTIONS_UNUSED,
  OVER_SOCKET,
  OVERRIDE_SECRET_UNUSED,
  PROXY_NEEDS_ROOT_BASE,
  RENDER_NO_SECRET,
  RENDER_SECRET_UNUSED,
  SERVE_READY,
  SERVE_STOPPING,
  SOCKET_WORKERS_ON_BUN,
  STARTING_SERVE,
  type WarmSummary,
  WORKER_REPLACED,
  WORKER_RESTART,
  WORKERS_GAVE_UP,
  WORKERS_STOPPING,
} from '../messages/serve'
import { createSession, handOver } from '../prompt/session'
import { fromConfig } from '../settings'
import { onInterrupt } from '../steps/exit'
import { resolvePort } from '../steps/port'
import { socketSettings } from '../steps/socket'
import { ui } from '../ui'
import { ENV } from './options'
import type { ServeOptions } from '../../server/serve'
import type { WarmReport } from '../../server/serve/handler'
import type { ServeCommandOptions } from './serve'

// `sail serve`'s action: a chunk the command loads when it runs, with its messages (`../messages/serve`), so the
// CLI's startup code stays small

export const serve = async (options: ServeCommandOptions, command: Command) => {
  // sail build writes to dist/{rootBase}
  const distDir = path.resolve(options.dist, options.rootBase)
  if (!fs.existsSync(distDir)) throw new CliError(NO_BUILD(path.relative(process.cwd(), distDir) || '.'), NO_BUILD_HINT)
  // The proxy hands the site every path outside the root: the root cannot be the whole site
  if (options.proxy && !options.rootBase) throw new CliError(PROXY_NEEDS_ROOT_BASE)
  const workers = options.workers === 'auto' ? os.availableParallelism() : (options.workers ?? 1)
  if (options.socket !== undefined && workers > 1 && onBun()) throw new CliError(SOCKET_WORKERS_ON_BUN)
  // A site on a Unix socket (`unix:<path>`): its path absolute, checked for this platform. A Unix socket (--socket),
  // claimed with its mode and buffer size: only there, unless a port is given too (the flag, SAIL_PORT or the
  // workspace's config, not the default)
  const { proxy: proxyOrigin, socket } = await socketSettings(options)
  const tcp = !socket || command.getOptionValueSource('port') !== 'default'
  if (!tcp && !['default', 'config'].includes(command.getOptionValueSource('hostname')!)) {
    ui.warn(OPTIONS_UNUSED(['--hostname'], 'the TCP port', '--port as well as --socket'))
  }

  const session = createSession(command, options)
  const port = tcp ? await resolvePort(session, options.port, options.hostname) : undefined

  // A secret signs overrides: from the environment only (a flag would show in the process list)
  const secret = process.env[ENV.overrideSecret] || undefined
  if (secret && !options.overrides) ui.warn(OVERRIDE_SECRET_UNUSED)
  // The render endpoint's secret alike: from the environment only
  const renderSecret = process.env[ENV.renderSecret] || undefined
  if (options.render && !renderSecret) ui.warn(RENDER_NO_SECRET)
  if (renderSecret && !options.render) ui.warn(RENDER_SECRET_UNUSED)
  // The proxy renders with the render service: the timeout is its too
  // (an option the workspace's config sets waits there for a run that uses it: no warning)
  const given = (key: keyof ServeCommandOptions) => options[key] !== undefined && !fromConfig(command, key)
  const renderOnly = [
    ...(given('renderOrigin') ? ['--render-origin'] : []),
    ...(given('renderTimeout') && !options.proxy ? ['--render-timeout'] : []),
  ]
  if (!options.render && renderOnly.length > 0) ui.warn(OPTIONS_UNUSED(renderOnly, 'the render endpoint', '--render'))
  // The render service's: the endpoint's, the proxy's and the preview pages'
  const serviceOnly = [
    ...(given('renderCache') ? ['--render-cache'] : []),
    ...(given('renderThreads') ? ['--render-threads'] : []),
    ...(given('cacheStore') ? ['--cache-store'] : []),
  ]
  if (serviceOnly.length > 0 && !options.render && !options.proxy && !options.preview) {
    ui.warn(OPTIONS_UNUSED(serviceOnly, 'the render service', '--render, --proxy <origin> or --preview'))
  }
  const proxyOnly = [
    ...(given('proxyMode') ? ['--proxy-mode'] : []),
    ...(given('proxyBase') ? ['--proxy-base'] : []),
    ...(options.islandRedirects && given('islandRedirects') ? ['--island-redirects'] : []),
    ...(options.islandActions && given('islandActions') ? ['--island-actions'] : []),
    ...(given('proxyCache') ? ['--proxy-cache'] : []),
  ]
  if (!options.proxy && proxyOnly.length > 0) ui.warn(OPTIONS_UNUSED(proxyOnly, 'the proxy', '--proxy <origin>'))

  // A cache store the processes share behind their render caches and the proxy's page caches (none with both off);
  // render threads get the spec, each its own store
  const { cacheStoreSpec, CacheStoreError, openCacheStore, specText } = await import('../../server/serve/cache-store')
  let storeSpec: ReturnType<typeof cacheStoreSpec> | undefined
  if (options.cacheStore !== undefined) {
    try {
      storeSpec = cacheStoreSpec(options.cacheStore)
    } catch (error) {
      throw new CliError(error instanceof Error ? error.message : String(error))
    }
    const pageCache = Boolean(options.proxy) && options.proxyCache !== false
    if (options.renderCache === false && !pageCache) {
      if (given('cacheStore')) ui.warn(OPTIONS_UNUSED(['--cache-store'], 'the render cache', '--render-cache <size>'))
      storeSpec = undefined
    }
  }
  /** The store made from the spec (a missing package: its message, no stack trace) */
  const openStore = async () => {
    try {
      return await openCacheStore(storeSpec!)
    } catch (error) {
      if (error instanceof CacheStoreError) throw new CliError(error.message)
      throw error
    }
  }

  handOver(session, command, STARTING_SERVE)
  const serveOptions: ServeOptions = {
    distDir,
    rootBase: options.rootBase,
    ...(port !== undefined && { port }),
    hostname: options.hostname,
    ...(socket && { socket }),
    preview: options.preview,
    overrides: options.overrides === true,
    overrideSecret: secret,
    releaseIndex: options.releaseIndex === true,
    ...(options.render && {
      render: {
        ...(options.renderOrigin !== undefined && { origin: options.renderOrigin }),
        ...(options.renderTimeout !== undefined && { timeout: options.renderTimeout }),
        ...(renderSecret && { secret: renderSecret }),
      },
    }),
    ...(options.proxy && {
      proxy: {
        origin: proxyOrigin || options.proxy,
        ...(options.proxyMode && { mode: options.proxyMode }),
        ...(options.proxyBase !== undefined && { base: options.proxyBase }),
        ...(options.islandRedirects && { islandRedirects: true }),
        ...(options.islandActions && { islandActions: true }),
        ...(options.proxyCache !== undefined && {
          cache: options.proxyCache === false ? false : { maxSize: options.proxyCache },
        }),
        ...(options.renderTimeout !== undefined && { timeout: options.renderTimeout }),
      },
    }),
    ...(options.warm && { warm: options.warm }),
    ...(options.renderCache !== undefined && {
      renderCache: options.renderCache === false ? false : { maxSize: options.renderCache },
    }),
    ...(options.renderThreads !== undefined && { renderThreads: options.renderThreads }),
    ...(storeSpec && { cacheStore: options.cacheStore }),
  }
  // The serve server loads only when it starts: the fetch handler behind node:http (no Vite: a built cargo.mjs
  // runs with import())
  const { createServeServer, listening, loadAppBundles, stopServer } = await import('../../server/serve')
  let bundles: ReturnType<typeof loadAppBundles>
  let warm: WarmSummary
  if (workers > 1) {
    // node:cluster: the workers each run the whole server on the port; this process watches them. Each makes its own
    // store from the spec: made here once first, so a missing package is said before any worker starts
    if (storeSpec) await (await openStore()).dispose()
    const { serveCluster } = await import('../../server/serve/cluster')
    bundles = loadAppBundles(distDir)
    const cluster = await serveCluster(serveOptions, {
      workers,
      events: {
        restart: ({ pid, code, signal, delay }) => ui.warn(WORKER_RESTART(pid, signal ?? code, delay)),
        replaced: (pid, report) => ui.info(WORKER_REPLACED(pid, report.ms)),
        gaveUp: (deaths) => ui.error(WORKERS_GAVE_UP(deaths)),
      },
    }).catch((error: unknown) => {
      throw new CliError(error instanceof Error ? error.message : String(error))
    })
    // Ctrl+C (the first) and SIGTERM stop the workers gracefully, then this process
    let stopping = false
    const stop = () => {
      if (stopping) return
      stopping = true
      ui.info(WORKERS_STOPPING(cluster.pids().length))
      void cluster.stop()
    }
    onInterrupt(stop)
    process.once('SIGTERM', stop)
    void cluster.done.then((code) => {
      console.log(EXITING)
      process.exit(code)
    })
    warm = summary(cluster.warm)
  } else {
    // It listens at once: /ready answers 503 `warming` until the handler warmed
    const store = storeSpec ? await openStore() : undefined
    const { servers, bundles: served, handler } = createServeServer(serveOptions, { ...(store && { store }) })
    await listening(servers).catch((error: unknown) => {
      // The port taken: the socket closed too (its file removed)
      for (const server of servers) if (server.listening) server.close()
      throw error
    })
    bundles = served
    // Ctrl+C (the first) and SIGTERM: /ready says `stopping`, the requests being answered finish, then it exits
    let stopping = false
    const stop = () => {
      if (stopping) return
      stopping = true
      ui.info(SERVE_STOPPING)
      void stopServer(servers, handler).then(() => {
        console.log(EXITING)
        process.exit(0)
      })
    }
    onInterrupt(stop)
    process.once('SIGTERM', stop)
    warm = summary([await handler.warmed])
  }

  if (bundles.length === 0) ui.warn(NO_BUILT_NAVIGATORS(distDir))
  const root = urlBase(options.rootBase)
  // Over the socket alone a URL's host is any name: localhost, as curl --unix-socket asks
  const url = port !== undefined ? `http://${options.hostname}:${port}` : `unix:${socket!.path}`
  const httpUrl = port !== undefined ? url : 'http://localhost'
  const endpoint = `${httpUrl}${root}/${MARINER_DIR}/render`
  console.log(
    SERVE_READY(
      url,
      bundles.map((bundle) => `${root}/${bundle.name}/navigator.js`),
      options.preview ? `${httpUrl}${root}/${PREVIEW_DIR}` : undefined,
      options.overrides ? (secret ? 'signed' : 'on') : undefined,
      options.render
        ? { endpoint: port !== undefined ? endpoint : OVER_SOCKET(endpoint, socket!.path), secret: !!renderSecret }
        : undefined,
      proxyOrigin ? { origin: proxyOrigin, mode: options.proxyMode ?? 'buffered', root } : undefined,
      workers > 1 ? workers : undefined,
      {
        ...(port !== undefined && {
          health: `${url}${root}/${MARINER_DIR}/health`,
          ready: `${url}${root}/${MARINER_DIR}/ready`,
        }),
        warm,
      },
      socket ? { path: socket.path, mode: modeText(socket.mode), root, alone: port === undefined } : undefined,
      storeSpec ? { spec: specText(storeSpec), kept: storeKeeps(options) } : undefined,
    ),
  )
}

/** What the cache store keeps: the render caches' renders, the proxy's pages, or both */
const storeKeeps = (options: ServeCommandOptions) => {
  const pages = Boolean(options.proxy) && options.proxyCache !== false
  if (options.renderCache === false) return 'pages'
  return pages ? 'renders and pages' : 'renders'
}

/** The workers' warming as one: the slowest's time, the most each imported, each failure once */
const summary = (reports: WarmReport[]): WarmSummary => {
  const failures = new Map<string, WarmReport['failures'][number]>()
  for (const report of reports) {
    for (const failure of report.failures) failures.set(`${failure.app}\0${failure.what}\0${failure.error}`, failure)
  }
  const most = (key: 'ms' | 'cargo' | 'modules' | 'rendered') => Math.max(0, ...reports.map((report) => report[key]))
  return {
    level: reports[0]?.level ?? 'modules',
    ms: most('ms'),
    cargo: most('cargo'),
    modules: most('modules'),
    rendered: most('rendered'),
    failures: [...failures.values()],
  }
}
