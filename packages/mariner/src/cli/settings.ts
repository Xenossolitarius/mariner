import { type Command, InvalidArgumentError, Option } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import type { FleetUserConfig } from '../config/fleet'
import { FLEET_FILES } from '../constants'
import type { Workspace } from '../setup/workspace'
import { ENV } from './commands/options'
import { CliError } from './errors'
import type { Values } from './prompt/command-line'

/*
 * The commands' options from the workspace's config (`fleet.config.ts`, `.js`, `.json`): a flag wins, then its
 * environment variable, then the file, then the option's default. The file is read only when there is one, by a chunk
 * of its own.
 */

/** The keys at the top of the file that are options, of every command that has them */
const COMMON = ['rootBase', 'dist', 'publicUrl', 'prerenderBase', 'threads'] as const

/** What selects the apps: given on the command line or by a variable, it replaces the file's whole */
const SELECTION = ['fleet', 'all', 'navigator']

/** The workspace's config, or undefined without one (the common case: nothing is loaded) */
export const workspaceConfig = async (): Promise<Workspace | undefined> =>
  FLEET_FILES.some((file) => fs.existsSync(path.resolve(file)))
    ? (await import('../setup/workspace')).readWorkspace()
    : undefined

/** What the file sets for a command, by option name, as written */
export const settingsFor = (name: string, config: FleetUserConfig): Values => {
  const common = Object.fromEntries(COMMON.map((key) => [key, config[key]]))
  const sections: Record<string, Values | undefined> = {
    dev: config.dev,
    build: config.build,
    serve: config.serve,
    // It looks at the port `sail dev` takes
    doctor: config.dev && { port: config.dev.port, hostname: config.dev.hostname },
  }
  return Object.fromEntries(Object.entries({ ...common, ...sections[name] }).filter(([, value]) => value !== undefined))
}

const optionsOf = (command: Command, key: string) => command.options.filter((option) => option.attributeName() === key)

const takesValue = (option: Option) => option.required || option.optional

/** A value of the file as the option gives it: through the parser its flag's text goes through, so both allow the same */
const parsed = (command: Command, key: string, value: unknown, file: string): unknown => {
  const valued = optionsOf(command, key).find(takesValue)
  // An on/off flag, or `release: false` (`--no-release`)
  if (!valued || (key === 'release' && value === false)) return value
  const text = String(value)
  if (!valued.parseArg) return text
  try {
    return valued.parseArg(text, undefined)
  } catch (error) {
    if (!(error instanceof InvalidArgumentError)) throw error
    const name = (COMMON as readonly string[]).includes(key) ? key : `${command.name()}.${key}`
    throw new CliError(`${file}: "${name}": ${error.message}`, SETTINGS_HINT)
  }
}

export const SETTINGS_HINT = 'sail doctor lists the settings and where each comes from'

const isSet = (command: Command, key: string) =>
  !['default', undefined].includes(command.getOptionValueSource(key)) ||
  // `--no-ssr` is a flag alone: commander reads no variable for it
  (key === 'ssr' && process.env[ENV.ssr] !== undefined)

/** Whether the file set the option's value (`config`), not the command line or a variable */
export const fromConfig = (command: Command, key: string) => command.getOptionValueSource(key) === 'config'

const applied = new WeakMap<Command, Values>()

/** What the file set for a command's options, parsed: the values `sail` takes without a flag or a variable */
export const configured = (command: Command): Values => applied.get(command) ?? {}

/** The file's values for a command, parsed, for the options it has */
export const readSettings = (command: Command, { config, file = '' }: Workspace): Values => {
  if (!config) return {}
  const values: Values = {}
  for (const [key, value] of Object.entries(settingsFor(command.name(), config))) {
    if (optionsOf(command, key).length > 0) values[key] = parsed(command, key, value, file)
  }
  applied.set(command, values)
  return values
}

/** The flags with a value that a `--no-…` turns off, where the file (or a variable) gives one */
const TURNED_OFF = ['proxy', 'socket', 'open', 'cacheStore', 'publicUrl']

const typedOff = new WeakMap<Command, string[]>()

/** The {@link TURNED_OFF} options the command line turned off (`--no-proxy`): their value is none, as if never given */
export const turnedOff = (command: Command) => typedOff.get(command) ?? []

/**
 * Sets the command's options the file has a value for, unless the command line or a variable gave one. A problem of the
 * file stops the command; not `sail doctor`, which reports it
 */
export const applySettings = async (command: Command) => {
  const off = TURNED_OFF.filter((key) => command.getOptionValue(key) === false)
  for (const key of off) command.setOptionValueWithSource(key, undefined, 'cli')
  typedOff.set(command, off)
  const workspace = await workspaceConfig()
  if (!workspace) return
  if (workspace.stops) {
    if (command.name() === 'doctor') return
    throw new CliError(workspace.problem!, SETTINGS_HINT)
  }
  const values = readSettings(command, workspace)
  const selected = SELECTION.some((key) => isSet(command, key))
  for (const [key, value] of Object.entries(values)) {
    if (isSet(command, key) || (selected && SELECTION.includes(key))) continue
    command.setOptionValueWithSource(key, value, 'config')
  }
}

/**
 * The opposite of every on/off flag a command has (`--no-import-map`, `--types` beside `--no-types`), and of
 * {@link TURNED_OFF}: for a run that does not want what the file turns on. Left out of the help, which says so once
 */
export const addOpposites = (command: Command) => {
  const flags = new Set(command.options.map((option) => option.long))
  for (const option of [...command.options]) {
    if (option.hidden || !option.long || ['json', 'yes'].includes(option.attributeName())) continue
    if (takesValue(option) && !TURNED_OFF.includes(option.attributeName())) continue
    const opposite = option.negate ? option.long.replace('--no-', '--') : option.long.replace('--', '--no-')
    if (!flags.has(opposite)) command.addOption(new Option(opposite).hideHelp())
  }
}
