import fs from 'node:fs'
import path from 'node:path'
import { NAVIGATOR_MODULE_PREFIX } from '../../constants'
import { declarationSources } from '../dev/sources'
import { moduleCode } from '../helm/scan'
import { loadParser, type Parser } from '../link/specifiers'

// What the server build of an `ssr` app refuses (`SERVER_NAVIGATOR_IMPORT`), found without building: `sail doctor`

/** An import of another app in an app's source: the file (relative to the app, with `/`) and the specifier */
export type NavigatorImport = { file: string; source: string }

/** `import('navigator:x')`'s argument when it is a plain string: the specifier */
const LITERAL = /^(['"`])([^'"`$\\]*)\1$/

/**
 * The imports of other apps (`navigator:*`) in an app's navigator (`entry`) and the files its relative imports reach,
 * as the types watcher follows them (`dev/sources.ts`): each file that names `navigator:` read with Rolldown's parser
 * (a Vue component's script blocks), static imports and re-exports that are not type-only (TypeScript drops those)
 * and `import()` of a string. A file that does not parse is left out: its build says why
 */
export const navigatorImports = async (root: string, entry: string): Promise<NavigatorImport[]> => {
  const found: NavigatorImport[] = []
  let parser: Parser | undefined
  for (const file of declarationSources(entry)) {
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
      if (source.startsWith(NAVIGATOR_MODULE_PREFIX)) found.push({ file: relative, source })
    }
  }
  return found
}
