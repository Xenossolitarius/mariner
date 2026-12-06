import { styleText } from 'node:util'

export type Format = Parameters<typeof styleText>[0]

/**
 * `styleText` for the stream the text goes to: plain when it is not a color terminal, and as `NO_COLOR`,
 * `FORCE_COLOR` and `NODE_DISABLE_COLORS` say
 */
export const style = (format: Format, text: string, stream: NodeJS.WritableStream = process.stdout) =>
  styleText(format, text, { stream })

/** For stderr: errors and warnings */
export const styleErr = (format: Format, text: string) => style(format, text, process.stderr)

/** Whether text styled for the stream keeps its colors: a color terminal, as `NO_COLOR` and `FORCE_COLOR` say */
export const hasColors = (stream: NodeJS.WritableStream = process.stdout) => style('red', 'x', stream) !== 'x'

/** Colors of the labels in the dev console: never red or yellow, which mark errors and warnings */
export const LABEL_COLORS = [
  'cyan',
  'magenta',
  'green',
  'blue',
  'cyanBright',
  'magentaBright',
  'greenBright',
  'blueBright',
] as const satisfies Format[]

export type LabelColor = (typeof LABEL_COLORS)[number]

/** A name's label color: the same in every run, whatever else runs (a hash of the name picks it) */
export const labelColor = (name: string): LabelColor => {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return LABEL_COLORS[hash % LABEL_COLORS.length]
}
