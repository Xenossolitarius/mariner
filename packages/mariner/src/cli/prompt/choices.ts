import fs from 'node:fs'
import path from 'node:path'
import type { Values } from './command-line'

/**
 * The choices made in the last prompts, per workspace (the directory sail runs in), next to the dev
 * server's other state in `node_modules/.mariner/`. They preselect the prompts and are what `--yes` takes.
 */
export const CHOICES_FILE = path.join('node_modules', '.mariner', 'sail-choices.json')

export type Choices = {
  /** The command the guided flow ran last */
  last?: string
  /** Per command, the option values the prompts chose (`{ fleet: 'shared-vue', port: 3001 }`) */
  commands: Record<string, Values>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The remembered choices; none when the file is missing or unreadable */
export const readChoices = (cwd = process.cwd()): Choices => {
  try {
    const data: unknown = JSON.parse(fs.readFileSync(path.join(cwd, CHOICES_FILE), 'utf8'))
    if (!isRecord(data) || !isRecord(data.commands)) return { commands: {} }
    const commands = Object.fromEntries(Object.entries(data.commands).filter(([, values]) => isRecord(values)))
    return { last: typeof data.last === 'string' ? data.last : undefined, commands: commands as Choices['commands'] }
  } catch {
    return { commands: {} }
  }
}

/** Remembers a command's choices (merged into the ones before; an `undefined` value forgets one) */
export const saveChoices = (command: string, values: Values, { last = false, cwd = process.cwd() } = {}) => {
  const choices = readChoices(cwd)
  choices.commands[command] = { ...choices.commands[command], ...values }
  if (last) choices.last = command
  try {
    const file = path.join(cwd, CHOICES_FILE)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(choices, null, 2)}\n`)
  } catch {
    // Nothing to remember them in (a read-only workspace): the next prompts start from the defaults
  }
}
