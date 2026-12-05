import chalk from 'chalk'
import boxen from 'boxen'
import { MarinerProject } from '../../setup'

export const ENLISTING_NAVIGATORS = 'Enlisting navigators...'

export const NO_NAVIGATORS_FOUND = chalk.bold.red('No navigators found!')

export const NO_SELECTED_NAVIGATORS = chalk.bold.cyan('\nNo selected navigators. ')

export const NAVIGATORS_FOUND = (navigators: unknown[]) =>
  chalk.bold.green(`Found ${navigators.length} ${navigators.length === 1 ? 'navigator' : 'navigators'}`)

export const SELECT_MARINERS = 'Select mariners'

export const EXITING = chalk.cyan('Mariner exiting...')

export const INVALID_NAVIGATOR_REASON = (projectData: MarinerProject) =>
  !projectData.navigator ? `Missing navigator` : !projectData.packageJson ? 'Missing package.json' : 'Unknown'

export const MARINER_DESCRIPTION = 'Sail - Mariner CLI tool for building Micro Frontends'

export const STARTING_DEV_SERVER = chalk.cyan.bold('Starting dev server...')

export const STARTING_BUILD = chalk.cyan.bold('Building...')

export const STARTING_SERVE = chalk.cyan.bold('Starting production server...')

export const SERVE_READY = (url: string, navigators: string[]) => {
  const apps = navigators.map((n) => `  ${chalk.green('➜')} ${chalk.bold(n)}`).join('\n')
  return boxen(`${chalk.green.bold(url)}\n\n${chalk.dim('Navigators:')}\n${apps}`, {
    padding: 1,
    borderColor: 'cyan',
    borderStyle: 'round',
    title: 'Mariner Serve',
    titleAlignment: 'center',
  })
}

export const GENERATING_TYPES = chalk.cyan.bold('Generating types...')

export const SELECTED_MODE_MESSAGE = (mode?: string) => mode && chalk.cyan(`Selected mode: ${mode}`)

export const FOUND_FLEET_CONFIG = chalk.green.bold('Found fleet config')

export const MARINER_LOADED = chalk.green.bold('Mariner loaded')

export const DISPATCH_ENTIRE_FLEET = chalk.blue.bold('Dispatching entire fleet')

export const USING_ALL_IGNORING_SELECTION = chalk.yellow.bold(`Using 'all'. Ignoring all other selection `)

export const IGNORING_FLEET_NO_CONFIG = chalk.yellow.bold('Ignoring fleet option, no fleet config found')

export const SELECT_FLEET = 'Select fleet'

export const RUN_SINGLE_NAVIGATOR = chalk.cyan.bold('Selecting one navigator')

export const WORKING_IN = (path?: string) => path && chalk.cyan(`Working in: ${path}`)

export const SERVER_READY = (url: string, navigators: string[]) => {
  const apps = navigators.map((n) => `  ${chalk.green('➜')} ${chalk.bold(n)}`).join('\n')
  return boxen(`${chalk.green.bold(url)}\n\n${chalk.dim('Navigators:')}\n${apps}`, {
    padding: 1,
    borderColor: 'green',
    borderStyle: 'round',
    title: 'Mariner Dev',
    titleAlignment: 'center',
  })
}

export const IMPORT_MAP_WRITTEN = (dir: string, result: { apps: string[]; map: { imports: Record<string, string> } }) =>
  chalk.green.bold(`Import map written to ${dir}/importmap.json and importmap.js`) +
  chalk.dim(` (${result.apps.length} apps, ${Object.keys(result.map.imports).length} entries)`)

export const IMPORT_MAP_PROBLEMS = (problems: string[]) =>
  chalk.red.bold('Import map not written:\n') + problems.map((problem) => chalk.red(`  ✗ ${problem}`)).join('\n')

export const IMPORT_MAP_WARNINGS = (warnings: string[]) =>
  chalk.yellow.bold('Warnings:\n') + warnings.map((warning) => chalk.yellow(`  ! ${warning}`)).join('\n')

export const INVALID_OPTION = (message: string) => chalk.red.bold(message)
