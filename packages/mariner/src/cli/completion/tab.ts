import { RootCommand, type Command as TabCommand, type Complete } from '@bomb.sh/tab'
import type { Command } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import {
  type AppName,
  type FleetName,
  scanAppNames,
  type ScannedWorkspace,
  scanModes,
  scanWorkspace,
} from '../../setup/names'
import { normalizeRootBase } from '../commands/options'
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
  /**
   * Each app's release ids, newest first, from the build's index (`{dist}/{rootBase}/_releases/`); where neither the
   * words nor a variable say, the fleet config's, else `dist` and no base
   */
  releases: (dist: string | undefined, rootBase: string | undefined) => Record<string, string[]>
}

/** The release ids of each app in a build's index (none: no build, or no releases) */
const readReleaseIds = (cwd: string, dist: string, rootBase: string): Record<string, string[]> => {
  try {
    const file = path.resolve(cwd, dist, rootBase, '_releases', 'mariner-releases.json')
    const index = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      apps?: Record<string, { releases?: { id: string }[] }>
    }
    return Object.fromEntries(
      Object.entries(index.apps ?? {}).map(([app, { releases = [] }]) => [app, releases.map((release) => release.id)]),
    )
  } catch {
    return {}
  }
}

/**
 * The workspace in the working directory: its fleet config (`scanned`), and the other parts, each read once and only
 * when an option needs it
 */
export const workspaceSources = (scanned: ScannedWorkspace, cwd = process.cwd()): CompletionSources => {
  let apps: AppName[] | undefined
  const appNames = () => (apps ??= scanAppNames(cwd))
  return {
    apps: appNames,
    fleets: () => scanned.fleets,
    modes: () =>
      scanModes(
        appNames().map((app) => app.folder),
        cwd,
      ),
    releases: (dist, rootBase) =>
      readReleaseIds(cwd, dist ?? scanned.dist ?? 'dist', rootBase ?? normalizeRootBase(scanned.rootBase ?? '')),
  }
}

/** The options of rollback and promote that take a value (the word after them is not an argument) */
const VALUE_OPTIONS = new Set(['--dist', '--rootBase', '-b', '--canary', '--expires'])

/** The value of an option among the words typed (`--dist build`, `--dist=build`), or its environment default */
const typedOption = (words: string[], names: string[], fallback: string | undefined) => {
  for (let i = words.length - 2; i >= 0; i--) {
    const word = words[i]
    if (names.includes(word)) return words[i + 1] ?? fallback
    const eq = word.indexOf('=')
    if (eq > 0 && names.includes(word.slice(0, eq))) return word.slice(eq + 1)
  }
  return fallback
}

/**
 * The values of the commands' arguments that name what a build has: `<app>` (the apps with releases, then
 * the workspace's) and `[id]`/`<id>` (the releases of the app typed before it, newest first)
 */
export const argumentValues = (
  sources: CompletionSources,
  words: string[],
): Record<string, (complete: Complete) => void> => {
  const releases = () =>
    sources.releases(
      typedOption(words, ['--dist'], process.env.SAIL_DIST),
      typedOption(words, ['--rootBase', '-b'], process.env.SAIL_ROOT_BASE),
    )
  return {
    app: (complete) => {
      const built = releases()
      for (const [app, ids] of Object.entries(built)) complete(app, `${ids.length} releases`)
      for (const app of sources.apps()) if (!built[app.name]) complete(app.name, app.folder)
    },
    id: (complete) => {
      const built = releases()
      // The first argument after the command: not an option, nor the value of one
      const commandAt = words.findIndex((word) => word === 'rollback' || word === 'promote' || word === 'sign')
      let app: string | undefined
      for (let i = commandAt + 1; i < words.length - 1 && app === undefined; i++) {
        if (VALUE_OPTIONS.has(words[i])) i++
        else if (!words[i].startsWith('-')) app = words[i]
      }
      for (const [name, ids] of Object.entries(built)) {
        if (app !== undefined && name !== app) continue
        for (const id of ids) complete(id, name)
      }
    },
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

/**
 * A commander command's arguments: their choices (`completion <shell>`), `names` (`help [command]`), or what
 * the build has (`rollback <app> [id]`)
 */
const addArguments = (
  target: TabCommand,
  command: Command,
  names: string[],
  values: ReturnType<typeof argumentValues>,
) => {
  for (const argument of command.registeredArguments) {
    const choices = argument.argChoices ?? (command.name() === 'help' ? names : undefined)
    const handler = choices?.length ? listing(choices) : values[argument.name()]
    target.argument(argument.name(), handler, argument.variadic)
  }
}

/**
 * The completion tree of the program: its commands (hidden ones left out) and their options. The root
 * also takes the default command's options, as `sail --all` runs `sail dev --all`.
 */
export const completionTree = (
  program: Command,
  sources: CompletionSources,
  typed: string,
  words: string[] = [typed],
) => {
  const root = new RootCommand()
  // Each command offers its own options only (build has no --port)
  root.optionLookupMode = 'local'
  const values = optionValues(sources, typed)
  const argValues = argumentValues(sources, words)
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
    addArguments(target, command, names, argValues)
    // Subcommands (`sail releases sign`): tab names them by their words
    for (const sub of command.createHelp().visibleCommands(command)) {
      if (sub.name() === 'help') continue
      const nested = root.command(`${command.name()} ${sub.name()}`, sub.description())
      addOptions(nested, sub, values)
      addArguments(nested, sub, names, argValues)
    }
  }
  return root
}

/** `sail complete -- <words>`: prints the completions of the last word (tab's protocol: `value\tdescription` lines, `:directive`) */
export const complete = (program: Command, words: string[], sources: CompletionSources) =>
  completionTree(program, sources, words.at(-1) ?? '', words).parse([...words])

/** {@link complete} for the workspace in the working directory */
export const completeHere = async (program: Command, words: string[]) =>
  complete(program, words, workspaceSources(await scanWorkspace()))

/** `sail completion <shell>`: the script that makes the shell call `sail complete` on Tab */
export const printScript = (shell: Shell) => new RootCommand().setup(PROGRAM, PROGRAM, shell)
