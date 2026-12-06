#!/usr/bin/env node
import { program } from 'commander'
import { opensGuidedFlow, unknownCommand } from './args'
import './commands'
import { reportError } from './errors'
import { guidedFlow } from './flow/guided'
import { WORKING_IN } from './messages'
import { exit } from './steps/exit'
import { start } from './steps/start'
import { reserveStdout, ui } from './ui'
import { QUIET_COMMANDS } from './commands/completion'

export const run = async (argv: string[] = process.argv.slice(2)) => {
  const commands = [...program.commands.flatMap((command) => [command.name(), ...command.aliases()]), 'help']
  const unknown = unknownCommand(argv, commands)
  if (unknown) program.error(unknown, { code: 'commander.unknownCommand' })

  try {
    const args = opensGuidedFlow(argv) ? await guidedFlow(program) : argv
    await program.parseAsync(args, { from: 'user' })
  } catch (error) {
    reportError(error)
    process.exit(1)
  }
}

// Before a command runs (not for --help, --version or a usage error): the banner, then the frame. Not
// for shell completion, whose output a shell reads. With --json, stdout is the report's alone from here
program.hook('preAction', (_program, command) => {
  if (QUIET_COMMANDS.has(command.name())) return
  if ((command.opts() as { json?: boolean }).json) reserveStdout()
  start()
  ui.intro(`sail ${command.name()}`, WORKING_IN(process.cwd()))
})

// Ctrl+C: stop every server and worker this process started
process.on('SIGINT', () => {
  exit()
})
