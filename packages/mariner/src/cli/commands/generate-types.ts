import { program, type Command } from 'commander'
import type { GenerateReport } from '../../server/generate-types/events'
import { createSession, wrapUp } from '../prompt/session'
import { configure } from '../steps/configure'
import { onExit } from '../steps/exit'
import { isInteractive } from '../ui'
import { addExamples } from './help'
import { commandEnv, selectionOptions, threadsOption, yesOption, type SelectionOptions } from './options'

export const generate = async (options: SelectionOptions & { threads?: number }, command: Command) => {
  const session = createSession(command, options)
  const env = commandEnv('generate', options.mode)
  const apps = await configure(env, options, session)
  wrapUp(session, command)

  const [{ createGeneratePrinter }, { createTypeGeneratorServer }] = await Promise.all([
    import('../progress/generate'),
    import('../../server/generate-types'),
  ])
  const printer = createGeneratePrinter({ live: isInteractive() })
  const stopOnExit = onExit(() => printer.stop())
  let report: GenerateReport
  try {
    report = await createTypeGeneratorServer({
      ...apps,
      env,
      rootBase: options.rootBase,
      threads: options.threads,
      onEvent: printer.event,
    })
  } catch (error) {
    printer.stop()
    throw error
  } finally {
    stopOnExit()
  }
  printer.finish(report)
  if (!report.ok) process.exitCode = 1
}

const command = program.command('generate').description('Generates microfrontend types')
selectionOptions(command)
threadsOption(command)
yesOption(command)
addExamples(command, [
  ['sail generate --all', '.mariner/mariner.d.ts for every TypeScript navigator'],
  ['sail generate -n app1,shared', 'only these apps'],
]).action(generate)
