import type { Command } from 'commander'
import { configured, turnedOff } from '../settings'

/** Option values by attribute name (`rootBase`, `publicUrl`), as commander stores them */
export type Values = Record<string, unknown>

/** The options typed on the command line: not defaults, not environment variables, nor what the config sets */
export const typedValues = (command: Command): Values => ({
  ...Object.fromEntries(Object.entries(command.opts()).filter(([key]) => command.getOptionValueSource(key) === 'cli')),
  ...Object.fromEntries(turnedOff(command).map((key) => [key, false])),
})

/** An option value as an argument: `app1,app2` for a list */
const argOf = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(argOf).join(',')
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : JSON.stringify(value)
}

/**
 * The arguments that set these option values on the command: in the command's option order, short
 * flags where there is one (`-n app1,app2`, `-p 3001`). Empty values, and values the command has anyway (the
 * workspace's config's, else the default, with no environment variable over them) are left out; so is `--yes`. An
 * on/off flag that is off is left out too, unless the config (or the command) turns it on: `--no-import-map`
 */
export const toArgv = (command: Command, values: Values): string[] => {
  const argv: string[] = []
  for (const option of command.options) {
    const key = option.attributeName()
    const value = values[key]
    if (key === 'yes' || value === undefined || value === null || value === '') continue
    if (Array.isArray(value) && value.length === 0) continue
    const settings = configured(command)
    // A `--no-…` in the help is for what is on without it; a hidden one (`addOpposites`) for what the config turns on
    const base = key in settings ? settings[key] : option.negate ? !option.hidden : option.defaultValue
    // `--import-map` is for true, `--no-import-map` for false
    if (option.negate !== (value === false)) continue
    const envSet = command.options.some(
      (other) => other.attributeName() === key && other.envVar !== undefined && process.env[other.envVar] !== undefined,
    )
    if (value === false && !base && !envSet) continue
    if (!envSet && base !== undefined && argOf(value) === argOf(base)) continue

    const flag = option.short ?? option.long ?? option.flags
    // An on/off flag, or an optional value given without one (`--fleet`)
    if (typeof value === 'boolean') argv.push(flag)
    else argv.push(flag, argOf(value))
  }
  return argv
}

const SHELL_SAFE = /^[\w@%+=:,./-]+$/

/** `sail dev -n app1,app2 -p 3001`, quoted for a POSIX shell where an argument needs it */
export const formatCommandLine = (args: readonly string[]) =>
  ['sail', ...args].map((arg) => (SHELL_SAFE.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`)).join(' ')

/** The command line that runs the command with these option values */
export const commandLine = (command: Command, values: Values) =>
  formatCommandLine([command.name(), ...toArgv(command, values)])
