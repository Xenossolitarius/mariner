import type { Command } from 'commander'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MARINER_DIR, PREVIEW_DIR } from '../../constants'
import { urlBase } from '../../server/utils/paths'
import { CliError } from '../errors'
import { EXITING, NO_BUILD, NO_BUILD_HINT, NO_BUILT_NAVIGATORS } from '../messages'
import {
  OPTIONS_UNUSED,
  OVERRIDE_SECRET_UNUSED,
  PROXY_NEEDS_ROOT_BASE,
  RENDER_NO_SECRET,
  RENDER_SECRET_UNUSED,
  SERVE_READY,
  SERVE_STOPPING,
  STARTING_SERVE,
  type WarmSummary,
  WORKER_REPLACED,
  WORKER_RESTART,
  WORKERS_GAVE_UP,
  WORKERS_STOPPING,
} from '../messages/serve'
import { createSession, handOver } from '../prompt/session'
import { onInterrupt } from '../steps/exit'
import { resolvePort } from '../steps/port'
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

  const session = createSession(command, options)
  const port = await resolvePort(session, options.port, options.hostname)

  // A secret signs overrides: from the environment only (a flag would show in the process list)
  const secret = process.env[ENV.overrideSecret] || undefined
  if (secret && !options.overrides) ui.warn(OVERRIDE_SECRET_UNUSED)
  // The render endpoint's secret alike: from the environment only
  const renderSecret = process.env[ENV.renderSecret] || undefined
  if (options.render && !renderSecret) ui.warn(RENDER_NO_SECRET)
  if (renderSecret && !options.render) ui.warn(RENDER_SECRET_UNUSED)
  // The proxy renders with the render service: the timeout is its too
  const renderOnly = [
    ...(options.renderOrigin !== undefined ? ['--render-origin'] : []),
    ...(options.renderTimeout !== undefined && !options.proxy ? ['--render-timeout'] : []),
  ]
  if (!options.render && renderOnly.length > 0) ui.warn(OPTIONS_UNUSED(renderOnly, 'the render endpoint', '--render'))
  // The render service's: the endpoint's, the proxy's and the preview pages'
  const serviceOnly = [
    ...(options.renderCache !== undefined ? ['--render-cache'] : []),
    ...(options.renderThreads !== undefined ? ['--render-threads'] : []),
  ]
  if (serviceOnly.length > 0 && !options.render && !options.proxy && !options.preview) {
    ui.warn(OPTIONS_UNUSED(serviceOnly, 'the render service', '--render, --proxy <origin> or --preview'))
  }
  const proxyOnly = [
    ...(options.proxyMode !== undefined ? ['--proxy-mode'] : []),
    ...(options.proxyBase !== undefined ? ['--proxy-base'] : []),
    ...(options.proxyCache !== undefined ? ['--proxy-cache'] : []),
  ]
  if (!options.proxy && proxyOnly.length > 0) ui.warn(OPTIONS_UNUSED(proxyOnly, 'the proxy', '--proxy <origin>'))

  handOver(session, command, STARTING_SERVE)
  const serveOptions: ServeOptions = {
    distDir,
    rootBase: options.rootBase,
    port,
    hostname: options.hostname,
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
        origin: options.proxy,
        ...(options.proxyMode && { mode: options.proxyMode }),
        ...(options.proxyBase !== undefined && { base: options.proxyBase }),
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
  }
  const workers = options.workers === 'auto' ? os.availableParallelism() : (options.workers ?? 1)
  // The serve server loads only when it starts: the fetch handler behind node:http (no Vite: a built cargo.mjs
  // runs with import())
  const { createServeServer, loadAppBundles, stopServer } = await import('../../server/serve')
  let bundles: ReturnType<typeof loadAppBundles>
  let warm: WarmSummary
  if (workers > 1) {
    // node:cluster: the workers each run the whole server on the port; this process watches them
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
    const { server, bundles: served, handler } = createServeServer(serveOptions)
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve)
      server.once('error', reject)
    })
    bundles = served
    // Ctrl+C (the first) and SIGTERM: /ready says `stopping`, the requests being answered finish, then it exits
    let stopping = false
    const stop = () => {
      if (stopping) return
      stopping = true
      ui.info(SERVE_STOPPING)
      void stopServer(server, handler).then(() => {
        console.log(EXITING)
        process.exit(0)
      })
    }
    onInterrupt(stop)
    process.once('SIGTERM', stop)
    warm = summary([await handler.warmed])
  }

  if (bundles.length === 0) ui.warn(NO_BUILT_NAVIGATORS(distDir))
  const url = `http://${options.hostname}:${port}`
  console.log(
    SERVE_READY(
      url,
      bundles.map((bundle) => `${urlBase(options.rootBase)}/${bundle.name}/navigator.js`),
      options.preview ? `${url}${urlBase(options.rootBase)}/${PREVIEW_DIR}` : undefined,
      options.overrides ? (secret ? 'signed' : 'on') : undefined,
      options.render
        ? { endpoint: `${url}${urlBase(options.rootBase)}/${MARINER_DIR}/render`, secret: !!renderSecret }
        : undefined,
      options.proxy
        ? { origin: options.proxy, mode: options.proxyMode ?? 'buffered', root: urlBase(options.rootBase) }
        : undefined,
      workers > 1 ? workers : undefined,
      {
        health: `${url}${urlBase(options.rootBase)}/${MARINER_DIR}/health`,
        ready: `${url}${urlBase(options.rootBase)}/${MARINER_DIR}/ready`,
        warm,
      },
    ),
  )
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
