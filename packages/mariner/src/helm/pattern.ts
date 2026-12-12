// Helm's route patterns: a small subset of URLPattern's pathname syntax (static segments, `:name`,
// `:name?`, `:name*`, `:name+`, each a whole segment), matched by Mariner's own code so the server and the browser
// agree (Node 22 has no URLPattern). A param (and a query key) may have a type, which says what text it takes.
// Imports nothing: the build and `sail check` can use it as it is

/**
 * What a param or a query key holds: a number (`Number`), one of a list, or any text (`String`, the default). In
 * writing (an app's manifest, the page's import map) `'number'` and `'string'`
 */
export type ValueType = NumberConstructor | StringConstructor | readonly string[] | 'number' | 'string'

/** A param's value: a number for one typed `Number`, else its text */
export type Value = string | number

/** A pattern's segment: static text (decoded), or a param with its modifier ('' one segment, `?` none or one, `*` any, `+` one or more) */
export type Part = string | [name: string, modifier: '' | '?' | '*' | '+']

/** A parsed pattern: its parts, its rank (static segments before params, params before optional ones), its params' types */
export type Compiled = {
  source: string
  parts: Part[]
  rank: number[]
  types: Readonly<Record<string, ValueType | undefined>>
}

/** A param segment: its name (a letter, `_` or `$` first; React Router's may have `-`) and its modifier */
const PARAM = /^:([A-Za-z_$][\w$-]*)([?*+]?)$/
/** What a static segment may not hold: the rest of URLPattern's syntax, which this subset does not take */
const RESERVED = /[:*?+(){}]/

const isNumber = (type: ValueType | undefined) => type === Number || type === 'number'
const isText = (type: ValueType | undefined) => type === undefined || type === String || type === 'string'

/** Whether `type` is one a param or a query key can have */
export const valueType = (type: ValueType | undefined) => isText(type) || isNumber(type) || Array.isArray(type)

/**
 * The value `text` is for `type`, undefined when it does not fit: a number only as JavaScript writes it (`42`, `-1.5`;
 * not `042`, `1e3` or `42abc`), so each value has one URL; a list's value as it is in the list
 */
export const valueOf = (text: string, type?: ValueType): Value | undefined => {
  if (isNumber(type)) return Number.isFinite(+text) && String(+text) === text ? +text : undefined
  return isText(type) || (type as readonly string[]).includes(text) ? text : undefined
}

/** An error that names Helm */
export const problem = (why: string) => new Error(`mariner helm: ${why}`)

const decode = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return undefined
  }
}

/**
 * A path's segments, each decoded (`/shop/a%20b/` → `['shop', 'a b']`; one trailing slash ignored), or undefined for
 * a path that is not one a pattern matches (an empty segment, a bad escape; null: no path)
 */
export const segmentsOf = (path: string | null): string[] | undefined => {
  if (path === null) return undefined
  const trimmed = path.replace(/^\/|\/$/g, '')
  if (!trimmed) return []
  const segments: string[] = []
  for (const raw of trimmed.split('/')) {
    const segment = raw && decode(raw)
    if (!segment) return undefined
    segments.push(segment)
  }
  return segments
}

/**
 * Parses `source` (`/shop/:id`), with the types of its params; throws for anything outside the subset (no leading `/`,
 * a repeated name, `(…)`), and for a type that is none or is not a one-segment param's
 */
export const compile = (source: string, types: Compiled['types'] = {}): Compiled => {
  const fail = (why: string) => problem(`"${source}" ${why}`)
  if (!source.startsWith('/')) throw fail('is not a path pattern: it starts with /')
  const parts: Part[] = []
  const names = new Map<string, string>()
  const pieces = source.slice(1).split('/')
  if (pieces.length > 1 && pieces.at(-1) === '') pieces.pop()
  for (const piece of pieces) {
    if (!piece && pieces.length === 1) break
    const param = PARAM.exec(piece)
    if (param) {
      if (names.has(param[1])) throw fail(`names the param ${param[1]} twice`)
      names.set(param[1], param[2])
      parts.push([param[1], param[2] as '' | '?' | '*' | '+'])
    } else {
      const text = decode(piece)
      if (!text || RESERVED.test(text)) throw fail(`has a segment Helm does not read: "${piece}"`)
      parts.push(text)
    }
  }
  for (const [name, type] of Object.entries(types))
    if (!/^\??$/.test(names.get(name) ?? '-') || !valueType(type))
      throw fail(`takes no such type for the param ${name}`)
  const rank = parts.map((part) =>
    typeof part === 'string' ? 4 : ['*', '+', '?', ''].indexOf(part[1]) + (isText(types[part[0]]) ? 0 : 0.5),
  )
  return { source, parts, rank, types }
}

/**
 * Orders patterns most specific first: by segment, static before `:name` before `:name?` before `+` before `*`, a typed
 * param before one of any text; a pattern before one that only adds optional segments to it
 */
export const byRank = (a: Compiled, b: Compiled) => {
  for (let i = 0; i < Math.min(a.rank.length, b.rank.length); i++)
    if (a.rank[i] !== b.rank[i]) return b.rank[i] - a.rank[i]
  return a.rank.length - b.rank.length
}

/**
 * The params of `pattern` for the path's segments ({@link segmentsOf}), each the value of its type, or undefined when it
 * does not match (a value that does not fit its param's type included)
 */
export const matchPath = ({ parts, types }: Compiled, segments: string[]): Record<string, Value> | undefined => {
  const params: Record<string, Value> = {}
  const walk = (p: number, s: number): boolean => {
    if (p === parts.length) return s === segments.length
    const part = parts[p]
    if (typeof part === 'string') return segments[s] === part && walk(p + 1, s + 1)
    const [name, modifier] = part
    const single = modifier === '' || modifier === '?'
    const least = modifier === '' || modifier === '+' ? 1 : 0
    for (let n = single ? Math.min(1, segments.length - s) : segments.length - s; n >= least; n--) {
      const value = valueOf(segments.slice(s, s + n).join('/'), n ? types[name] : undefined)
      if (value !== undefined && walk(p + 1, s + n)) {
        if (n) params[name] = value
        return true
      }
    }
    return false
  }
  return walk(0, 0) ? params : undefined
}

/**
 * The path of `pattern` with `params` (encoded; a `*`/`+` param's value split on `/`, each part encoded). A missing
 * `:name` or `:name+` throws, and a value that does not fit its type; a missing optional one leaves its segment out
 */
export const buildPath = (
  { source, parts, types }: Compiled,
  params: Record<string, string | number | boolean | null | undefined> = {},
): string => {
  let path = ''
  for (const part of parts) {
    if (typeof part === 'string') {
      path += `/${encodeURIComponent(part)}`
      continue
    }
    const [name, modifier] = part
    const value = params[name] == null ? '' : String(params[name])
    if (!value) {
      if (modifier === '' || modifier === '+') throw problem(`"${source}" needs the param ${name}`)
      continue
    }
    if (valueOf(value, types[name]) === undefined)
      throw problem(`"${source}" does not take "${value}" for the param ${name}`)
    path += `/${(modifier === '*' || modifier === '+' ? value.split('/') : [value]).map(encodeURIComponent).join('/')}`
  }
  return path || '/'
}
