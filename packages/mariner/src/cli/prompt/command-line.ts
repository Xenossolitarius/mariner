import type { Command } from 'commander'

/** Option values by attribute name (`rootBase`, `publicUrl`), as commander stores them */
export type Values = Record<string, unknown>

/** The options typed on the command line: not defaults, not environment variables */
export const typedValues = (command: Command): Values =>
  Object.fromEntries(Object.entries(command.opts()).filter(([key]) => command.getOptionValueSource(key) === 'cli'))

/** An option value as an argument: `app1,app2` for a list */
const argOf = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(argOf).join(',')
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : JSON.stringify(value)
}

/**
 * The arguments that set these option values on the command: in the command's option order, short
 * flags where there is one (`-n app1,app2`, `-p 3001`). Empty values, and values equal to a default
 * that no environment variable overrides, are left out; so is `--yes`.
 */
export const toArgv = (command: Command, values: Values): string[] => {
  const argv: string[] = []
  for (const option of command.options) {
    const key = option.attributeName()
    const value = values[key]
    if (key === 'yes' || value === undefined || value === null || value === false || value === '') continue
    if (Array.isArray(value) && value.length === 0) continue
    const envSet = option.envVar !== undefined && process.env[option.envVar] !== undefined
    if (!envSet && option.defaultValue !== undefined && argOf(value) === argOf(option.defaultValue)) continue

    const flag = option.short ?? option.long ?? option.flags
    // A boolean flag, or an optional value given without one (`--fleet`)
    if (value === true) argv.push(flag)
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
