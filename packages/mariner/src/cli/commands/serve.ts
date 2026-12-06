import { program, type Command } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import { createServeServer } from '../../server/serve'
import { urlBase } from '../../server/utils/paths'
import { CliError } from '../errors'
import { NO_BUILD, NO_BUILD_HINT, NO_BUILT_NAVIGATORS, SERVE_READY, STARTING_SERVE } from '../messages'
import { createSession, handOver } from '../prompt/session'
import { resolvePort } from '../steps/port'
import { ui } from '../ui'
import { addExamples } from './help'
import { distOption, hostnameOption, portOption, rootBaseDefaultOption, yesOption } from './options'

export type ServeCommandOptions = { port: number; hostname: string; rootBase: string; dist: string; yes?: true }

export const serve = async (options: ServeCommandOptions, command: Command) => {
  // sail build writes to dist/{rootBase}
  const distDir = path.resolve(options.dist, options.rootBase)
  if (!fs.existsSync(distDir)) throw new CliError(NO_BUILD(path.relative(process.cwd(), distDir) || '.'), NO_BUILD_HINT)

  const session = createSession(command, options)
  const port = await resolvePort(session, options.port, options.hostname)

  handOver(session, command, STARTING_SERVE)
  const { server, bundles } = createServeServer({
    distDir,
    rootBase: options.rootBase,
    port,
    hostname: options.hostname,
  })
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
  })

  if (bundles.length === 0) ui.warn(NO_BUILT_NAVIGATORS(distDir))
  console.log(
    SERVE_READY(
      `http://${options.hostname}:${port}`,
      bundles.map((bundle) => `${urlBase(options.rootBase)}/${bundle.name}/navigator.js`),
    ),
  )
}

const command = program.command('serve').description('Serve built Micro Frontends with server-side cargo')
portOption(command, 3000)
hostnameOption(command, 'localhost')
rootBaseDefaultOption(command, 'Base path for serving')
distOption(command)
yesOption(command)
addExamples(command, [
  ['sail serve', 'dist/ on http://localhost:3000'],
  ['sail serve -p 4200 --dist ./build-output', 'another port and directory'],
  ['sail serve --rootBase mfe', 'a build made with --rootBase mfe'],
]).action(serve)
