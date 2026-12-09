import * as prompts from '@clack/prompts'
import type { Command } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import { FILES } from '../../constants'
import { findInstalledPackage } from '../../server/shared/packages'
import type { FleetMode } from '../../setup/fleet'
import { parseFleetConfig } from '../../setup/fleet'
import { scanApps } from '../../setup/names'
import { CliError } from '../errors'
import { UNKNOWN_FLEET } from '../messages'
import {
  CARGO_QUESTION,
  CREATE_FAILED,
  CREATE_FAILED_HINT,
  CREATE_HINT,
  CREATED,
  CREATED_SUMMARY,
  KIND,
  DIR_HINT,
  DIR_QUESTION,
  FLEET_CONFIG_HINT,
  FLEET_CREATED,
  FLEET_JOIN_HINT,
  FLEET_JOINED,
  FLEET_MODE_ALONE,
  FLEET_MODE_HINT,
  FLEET_MODE_OPTIONS,
  FLEET_MODE_QUESTION,
  FLEET_QUESTION,
  FRAMEWORK_OPTIONS,
  FRAMEWORK_QUESTION,
  FRAMEWORK_REQUIRED,
  LANGUAGE_OPTIONS,
  LANGUAGE_QUESTION,
  NAME_HINT,
  NAME_PLACEHOLDER,
  NAME_QUESTION,
  NAME_REQUIRED,
  NEW_FLEET_NAME_QUESTION,
  NEW_FLEET_OPTION,
  NO_FLEET_OPTION,
  NOT_DISCOVERED,
  NOT_IN_WORKSPACE,
  SHARED_HINT,
  SHARED_QUESTION,
  SSR_HINT,
  SSR_QUESTION,
  SSR_VANILLA,
} from '../messages/create'
import { saveChoices, readChoices } from '../prompt/choices'
import { formatCommandLine } from '../prompt/command-line'
import { fromGuidedFlow } from '../flow/handoff'
import { Session } from '../prompt/session'
import { didYouMean } from '../prompt/suggest'
import { isInteractive, ui } from '../ui'
import { packageManager } from '../utils/package-manager'
import {
  type CreateAnswers,
  type CreateWorkspace,
  type FleetChoice,
  type Framework,
  type Language,
  defaultDir,
  defaultParent,
  dirProblem,
  fleetNameProblem,
  nameProblem,
  relativeDir,
  SHARED_OFFERS,
  sharedProblem,
} from './answers'
import { addToFleetConfig } from './fleet-config'
import { type AppPlan, appFiles, appPackages } from './templates'
import {
  effectiveRange,
  inWorkspacePackages,
  majorOf,
  parseWorkspacePackages,
  peersOf,
  pickVersion,
  readWorkspaceVersions,
} from './versions'
import { createWriter, type Writer } from './writer'

/** `sail create`'s options, as commander parses them */
export type CreateOptions = {
  framework?: Framework
  language?: Language
  ts?: true
  js?: true
  fleet?: string
  newFleet?: string
  fleetMode?: FleetMode
  shared?: string[]
  cargo?: true
  ssr?: true
  dir?: string
  yes?: true
}

/** The workspace as create sees it: the apps by their config files (read as text, nothing loaded), the fleets */
export type CreateContext = CreateWorkspace & {
  /** fleet.config.json as written (null without one) */
  fleetText: string | null
}

const readText = (file: string) => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

export const readCreateContext = (cwd = process.cwd()): CreateContext => {
  const apps = scanApps(cwd)
  const fleetText = readText(path.join(cwd, FILES.fleet))
  const { fleet, problem } = fleetText === null ? { fleet: null, problem: undefined } : parseFleetConfig(fleetText)
  return { cwd, apps, fleets: fleet, fleetProblem: problem, fleetText, parent: defaultParent(cwd, apps) }
}

/** The answers the arguments give, each checked: a wrong one fails before anything is asked or written */
export const answersFromFlags = (
  name: string | undefined,
  options: CreateOptions,
  context: CreateContext,
): Partial<CreateAnswers> => {
  const given: Partial<CreateAnswers> = {}
  if (name !== undefined) {
    const problem = nameProblem(name, context.apps)
    if (problem) throw new CliError(problem, NAME_HINT)
    given.name = name
  }
  if (options.dir !== undefined) {
    const dir = path.resolve(context.cwd, options.dir)
    const problem = dirProblem(dir, context)
    if (problem) throw new CliError(problem, DIR_HINT)
    given.dir = dir
  }
  if (options.framework) given.framework = options.framework
  const language = options.ts ? 'ts' : options.js ? 'js' : options.language
  if (language) given.language = language

  if (options.fleetMode && options.newFleet === undefined) throw new CliError(FLEET_MODE_ALONE, FLEET_MODE_HINT)
  if ((options.fleet !== undefined || options.newFleet !== undefined) && context.fleetProblem) {
    throw new CliError(context.fleetProblem, FLEET_CONFIG_HINT)
  }
  const fleets = Object.keys(context.fleets ?? {})
  if (options.fleet !== undefined) {
    if (!context.fleets?.[options.fleet]) {
      throw new CliError(
        UNKNOWN_FLEET(options.fleet, fleets, didYouMean(options.fleet, fleets)),
        FLEET_JOIN_HINT(fleets),
      )
    }
    given.fleet = { kind: 'join', name: options.fleet }
  } else if (options.newFleet !== undefined) {
    const problem = fleetNameProblem(options.newFleet, context.fleets)
    if (problem) throw new CliError(problem, FLEET_JOIN_HINT(fleets))
    given.fleet = { kind: 'new', name: options.newFleet, mode: options.fleetMode ?? 'isolated' }
  }

  if (options.shared) {
    const problem = sharedProblem(options.shared)
    if (problem) throw new CliError(problem, SHARED_HINT)
    given.shared = options.shared
  }
  if (options.cargo) given.cargo = true
  if (options.ssr) {
    if (options.framework === 'vanilla') throw new CliError(SSR_VANILLA, SSR_HINT)
    given.ssr = true
  }
  return given
}

/** The folder for a name, when no --dir names one: the default, which must be free */
const defaultFolder = (name: string, context: CreateContext) => {
  const dir = defaultDir(context, name)
  const problem = dirProblem(dir, context)
  if (problem) throw new CliError(problem, DIR_HINT)
  return dir
}

/** Without prompts (no terminal, or --yes): the flags, and the defaults for the rest; name and framework have none */
export const defaultAnswers = (given: Partial<CreateAnswers>, context: CreateContext): CreateAnswers => {
  if (!given.name) throw new CliError(NAME_REQUIRED, CREATE_HINT)
  if (!given.framework) throw new CliError(FRAMEWORK_REQUIRED, CREATE_HINT)
  return {
    name: given.name,
    dir: given.dir ?? defaultFolder(given.name, context),
    framework: given.framework,
    language: given.language ?? 'ts',
    fleet: given.fleet ?? { kind: 'none' },
    shared: given.shared ?? [],
    cargo: given.cargo ?? false,
    ssr: given.ssr ?? false,
  }
}

const NONE = ''
const NEW = '\0new'

/** The fleet to join: none (the default), one of fleet.config.json's, or a new one with its mode */
const askFleet = async (session: Session, context: CreateContext): Promise<FleetChoice> => {
  if (context.fleetProblem) {
    ui.warn(context.fleetProblem)
    return { kind: 'none' }
  }
  const choice = await session.select<string>({
    message: FLEET_QUESTION,
    initialValue: NONE,
    options: [
      { value: NONE, ...NO_FLEET_OPTION },
      ...Object.entries(context.fleets ?? {}).map(([name, entry]) => ({
        value: name,
        label: name,
        hint: `${entry.mode}: ${entry.apps.join(', ')}`,
      })),
      { value: NEW, ...NEW_FLEET_OPTION },
    ],
  })
  if (choice === NONE) return { kind: 'none' }
  if (choice !== NEW) return { kind: 'join', name: choice }
  const name = await session.text({
    message: NEW_FLEET_NAME_QUESTION,
    validate: (value) => fleetNameProblem(value?.trim() ?? '', context.fleets),
  })
  const mode = await session.select<FleetMode>({
    message: FLEET_MODE_QUESTION,
    initialValue: 'isolated',
    options: [...FLEET_MODE_OPTIONS],
  })
  return { kind: 'new', name: name.trim(), mode }
}

const remembered = <T extends string>(value: unknown, values: readonly { value: T }[]) =>
  values.find((option) => option.value === value)?.value

/**
 * The answers: the flags, then a question for each answer they leave out (in a terminal: clack's
 * `group`, each prompt seeing the answers before it). Without prompts, `defaultAnswers`.
 */
export const askAnswers = async (
  session: Session,
  given: Partial<CreateAnswers>,
  context: CreateContext,
): Promise<CreateAnswers> => {
  if (!session.canPrompt) return defaultAnswers(given, context)
  const { cwd } = context
  return prompts.group<CreateAnswers>({
    name: async () =>
      given.name ??
      (
        await session.text({
          message: NAME_QUESTION,
          placeholder: NAME_PLACEHOLDER,
          validate: (value) => {
            const name = value?.trim() ?? ''
            return (
              nameProblem(name, context.apps) ??
              (given.dir === undefined ? dirProblem(defaultDir(context, name), context) : undefined)
            )
          },
        })
      ).trim(),
    dir: async ({ results }) => {
      if (given.dir) return given.dir
      const fallback = relativeDir(cwd, defaultDir(context, results.name!))
      const answer = await session.text({
        message: DIR_QUESTION,
        initialValue: fallback,
        defaultValue: fallback,
        validate: (value) => dirProblem(path.resolve(cwd, value?.trim() || fallback), context),
      })
      return path.resolve(cwd, answer.trim() || fallback)
    },
    framework: async () => {
      if (given.framework) return given.framework
      // --ssr: Vue and React only (a plain navigator writes its own render())
      const options = FRAMEWORK_OPTIONS.filter((option) => !given.ssr || option.value !== 'vanilla')
      return session.select<Framework>({
        message: FRAMEWORK_QUESTION,
        options: [...options],
        initialValue: remembered(session.remembered.framework, options) ?? 'vue',
      })
    },
    language: async () =>
      given.language ??
      session.select<Language>({
        message: LANGUAGE_QUESTION,
        options: [...LANGUAGE_OPTIONS],
        initialValue: remembered(session.remembered.language, LANGUAGE_OPTIONS) ?? 'ts',
      }),
    fleet: async () => given.fleet ?? askFleet(session, context),
    shared: async ({ results }) => {
      if (given.shared) return given.shared
      const offers = SHARED_OFFERS[results.framework!]
      if (offers.length === 0) return []
      return session.multiselect<string>({
        message: SHARED_QUESTION,
        options: offers.map(({ value, hint }) => ({ value, label: value, hint })),
        required: false,
      })
    },
    cargo: async () => given.cargo ?? session.confirm({ message: CARGO_QUESTION, initialValue: false }),
    ssr: async ({ results }) =>
      given.ssr ??
      (results.framework === 'vanilla' ? false : session.confirm({ message: SSR_QUESTION, initialValue: false })),
  })
}

/** The first install of a package the workspace has: an app's, else the working directory's */
const installed = (name: string, context: CreateContext) => {
  for (const root of [...context.apps.map((app) => app.root), context.cwd]) {
    const found = findInstalledPackage(name, root)
    if (found) return found
  }
  return null
}

/** What gets written: the template's choices and the versions the workspace uses */
export const planApp = (answers: CreateAnswers, context: CreateContext): { plan: AppPlan; extra: string[] } => {
  const workspace = readWorkspaceVersions(
    context.cwd,
    context.apps.map((app) => app.root),
  )
  // TypeScript 7 (tsgo) has no JS API for vue-tsc: Vue apps type-check with Golar there
  const typescript = effectiveRange('typescript', pickVersion('typescript', workspace), workspace)
  const tsMajor = majorOf(typescript) ?? majorOf(installed('typescript', context)?.version ?? '') ?? 7
  const golar = tsMajor >= 7
  // Shared packages are dependencies, with the peers they need next to them (pinia: @vue/devtools-api)
  const extra = answers.shared.flatMap((name) => [name, ...peersOf(name, installed(name, context))])
  const { dependencies, devDependencies } = appPackages({ ...answers, golar }, extra)
  const versions = Object.fromEntries(
    [...dependencies, ...devDependencies].map((name) => [name, pickVersion(name, workspace)]),
  )
  const typesPath = path
    .relative(answers.dir, path.join(context.cwd, FILES.typeDir, FILES.typeFile))
    .split(path.sep)
    .join('/')
  return {
    plan: { ...answers, typesPath, versions, golar },
    extra,
  }
}

/** The arguments that create the same app without a prompt: what differs from the defaults, then --yes */
export const createArgs = (answers: CreateAnswers, context: CreateContext) => {
  const args = ['create', answers.name, '--framework', answers.framework]
  if (answers.language === 'js') args.push('--js')
  if (answers.fleet.kind === 'join') args.push('--fleet', answers.fleet.name)
  if (answers.fleet.kind === 'new') {
    args.push('--new-fleet', answers.fleet.name)
    if (answers.fleet.mode !== 'isolated') args.push('--fleet-mode', answers.fleet.mode)
  }
  if (answers.shared.length > 0) args.push('--shared', answers.shared.join(','))
  if (answers.cargo) args.push('--cargo')
  if (answers.ssr) args.push('--ssr')
  if (answers.dir !== defaultDir(context, answers.name)) args.push('--dir', relativeDir(context.cwd, answers.dir))
  args.push('--yes')
  return args
}

export type Created = {
  /** The app's files, relative to its folder */
  files: string[]
  /** What happened to fleet.config.json, if anything */
  fleet?: string
}

/**
 * Writes the app's files, then fleet.config.json. The new fleet config is made (and checked) before
 * anything is written; on any error everything written is removed again, and fleet.config.json restored.
 */
export const writeApp = (answers: CreateAnswers, context: CreateContext, writer: Writer = createWriter()): Created => {
  const { plan, extra } = planApp(answers, context)
  let fleetText: string | undefined
  if (answers.fleet.kind !== 'none') {
    try {
      fleetText = addToFleetConfig(context.fleetText, answers.name, answers.fleet)
    } catch (error) {
      throw new CliError((error as Error).message, FLEET_CONFIG_HINT, { cause: error })
    }
  }
  const files = appFiles(plan, extra)
  try {
    for (const file of files) writer.create(path.join(answers.dir, file.path), file.content)
    if (fleetText !== undefined && fleetText !== context.fleetText) {
      writer.replace(path.join(context.cwd, FILES.fleet), fleetText)
    }
  } catch (error) {
    writer.rollback()
    throw new CliError(CREATE_FAILED((error as Error).message), CREATE_FAILED_HINT, { cause: error })
  }
  return {
    files: files.map((file) => file.path),
    fleet:
      answers.fleet.kind === 'join'
        ? FLEET_JOINED(answers.name, answers.fleet.name)
        : answers.fleet.kind === 'new'
          ? FLEET_CREATED(answers.name, answers.fleet.name, answers.fleet.mode)
          : undefined,
  }
}

type RootPackageJson = { workspaces?: string[] | { packages?: string[] } }

/** What to run next: install (in the workspace, or in the app's folder when no workspace holds it), then dev */
export const nextSteps = (answers: CreateAnswers, context: CreateContext) => {
  const manager = packageManager(context.cwd)
  const folder = relativeDir(context.cwd, answers.dir)
  const yaml = readText(path.join(context.cwd, 'pnpm-workspace.yaml'))
  const rootJson = readText(path.join(context.cwd, 'package.json'))
  let workspaces: string[] | undefined
  try {
    const declared = rootJson ? (JSON.parse(rootJson) as RootPackageJson).workspaces : undefined
    workspaces = Array.isArray(declared) ? declared : declared?.packages
  } catch {
    // Not valid JSON: no workspaces
  }
  const globs = yaml !== null ? parseWorkspacePackages(yaml) : workspaces
  const inWorkspace = globs !== undefined && inWorkspacePackages(folder, globs)
  return {
    steps: [inWorkspace ? `${manager} install` : `cd ${folder} && ${manager} install`, `sail dev -n ${answers.name}`],
    // pnpm-workspace.yaml exists but does not list the folder: pnpm install would skip the app
    warning: yaml !== null && !inWorkspace ? NOT_IN_WORKSPACE(folder) : undefined,
  }
}

/** `sail create [name]` */
export const create = async (name: string | undefined, options: CreateOptions, command: Command) => {
  const context = readCreateContext()
  const given = answersFromFlags(name, options, context)
  const session = new Session(command.name(), {
    yes: options.yes,
    remembered: readChoices().commands[command.name()],
  })
  const answers = await askAnswers(session, given, context)
  const created = writeApp(answers, context)

  const folder = relativeDir(context.cwd, answers.dir)
  if (!scanApps(context.cwd).some((app) => app.root === answers.dir)) ui.warn(NOT_DISCOVERED(folder))
  const { steps, warning } = nextSteps(answers, context)
  if (warning) ui.warn(warning)
  if (session.asked) saveChoices(session.command, { framework: answers.framework, language: answers.language })

  // In a terminal the frame closes, then a box; plain lines otherwise (the first one says what was created)
  if (isInteractive()) ui.outro(CREATED(folder, answers.framework, answers.language, answers.ssr))
  console.log(
    CREATED_SUMMARY({
      name: answers.name,
      folder,
      kind: KIND(answers.framework, answers.language, answers.ssr),
      files: created.files,
      fleet: created.fleet,
      ssr: answers.ssr,
      next: steps,
      // Once, at the end: from the guided flow too (it asked nothing of create's)
      line: session.asked || fromGuidedFlow() ? formatCommandLine(createArgs(answers, context)) : undefined,
    }),
  )
}
