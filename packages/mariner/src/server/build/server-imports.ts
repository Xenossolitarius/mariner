import fs from 'node:fs'
import path from 'node:path'
import { NAVIGATOR_MODULE_PREFIX } from '../../constants'
import { declarationSources } from '../dev/sources'
import { moduleCode } from '../helm/scan'
import { loadParser, type Parser } from '../link/specifiers'

// The other apps an `ssr` app's code imports (`navigator:*`), found without building: what `sail doctor` checks (each
// one must render on the server, unless it is in the app's shared fleet) and what `sail dev`'s renderer loads for a
// page view (`importedApps`)

/**
 * An import of another app in an app's source: the file (relative to the app, with `/`) and the specifier; `exportAll`:
 * an `export * from` it, which a server module cannot have (a server build refuses it)
 */
export type NavigatorImport = { file: string; source: string; exportAll?: true }

/** `import('navigator:x')`'s argument when it is a plain string: the specifier */
const LITERAL = /^(['"`])([^'"`$\\]*)\1$/

/**
 * The imports of other apps (`navigator:*`) in an app's navigator (`entry`) and the files its relative imports reach,
 * as the types watcher follows them (`dev/sources.ts`): each file that names `navigator:` read with Rolldown's parser
 * (a Vue component's script blocks), static imports and re-exports that are not type-only (TypeScript drops those)
 * and `import()` of a string. A file that does not parse is left out: its build says why
 */
export const navigatorImports = async (root: string, entry: string): Promise<NavigatorImport[]> =>
  (await scanImports(root, entry)).found

/** The imports found and the files read with their modification times (which say when to read them again) */
const scanImports = async (root: string, entry: string) => {
  const found: NavigatorImport[] = []
  const read = new Map<string, number>()
  let parser: Parser | undefined
  for (const file of declarationSources(entry)) {
    try {
      read.set(file, fs.statSync(file).mtimeMs)
    } catch {
      read.set(file, -1)
    }
    let text: string
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (!text.includes(NAVIGATOR_MODULE_PREFIX)) continue
    parser ??= await loadParser()
    const { code, language } = moduleCode(file, text)
    const result = parser(`module.${language}`, code)
    if (result.errors.length > 0) continue
    const { staticImports, staticExports, dynamicImports } = result.module
    const exportsAll = new Set(
      staticExports.flatMap((record) =>
        record.entries.flatMap((one) =>
          one.moduleRequest && !one.isType && one.importName.kind === 'AllButDefault' ? [one.moduleRequest.value] : [],
        ),
      ),
    )
    const sources = [
      ...staticImports
        .filter((record) => record.entries.length === 0 || record.entries.some((one) => !one.isType))
        .map((record) => record.moduleRequest.value),
      ...staticExports.flatMap((record) =>
        record.entries.flatMap((one) => (one.moduleRequest && !one.isType ? [one.moduleRequest.value] : [])),
      ),
      ...dynamicImports.flatMap(({ moduleRequest }) => {
        const literal = LITERAL.exec(code.slice(moduleRequest.start, moduleRequest.end))
        return literal ? [literal[2]] : []
      }),
    ]
    const relative = path.relative(root, file).split(path.sep).join('/')
    for (const source of new Set(sources)) {
      if (!source.startsWith(NAVIGATOR_MODULE_PREFIX)) continue
      found.push({ file: relative, source, ...(exportsAll.has(source) && { exportAll: true as const }) })
    }
  }
  return { found, read }
}

/** The files a scan read have not changed since (same modification times) */
const unchanged = (read: Map<string, number>) => {
  for (const [file, at] of read) {
    let now: number
    try {
      now = fs.statSync(file).mtimeMs
    } catch {
      now = -1
    }
    if (now !== at) return false
  }
  return true
}

const scans = new Map<string, Promise<{ apps: string[]; read: Map<string, number> }>>()

/**
 * The apps an app's code imports (`navigator:{app}`, each once, in the order found), read again when a file the last
 * read saw changed (`sail dev`: the apps a page view of it needs). The app itself left out
 */
export const importedApps = async (root: string, entry: string, self?: string): Promise<string[]> => {
  const key = `${root}\0${entry}`
  const cached = scans.get(key)
  if (cached) {
    const last = await cached.catch(() => undefined)
    if (last && unchanged(last.read)) return last.apps
  }
  const scanning = scanImports(root, entry).then(({ found, read }) => ({
    apps: [...new Set(found.map((one) => one.source.slice(NAVIGATOR_MODULE_PREFIX.length)))].filter(
      (app) => app !== self,
    ),
    read,
  }))
  scans.set(key, scanning)
  return (await scanning).apps
}
