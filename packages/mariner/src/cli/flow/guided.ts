import type { Command } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import type { SsrConfig } from '../../config/ssr'
import { normalizePublicUrl } from '../../server/import-map/public-url'
import { readAppManifests } from '../../server/shared/shared-dir'
import { commandEnv, normalizeRootBase, parsePort } from '../commands/options'
import {
  CARGO_OPTIONS,
  CARGO_QUESTION,
  DIST_QUESTION,
  HTTPS_QUESTION,
  IMPORT_MAP_QUESTION,
  NO_BUILD,
  PORT_IN_USE,
  PORT_INVALID,
  PORT_QUESTION,
  PORT_QUESTION_BUSY,
  PRERENDER_QUESTION,
  PREVIEW_QUESTION,
  PUBLIC_URL_QUESTION,
  RENDER_QUESTION,
  WHAT_TO_DO,
  WORKING_IN,
} from '../messages'
import { readChoices, saveChoices } from '../prompt/choices'
import { toArgv, type Values } from '../prompt/command-line'
import { answerOf, askSelection, rememberedSelection, runnableNames, selectedApps } from '../prompt/selection'
import { Session } from '../prompt/session'
import { CliError } from '../errors'
import { configured, readSettings, SETTINGS_HINT, workspaceConfig } from '../settings'
import { findFreePort, isPortFree } from '../steps/port'
import { setup } from '../steps/setup'
import { start } from '../steps/start'
import { ui } from '../ui'
import { handOff } from './handoff'

export type FlowCommand =
  | 'create'
  | 'dev'
  | 'build'
  | 'serve'
  | 'generate'
  | 'link'
  | 'map'
  | 'releases'
  | 'check'
  | 'doctor'

/** What plain `sail` offers, in order */
export const FLOW_COMMANDS: { value: FlowCommand; label: string; hint: string }[] = [
  { value: 'create', label: 'Create an app', hint: 'sail create' },
  { value: 'dev', label: 'Dev server', hint: 'sail dev' },
  { value: 'build', label: 'Build', hint: 'sail build' },
  { value: 'serve', label: 'Serve a build', hint: 'sail serve' },
  { value: 'generate', label: 'Generate types', hint: 'sail generate' },
  { value: 'link', label: 'Link a merged build', hint: 'sail link' },
  { value: 'map', label: 'Write import map', hint: 'sail map' },
  { value: 'releases', label: 'List releases', hint: 'sail releases (then sail rollback, sail promote)' },
  { value: 'check', label: "Check the apps' imports of each other", hint: 'sail check' },
  { value: 'doctor', label: 'Check the workspace', hint: 'sail doctor' },
]

/**
 * Commands run once in a while, not the one to preselect next time: `sail create` asks its own questions,
 * `sail releases`, `sail check` and `sail doctor` only look
 */
const ONE_OFF = new Set<FlowCommand>(['create', 'releases', 'check', 'doctor'])

const isFlowCommand = (name?: string): name is FlowCommand => FLOW_COMMANDS.some(({ value }) => value === name)

/** The commands that run a selection of apps */
const selects = (name: FlowCommand): name is 'dev' | 'build' | 'generate' =>
  name === 'dev' || name === 'build' || name === 'generate'

const optionOf = (command: Command, key: string) => command.options.find((option) => option.attributeName() === key)

/**
 * The option is set by its environment variable (`SAIL_PORT`) or the workspace's config (`fleet.config.ts`): that
 * answers its question
 */
const isSet = (command: Command, key: string) => {
  const envVar = optionOf(command, key)?.envVar
  return (envVar !== undefined && process.env[envVar] !== undefined) || key in configured(command)
}

/** The option's value without a flag, as text: its environment variable, else the workspace's config, else its default */
const valueOf = (command: Command, key: string): string | undefined => {
  const option = optionOf(command, key)
  if (!option) return undefined
  const value: unknown =
    option.envVar && process.env[option.envVar] !== undefined
      ? process.env[option.envVar]
      : (configured(command)[key] ?? option.defaultValue)
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined
}

const toPort = (value?: string) => {
  try {
    return parsePort(value ?? '')
  } catch {
    return undefined
  }
}

/**
 * `values`: the answers so far (a question may depend on one: `render` on `dist`); `ssr`: the selected apps' `ssr`
 * fields (dev, build and generate)
 */
type Context = {
  session: Session
  command: Command
  remembered: Values
  values: Values
  ssr: (SsrConfig | undefined)[]
}

/** A question for one option; what it returns is the option's value (undefined: not asked, the flag left out) */
type Ask = (context: Context) => Promise<unknown>

/** The port, starting from the last one; a busy port is replaced by the next free one, and refused */
const askPort: Ask = async ({ session, command, remembered }) => {
  const hostname = valueOf(command, 'hostname') ?? 'localhost'
  let port = typeof remembered.port === 'number' ? remembered.port : Number(valueOf(command, 'port'))
  let message = PORT_QUESTION
  if (!(await isPortFree(port, hostname))) {
    const next = await findFreePort(port, hostname)
    if (next !== undefined) {
      message = PORT_QUESTION_BUSY(port)
      port = next
    }
  }
  const answer = await session.text({
    message,
    initialValue: String(port),
    validate: async (value) => {
      const picked = toPort(value)
      if (picked === undefined) return PORT_INVALID
      return (await isPortFree(picked, hostname)) ? undefined : PORT_IN_USE(picked, hostname)
    },
  })
  return toPort(answer)
}

const askHttps: Ask = ({ session, remembered }) =>
  session.confirm({ message: HTTPS_QUESTION, initialValue: remembered.https === true })

const askCargo: Ask = ({ session, remembered }) =>
  session.select({
    message: CARGO_QUESTION,
    options: CARGO_OPTIONS,
    initialValue: CARGO_OPTIONS.some(({ value }) => value === remembered.cargo) ? remembered.cargo : 'build',
  })

const askPreview: Ask = ({ session, remembered }) =>
  session.confirm({ message: PREVIEW_QUESTION, initialValue: remembered.preview === true })

/** The build directory answered (`dist`) holds an app built with `ssr: true` (server rendering): none when unreadable */
const buildRenders = (command: Command, values: Values) => {
  const rootBase = normalizeRootBase(valueOf(command, 'rootBase') ?? '')
  const dist = typeof values.dist === 'string' ? values.dist : (valueOf(command, 'dist') ?? 'dist')
  try {
    return readAppManifests(path.resolve(dist, rootBase)).some((manifest) => manifest.ssr)
  } catch {
    return false
  }
}

/** The render endpoint (`--render`): asked only when the build has an app to render on the server */
const askRender: Ask = async ({ session, command, remembered, values }) =>
  buildRenders(command, values)
    ? session.confirm({ message: RENDER_QUESTION, initialValue: remembered.render === true })
    : undefined

const askImportMap: Ask = ({ session, remembered }) =>
  session.confirm({ message: IMPORT_MAP_QUESTION, initialValue: remembered.importMap === true })

/**
 * Prerendering (`--prerender`): asked only when a selected app renders on the server and does not refuse it
 * (`ssr: { prerender: false }`); preselected when one lists its renders (a
 * function is not called for it)
 */
const askPrerender: Ask = async ({ session, remembered, ssr }) => {
  const lists = ssr.filter((field) => !!field).map((field) => (field === true ? undefined : field.prerender))
  return lists.some((prerender) => prerender !== false)
    ? session.confirm({
        message: PRERENDER_QUESTION,
        initialValue:
          typeof remembered.prerender === 'boolean'
            ? remembered.prerender
            : lists.some((prerender) => prerender !== undefined && typeof prerender !== 'boolean'),
      })
    : undefined
}

const askPublicUrl: Ask = async ({ session, remembered }) => {
  const answer = await session.text({
    message: PUBLIC_URL_QUESTION,
    placeholder: 'https://cdn.example.com',
    initialValue: typeof remembered.publicUrl === 'string' ? remembered.publicUrl : '',
    validate: (value) => {
      try {
        normalizePublicUrl(value?.trim() || undefined)
        return undefined
      } catch (error) {
        return (error as Error).message
      }
    },
  })
  return answer?.trim() ?? ''
}

/** The build directory to read: it must hold `{dist}/{rootBase}` */
const askDist: Ask = async ({ session, command, remembered }) => {
  const rootBase = normalizeRootBase(valueOf(command, 'rootBase') ?? '')
  const fallback = valueOf(command, 'dist') ?? 'dist'
  const answer = await session.text({
    message: DIST_QUESTION,
    initialValue: typeof remembered.dist === 'string' ? remembered.dist : fallback,
    defaultValue: fallback,
    validate: (value) => {
      const dir = path.resolve(value?.trim() || fallback, rootBase)
      return fs.existsSync(dir) ? undefined : NO_BUILD(path.relative(process.cwd(), dir) || '.')
    },
  })
  return answer.trim() || fallback
}

/** The questions after the app selection, by option name: each has its flag, which the answer becomes */
const QUESTIONS: Record<FlowCommand, [key: string, ask: Ask][]> = {
  create: [],
  dev: [
    ['port', askPort],
    ['https', askHttps],
  ],
  build: [
    ['cargo', askCargo],
    ['importMap', askImportMap],
    ['prerender', askPrerender],
    ['publicUrl', askPublicUrl],
  ],
  serve: [
    ['dist', askDist],
    ['port', askPort],
    ['preview', askPreview],
    ['render', askRender],
  ],
  generate: [],
  link: [['dist', askDist]],
  map: [
    ['dist', askDist],
    ['publicUrl', askPublicUrl],
  ],
  releases: [['dist', askDist]],
  check: [['dist', askDist]],
  doctor: [],
}

/**
 * Plain `sail` in an interactive terminal: asks what to do, which apps (for dev, build and generate)
 * and the command's main options, each preselected from the last run; skips what an environment
 * variable or the workspace's config already sets. Remembers the answers and returns the arguments of the command to run, which
 * runs in this frame and prints the command line for next time, with its own answers too (`handOff`).
 */
export const guidedFlow = async (program: Command): Promise<string[]> => {
  start()
  ui.intro('sail', WORKING_IN(process.cwd()))

  const session = new Session('sail', { interactive: true })
  const choices = readChoices()
  const name = await session.select({
    message: WHAT_TO_DO,
    options: FLOW_COMMANDS,
    initialValue: isFlowCommand(choices.last) && !ONE_OFF.has(choices.last) ? choices.last : 'dev',
  })
  const command = program.commands.find((candidate) => candidate.name() === name)
  if (!command) throw new Error(`sail has no ${name} command`)
  const remembered = choices.commands[name] ?? {}
  const values: Values = {}
  let ssr: Context['ssr'] = []

  // What the workspace's config says needs no question
  const workspace = await workspaceConfig()
  if (workspace?.stops) throw new CliError(workspace.problem!, SETTINGS_HINT)
  if (workspace) readSettings(command, workspace)

  if (selects(name) && !isSet(command, 'fleet') && !isSet(command, 'all')) {
    const apps = await setup(commandEnv(name, valueOf(command, 'mode')))
    // One app is selected without asking
    if (runnableNames(apps.projects).length > 1) {
      Object.assign(values, answerOf(await askSelection(session, apps, rememberedSelection(apps, remembered))))
    }
    const selected = new Set(selectedApps(apps, values))
    ssr = apps.projects.flatMap((app) => (app.mariner && selected.has(app.mariner) ? [app.configFile?.config.ssr] : []))
  }

  for (const [key, ask] of QUESTIONS[name]) {
    if (!isSet(command, key)) values[key] = await ask({ session, command, remembered, values, ssr })
  }

  const argv = [name, ...toArgv(command, values)]
  if (!ONE_OFF.has(name)) saveChoices(name, values, { last: true })
  // One frame: the command continues this one, and prints the command line once its own questions are over
  handOff()
  return argv
}
