import type { Command } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import { MARINER_DIR, PREVIEW_DIR } from '../../constants'
import { urlBase } from '../../server/utils/paths'
import { CliError } from '../errors'
import { NO_BUILD, NO_BUILD_HINT, NO_BUILT_NAVIGATORS } from '../messages'
import {
  OPTIONS_UNUSED,
  OVERRIDE_SECRET_UNUSED,
  PROXY_NEEDS_ROOT_BASE,
  RENDER_NO_SECRET,
  RENDER_SECRET_UNUSED,
  SERVE_READY,
  STARTING_SERVE,
} from '../messages/serve'
import { createSession, handOver } from '../prompt/session'
import { resolvePort } from '../steps/port'
import { ui } from '../ui'
import { ENV } from './options'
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
  const proxyOnly = [
    ...(options.proxyMode !== undefined ? ['--proxy-mode'] : []),
    ...(options.proxyBase !== undefined ? ['--proxy-base'] : []),
  ]
  if (!options.proxy && proxyOnly.length > 0) ui.warn(OPTIONS_UNUSED(proxyOnly, 'the proxy', '--proxy <origin>'))

  handOver(session, command, STARTING_SERVE)
  // The serve server loads only when it starts: the fetch handler behind node:http (no Vite: a built cargo.mjs
  // runs with import())
  const { createServeServer } = await import('../../server/serve')
  const { server, bundles } = createServeServer({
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
        ...(options.renderTimeout !== undefined && { timeout: options.renderTimeout }),
      },
    }),
  })
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
  })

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
    ),
  )
}
