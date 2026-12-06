import fs from 'node:fs/promises'
import path from 'node:path'
import { FILES, NAVIGATOR_MODULE_PREFIX } from '../../constants'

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

export type CombineOptions = {
  /**
   * The apps whose block in the file as it is stays when they were not generated this time (`sail dev`
   * regenerates the apps whose files changed; an app that failed keeps its last declarations). Without it
   * the file has the generated apps only; with it, nothing generated leaves the file as it is
   */
  keep?: string[]
}

/**
 * Combines each app's `.mariner/<app>/index.d.ts` into `.mariner/mariner.d.ts` (the apps in name order),
 * then removes the app dirs. `log` gets the outcome; resolves with the file and the apps in it (null when
 * nothing was written)
 */
export const generateMarinerTypeFile = async (
  log: (message: string) => void = console.log,
  options: CombineOptions = {},
): Promise<{ file: string; apps: string[] } | null> => {
  const typeDir = path.join(process.cwd(), FILES.typeDir)
  const file = path.join(typeDir, FILES.typeFile)

  const generated = await findAppTypeDirs(typeDir)
  if (generated.length === 0) {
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
  await fs.writeFile(file, parts.join('\n'))

  for (const app of generated) {
    await fs.rm(path.join(typeDir, app), { recursive: true })
  }
  log('Mariner type file generated successfully.')
  return { file, apps }
}
