import type { Command } from 'commander'
import type { FleetAppDefaults } from '../../config/fleet'
import type { Workspace } from '../../setup/workspace'
import { ENV, SECRET_ENV } from '../commands/options'
import { DEFAULTS_OF_APPS, DEFAULTS_OF_FLEET, SETTING_FROM_ENV, SETTING_FROM_FILE } from '../messages/doctor'
import { settingsFor } from '../settings'

// `sail doctor`'s list of the settings in effect: what the workspace's config says, a variable that wins over it, and
// the variables set for options it leaves out

/** A value as the list shows it: a URL without the password it may hold */
const shown = (value: unknown) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.replace(/\/\/[^/@\s]*@/, '//…@')
}

const COMMANDS = ['dev', 'build', 'serve'] as const

/** The options with a value from the file or a variable: a line each, and how many come from where */
export type SettingsInUse = { lines: string[]; fromFile: number; fromEnv: number }

const optionsWith = (defaults: FleetAppDefaults) => Object.keys(defaults).filter((key) => key in defaults)

export const settingsInUse = (
  commands: readonly Command[],
  { config }: Pick<Workspace, 'config'>,
  env: NodeJS.ProcessEnv = process.env,
): SettingsInUse => {
  const lines: string[] = []
  const named = new Set<string>()
  let fromFile = 0
  const common = config ? settingsFor('', config) : {}
  for (const name of ['', ...COMMANDS]) {
    const values = config ? settingsFor(name, config) : {}
    for (const [key, value] of Object.entries(values)) {
      if (name && common[key] === value) continue
      const options = commands
        .filter((command) => !name || command.name() === name)
        .flatMap((command) => command.options.filter((option) => option.attributeName() === key))
      const variable =
        options.find((option) => option.envVar && env[option.envVar] !== undefined)?.envVar ??
        (name === 'dev' && key === 'ssr' && env[ENV.ssr] !== undefined ? ENV.ssr : undefined)
      if (variable) named.add(variable)
      else fromFile++
      lines.push(
        SETTING_FROM_FILE(
          name ? `${name}.${key}` : key,
          shown(value),
          variable ? { name: variable, value: shown(env[variable]!) } : undefined,
        ),
      )
    }
  }
  const variables = Object.values(ENV).filter((name) => env[name] !== undefined)
  for (const name of variables) {
    if (named.has(name)) continue
    lines.push(SETTING_FROM_ENV(name, SECRET_ENV.includes(name) ? undefined : shown(env[name]!)))
  }
  if (config?.defaults) lines.push(DEFAULTS_OF_APPS(optionsWith(config.defaults)))
  for (const [fleet, entry] of Object.entries(config?.fleets ?? {})) {
    if (!Array.isArray(entry) && entry.defaults) {
      lines.push(DEFAULTS_OF_FLEET(fleet, entry.apps, optionsWith(entry.defaults)))
    }
  }
  return { lines, fromFile, fromEnv: variables.length }
}
