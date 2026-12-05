import { program } from 'commander'
import path from 'node:path'
import { STARTING_SERVE, SERVE_READY } from '../messages'
import { createServeServer } from '../../server/serve'
import { urlBase } from '../../server/utils/paths'
import { normalizeRootBase, portOption } from './options'

portOption(program.command('serve').description('Serve built Micro Frontends with server-side cargo'), 3000)
  .option('-h, --hostname <hostname>', 'Hostname', 'localhost')
  .option('-b, --rootBase <base>', 'Base path for serving', normalizeRootBase, '')
  .option('--dist <dir>', 'Dist directory', 'dist')
  .action((options: { port: number; hostname: string; rootBase: string; dist: string }) => {
    console.log(STARTING_SERVE)

    // sail build writes to dist/{rootBase}
    const distDir = path.resolve(options.dist, options.rootBase)
    const { bundles } = createServeServer({
      distDir,
      rootBase: options.rootBase,
      port: options.port,
      hostname: options.hostname,
    })

    const url = `http://${options.hostname}:${options.port}`
    console.log(
      SERVE_READY(
        url,
        bundles.map((bundle) => `${urlBase(options.rootBase)}/${bundle.name}/navigator.js`),
      ),
    )
  })
