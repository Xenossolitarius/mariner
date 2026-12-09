import { program, type Command } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import { MARINER_DIR, PREVIEW_DIR } from '../../constants'
import { urlBase } from '../../server/utils/paths'
import { CliError } from '../errors'
import {
  NO_BUILD,
  NO_BUILD_HINT,
  NO_BUILT_NAVIGATORS,
  OVERRIDE_SECRET_UNUSED,
  RENDER_NO_SECRET,
  RENDER_OPTIONS_UNUSED,
  RENDER_SECRET_UNUSED,
  SERVE_READY,
  STARTING_SERVE,
} from '../messages'
import { createSession, handOver } from '../prompt/session'
import { resolvePort } from '../steps/port'
import { ui } from '../ui'
import { addExamples } from './help'
import { distOption, ENV, hostnameOption, portOption, renderOptions, rootBaseDefaultOption, yesOption } from './options'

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
  /** `--render-timeout <ms>`: how long a call may take (default 3000) */
  renderTimeout?: number
  yes?: true
}

export const serve = async (options: ServeCommandOptions, command: Command) => {
  // sail build writes to dist/{rootBase}
  const distDir = path.resolve(options.dist, options.rootBase)
  if (!fs.existsSync(distDir)) throw new CliError(NO_BUILD(path.relative(process.cwd(), distDir) || '.'), NO_BUILD_HINT)

  const session = createSession(command, options)
  const port = await resolvePort(session, options.port, options.hostname)

  // A secret signs overrides: from the environment only (a flag would show in the process list)
  const secret = process.env[ENV.overrideSecret] || undefined
  if (secret && !options.overrides) ui.warn(OVERRIDE_SECRET_UNUSED)
  // The render endpoint's secret alike: from the environment only
  const renderSecret = process.env[ENV.renderSecret] || undefined
  if (options.render && !renderSecret) ui.warn(RENDER_NO_SECRET)
  if (renderSecret && !options.render) ui.warn(RENDER_SECRET_UNUSED)
  const renderOnly = [
    ...(options.renderOrigin !== undefined ? ['--render-origin'] : []),
    ...(options.renderTimeout !== undefined ? ['--render-timeout'] : []),
  ]
  if (!options.render && renderOnly.length > 0) ui.warn(RENDER_OPTIONS_UNUSED(renderOnly))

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
    ),
  )
}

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
yesOption(command)
addExamples(command, [
  ['sail serve', 'dist/ on http://localhost:3000'],
  ['sail serve --preview', 'with a preview page per app, in mariner.host.html when there is one'],
  ['sail serve -p 4200 --dist ./build-output', 'another port and directory'],
  ['sail serve --rootBase mfe', 'a build made with --rootBase mfe'],
  ['sail serve --overrides', 'testers pick releases (a staging server)'],
  [`${ENV.overrideSecret}=… sail serve --overrides`, 'only signed overrides (sail releases sign)'],
  ['sail serve --release-index', 'sail check --against <url> sees canaries and releases'],
  [`${ENV.renderSecret}=… sail serve --render`, 'the render service for a backend (server rendering, experimental)'],
]).action(serve)
