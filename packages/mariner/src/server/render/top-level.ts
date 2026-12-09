import { loadParser, type Parser } from '../link/specifiers'

// Server rendering (experimental): a module's `useCargo()` calls that run when the module is evaluated. A server module
// is evaluated once per process, so such a call reads no page view's cargo

/** A top-level `useCargo()` in a server module of an app whose cargo is per request */
export const TOP_LEVEL_CARGO = (file: string, count: number, mode: string) =>
  `${file} calls useCargo() ${count === 1 ? 'once' : `${count} times`} outside a function: the server module runs it once per process, not per page view, so it gets null there (${mode} cargo). Call it in the component (a setup, a render)`

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

/** The languages to parse a module's code as, by its id (as Vite gives it to a transform): the ones to try, in order */
const languagesOf = (id: string) => {
  const file = id.split('?')[0]
  if (/\.[cm]?ts$/.test(file)) return ['ts']
  if (file.endsWith('.tsx')) return ['tsx']
  if (/\.[cm]?jsx?$/.test(file)) return ['jsx']
  return ['ts', 'tsx'] // a framework's file (`.vue`) as its plugin compiled it
}

type Node = { type?: unknown; [key: string]: unknown }

/**
 * How many `useCargo()` calls of a module are outside every function: those run once, when the module is evaluated.
 * 0 when its code does not parse
 */
export const topLevelCargoCalls = (parser: Parser, id: string, code: string): number => {
  let program: unknown
  for (const language of languagesOf(id)) {
    const result = parser(`module.${language}`, code)
    if (result.errors.length === 0) {
      program = result.program
      break
    }
  }
  if (!program) return 0
  let found = 0
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    const node = value as Node
    if (typeof node.type === 'string' && FUNCTIONS.has(node.type)) return
    if (node.type === 'CallExpression') {
      const callee = node.callee as Node | undefined
      if (callee?.type === 'Identifier' && callee.name === 'useCargo') found++
    }
    for (const key in node) if (key !== 'type') visit(node[key])
  }
  visit(program)
  return found
}

/**
 * The check a server build runs on each module that calls `useCargo()` (`resolveCargo({ server: true })`, which loads
 * this chunk only then): the `ssr-cargo` message for its top-level calls (`file` relative to the app), else undefined
 */
export const topLevelCargoCheck = async () => {
  const parser = await loadParser()
  return (id: string, code: string, file: string, mode: string) => {
    const count = topLevelCargoCalls(parser, id, code)
    return count > 0 ? TOP_LEVEL_CARGO(file, count, mode) : undefined
  }
}
