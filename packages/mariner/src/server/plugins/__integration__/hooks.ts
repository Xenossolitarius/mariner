import type { Plugin } from 'vite'

// Calls a plugin hook the way Vite and Rolldown do: an object hook's handler runs only when its
// filter matches (`id` against the id, `code` against the code), so tests cover the filters too.
// `this` is a stand-in for the plugin context, with what the hooks under test use.

type Pattern = string | RegExp
type PatternFilter = Pattern | Pattern[] | { include?: Pattern | Pattern[]; exclude?: Pattern | Pattern[] }
type HookFilter = { id?: PatternFilter; code?: PatternFilter }

const toList = (value: Pattern | Pattern[] | undefined) => (value === undefined ? [] : [value].flat())

// A string matches code it is contained in; ids are only filtered with RegExps here
const test = (pattern: Pattern, value: string) =>
  typeof pattern === 'string' ? value.includes(pattern) : new RegExp(pattern.source, pattern.flags).test(value)

const matches = (filter: PatternFilter | undefined, value: string) => {
  if (filter === undefined) return true
  const { include, exclude } =
    typeof filter === 'object' && !Array.isArray(filter) && !(filter instanceof RegExp)
      ? filter
      : { include: filter, exclude: undefined }
  if (toList(exclude).some((pattern) => test(pattern, value))) return false
  const included = toList(include)
  return included.length === 0 || included.some((pattern) => test(pattern, value))
}

type AnyHandler = (this: unknown, ...args: unknown[]) => unknown

const handlerOf = (hook: unknown): { handler: AnyHandler; filter?: HookFilter } => {
  if (typeof hook === 'function') return { handler: hook as AnyHandler }
  if (hook && typeof hook === 'object' && 'handler' in hook) return hook as { handler: AnyHandler; filter?: HookFilter }
  throw new Error('not a hook')
}

export const filteredOut = Symbol('filtered out')

/** `resolveId(source, importer?, extra?)`, or `filteredOut` when its filter skips the id */
export const callResolveId = (
  plugin: Plugin,
  source: string,
  importer?: string,
  extra: object = {},
  context: object = {},
) => {
  const { handler, filter } = handlerOf(plugin.resolveId)
  if (!matches(filter?.id, source)) return filteredOut
  return handler.call(context, source, importer, extra)
}

/** `load(id)`, or `filteredOut` when its filter skips the id */
export const callLoad = (plugin: Plugin, id: string, context: object = {}) => {
  const { handler, filter } = handlerOf(plugin.load)
  if (!matches(filter?.id, id)) return filteredOut
  return handler.call(context, id, {})
}

/** `transform(code, id)`, or `filteredOut` when its filter skips the module */
export const callTransform = (plugin: Plugin, code: string, id: string, context: object = {}) => {
  const { handler, filter } = handlerOf(plugin.transform)
  if (!matches(filter?.id, id) || !matches(filter?.code, code)) return filteredOut
  return handler.call(context, code, id, {})
}
