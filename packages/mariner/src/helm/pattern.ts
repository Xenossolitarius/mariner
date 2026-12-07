// Helm's route patterns: a small subset of URLPattern's pathname syntax (static segments, `:name`,
// `:name?`, `:name*`, `:name+`, each a whole segment), matched by Mariner's own code so the server and the browser
// agree (Node 22 has no URLPattern). Imports nothing: the build and `sail check` can use it as it is

/** A pattern's segment: static text (decoded), or a param with its modifier ('' one segment, `?` none or one, `*` any, `+` one or more) */
export type Part = string | [name: string, modifier: '' | '?' | '*' | '+']

/** A parsed pattern: its parts, and its rank (static segments before params, params before optional ones) */
export type Compiled = { source: string; parts: Part[]; rank: number[] }

/** A param segment: its name (a letter, `_` or `$` first; React Router's may have `-`) and its modifier */
const PARAM = /^:([A-Za-z_$][\w$-]*)([?*+]?)$/
/** What a static segment may not hold: the rest of URLPattern's syntax, which this subset does not take */
const RESERVED = /[:*?+(){}]/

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

/** Parses `source` (`/shop/:id`); throws for anything outside the subset (no leading `/`, a repeated name, `(…)`) */
export const compile = (source: string): Compiled => {
  const fail = (why: string) => new Error(`mariner helm: "${source}" ${why}`)
  if (!source.startsWith('/')) throw fail('is not a path pattern: it starts with /')
  const parts: Part[] = []
  const names = new Set<string>()
  const pieces = source.slice(1).split('/')
  if (pieces.length > 1 && pieces.at(-1) === '') pieces.pop()
  for (const piece of pieces) {
    if (!piece && pieces.length === 1) break
    const param = PARAM.exec(piece)
    if (param) {
      if (names.has(param[1])) throw fail(`names the param ${param[1]} twice`)
      names.add(param[1])
      parts.push([param[1], param[2] as '' | '?' | '*' | '+'])
    } else {
      const text = decode(piece)
      if (!text || RESERVED.test(text)) throw fail(`has a segment Helm does not read: "${piece}"`)
      parts.push(text)
    }
  }
  const rank = parts.map((part) => (typeof part === 'string' ? 4 : ['*', '+', '?', ''].indexOf(part[1])))
  return { source, parts, rank }
}

/** Orders patterns most specific first: by segment, static before `:name` before `:name?` before `+` before `*`; a pattern before one that only adds optional segments to it */
export const byRank = (a: Compiled, b: Compiled) => {
  for (let i = 0; i < Math.min(a.rank.length, b.rank.length); i++)
    if (a.rank[i] !== b.rank[i]) return b.rank[i] - a.rank[i]
  return a.rank.length - b.rank.length
}

/** The params of `pattern` for the path's segments ({@link segmentsOf}), or undefined when it does not match */
export const matchPath = ({ parts }: Compiled, segments: string[]): Record<string, string> | undefined => {
  const params: Record<string, string> = {}
  const walk = (p: number, s: number): boolean => {
    if (p === parts.length) return s === segments.length
    const part = parts[p]
    if (typeof part === 'string') return segments[s] === part && walk(p + 1, s + 1)
    const [name, modifier] = part
    const single = modifier === '' || modifier === '?'
    const least = modifier === '' || modifier === '+' ? 1 : 0
    for (let n = single ? Math.min(1, segments.length - s) : segments.length - s; n >= least; n--) {
      if (walk(p + 1, s + n)) {
        if (n) params[name] = segments.slice(s, s + n).join('/')
        return true
      }
    }
    return false
  }
  return walk(0, 0) ? params : undefined
}

/**
 * The path of `pattern` with `params` (encoded; a `*`/`+` param's value split on `/`, each part encoded). A missing
 * `:name` or `:name+` throws; a missing optional one leaves its segment out
 */
export const buildPath = (
  { source, parts }: Compiled,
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
      if (modifier === '' || modifier === '+') throw new Error(`mariner helm: "${source}" needs the param ${name}`)
      continue
    }
    path += `/${(modifier === '*' || modifier === '+' ? value.split('/') : [value]).map(encodeURIComponent).join('/')}`
  }
  return path || '/'
}
