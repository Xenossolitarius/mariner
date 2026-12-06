import type { Command } from 'commander'
import { style } from '../ui'

/** Help colors: commander's style hooks, with styleText (plain when stdout is not a color terminal) */
export const helpStyles = {
  styleTitle: (text: string) => style(['bold', 'cyan'], text),
  styleCommandText: (text: string) => style('bold', text),
  styleSubcommandText: (text: string) => style('green', text),
  styleOptionText: (text: string) => style('yellow', text),
  styleArgumentText: (text: string) => style('magenta', text),
}

/** A help section: a title like commander's own, then indented lines */
export const helpSection = (title: string, lines: string[]) =>
  `\n${helpStyles.styleTitle(`${title}:`)}\n${lines.map((line) => `  ${line}`).join('\n')}`

/** An Examples section after a command's help: each command line and what it does */
export const addExamples = (command: Command, examples: [line: string, what: string][]) => {
  const width = Math.max(...examples.map(([line]) => line.length))
  return command.addHelpText(
    'after',
    helpSection(
      'Examples',
      examples.map(([line, what]) => `${style('green', line.padEnd(width))}  ${style('dim', what)}`),
    ),
  )
}
