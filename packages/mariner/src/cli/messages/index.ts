import chalk from 'chalk'
import boxen from 'boxen'
import type { MarinerProject } from '../../setup'

export const MARINER_DESCRIPTION = 'Sail - Mariner CLI tool for building Micro Frontends'

export const WORKING_IN = (path: string) => chalk.cyan(`Working in: ${path}`)

export const SELECTED_MODE_MESSAGE = (mode: string) => chalk.cyan(`Selected mode: ${mode}`)

export const EXITING = chalk.cyan('Mariner exiting...')

export const INVALID_OPTION = (message: string) => chalk.red.bold(message)

// Discovery and selection

export const ENLISTING_NAVIGATORS = 'Enlisting navigators...'

export const MARINER_LOADED = chalk.green.bold('Mariner loaded')

export const FOUND_FLEET_CONFIG = chalk.green.bold('Found fleet config')

export const NO_NAVIGATORS_FOUND = chalk.bold.red('No navigators found!')

export const NAVIGATORS_FOUND = (navigators: unknown[]) =>
  chalk.bold.green(`Found ${navigators.length} ${navigators.length === 1 ? 'navigator' : 'navigators'}`)

/** Why an app cannot be selected: an app is valid exactly when it has a navigator */
export const INVALID_NAVIGATOR_REASON = 'Missing navigator'

export const SKIPPING_INVALID_NAVIGATORS = (projects: MarinerProject[]) =>
  chalk.yellow.bold(`Skipping ${projects.map((project) => project.mariner).join(', ')}: ${INVALID_NAVIGATOR_REASON}`)

export const SELECT_MARINERS = 'Select mariners'

export const SELECT_FLEET = 'Select fleet'

export const NO_SELECTED_NAVIGATORS = chalk.bold.cyan('\nNo selected navigators. ')

export const USING_ALL_IGNORING_SELECTION = chalk.yellow.bold(`Using 'all'. Ignoring all other selection `)

export const IGNORING_FLEET_NO_CONFIG = chalk.yellow.bold('Ignoring fleet option, no fleet config found')

export const UNKNOWN_FLEET = (fleet: string, fleets: string[]) =>
  chalk.red.bold(`No fleet named "${fleet}" in the fleet config (fleets: ${fleets.join(', ') || 'none'})`)

export const RUN_SINGLE_NAVIGATOR = chalk.cyan.bold('Selecting one navigator')

// Commands

export const STARTING_DEV_SERVER = chalk.cyan.bold('Starting dev server...')

export const STARTING_BUILD = chalk.cyan.bold('Building...')

export const STARTING_SERVE = chalk.cyan.bold('Starting production server...')

export const GENERATING_TYPES = chalk.cyan.bold('Generating types...')

const readyBox = (title: string, borderColor: string, url: string, navigators: string[]) => {
  const apps = navigators.map((n) => `  ${chalk.green('➜')} ${chalk.bold(n)}`).join('\n')
  return boxen(`${chalk.green.bold(url)}\n\n${chalk.dim('Navigators:')}\n${apps}`, {
    padding: 1,
    borderColor,
    borderStyle: 'round',
    title,
    titleAlignment: 'center',
  })
}

export const SERVER_READY = (url: string, navigators: string[]) => readyBox('Mariner Dev', 'green', url, navigators)

export const SERVE_READY = (url: string, navigators: string[]) => readyBox('Mariner Serve', 'cyan', url, navigators)

// Import map

export const IMPORT_MAP_WRITTEN = (dir: string, result: { apps: string[]; map: { imports: Record<string, string> } }) =>
  chalk.green.bold(`Import map written to ${dir}/importmap.json and importmap.js`) +
  chalk.dim(` (${result.apps.length} apps, ${Object.keys(result.map.imports).length} entries)`)

export const IMPORT_MAP_PROBLEMS = (problems: string[]) =>
  chalk.red.bold('Import map not written:\n') + problems.map((problem) => chalk.red(`  ✗ ${problem}`)).join('\n')

export const IMPORT_MAP_WARNINGS = (warnings: string[]) =>
  chalk.yellow.bold('Warnings:\n') + warnings.map((warning) => chalk.yellow(`  ! ${warning}`)).join('\n')
