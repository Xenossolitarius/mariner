import { box, intro as clackIntro, log, outro as clackOutro, spinner, type BoxOptions } from '@clack/prompts'
import { Writable } from 'node:stream'
import { style, styleErr } from './style'
import { isInteractive } from './terminal'

/** The terminal's width: 80 when stdout is not a terminal, or one that reports no size (0 columns) */
export const terminalColumns = (stream: { columns?: number } = process.stdout) => stream.columns || 80

/**
 * clack's `box`, rendered to a string instead of stdout, so messages stay strings. `width` is the
 * terminal's (80 when it is not one); the box fits its content up to that.
 */
export const renderBox = (content: string, title = '', options: Omit<BoxOptions, 'output'> = {}): string => {
  let text = ''
  const output = new Writable({
    decodeStrings: false,
    write(chunk: string | Buffer, _encoding, callback) {
      text += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      callback()
    },
  })
  Object.assign(output, { columns: terminalColumns() })
  box(content, title, { withGuide: false, width: 'auto', ...options, output })
  return text.replace(/\n$/, '')
}

// Whether clack's frame (┌ … └) is open: intro opened it, outro closes it
let framed = false

/**
 * What the CLI prints. In an interactive terminal: clack's frame, symbols and colors. Otherwise plain
 * lines (warnings and errors on stderr), without decoration: logs and CI output stay readable.
 */
export const ui = {
  /** Opens the frame: `┌  sail dev  Working in: …`; a plain `sail dev · Working in: …` line otherwise */
  intro(title: string, detail?: string) {
    if (!isInteractive()) {
      console.log(detail ? `${title} · ${detail}` : title)
      return
    }
    clackIntro(`${style('inverse', ` ${title} `)}${detail ? `  ${style('dim', detail)}` : ''}`)
    framed = true
  },
  /** Closes the frame (`└  message`), or prints the message */
  outro(message: string) {
    if (!isInteractive()) {
      console.log(message)
      return
    }
    if (framed) clackOutro(message)
    else log.step(message)
    framed = false
  },
  info(message: string) {
    if (isInteractive()) log.info(message)
    else console.log(message)
  },
  step(message: string) {
    if (isInteractive()) log.step(message)
    else console.log(message)
  },
  success(message: string) {
    if (isInteractive()) log.success(message)
    else console.log(message)
  },
  warn(message: string) {
    if (isInteractive()) log.warn(message)
    else console.warn(styleErr('yellow', `Warning: ${message}`))
  },
  /** An error, and what to run next */
  error(message: string, hint?: string) {
    if (isInteractive()) {
      log.error(hint ? `${message}\n${style('dim', hint)}` : message)
      return
    }
    console.error(styleErr(['red', 'bold'], `Error: ${message}`))
    if (hint) console.error(hint)
  },
}

export type Spinner = {
  start(message: string): void
  /** Done: the spinner line becomes the message */
  stop(message: string): void
  error(message: string): void
  /** Removes the spinner line, for an error reported on its own */
  clear(): void
}

/** clack's spinner in an interactive terminal; otherwise only the outcome, as one plain line */
export const createSpinner = (): Spinner => {
  if (!isInteractive()) {
    return {
      start: () => {},
      stop: (message) => console.log(message),
      error: (message) => console.error(styleErr('red', message)),
      clear: () => {},
    }
  }
  const clackSpinner = spinner()
  return {
    start: (message) => clackSpinner.start(message),
    stop: (message) => clackSpinner.stop(message),
    error: (message) => clackSpinner.error(message),
    clear: () => clackSpinner.clear(),
  }
}
