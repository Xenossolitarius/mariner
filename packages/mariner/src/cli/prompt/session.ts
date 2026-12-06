import * as prompts from '@clack/prompts'
import type { Command } from 'commander'
import { CANCELED, NEXT_TIME, YES_TOOK } from '../messages'
import { isInteractive, ui } from '../ui'
import { fromGuidedFlow } from '../flow/handoff'
import { readChoices, saveChoices } from './choices'
import { commandLine, typedValues, type Values } from './command-line'

/**
 * A prompt was canceled (Ctrl+C, Esc): closes the frame and exits with 130, as a shell does after
 * Ctrl+C, so `sail build && deploy` stops there
 */
export const canceled = (): never => {
  prompts.cancel(CANCELED)
  return process.exit(130)
}

const settle = <T>(value: T | typeof prompts.CANCEL_SYMBOL): T => {
  if (prompts.isCancel(value)) return canceled()
  return value
}

export type SessionOptions = {
  /** `--yes`: never prompt, take the remembered choice or the default instead */
  yes?: boolean
  /** Prompts can be shown at all (an interactive terminal); detected when left out */
  interactive?: boolean
  /** The command's choices from the last prompts */
  remembered?: Values
}

/**
 * The prompts of one command run. Every prompt stands for an option: what it chose is recorded under
 * the option's name, so the run ends with the command line that does the same without prompts.
 */
export class Session {
  /** What the prompts (or `--yes`) chose, by option name: `{ fleet: 'shared-vue', port: 3001 }` */
  readonly answers: Values = {}
  /** A prompt was shown */
  asked = false
  /** `--yes` took a remembered choice or a default where a prompt would have asked */
  assumed = false
  readonly yes: boolean
  readonly interactive: boolean
  readonly remembered: Values

  constructor(
    readonly command: string,
    { yes = false, interactive = isInteractive(), remembered = {} }: SessionOptions = {},
  ) {
    this.yes = yes
    this.interactive = interactive
    this.remembered = remembered
  }

  /** Prompts may be shown: an interactive terminal, and no `--yes` */
  get canPrompt() {
    return this.interactive && !this.yes
  }

  /** Records what a prompt chose */
  answer(values: Values) {
    Object.assign(this.answers, values)
  }

  /** Records what `--yes` took instead of asking */
  assume(values: Values) {
    Object.assign(this.answers, values)
    this.assumed = true
  }

  #prompting() {
    if (!this.canPrompt) throw new Error(`sail ${this.command}: a prompt without an interactive terminal`)
    this.asked = true
  }

  async select<T>(options: prompts.SelectOptions<T>): Promise<T> {
    this.#prompting()
    return settle(await prompts.select(options))
  }

  async multiselect<T>(options: prompts.MultiSelectOptions<T>): Promise<T[]> {
    this.#prompting()
    return settle(await prompts.multiselect(options))
  }

  async autocompleteMultiselect<T>(options: prompts.AutocompleteMultiSelectOptions<T>): Promise<T[]> {
    this.#prompting()
    return settle(await prompts.autocompleteMultiselect(options))
  }

  async confirm(options: prompts.ConfirmOptions): Promise<boolean> {
    this.#prompting()
    return settle(await prompts.confirm(options))
  }

  async text(options: prompts.TextOptions): Promise<string> {
    this.#prompting()
    return settle(await prompts.text(options))
  }
}

/** A command's session: `--yes` from its options, its remembered choices */
export const createSession = (command: Command, options: { yes?: boolean }) =>
  new Session(command.name(), { yes: options.yes, remembered: readChoices().commands[command.name()] })

/**
 * After the prompts, before the command's work starts: prints the command line that does the same
 * without prompts (`↳ next time: sail dev -f shared-vue`) and remembers the choices for next time.
 * After `--yes` took remembered choices, prints what it ran. From the guided flow, the line holds its
 * answers (they are the typed arguments) and the command's own. Returns the line, if any.
 */
export const wrapUp = (session: Session, command: Command): string | undefined => {
  const guided = fromGuidedFlow()
  if (!session.asked && !session.assumed && !guided) return undefined
  const line = commandLine(command, { ...typedValues(command), ...session.answers })
  if (session.asked) saveChoices(session.command, session.answers)
  ui.info(session.asked || guided ? NEXT_TIME(line) : YES_TOOK(line))
  return line
}

/** The prompts are over and the command's work starts: `wrapUp`, then the frame closes with what starts */
export const handOver = (session: Session, command: Command, message: string) => {
  wrapUp(session, command)
  ui.outro(message)
}
