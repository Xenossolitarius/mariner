import type { ParseResult } from 'rolldown/utils'

/** Where a module names another module: the text of the string, without its quotes */
export type SpecifierRef = {
  /** Offsets of the string's text in the code (UTF-16, as JavaScript strings index), quotes excluded */
  start: number
  end: number
  value: string
}

export type Parser = (filename: string, code: string) => ParseResult

let parser: Parser | undefined

/**
 * Rolldown's parser (oxc), loaded on first use: Rolldown is a dependency already (Vite runs on it), and
 * commands that never link do not load its parser entry
 */
export const loadParser = async (): Promise<Parser> => (parser ??= (await import('rolldown/utils')).parseSync)

const parse = (parser: Parser, file: string, code: string) => {
  const result = parser(file.endsWith('.js') ? file : `${file}.js`, code)
  if (result.errors.length > 0) throw new Error(`Cannot parse ${file}: ${result.errors[0].message}`)
  return result
}

/**
 * The string between a literal's quotes, or null when it cannot be rewritten as text: not a string or a
 * template literal without substitutions (`import("/a" + ".js")` starts and ends with a quote too), or
 * with escapes (built code never escapes a URL)
 */
const literalText = (code: string, start: number, end: number): SpecifierRef | null => {
  const quote = code[start]
  if (quote !== '"' && quote !== "'" && quote !== '`') return null
  if (code[end - 1] !== quote || end - start < 2) return null
  const value = code.slice(start + 1, end - 1)
  if (value.includes(quote) || value.includes('\\') || (quote === '`' && value.includes('${'))) return null
  return { start: start + 1, end: end - 1, value }
}

/**
 * The import specifiers of a module: static imports, re-exports (`export * from`, `export { x } from`) and
 * dynamic `import()` of a string or of a template literal without substitutions. An `import()` of anything
 * else (a variable, `\`./${name}.js\``) names no module the code can be checked for, and is left out.
 */
export const importSpecifiers = (parser: Parser, file: string, code: string): SpecifierRef[] => {
  const { module } = parse(parser, file, code)
  const refs = new Map<number, SpecifierRef>()
  const add = (ref: SpecifierRef | null) => {
    if (ref) refs.set(ref.start, ref)
  }
  for (const record of module.staticImports) {
    add(literalText(code, record.moduleRequest.start, record.moduleRequest.end))
  }
  for (const record of module.staticExports) {
    for (const entry of record.entries) {
      if (entry.moduleRequest) add(literalText(code, entry.moduleRequest.start, entry.moduleRequest.end))
    }
  }
  for (const record of module.dynamicImports) {
    add(literalText(code, record.moduleRequest.start, record.moduleRequest.end))
  }
  return [...refs.values()].sort((a, b) => a.start - b.start)
}

type Node = { type?: unknown; start?: number; end?: number; value?: unknown; expressions?: unknown[] }

/**
 * Every string literal and substitution-free template literal of a module, import specifiers included.
 * The link step reads them only in a module that names a file it renamed: Vite's preload helper lists the
 * chunks a dynamic import loads (`__vite__mapDeps(["./lazy-[hash].js", …])`) as plain strings.
 */
export const stringLiterals = (parser: Parser, file: string, code: string): SpecifierRef[] => {
  const { program } = parse(parser, file, code)
  const literals: SpecifierRef[] = []
  const stack: unknown[] = [program]
  while (stack.length > 0) {
    const node = stack.pop()
    if (Array.isArray(node)) {
      stack.push(...(node as unknown[]))
      continue
    }
    if (!node || typeof node !== 'object') continue
    const { type, start, end } = node as Node
    if (typeof start === 'number' && typeof end === 'number') {
      if (type === 'Literal' && typeof (node as Node).value === 'string') {
        const ref = literalText(code, start, end)
        if (ref) literals.push(ref)
        continue
      }
      if (type === 'TemplateLiteral' && (node as Node).expressions?.length === 0) {
        const ref = literalText(code, start, end)
        if (ref) literals.push(ref)
        continue
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'parent' && child && typeof child === 'object') stack.push(child)
    }
  }
  return literals.sort((a, b) => a.start - b.start)
}

/** Whether a module has a default export (a pointer re-exports it by name: `export *` leaves it out) */
export const hasDefaultExport = (parser: Parser, file: string, code: string) =>
  parse(parser, file, code).module.staticExports.some((record) =>
    record.entries.some((entry) => entry.exportName.kind === 'Default' || entry.exportName.name === 'default'),
  )
