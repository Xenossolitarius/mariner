import fs from 'node:fs/promises'
import path from 'node:path'
import { FILES, NAVIGATOR_MODULE_PREFIX } from '../../constants'
import { routeParts } from '../helm/tables'
import type { HelmRoute, HelmRoutes, HelmValueType } from '../helm/types'

const INDEX_DTS = 'index.d.ts'

/** The app dirs the type workers wrote an `index.d.ts` into (none when there is no type dir yet) */
const findAppTypeDirs = async (typeDir: string) => {
  const apps: string[] = []
  let entries
  try {
    entries = await fs.readdir(typeDir, { withFileTypes: true })
  } catch {
    return apps
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    try {
      await fs.access(path.join(typeDir, entry.name, INDEX_DTS))
      apps.push(entry.name)
    } catch {
      // No declarations for this app
    }
  }
  return apps
}

/** An app's declarations as the body of `declare module 'navigator:<app>'`, indented */
export const moduleBlock = (app: string, declarations: string) => {
  const body = declarations
    .replaceAll('declare ', '') // already inside a declare module
    .split('\n')
    .map((line) => '  ' + line)
    .join('\n')
  return `declare module '${NAVIGATOR_MODULE_PREFIX}${app}' {\n\n${body}\n}`
}

/**
 * The apps' blocks in a combined file as it was written (`declare module 'navigator:app1' {` to its `}`:
 * every line between is indented), by app; none when there is no file
 */
export const readModuleBlocks = async (file: string) => {
  let text: string
  try {
    text = await fs.readFile(file, 'utf-8')
  } catch {
    return new Map<string, string>()
  }
  return moduleBlocksOf(text)
}

/** The apps' blocks in a text of `declare module 'navigator:…'` blocks, as `moduleBlock` writes them, by app */
export const moduleBlocksOf = (text: string) => {
  const pattern = new RegExp(`^declare module '${NAVIGATOR_MODULE_PREFIX}([^']+)' \\{\\n[\\s\\S]*?\\n\\}$`, 'gm')
  return new Map([...text.matchAll(pattern)].map((match): [string, string] => [match[1], match[0]]))
}

/** Whether an app's declarations export a `navigator` (`export const navigator: …`, `export { navigator }`) */
export const exportsNavigator = (declarations: string) =>
  /\bexport\s+(?:declare\s+)?(?:const|let|var)\s+navigator\b/.test(declarations) ||
  [...declarations.matchAll(/\bexport\s*\{([^}]*)\}/g)].some(([, names]) =>
    names.split(',').some((name) => /^(?:navigator|[\w$]+\s+as\s+navigator)$/.test(name.trim())),
  )

/**
 * The apps' entries of `MarinerIslands` (a global interface `mariner-fe/island` declares): the props of
 * each app's navigator by its name, so `MarinerIslandElement<'app1'>` types `props`. The file is a global
 * script (only `declare module` blocks), so the interface merges with the package's
 */
const islandsBlock = (apps: string[]) =>
  [
    "/** The props of each app's navigator, for typed <mariner-island> elements (`MarinerIslandElement<'app1'>`) */",
    'interface MarinerIslands {',
    ...apps.map(
      (app) =>
        `  '${app}': import('mariner-fe/navigator').NavigatorProps<typeof import('${NAVIGATOR_MODULE_PREFIX}${app}').navigator>`,
    ),
    '}',
  ].join('\n')

/** A string as a type literal writes it */
const quoted = (text: string) => `'${text.replace(/[\\']/g, '\\$&')}'`

/** A property name as a type literal writes it: bare when it is an identifier, else quoted */
const propertyName = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : quoted(name))

/** What a param holds as a type: `number`, a list's values as a union, else `string` */
const valueTypeText = (type: HelmValueType | undefined) =>
  Array.isArray(type) ? type.map(quoted).join(' | ') || 'never' : type === 'number' ? 'number' : 'string'

/**
 * The params of a route as a type literal, as `mariner-fe/helm`'s `ParamsOf` types them: every segment of its pattern
 * starting with `:` is a param, `:name` and `:name+` required, `:name?` and `:name*` optional, each of the type its
 * route gives it, else a string (`/shop/:id/reviews/:page?` with `id` a number → `{ id: number; page?: string }`, `/` →
 * `{}`)
 */
export const routeParamsType = (route: HelmRoute) => {
  const { path: pattern, params: types } = routeParts(route)
  const params = pattern
    .split('/')
    .filter((segment) => segment.startsWith(':'))
    .map((segment) => {
      const name = segment.slice(1)
      const modifier = /[?*+]$/.exec(name)?.[0]
      const param = modifier ? name.slice(0, -1) : name
      return `${propertyName(param)}${modifier === '?' || modifier === '*' ? '?' : ''}: ${valueTypeText(types[param])}`
    })
  return params.length > 0 ? `{ ${params.join('; ')} }` : '{}'
}

/** The first line of the routes block: what finds it in the file again (`withRoutesBlock`) */
const ROUTES_DOC =
  "/** Each app's routes by 'app:name', with their params: mariner-fe/helm's helm(key), useHelm(key), href, navigate and HelmLink check them */"

/** The routes block as the file has it, from its doc line to the interface's closing brace */
const ROUTES_BLOCK =
  /^\/\*\* Each app's routes by [^\n]*\n(?:interface|declare interface) MarinerRoutes \{\n[\s\S]*?\n\}$/m

/**
 * The apps' entries of `MarinerRoutes` (a global interface `mariner-fe/helm` declares): each named route by
 * `'app:name'` with its params (`routeParamsType`), its pattern in a doc comment; the apps in name order. Read from the
 * apps' source by Mariner's parser, JavaScript apps too. A top-level interface: the file is a global script (only
 * `declare module` blocks), so it merges with the package's, as `MarinerIslands` does. Empty without routes
 */
export const routesBlock = (routes: HelmRoutes) => {
  const entries = Object.keys(routes)
    .sort()
    .flatMap((app) =>
      Object.entries(routes[app]).map(([name, route]) => [
        `  /** ${routeParts(route).path.replaceAll('*/', '*\\/')} */`,
        `  ${quoted(`${app}:${name}`)}: ${routeParamsType(route)}`,
      ]),
    )
  return entries.length > 0 ? [ROUTES_DOC, 'interface MarinerRoutes {', ...entries.flat(), '}'].join('\n') : ''
}

/** How many routes a routes map names */
export const routeCount = (routes: HelmRoutes) =>
  Object.values(routes).reduce((count, table) => count + Object.keys(table).length, 0)

/**
 * The combined file's text with `block` as its routes block: in place of the one it has, else at the end; an empty
 * block removes it
 */
export const withRoutesBlock = (text: string, block: string) => {
  if (ROUTES_BLOCK.test(text)) {
    const replaced = text.replace(ROUTES_BLOCK, block)
    return block ? replaced : replaced.replace(/\n+$/, '')
  }
  if (!block) return text
  return text ? `${text}\n${block}` : block
}

export type CombineOptions = {
  /**
   * The apps whose block in the file as it is stays when they were not generated this time (`sail dev`
   * regenerates the apps whose files changed; an app that failed keeps its last declarations). Without it
   * the file has the generated apps only; with it, nothing generated leaves the file as it is
   */
  keep?: string[]
  /** Every app's named routes, for `MarinerRoutes` (`routesBlock`): JavaScript apps' too */
  routes?: HelmRoutes
}

/**
 * Combines each app's `.mariner/<app>/index.d.ts` into `.mariner/mariner.d.ts` (the apps in name order),
 * then `MarinerIslands` and `MarinerRoutes` (`options.routes`), and removes the app dirs. `log` gets the outcome;
 * resolves with the file and the apps in it (null when nothing was written: no declarations generated, and no
 * routes without `keep`)
 */
export const generateMarinerTypeFile = async (
  log: (message: string) => void = console.log,
  options: CombineOptions = {},
): Promise<{ file: string; apps: string[] } | null> => {
  const typeDir = path.join(process.cwd(), FILES.typeDir)
  const file = path.join(typeDir, FILES.typeFile)

  const generated = await findAppTypeDirs(typeDir)
  const routes = routesBlock(options.routes ?? {})
  if (generated.length === 0 && (options.keep || !routes)) {
    log('Error: No types generated')
    return null
  }

  const blocks = new Map<string, string>()
  if (options.keep) {
    for (const [app, block] of await readModuleBlocks(file)) {
      if (options.keep.includes(app)) blocks.set(app, block)
    }
  }
  for (const app of generated) {
    blocks.set(app, moduleBlock(app, await fs.readFile(path.join(typeDir, app, INDEX_DTS), 'utf-8')))
  }

  const apps = [...blocks.keys()].sort()
  const navigators = apps.filter((app) => exportsNavigator(blocks.get(app)!))
  const parts = apps.map((app) => blocks.get(app)!)
  if (navigators.length > 0) parts.push(islandsBlock(navigators))
  if (routes) parts.push(routes)
  await fs.mkdir(typeDir, { recursive: true })
  await fs.writeFile(file, parts.join('\n'))

  for (const app of generated) {
    await fs.rm(path.join(typeDir, app), { recursive: true })
  }
  log('Mariner type file generated successfully.')
  return { file, apps }
}

/**
 * `sail dev`: the routes block of `.mariner/mariner.d.ts` written again from the apps' routes now, the rest of the
 * file as it is (the file made when there is none). Resolves with the file when that changed it, else null
 */
export const writeRoutesBlock = async (
  routes: HelmRoutes,
  file = path.join(process.cwd(), FILES.typeDir, FILES.typeFile),
) => {
  const text = await fs.readFile(file, 'utf-8').catch(() => '')
  const next = withRoutesBlock(text, routesBlock(routes))
  if (next === text) return null
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, next)
  return file
}
