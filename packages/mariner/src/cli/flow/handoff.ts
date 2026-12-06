import type { Command } from 'commander'

let guided = false

/**
 * Plain `sail` handed over to the command it asked for: the command runs in the guided flow's frame (no
 * second intro), and prints the command line that does it all once every question is answered
 */
export const handOff = () => {
  guided = true
}

/** The command runs from the guided flow */
export const fromGuidedFlow = () => guided

/** Forgets the hand-over (tests) */
export const resetHandOff = () => {
  guided = false
}

/**
 * The command can ask questions of its own (every such command has `--yes`): it prints the command line
 * where its prompts end (`wrapUp`, `sail create`'s summary). The others have had every answer from the
 * guided flow when they start
 */
export const asksItself = (command: Command) => command.options.some((option) => option.long === '--yes')
