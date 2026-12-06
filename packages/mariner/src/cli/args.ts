import { suggest } from './prompt/suggest'
import { isInteractive } from './ui'

/**
 * Plain `sail`, without any argument, in an interactive terminal: the guided flow picks the command.
 * Anything else runs as typed, and plain `sail` without a terminal (or in CI) runs dev, as before.
 */
export const opensGuidedFlow = (argv: readonly string[], interactive = isInteractive()) =>
  argv.length === 0 && interactive

/**
 * A first argument that is neither an option nor a command (`sail biuld`). With dev as the default
 * command, commander would pass it to dev and report "too many arguments"; this names the command it
 * probably meant instead.
 */
export const unknownCommand = (argv: readonly string[], commands: readonly string[]) => {
  const [first] = argv
  if (first === undefined || first.startsWith('-') || commands.includes(first)) return undefined
  const [closest] = suggest(first, commands)
  return `error: unknown command '${first}'${closest ? `\n(Did you mean ${closest}?)` : ''}`
}
