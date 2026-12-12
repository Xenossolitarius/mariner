// Route paths of vue-router, React Router and TanStack Router as Helm's patterns (pattern.ts: static segments, `:name`,
// `:name?`, `:name*`, `:name+`, each a whole segment). Imports nothing: the build's extraction and the browser (the
// histories, `registerRoutes(router)`) use it as it is, so both register the same table. What a pattern cannot say is
// reported, never guessed: a route left out (`skipped`), or registered with a pattern that matches more (`loosened`)

/** The path a Helm history gives an app's router for a URL that is not the app's: only `elsewhereRoute()` matches it */
export const ELSEWHERE_PATH = '/@mariner-elsewhere'

/** The name of `elsewhereRoute()` (vue-router: `Symbol.for` of it; React Router: the route's `id`). Never registered */
export const ELSEWHERE = 'mariner:elsewhere'

/** A route Helm does not get as it was declared */
export type RouteIssue = {
  /** The route's full path as declared (joined with its parents') */
  path: string
  /** Its name (vue-router) or id (React Router), when it has one */
  name?: string
  /** What its path has that a pattern cannot say */
  problem: string
  /** `skipped`: not registered (its URLs load the page); `loosened`: registered with a pattern that matches more */
  outcome: 'skipped' | 'loosened'
}

/**
 * A router's routes as a Helm table: each named route under its name, every other one under its pattern (a
 * key that starts with `/`: its URLs are the app's, but no `'app:name'` links to it), and the issues
 */
export type NormalizedRoutes = { table: Record<string, string>; issues: RouteIssue[] }

/** One path converted: its patterns (more than one: React Router's optional static segments, spelled out) */
type Converted = { patterns: string[]; problem?: string; loosened?: string }

/** A param name Helm takes (React Router's may have `-`) */
const NAME = /^[A-Za-z_$][\w$-]*$/
/** What a static segment may not hold (pattern.ts `RESERVED`) */
const RESERVED = /[:*?+(){}]/

const decodes = (text: string) => {
  try {
    decodeURIComponent(text)
    return true
  } catch {
    return false
  }
}

const staticProblem = (text: string) =>
  !text
    ? 'has an empty segment'
    : !decodes(text)
      ? `has a segment that is not a valid escape: "${text}"`
      : RESERVED.test(text)
        ? `has a segment with characters a pattern cannot hold: "${text}"`
        : undefined

/** Checks a param's name (and that the path has not named it before); the problem, if any */
const paramProblem = (name: string, names: Set<string>) => {
  if (!NAME.test(name)) return `has a param whose name a pattern cannot hold: "${name}"`
  if (names.has(name)) return `names the param ${name} twice`
  names.add(name)
}

/** A vue-router path's token: static text (unescaped), or a param with its custom RegExp and modifier */
type VueToken = { text: string } | { param: string; regexp: string; modifier: '' | '?' | '*' | '+' }

/** vue-router's own tokenizer (`tokenizePath`), as segments of tokens; a string for a path it does not parse */
const tokenizeVue = (path: string): VueToken[][] | string => {
  const segments: VueToken[][] = []
  let segment: VueToken[] | undefined
  let state: 'static' | 'param' | 'regexp' | 'after' | 'escape' = 'static'
  let buffer = ''
  let regexp = ''
  let char = ''
  const consume = () => {
    if (!buffer) return
    if (state === 'static') segment!.push({ text: buffer })
    else {
      const modifier = char === '?' || char === '*' || char === '+' ? char : ''
      segment!.push({ param: buffer, regexp, modifier })
    }
    buffer = ''
  }
  const finalize = () => {
    if (segment) segments.push(segment)
    segment = []
  }
  segment = undefined
  for (let i = 0; i < path.length; i++) {
    char = path[i]
    if (state === 'static') {
      if (char === '\\') state = 'escape'
      else if (char === '/') {
        consume()
        finalize()
      } else if (char === ':') {
        consume()
        state = 'param'
      } else buffer += char
    } else if (state === 'escape') {
      buffer += char
      state = 'static'
    } else if (state === 'param') {
      if (char === '(') state = 'regexp'
      else if (/\w/.test(char)) buffer += char
      else {
        consume()
        state = 'static'
        if (char !== '*' && char !== '?' && char !== '+') i--
      }
    } else if (state === 'regexp') {
      if (char !== ')') regexp += char
      else if (regexp.endsWith('\\')) regexp = `${regexp.slice(0, -1)})`
      else state = 'after'
    } else {
      consume()
      state = 'static'
      if (char !== '*' && char !== '?' && char !== '+') i--
      regexp = ''
    }
  }
  if (state === 'regexp') return `has an unfinished RegExp for the param ${buffer}`
  consume()
  finalize()
  return segments
}

/** A RegExp that is what a param matches anyway: one segment */
const SEGMENT_RE = /^\[\^\\?\/\][+*]\??$/

/**
 * A vue-router path (absolute, joined with its parents') as a pattern: `:id`, `:id?`, `:id+`, `:id*` as they are;
 * a custom RegExp dropped (`:id(\\d+)` → `:id`, loosened), but for `(.*)` and `(.+)`, which are `*` and `+`
 * (`:rest(.*)*` → `:rest*`). A param sharing its segment with other text (`/file-:id`) cannot be said
 */
export const fromVuePath = (path: string): Converted => {
  if (!path.startsWith('/')) return { patterns: [], problem: 'is not an absolute path' }
  const segments = tokenizeVue(path)
  if (typeof segments === 'string') return { patterns: [], problem: segments }
  if (segments.length > 1 && segments.at(-1)!.length === 0) segments.pop()
  const parts: string[] = []
  const names = new Set<string>()
  const loosened: string[] = []
  for (const [index, tokens] of segments.entries()) {
    if (tokens.length === 0) {
      if (index === 0 && segments.length === 1) break
      return { patterns: [], problem: 'has an empty segment' }
    }
    if (tokens.length > 1) {
      return {
        patterns: [],
        problem: 'has a param sharing its segment with other text: a pattern holds whole segments',
      }
    }
    const [token] = tokens
    if ('text' in token) {
      const problem = staticProblem(token.text)
      if (problem) return { patterns: [], problem }
      parts.push(token.text)
      continue
    }
    const problem = paramProblem(token.param, names)
    if (problem) return { patterns: [], problem }
    let modifier: string = token.modifier
    if (token.regexp === '.*') modifier = '*'
    else if (token.regexp === '.+') modifier = modifier === '?' || modifier === '*' ? '*' : '+'
    else if (token.regexp && !SEGMENT_RE.test(token.regexp)) loosened.push(`:${token.param}(${token.regexp})`)
    parts.push(`:${token.param}${modifier}`)
  }
  return {
    patterns: [`/${parts.join('/')}`],
    ...(loosened.length > 0 && {
      loosened: `has a custom RegExp a pattern cannot hold, dropped: ${loosened.join(', ')} match any segment`,
    }),
  }
}

/** React Router's `joinPaths`: joined with `/`, repeated slashes as one */
const joinReact = (...paths: string[]) => paths.join('/').replace(/\/\/+/g, '/')

/**
 * A React Router path (absolute, joined with its parents') as patterns: `:id` and `:id?` as they are, a trailing `*`
 * as the param `splat` (`/files/*` → `/files/:splat*`; React Router's `params['*']`), an optional static segment
 * spelled out (`/en?/about` → `/en/about` and `/about`). A param sharing its segment (`/:id.json`) or a `*` before
 * the end cannot be said
 */
export const fromReactPath = (path: string): Converted => {
  let source = joinReact('', path)
  // React Router reads `/files*` as `/files/*` (and warns)
  if (source.endsWith('*') && !source.endsWith('/*')) source = `${source.slice(0, -1)}/*`
  const segments = source.slice(1).split('/')
  if (segments.length > 1 && segments.at(-1) === '') segments.pop()
  let variants: string[][] = [[]]
  const names = new Set<string>()
  for (const [index, segment] of segments.entries()) {
    if (!segment && segments.length === 1) break
    if (segment === '*') {
      if (index !== segments.length - 1) return { patterns: [], problem: 'has a * before its end' }
      const problem = paramProblem('splat', names)
      if (problem) return { patterns: [], problem }
      variants = variants.map((parts) => [...parts, ':splat*'])
      continue
    }
    if (segment.startsWith(':')) {
      const param = /^:([\w-]+)(\?)?$/.exec(segment)
      if (!param) {
        return {
          patterns: [],
          problem: 'has a param sharing its segment with other text: a pattern holds whole segments',
        }
      }
      const problem = paramProblem(param[1], names)
      if (problem) return { patterns: [], problem }
      variants = variants.map((parts) => [...parts, `:${param[1]}${param[2] ?? ''}`])
      continue
    }
    const optional = segment.endsWith('?')
    const text = optional ? segment.slice(0, -1) : segment
    const problem = staticProblem(text)
    if (problem) return { patterns: [], problem }
    variants = optional
      ? [...variants.map((parts) => [...parts, text]), ...variants]
      : variants.map((parts) => [...parts, text])
  }
  return { patterns: [...new Set(variants.map((parts) => `/${parts.join('/')}`))] }
}

/** Collects a table and its issues */
const collect = () => {
  const table = new Map<string, string>()
  const issues: RouteIssue[] = []
  return {
    add(path: string, name: string | undefined, { patterns, problem, loosened }: Converted) {
      const named = name ? { name } : {}
      if (problem) return void issues.push({ path, ...named, problem, outcome: 'skipped' })
      if (loosened) issues.push({ path, ...named, problem: loosened, outcome: 'loosened' })
      patterns.forEach((pattern, index) => {
        const key = index === 0 && name ? name : pattern
        // An unnamed route whose pattern is registered already adds nothing (a child under each of its parent's paths)
        if (table.has(key) || (key === pattern && [...table.values()].includes(pattern))) return
        table.set(key, pattern)
      })
    },
    result: (): NormalizedRoutes => ({ table: Object.fromEntries(table), issues }),
  }
}

/** A vue-router route record, as written (`RouteRecordRaw`) or as `router.getRoutes()` gives it */
export type VueRouteRecord = {
  readonly path: string
  readonly name?: unknown
  readonly alias?: string | readonly string[]
  readonly aliasOf?: unknown
  readonly children?: readonly VueRouteRecord[]
  readonly component?: unknown
  readonly components?: unknown
  readonly redirect?: unknown
}

const isVueElsewhere = (record: VueRouteRecord) =>
  record.path === ELSEWHERE_PATH || record.name === Symbol.for(ELSEWHERE)

/** vue-router's join of a child's path to its parent's: an absolute one as it is */
const joinVue = (parent: string, child: string) =>
  child.startsWith('/') ? child : parent + (child && (parent.endsWith('/') ? '' : '/') + child)

/**
 * vue-router's routes as a table. `flat`: `router.getRoutes()` (absolute paths, children and aliases listed as records
 * of their own: an alias record, `aliasOf`, is unnamed). Otherwise the records as written: children joined to each of
 * their parent's paths (its own and its aliases'), aliases unnamed, a record that renders nothing and redirects
 * nowhere (no component, name or redirect) only a prefix of its children's, as vue-router matches them. Names are
 * the string `name`s (a Symbol is unnamed); `elsewhereRoute()` is left out
 */
export const vueRouterTable = (
  records: readonly VueRouteRecord[],
  { flat = false }: { flat?: boolean } = {},
): NormalizedRoutes => {
  const out = collect()
  const visit = (record: VueRouteRecord, parents: string[]) => {
    if (isVueElsewhere(record)) return
    const own = flat || record.alias == null ? [record.path] : [record.path, ...[record.alias].flat()]
    const paths = parents.length ? parents.flatMap((parent) => own.map((path) => joinVue(parent, path))) : own
    const name = typeof record.name === 'string' && record.name && !record.aliasOf ? record.name : undefined
    const matchable =
      flat ||
      record.name != null ||
      record.redirect != null ||
      record.component != null ||
      (record.components != null && Object.keys(record.components).length > 0)
    if (matchable) paths.forEach((path, index) => out.add(path, index === 0 ? name : undefined, fromVuePath(path)))
    if (!flat) for (const child of record.children ?? []) visit(child, paths)
  }
  for (const record of records) visit(record, [])
  return out.result()
}

/** A React Router route object, as written (`RouteObject`) or as a data router keeps it (`router.routes`) */
export type ReactRouteObject = {
  readonly id?: string
  readonly path?: string
  readonly index?: boolean
  readonly children?: readonly ReactRouteObject[]
}

/**
 * React Router's routes as a table: nested children joined into full paths, an index route at its parent's path, a
 * layout route without a path only a prefix of its children's (as React Router matches them). Names are the `id`s
 * given: an id React Router made up from the route's place in the tree (`0-1`) is no name. `elsewhereRoute()` and
 * the route `createHelmRouter` adds are left out
 */
export const reactRouterTable = (routes: readonly ReactRouteObject[]): NormalizedRoutes => {
  const out = collect()
  const visit = (route: ReactRouteObject, index: number, parent: string, tree: string) => {
    const place = tree ? `${tree}-${index}` : String(index)
    if (route.id === ELSEWHERE) return
    let path = parent
    if (route.path != null) {
      if (route.path.startsWith('/') && !route.path.startsWith(parent)) {
        out.add(route.path, undefined, {
          patterns: [],
          problem: `is absolute but not under its parent's path ${parent}`,
        })
        return
      }
      path = route.path.startsWith('/') ? route.path : joinReact(parent, route.path)
    }
    const name = typeof route.id === 'string' && route.id !== place ? route.id : undefined
    if (route.index || route.path != null) out.add(path || '/', name, fromReactPath(path || '/'))
    route.children?.forEach((child, at) => visit(child, at, path, place))
  }
  routes.forEach((route, index) => visit(route, index, '', ''))
  return out.result()
}

/** A TanStack Router segment's param (`parseSegment`'s reading): its pattern part, a problem, or undefined (static) */
const tanstackParam = (segment: string, names: Set<string>): { part: string; splat: boolean } | string | undefined => {
  let name: string
  let optional = false
  if (segment.startsWith('$')) name = segment.slice(1)
  else {
    const open = segment.indexOf('{')
    if (open < 0) return
    const close = segment.indexOf('}', open)
    optional = segment[open + 1] === '-'
    const start = open + (optional ? 3 : 2)
    if (close < 0 || segment[start - 1] !== '$' || (optional && start >= close)) return
    if (open > 0 || close < segment.length - 1) {
      return 'has a param sharing its segment with other text: a pattern holds whole segments'
    }
    name = segment.slice(start, close)
  }
  const splat = !name
  const problem = paramProblem(splat ? '_splat' : name, names)
  if (problem) return problem
  return { part: splat ? ':_splat*' : `:${name}${optional ? '?' : ''}`, splat }
}

/**
 * A TanStack Router path (a route's `fullPath`) as a pattern: `$id` and `{$id}` as `:id`, `{-$id}` as `:id?`, `$`
 * and `{$}` as `:_splat*` (TanStack's `params._splat`), a trailing slash dropped. A param with text around it in its
 * segment (`{$id}.json`, `file-{$id}`) or a splat before the end cannot be said. TanStack matches static segments
 * without regard to case unless a route says `caseSensitive`; a pattern matches them as written
 */
export const fromTanStackPath = (path: string): Converted => {
  const source = path.replace(/\/\/+/g, '/')
  if (!source.startsWith('/')) return { patterns: [], problem: 'is not an absolute path' }
  const segments = source.slice(1).split('/')
  if (segments.length > 1 && segments.at(-1) === '') segments.pop()
  const parts: string[] = []
  const names = new Set<string>()
  for (const [index, segment] of segments.entries()) {
    if (!segment && segments.length === 1) break
    const param = tanstackParam(segment, names)
    if (typeof param === 'string') return { patterns: [], problem: param }
    if (param) {
      if (param.splat && index !== segments.length - 1) return { patterns: [], problem: 'has a splat before its end' }
      parts.push(param.part)
      continue
    }
    const problem = staticProblem(segment)
    if (problem) return { patterns: [], problem }
    parts.push(segment)
  }
  return { patterns: [`/${parts.join('/')}`] }
}

/** A TanStack Router route as the router keeps it (`router.flatRoutes`, `routesById`) or the build reads it */
export type TanStackRouteObject = {
  /** `/posts/$postId`, `/posts/` (an index route), `/_auth` (a pathless one), `__root__` */
  readonly id: string
  readonly fullPath: string
  /** Undefined for a pathless (layout) route */
  readonly path?: string
}

/** What a route name may not hold (the core's `'app:name'` key) */
const NOT_IN_NAME = /[\s/?#:]/

/**
 * A TanStack route's name from its id, as its file would be named in flat-file routing: `/posts/$postId` →
 * `posts.$postId`, `/posts/` → `posts.index`, `/` → `index`, `/_auth/dashboard` → `_auth.dashboard`; undefined
 * for an id a name cannot hold
 */
export const tanstackRouteName = (id: string): string | undefined => {
  if (!id.startsWith('/')) return
  const name = id === '/' ? 'index' : id.slice(1).replace(/\/$/, '/index').split('/').join('.')
  return name && !NOT_IN_NAME.test(name) ? name : undefined
}

/**
 * TanStack Router's routes as a table, each under its name ({@link tanstackRouteName}): a pathless route only a
 * prefix of its children's, the root and the sentinel route `createHelmRouter` adds left out. A deeper route goes
 * before a shallower one of the same pattern (an index route before its parent, as TanStack matches them)
 */
export const tanstackRouterTable = (routes: Iterable<TanStackRouteObject>): NormalizedRoutes => {
  const out = collect()
  const depth = (route: TanStackRouteObject) => route.id.split('/').length
  const kept = [...routes].filter(
    (route) => route.id !== '__root__' && route.path !== undefined && route.fullPath !== ELSEWHERE_PATH,
  )
  for (const route of kept.sort((a, b) => depth(b) - depth(a))) {
    out.add(route.fullPath, tanstackRouteName(route.id), fromTanStackPath(route.fullPath))
  }
  return out.result()
}

/** `base` + `pattern` (`/shop` + `/` → `/shop`); `''`: the pattern */
export const underBase = (base: string, pattern: string) => (!base ? pattern : pattern === '/' ? base : base + pattern)

/**
 * A table moved under `base` (a router's own base, under the page's): every pattern prefixed, and an unnamed route's
 * key (its pattern) with it
 */
export const tableUnder = (base: string, table: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(table).map(([key, pattern]) => [
      key === pattern ? underBase(base, pattern) : key,
      underBase(base, pattern),
    ]),
  )
