import { Argument, program } from 'commander'
import { addExamples } from './help'

/** The shells `sail completion` writes a script for */
export const SHELLS = ['zsh', 'bash', 'fish', 'powershell'] as const

export type Shell = (typeof SHELLS)[number]

/** The command the completion scripts call on Tab: `sail complete -- <words typed>` (tab's protocol) */
export const COMPLETE_COMMAND = 'complete'

/** Commands whose output a shell reads: no banner, no frame */
export const QUIET_COMMANDS = new Set(['completion', COMPLETE_COMMAND])

// @bomb.sh/tab is loaded only here, as a chunk of its own: no other command pays for it
const loadCompletion = () => import('../completion/tab')

program
  .command('completion')
  .description('Print the shell completion script: commands, options, app, fleet and mode names')
  .addArgument(new Argument('<shell>', 'the shell').choices(SHELLS))
  .action(async (shell: Shell) => (await loadCompletion()).printScript(shell))
addExamples(program.commands.at(-1)!, [
  ['source <(sail completion zsh)', 'zsh, in ~/.zshrc'],
  ['source <(sail completion bash)', 'bash, in ~/.bashrc'],
  ['sail completion fish > ~/.config/fish/completions/sail.fish', 'fish'],
  ['sail completion powershell | Out-String | Invoke-Expression', 'PowerShell, in $PROFILE'],
])

program
  .command(COMPLETE_COMMAND, { hidden: true })
  .description('Completions for the words typed (what the completion scripts call)')
  .argument('[words...]')
  .allowUnknownOption()
  .action(async (words: string[]) => (await loadCompletion()).completeHere(program, words))
