import type { Parser } from '../link/specifiers'

/**
 * What an app imports from other apps' navigators, as `mariner-manifest.json` records it (`imports`): app →
 * the names, sorted. {@link ALL_NAMES} stands for a namespace import, an `export *` and an `import()`, whose
 * names the build cannot tell; an import for its side effects only names no name
 */
export type NavigatorImports = Record<string, string[]>

/** Every name: what `import * as`, `export * from` and `import()` of a navigator take */
export const ALL_NAMES = '*'

type ImportName = { kind: string; name: string | null }

/** The text of a string literal between `start` and `end` (quotes included), or null for anything else */
const literal = (code: string, start: number, end: number) => {
  const quote = code[start]
  if ((quote !== '"' && quote !== "'" && quote !== '`') || code[end - 1] !== quote || end - start < 2) return null
  const value = code.slice(start + 1, end - 1)
  return value.includes('\\') || value.includes('${') ? null : value
}

/**
 * Adds what one module of an app imports from navigators to `found` (app → names). `navigatorOf` names the
 * app a specifier is the navigator of (`/app2/navigator.js`, or in a shared fleet a relative URL of another
 * entry), undefined for anything else. Type-only imports are not imports
 */
export const collectNavigatorImports = (
  parser: Parser,
  file: string,
  code: string,
  navigatorOf: (specifier: string) => string | undefined,
  found: Map<string, Set<string>>,
) => {
  const { module, errors } = parser(file.endsWith('.js') ? file : `${file}.js`, code)
  if (errors.length > 0) throw new Error(`Cannot parse ${file}: ${errors[0].message}`)
  const add = (specifier: string, name?: string) => {
    const app = navigatorOf(specifier)
    if (app === undefined) return
    let names = found.get(app)
    if (!names) found.set(app, (names = new Set()))
    if (name !== undefined) names.add(name)
  }
  const nameOf = ({ kind, name }: ImportName) => {
    if (kind === 'Name' && name) return name
    if (kind === 'Default') return 'default'
    return ALL_NAMES
  }

  for (const record of module.staticImports) {
    const entries = record.entries.filter((entry) => !entry.isType)
    if (entries.length === 0) add(record.moduleRequest.value)
    for (const entry of entries) add(record.moduleRequest.value, nameOf(entry.importName))
  }
  for (const record of module.staticExports) {
    for (const entry of record.entries) {
      if (!entry.moduleRequest || entry.isType) continue
      const { kind } = entry.importName
      add(entry.moduleRequest.value, kind === 'None' ? undefined : nameOf(entry.importName))
    }
  }
  for (const record of module.dynamicImports) {
    const specifier = literal(code, record.moduleRequest.start, record.moduleRequest.end)
    if (specifier !== null) add(specifier, ALL_NAMES)
  }
  return found
}

/** The names found, as the manifest records them: apps and names sorted */
export const recordedImports = (found: Map<string, Set<string>>): NavigatorImports =>
  Object.fromEntries([...found.keys()].sort().map((app) => [app, [...found.get(app)!].sort()] as [string, string[]]))
