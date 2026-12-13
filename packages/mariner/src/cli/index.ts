#!/usr/bin/env node
import { program, type Command } from 'commander'
import { opensGuidedFlow, unknownCommand } from './args'
import './commands'
import { reportError } from './errors'
import { asksItself, fromGuidedFlow } from './flow/handoff'
import { NEXT_TIME, WORKING_IN } from './messages'
import { commandLine, typedValues } from './prompt/command-line'
import { applySettings } from './settings'
import { exit } from './steps/exit'
import { start } from './steps/start'
import { reserveStdout, ui } from './ui'
import { QUIET_COMMANDS } from './commands/completion'
import { isServeWorker } from '../server/serve/cluster-env'

export const run = async (argv: string[] = process.argv.slice(2)) => {
  // A worker `sail serve --workers` forked: no command, the server its primary sends
  if (isServeWorker()) {
    await (await import('../server/serve/cluster')).runServeWorker()
    return
  }
  const commands = [...program.commands.flatMap((command) => [command.name(), ...command.aliases()]), 'help']
  const unknown = unknownCommand(argv, commands)
  if (unknown) program.error(unknown, { code: 'commander.unknownCommand' })

  try {
    // Its questions are code of their own: only plain `sail` in a terminal loads it
    const args = opensGuidedFlow(argv) ? await (await import('./flow/guided')).guidedFlow(program) : argv
    await program.parseAsync(args, { from: 'user' })
  } catch (error) {
    reportError(error)
    process.exit(1)
  }
}

/**
 * Before a command runs (not for --help, --version or a usage error): the banner, then the frame. Not
 * for shell completion, whose output a shell reads. With --json, stdout is the report's alone from here.
 * From the guided flow, the frame is open already: a command that asks nothing more prints its command
 * line now; one that can ask prints it where its questions end
 */
/** `releases sign`: a subcommand with the commands above it */
const commandPath = (command: Command): string =>
  command.parent?.parent ? `${commandPath(command.parent)} ${command.name()}` : command.name()

export const beforeCommand = (command: Command) => {
  if (QUIET_COMMANDS.has(command.name())) return
  if ((command.opts() as { json?: boolean }).json) reserveStdout()
  if (fromGuidedFlow()) {
    if (!asksItself(command)) ui.info(NEXT_TIME(commandLine(command, typedValues(command))))
    return
  }
  start()
  ui.intro(`sail ${commandPath(command)}`, WORKING_IN(process.cwd()))
}

program.hook('preAction', async (_program, command) => {
  beforeCommand(command)
  // Its options from the workspace's config (not for a shell's completion)
  if (!QUIET_COMMANDS.has(command.name())) await applySettings(command)
})

// Ctrl+C: stop every server and worker this process started (a worker of `sail serve --workers` leaves it to its
// primary)
if (!isServeWorker())
  process.on('SIGINT', () => {
    exit()
  })
