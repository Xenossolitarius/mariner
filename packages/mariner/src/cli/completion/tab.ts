import { RootCommand, type Command as TabCommand, type Complete } from '@bomb.sh/tab'
import type { Command } from 'commander'
import { type AppName, type FleetName, scanAppNames, scanFleetNames, scanModes } from '../../setup/names'
import type { Shell } from '../commands/completion'
import { SHARED_OFFERS } from '../create/choices'

/*
 * Shell completion with @bomb.sh/tab (this module is a lazy chunk: only `sail completion` and the
 * scripts' `sail complete -- …` load it). Commands and options come from commander's own definitions,
 * as tab's commander adapter reads them; the adapter itself is not used because it registers its own
 * `complete`/`completion` commands on the program, which `sail --help` must list before tab is loaded.
 */

/** The program the scripts call back: `sail complete -- <words>` */
const PROGRAM = 'sail'

/** Where the dynamic values come from: the workspace, read as text (no config is loaded, Vite never starts) */
export type CompletionSources = {
  apps: () => AppName[]
  fleets: () => FleetName[]
  modes: () => string[]
}

/** The workspace in the working directory, each part read once and only when an option needs it */
export const workspaceSources = (cwd = process.cwd()): CompletionSources => {
  let apps: AppName[] | undefined
  const appNames = () => (apps ??= scanAppNames(cwd))
  return {
    apps: appNames,
    fleets: () => scanFleetNames(cwd),
    modes: () =>
      scanModes(
        appNames().map((app) => app.folder),
        cwd,
      ),
  }
}

/** The value being typed: after `--navigator=`, the part after the `=` */
const valueOf = (word: string) =>
  word.startsWith('-') && word.includes('=') ? word.slice(word.indexOf('=') + 1) : word

/** A comma-separated list (`-n app1,app2`): the next value, after the ones already typed */
const commaList = (typed: string, values: { name: string; description: string }[], complete: Complete) => {
  const value = valueOf(typed)
  const prefix = value.slice(0, value.lastIndexOf(',') + 1)
  const chosen = new Set(prefix.split(',').map((name) => name.trim()))
  for (const { name, description } of values) {
    if (!chosen.has(name)) complete(`${prefix}${name}`, description)
  }
}

/** The packages `sail create --shared` offers: each framework's runtime */
const SHAREABLE = Object.values(SHARED_OFFERS)
  .flat()
  .map(({ value, hint }) => ({ name: value, description: hint }))

/** The values of the options that take names from the workspace, by long name; `typed` is the word being completed */
export const optionValues = (
  sources: CompletionSources,
  typed: string,
): Record<string, (complete: Complete) => void> => ({
  navigator: (complete) =>
    commaList(
      typed,
      sources.apps().map((app) => ({ name: app.name, description: app.folder })),
      complete,
    ),
  shared: (complete) => commaList(typed, SHAREABLE, complete),
  fleet: (complete) => {
    for (const fleet of sources.fleets()) complete(fleet.name, `${fleet.mode}: ${fleet.apps.join(', ')}`)
  },
  mode: (complete) => {
    for (const mode of sources.modes()) complete(mode, '')
  },
})

const listing = (values: readonly string[]) => (complete: Complete) => {
  for (const value of values) complete(value, '')
}

/** A commander command's visible options, on tab's command: with values for the ones that take one */
const addOptions = (target: TabCommand, command: Command, values: ReturnType<typeof optionValues>) => {
  for (const option of command.createHelp().visibleOptions(command)) {
    const long = option.long?.replace(/^--/, '')
    if (!long) continue
    const short = option.short?.replace(/^-/, '')
    if (!option.required && !option.optional) {
      if (short) target.option(long, option.description, short)
      else target.option(long, option.description)
      continue
    }
    // An option that takes a value: its choices, the workspace's names, or nothing to offer (a port)
    const handler = option.argChoices?.length ? listing(option.argChoices) : (values[long] ?? (() => {}))
    target.option(long, option.description, handler, short)
  }
}

/** A commander command's arguments: their choices (`completion <shell>`), or `names` (`help [command]`) */
const addArguments = (target: TabCommand, command: Command, names: string[]) => {
  for (const argument of command.registeredArguments) {
    const choices = argument.argChoices ?? (command.name() === 'help' ? names : undefined)
    target.argument(argument.name(), choices?.length ? listing(choices) : undefined, argument.variadic)
  }
}

/**
 * The completion tree of the program: its commands (hidden ones left out) and their options. The root
 * also takes the default command's options, as `sail --all` runs `sail dev --all`.
 */
export const completionTree = (program: Command, sources: CompletionSources, typed: string) => {
  const root = new RootCommand()
  // Each command offers its own options only (build has no --port)
  root.optionLookupMode = 'local'
  const values = optionValues(sources, typed)
  const commands = program.createHelp().visibleCommands(program)
  const names = commands.map((command) => command.name())

  addOptions(root, program, values)
  const defaultCommand = commands.find(
    (command) => command.name() === (program as unknown as { _defaultCommandName?: string })._defaultCommandName,
  )
  if (defaultCommand) addOptions(root, defaultCommand, values)

  for (const command of commands) {
    const target = root.command(command.name(), command.description())
    addOptions(target, command, values)
    addArguments(target, command, names)
  }
  return root
}

/** `sail complete -- <words>`: prints the completions of the last word (tab's protocol: `value\tdescription` lines, `:directive`) */
export const complete = (program: Command, words: string[], sources: CompletionSources = workspaceSources()) =>
  completionTree(program, sources, words.at(-1) ?? '').parse([...words])

/** `sail completion <shell>`: the script that makes the shell call `sail complete` on Tab */
export const printScript = (shell: Shell) => new RootCommand().setup(PROGRAM, PROGRAM, shell)
