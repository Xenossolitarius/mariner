import { program } from 'commander'
import { selectionOptions, threadsOption, type SelectionOptions } from './options'
import { GENERATING_TYPES } from '../messages'
import { configure } from '../steps/configure'
import { createTypeGeneratorServer } from '../../server/generate-types'

threadsOption(selectionOptions(program.command('generate')))
  .description('Generates microfrontend types')
  .action(async (options: SelectionOptions & { threads?: number }) => {
    const env = { command: 'serve', mode: options.mode ?? 'development' } as const
    const apps = await configure(env, options)

    console.log(GENERATING_TYPES)
    await createTypeGeneratorServer({ ...apps, env, rootBase: options.rootBase, threads: options.threads })
  })
