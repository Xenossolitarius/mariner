import { FILES } from '../../constants'
import { isInteractive, renderBox, style } from '../ui'

/*
 * What `sail create` prints and asks. A module of its own (not ../messages/index.ts): only the create
 * command's lazy chunk loads it.
 */

// Questions

export const NAME_QUESTION = 'App name?'

export const NAME_PLACEHOLDER = 'my-app'

export const DIR_QUESTION = 'Where?'

export const FRAMEWORK_QUESTION = 'Framework?'

export const FRAMEWORK_OPTIONS = [
  { value: 'vue', label: 'Vue', hint: 'createVueNavigator' },
  { value: 'react', label: 'React', hint: 'createReactNavigator' },
  { value: 'preact', label: 'Preact', hint: 'createPreactNavigator' },
  { value: 'svelte', label: 'Svelte', hint: 'createSvelteNavigator' },
  { value: 'solid', label: 'Solid', hint: 'createSolidNavigator (Solid 2)' },
  { value: 'lit', label: 'Lit', hint: 'createLitNavigator (web components)' },
  { value: 'vanilla', label: 'Vanilla', hint: 'no framework: defineNavigator' },
] as const

export const LANGUAGE_QUESTION = 'Language?'

export const LANGUAGE_OPTIONS = [
  { value: 'ts', label: 'TypeScript', hint: 'with types for sail generate' },
  { value: 'js', label: 'JavaScript' },
] as const

export const FLEET_QUESTION = 'Fleet?'

export const NO_FLEET_OPTION = { label: 'No fleet', hint: 'it runs on its own' }

export const NEW_FLEET_OPTION = { label: 'A new fleet', hint: 'added to the fleet config' }

export const NEW_FLEET_NAME_QUESTION = 'Fleet name?'

export const FLEET_MODE_QUESTION = 'Fleet mode?'

export const FLEET_MODE_OPTIONS = [
  { value: 'isolated', label: 'Isolated', hint: 'a Vite server and a build per app' },
  { value: 'shared', label: 'Shared', hint: 'one Vite server and one build for the fleet' },
] as const

export const SHARED_QUESTION = 'Share dependencies by URL? (space selects; none: bundled)'

export const CARGO_QUESTION = 'Add a cargo (server data for useCargo())?'

/** Any framework: a plain navigator's template has its own `render` and `hydrate` */
export const SSR_QUESTION = 'Render on the server (ssr: true, experimental)?'

// Problems with an answer

export const INVALID_NAME =
  'An app name is lowercase letters, digits, - and _, starting with a letter or digit (it is the URL: /{name}/navigator.js)'

export const APP_EXISTS = (name: string, folder: string) => `There is an app named ${name} already (${folder})`

export const INVALID_FLEET_NAME = 'A fleet name is lowercase letters, digits, - and _, starting with a letter or digit'

export const FLEET_EXISTS = (name: string) => `There is a fleet named ${name} already: join it with --fleet ${name}`

export const INVALID_PACKAGE = (name: string) => `"${name}" is no package name`

export const DIR_OUTSIDE = (cwd: string) => `The app goes inside ${cwd}, where sail finds apps`

export const DIR_IN_NODE_MODULES = 'Not in node_modules or dist: sail never looks for apps there'

export const DIR_IN_APP = (name: string, folder: string) =>
  `That is inside the app ${name} (${folder}): pick a folder next to it`

export const DIR_NOT_EMPTY = (folder: string) => `${folder} exists and is not empty: nothing is ever overwritten`

// Errors without a terminal, and their hints

export const NAME_REQUIRED = 'Name the app'

export const FRAMEWORK_REQUIRED = 'Pick a framework'

export const CREATE_HINT =
  'Run sail create <name> --framework vue|react|preact|svelte|solid|lit|vanilla (in a terminal, plain sail create asks)'

export const NAME_HINT = 'Pass another name: sail create <name>'

export const DIR_HINT = 'Pass another folder with --dir <path>, inside the workspace, or another name'

export const FLEET_MODE_ALONE = '--fleet-mode sets the mode of a new fleet'

export const FLEET_MODE_HINT = 'Pass it with the new fleet: --new-fleet <name> --fleet-mode shared'

export const FLEET_JOIN_HINT = (fleets: string[]) =>
  `Join one with --fleet <name> (${fleets.join(', ') || 'none yet'}), or start one with --new-fleet <name>`

export const FLEET_CONFIG_HINT = 'Fix the fleet config first (sail doctor shows what is wrong), or leave --fleet out'

export const SHARED_HINT = 'Name packages: --shared vue,pinia'

export const CREATE_FAILED = (message: string) => `Could not create the app: ${message}`

export const CREATE_FAILED_HINT = 'Nothing was left behind: every file it wrote is removed again'

// Done

const FRAMEWORK_NAMES = {
  vue: 'Vue',
  react: 'React',
  preact: 'Preact',
  svelte: 'Svelte',
  solid: 'Solid',
  lit: 'Lit',
  vanilla: 'Vanilla',
} as const
const LANGUAGE_NAMES = { ts: 'TypeScript', js: 'JavaScript' } as const

/** `Vue · TypeScript`, `· server-rendered` with `ssr: true` */
export const KIND = (framework: keyof typeof FRAMEWORK_NAMES, language: keyof typeof LANGUAGE_NAMES, ssr = false) =>
  `${FRAMEWORK_NAMES[framework]} · ${LANGUAGE_NAMES[language]}${ssr ? ' · server-rendered' : ''}`

export const CREATED = (
  folder: string,
  framework: keyof typeof FRAMEWORK_NAMES,
  language: keyof typeof LANGUAGE_NAMES,
  ssr = false,
) => `Created ${folder} ${style('dim', `(${KIND(framework, language, ssr)})`)}`

/** In the summary of an app made with `ssr: true` (server rendering): where it shows */
export const SSR_CREATED =
  "ssr: true (experimental): sail dev's preview page renders it on the server; sail build writes its server module"

/** What happened to the fleet config (`file`: the one there is) */
export const FLEET_JOINED = (app: string, fleet: string, file: string = FILES.fleet) => `${file}: ${app} joins ${fleet}`

export const FLEET_CREATED = (app: string, fleet: string, mode: string, file: string = FILES.fleet) =>
  `${file}: new ${mode} fleet ${fleet} with ${app}`

/** The file's code makes its fleets some other way than written out: sail changes nothing in it */
export const FLEET_BY_HAND = (app: string, fleet: string, file: string) =>
  `${file}: add ${app} to ${fleet} yourself (the file does not write its apps out as a list)`

export const NOT_DISCOVERED = (folder: string) =>
  `sail does not find an app in ${folder}: run sail from the folder that holds it`

export const NOT_IN_WORKSPACE = (folder: string) =>
  `pnpm-workspace.yaml does not list ${folder}: add it to packages, or pnpm install skips it`

export type CreatedSummary = {
  name: string
  folder: string
  /** `Vue · TypeScript` */
  kind: string
  files: string[]
  fleet?: string
  /** Made with `ssr: true` (server rendering): a line says where it shows */
  ssr?: boolean
  /** What to run next: install, then the dev server */
  next: string[]
  /** The command line that does the same without prompts, when something was asked */
  line?: string
}

/** The app is written: its files, the fleet change, what to run next (a box in a terminal, plain lines otherwise) */
export const CREATED_SUMMARY = ({ name, folder, kind, files, fleet, ssr, next, line }: CreatedSummary) => {
  if (!isInteractive()) {
    return [
      `Created ${folder} (${kind}): ${files.join(', ')}`,
      ...(fleet ? [fleet] : []),
      ...(ssr ? [SSR_CREATED] : []),
      `Next: ${next.join(', then ')}`,
      ...(line ? [`Without prompts: ${line}`] : []),
    ].join('\n')
  }
  const lines = [
    style('bold', folder),
    ...files.map((file) => `  ${style('green', '+')} ${file}`),
    ...(fleet ? ['', style('dim', fleet)] : []),
    ...(ssr ? ['', style('dim', SSR_CREATED)] : []),
    '',
    style('dim', 'Next:'),
    ...next.map((command) => `  ${style('cyan', command)}`),
    ...(line ? ['', style('dim', 'Without prompts:'), `  ${style('cyan', line)}`] : []),
  ]
  return renderBox(lines.join('\n'), ` ${name} `, {
    rounded: true,
    contentPadding: 2,
    formatBorder: (text) => style('green', text),
  })
}
