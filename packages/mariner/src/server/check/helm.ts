import { compile, type Compiled, valueOf } from '../../helm/pattern'
import type { BuildWarning } from '../build/events'
import { pageRoutesOfApp, pageTableOf, routeParts } from '../helm/tables'
import type { HelmParamTypes, HelmRoute, HelmValueType } from '../helm/types'
import { type AppVersion, type CheckOrigin, type CheckReport, together, versionName } from './compare'

/**
 * `sail check`'s Helm section and `sail build`'s `helm-conflict`, `helm-link` and `helm-query` warnings: what the apps
 * declare of routes and query keys and link to by name (the manifest's `helm`: its `tables`, `query` and `links`), over
 * the versions `sail check` compares, each pattern as Helm matches it (under its router's base, with its params'
 * types). Problems: two apps a page may run together declaring patterns that match the same URLs (on a page with both,
 * both render there), or one query key; a link by name to an app that is not there, to a route a version of its app
 * does not have, without a param its pattern requires (`href` throws), or built when a param held something else.
 * Warnings: patterns that only overlap (`/shop/:id` and `/shop/new`: both match `/shop/new`), one query key in two apps
 * whose routes the build could not read in full, a link to a route the build could not read in its app (it may register
 * it at run time), a param no pattern of the target has
 */

/** A version of an app, as the section names it */
export type HelmVersion = { app: string; version: string; origin: CheckOrigin }

/**
 * A route a version declares: its name (`route`; for a route with no usable name, the pattern as its table has it,
 * starting with `/`) and its pattern as Helm matches it, under its router's base, with its params' types (those that
 * hold more than any text)
 */
export type HelmDeclaredRoute = HelmVersion & { route: string; pattern: string; params?: HelmParamTypes }

/**
 * Two apps a page may run together declaring patterns that match the same URLs: the same pattern, or an equivalent
 * one (the same once param names are ignored and each run of params between static segments is told by how many
 * segments it takes: `/shop/:id` and `/shop/:pid`, `/docs/:a/:b*` and `/docs/:path+`; a param with a type only the same
 * as one of that type). On a page with both, both apps render there. The routes ordered by app
 */
export type HelmConflict = { kind: 'conflict'; routes: [HelmDeclaredRoute, HelmDeclaredRoute] }

/**
 * Two apps a page may run together that both own a query key (`defineQuery`): each would write the other's value. A
 * problem when both may be live on one URL (their routes match one, or one of them declares no route at all); a warning
 * when the build could not read the routes of one in full; nothing when their routes share no URL. Ordered by app
 */
export type HelmQueryConflict = { kind: 'query-keys'; versions: [HelmVersion, HelmVersion]; keys: string[] }

/**
 * A link by name (`href('app:name')`, `navigate`, `HelmLink`) a version makes that a version of its target app
 * breaks: no version of the app is there (`no-app`), the version has no route of that name (`no-route`), its pattern
 * requires params the link does not give (`missing-params`: the params missing), each an `href` that throws; or a param
 * holds something else than when the link was built (`param-type`): its values no longer all fit (`href` throws, the
 * URL matches no route), or its match is read and the value is a number where it was text, or the reverse
 */
export type HelmLinkProblem =
  | { kind: 'no-app'; from: HelmVersion; to: string }
  | { kind: 'no-route'; from: HelmVersion; to: string; target: HelmVersion }
  | { kind: 'missing-params'; from: HelmVersion; to: string; target: HelmVersion; pattern: string; params: string[] }
  | {
      kind: 'param-type'
      from: HelmVersion
      to: string
      target: HelmVersion
      pattern: string
      param: string
      /** What the param held when the link was built, and what it holds in the target */
      was: HelmValueType
      now: HelmValueType
    }

export type HelmProblem = HelmConflict | HelmQueryConflict | HelmLinkProblem

/**
 * `overlap`: two apps' patterns both match some URLs, neither equivalent to the other (`/shop/:id` and `/shop/new`),
 * once per pair of versions (the first pair of routes found, and how many more pairs of their routes overlap);
 * `query-keys`: {@link HelmQueryConflict}'s; `unread-route`: a link to a route a version of the target app does not declare where the build could read it, while
 * part of its routes is unread (it may register the route at run time); `extra-params`: a link giving params its
 * target's pattern does not have (left out of the URL)
 */
export type HelmWarning =
  | { kind: 'overlap'; routes: [HelmDeclaredRoute, HelmDeclaredRoute]; more: number }
  | HelmQueryConflict
  | { kind: 'unread-route'; from: HelmVersion; to: string; target: HelmVersion }
  | { kind: 'extra-params'; from: HelmVersion; to: string; target: HelmVersion; pattern: string; params: string[] }

export type HelmReport = {
  /** The versions that declare routes or query keys, or link to routes by name */
  apps: HelmVersion[]
  /** The routes they declare (one per app and name, or unnamed pattern) */
  routes: number
  /** The query keys they own (one per app and key) */
  queryKeys: number
  /** The links by name they make (one per app, target and params) */
  links: number
  problems: HelmProblem[]
  warnings: HelmWarning[]
  /** Versions with link targets the build could not read (a computed name, a URL object): those are not checked */
  dynamic: HelmVersion[]
}

const named = ({ app, version, origin }: HelmVersion): HelmVersion => ({ app, version, origin })

const byVersion = (a: HelmVersion, b: HelmVersion) =>
  a.app.localeCompare(b.app) || a.version.localeCompare(b.version) || a.origin.localeCompare(b.origin)

/**
 * A segment a path has, as a pattern's part takes it: what it may hold (a list's values, a static one's alone; a
 * number; any text), whether it may be left out (`?`, `*`), and whether more may follow (`*`)
 */
type Token = { holds: HelmValueType; optional?: boolean; many?: boolean }

/** The type of a param in writing (`compile` takes the constructors too; what the check compiles has none) */
const holdsOf = ({ types }: Compiled, param: string) => (types[param] ?? 'string') as HelmValueType

/** A compiled pattern's segments as tokens: `:id` one, `:id?` none or one, `:id+` one then any, `:id*` any */
const tokensOf = (compiled: Compiled): Token[] =>
  compiled.parts.flatMap((part): Token[] => {
    if (typeof part === 'string') return [{ holds: [part] }]
    const [name, modifier] = part
    const holds = holdsOf(compiled, name)
    if (modifier === '' || modifier === '?') return [{ holds, optional: modifier === '?' }]
    const rest: Token = { holds, optional: true, many: true }
    return modifier === '+' ? [{ holds }, rest] : [rest]
  })

/**
 * What a pattern matches, as a key: its static segments, each param with a type (a list's values in order), and each
 * run of the others between them as the fewest and the most segments it takes (`[1, -1]`: one or more). Two patterns
 * with one key match the same paths
 */
const shapeOf = (compiled: Compiled) => {
  const shape: (string | [number, number] | { holds: HelmValueType; optional: boolean })[] = []
  let run: [number, number] | null = null
  for (const part of compiled.parts) {
    const holds = typeof part === 'string' ? 'string' : holdsOf(compiled, part[0])
    if (typeof part === 'string' || holds !== 'string') {
      if (run) shape.push(run)
      run = null
      shape.push(
        typeof part === 'string'
          ? part
          : { holds: Array.isArray(holds) ? [...new Set(holds)].sort() : holds, optional: part[1] === '?' },
      )
      continue
    }
    run ??= [0, 0]
    const [least, most] = { '': [1, 1], '?': [0, 1], '+': [1, -1], '*': [0, -1] }[part[1]]
    run = [run[0] + least, run[1] === -1 || most === -1 ? -1 : run[1] + most]
  }
  if (run) shape.push(run)
  return JSON.stringify(shape)
}

/** Whether some text is a value of both: two lists' a common one, a number's one that is written as a number */
const sharing = (a: HelmValueType, b: HelmValueType): boolean => {
  if (Array.isArray(a)) return a.some((value) => valueOf(value, b) !== undefined)
  return Array.isArray(b) ? sharing(b, a) : true
}

/** Whether a path matches both token lists: an intersection of the two, one segment at a time */
const overlapping = (a: Token[], b: Token[]) => {
  const known = new Map<number, boolean>()
  const meet = (i: number, j: number): boolean => {
    const key = i * (b.length + 1) + j
    const seen = known.get(key)
    if (seen !== undefined) return seen
    const x = a[i]
    const y = b[j]
    let met: boolean
    if (x === undefined && y === undefined) met = true
    // A segment one side may leave out
    else if (x?.optional && meet(i + 1, j)) met = true
    else if (y?.optional && meet(i, j + 1)) met = true
    else if (x === undefined || y === undefined || (x.many && y.many)) met = false
    // A segment both take: some text must be a value of both; `many` takes it and stays
    else met = sharing(x.holds, y.holds) && meet(x.many ? i : i + 1, y.many ? j : j + 1)
    known.set(key, met)
    return met
  }
  return meet(0, 0)
}

const compiledRoute = (route: HelmRoute) => {
  const { path, params } = routeParts(route)
  return compile(path, params)
}

/** Whether two routes match the same paths (`/shop/:id` and `/shop/:pid/`); throws for one Helm cannot compile */
export const equivalentPatterns = (a: HelmRoute, b: HelmRoute) =>
  shapeOf(compiledRoute(a)) === shapeOf(compiledRoute(b))

/** Whether some path matches both routes (`/shop/:id` and `/shop/new`); throws for one Helm cannot compile */
export const overlappingPatterns = (a: HelmRoute, b: HelmRoute) =>
  overlapping(tokensOf(compiledRoute(a)), tokensOf(compiledRoute(b)))

/** The params a route has, each with whether it is required (`:name`, `:name+`) and what it holds */
const paramsOf = (route: HelmRoute): Map<string, { required: boolean; holds: HelmValueType }> | null => {
  try {
    const compiled = compiledRoute(route)
    return new Map(
      compiled.parts.flatMap((part) =>
        typeof part === 'string'
          ? []
          : [[part[0], { required: part[1] === '' || part[1] === '+', holds: holdsOf(compiled, part[0]) }] as const],
      ),
    )
  } catch {
    return null
  }
}

/** Whether a param that held `was` may be given a value that does not fit it now */
const narrower = (was: HelmValueType, now: HelmValueType) => {
  if (now === 'string') return false
  return Array.isArray(was) ? was.some((value) => valueOf(value, now) === undefined) : was !== now
}

type Compared = HelmDeclaredRoute & { shape: string; tokens: Token[] }

/** A version's routes as the page matches them, each compiled (a pattern Helm cannot compile left out) */
const declaredOf = (version: AppVersion): Compared[] =>
  pageRoutesOfApp(version.helm).flatMap((route) => {
    try {
      const compiled = compile(route.pattern, route.params)
      return [{ ...named(version), ...route, shape: shapeOf(compiled), tokens: tokensOf(compiled) }]
    } catch {
      return []
    }
  })

const declared = ({ shape: _shape, tokens: _tokens, ...route }: Compared): HelmDeclaredRoute => route

/** Whether the build could not read all of a version's routes (it may register more at run time) */
const partly = (version: AppVersion) => (version.helm?.unread?.length ?? 0) > 0

/** The app and the route name of an `'app:name'` link */
const targetOf = (to: string) => {
  const colon = to.indexOf(':')
  return { app: to.slice(0, colon), name: to.slice(colon + 1) }
}

/** The Helm section of the versions' check; null when none of them declares routes or links to them */
export const checkHelm = (versions: AppVersion[]): HelmReport | null => {
  const routing = versions.filter((version) => version.helm)
  if (routing.length === 0) return null

  const problems: HelmProblem[] = []
  const warnings: HelmWarning[] = []

  // Patterns and query keys two apps a page may run together declare
  const routed = routing.map((version) => ({ version, declared: declaredOf(version) }))
  routed.forEach((first, i) => {
    for (const second of routed.slice(i + 1)) {
      if (!together(first.version, second.version)) continue
      let overlap: [HelmDeclaredRoute, HelmDeclaredRoute] | null = null
      let more = 0
      let meeting = false
      for (const a of first.declared) {
        for (const b of second.declared) {
          const same = a.shape === b.shape
          if (!same && !overlapping(a.tokens, b.tokens)) continue
          meeting = true
          const pair = [declared(a), declared(b)].sort(byVersion) as [HelmDeclaredRoute, HelmDeclaredRoute]
          if (same) problems.push({ kind: 'conflict', routes: pair })
          else if (overlap) more++
          else overlap = pair
        }
      }
      if (overlap) warnings.push({ kind: 'overlap', routes: overlap, more })

      const owned = second.version.helm?.query ?? {}
      const keys = Object.keys(first.version.helm?.query ?? {}).filter((key) => Object.hasOwn(owned, key))
      if (keys.length === 0) continue
      const pair = [named(first.version), named(second.version)].sort(byVersion) as [HelmVersion, HelmVersion]
      const found: HelmQueryConflict = { kind: 'query-keys', versions: pair, keys }
      // An app that declares no route reads its keys on any page
      const anywhere = [first, second].some((one) => one.declared.length === 0 && !partly(one.version))
      if (meeting || anywhere) problems.push(found)
      else if (partly(first.version) || partly(second.version)) warnings.push(found)
    }
  })

  // Links by name, against each version of their app a page may run with the linking one
  const byApp = new Map<string, AppVersion[]>()
  for (const version of versions) byApp.set(version.app, [...(byApp.get(version.app) ?? []), version])
  for (const from of versions) {
    // Two links to one route (with other params) say a param's new type once
    const changed = new Set<string>()
    for (const { to, params, types, reads } of from.helm?.links?.targets ?? []) {
      const { app, name } = targetOf(to)
      const targets = byApp.get(app)
      if (!targets) {
        // A deployed app's link to an app no version of is here: how things are, not what deploying changes
        if (from.origin === 'dist') problems.push({ kind: 'no-app', from: named(from), to })
        continue
      }
      for (const target of targets) {
        // The app's own link: the version the page runs; another app's, each version a page may run with it
        if (target.app === from.app ? target !== from : !together(from, target)) continue
        const route = pageTableOf(target.helm)[name]
        if (route === undefined) {
          if (partly(target)) warnings.push({ kind: 'unread-route', from: named(from), to, target: named(target) })
          else problems.push({ kind: 'no-route', from: named(from), to, target: named(target) })
          continue
        }
        const pattern = routeParts(route).path
        const wanted = paramsOf(route)
        if (!wanted) continue
        for (const [param, was] of Object.entries(types ?? {})) {
          const now = wanted.get(param)?.holds
          if (now === undefined) continue
          const given = (params === null || params.includes(param)) && narrower(was, now)
          const read = (params === null || reads) && (was === 'number') !== (now === 'number')
          const key = JSON.stringify([to, versionOf(target), param])
          if ((!given && !read) || changed.has(key)) continue
          changed.add(key)
          problems.push({ kind: 'param-type', from: named(from), to, target: named(target), pattern, param, was, now })
        }
        if (params === null) continue
        const missing = [...wanted].filter(([param, { required }]) => required && !params.includes(param))
        if (missing.length > 0) {
          problems.push({
            kind: 'missing-params',
            from: named(from),
            to,
            target: named(target),
            pattern,
            params: missing.map(([param]) => param),
          })
        }
        const extra = params.filter((param) => !wanted.has(param))
        if (extra.length > 0) {
          warnings.push({ kind: 'extra-params', from: named(from), to, target: named(target), pattern, params: extra })
        }
      }
    }
  }

  const routes = new Set(
    routed.flatMap(({ declared: list }) =>
      list.map(({ app, route, pattern }) => `${app} ${route.startsWith('/') ? pattern : route}`),
    ),
  )
  const queryKeys = new Set(
    routing.flatMap(({ app, helm }) => Object.keys(helm?.query ?? {}).map((key) => `${app} ${key}`)),
  )
  const links = new Set(
    routing.flatMap(({ app, helm }) =>
      (helm?.links?.targets ?? []).map(({ to, params }) => `${app} ${to} ${params?.join(',') ?? '?'}`),
    ),
  )
  return {
    apps: routing.map(named),
    routes: routes.size,
    queryKeys: queryKeys.size,
    links: links.size,
    problems: problems.sort(byEntry),
    warnings: warnings.sort(byEntry),
    dynamic: routing.filter((version) => version.helm?.links?.dynamic).map(named),
  }
}

const firstVersion = (entry: HelmProblem | HelmWarning) =>
  'routes' in entry ? entry.routes[0] : 'versions' in entry ? entry.versions[0] : entry.from

/** Problems and warnings by kind, then by the first version they name, its route or link, the second version */
const byEntry = (a: HelmProblem | HelmWarning, b: HelmProblem | HelmWarning) => {
  const order = a.kind.localeCompare(b.kind) || byVersion(firstVersion(a), firstVersion(b))
  if (order) return order
  if ('routes' in a && 'routes' in b)
    return a.routes[0].route.localeCompare(b.routes[0].route) || byVersion(a.routes[1], b.routes[1])
  if ('versions' in a && 'versions' in b) return byVersion(a.versions[1], b.versions[1])
  if ('to' in a && 'to' in b) {
    return (
      a.to.localeCompare(b.to) ||
      ('target' in a && 'target' in b ? byVersion(a.target, b.target) : 0) ||
      ('param' in a && 'param' in b ? a.param.localeCompare(b.param) : 0)
    )
  }
  return 0
}

/** With the Helm section: not ok when two apps declare one URL's routes or one query key, or a link breaks */
export const withHelm = (report: CheckReport, helm: HelmReport | null): CheckReport =>
  helm ? { ...report, ok: report.ok && helm.problems.length === 0, helm } : report

const versionOf = ({ app, version, origin }: HelmVersion) => versionName(app, version, origin)

/** What a param holds, in words: `a number`, `any text`, `one of list, grid` */
const holdsText = (type: HelmValueType) =>
  type === 'number' ? 'a number' : type === 'string' ? 'any text' : `one of ${type.join(', ')}`

/**
 * A route as a line names it: `product (/shop/:id)`, `product (/shop/:id, id a number)`, or the pattern alone for a
 * route with no name
 */
const routeName = ({ route, pattern, params }: Pick<HelmDeclaredRoute, 'route' | 'pattern' | 'params'>) =>
  route.startsWith('/')
    ? pattern
    : `${route} (${[pattern, ...Object.entries(params ?? {}).map(([param, type]) => `${param} ${holdsText(type)}`)].join(', ')})`

/** `the query key page`, `the query keys page and sort` */
const keysText = (keys: string[]) =>
  keys.length === 1 ? `the query key ${keys[0]}` : `the query keys ${keys.slice(0, -1).join(', ')} and ${keys.at(-1)}`

/** `sail check`: two apps' routes matching the same URLs, two apps owning a query key, a link that breaks */
export const ROUTE_PROBLEM = (problem: HelmProblem) => {
  switch (problem.kind) {
    case 'conflict': {
      const [a, b] = problem.routes
      return `${versionOf(a)}'s route ${routeName(a)} and ${versionOf(b)}'s ${routeName(b)} match the same URLs: on a page with both, both apps render there`
    }
    case 'no-app':
      return `${versionOf(problem.from)} links to ${problem.to}, and no app ${targetOf(problem.to).app} is here (--against <url> checks a deployed one)`
    case 'no-route':
      return `${versionOf(problem.from)} links to ${problem.to}, which ${versionOf(problem.target)} does not have`
    case 'missing-params':
      return `${versionOf(problem.from)} links to ${problem.to} without ${problem.params.join(', ')}, which ${versionOf(problem.target)}'s ${problem.pattern} requires`
    case 'param-type':
      return `${versionOf(problem.from)} was built when ${problem.to}'s ${problem.param} was ${holdsText(problem.was)}: it is ${holdsText(problem.now)} in ${versionOf(problem.target)}'s ${problem.pattern}`
    case 'query-keys': {
      const [a, b] = problem.versions
      return `${versionOf(a)} and ${versionOf(b)} both own ${keysText(problem.keys)}: on a page with both, each changes the other's (what both need is a Lighthouse beacon)`
    }
  }
}

/** `sail check`: routes that overlap, a link the build cannot check against routes it did not read, an extra param */
export const ROUTE_WARNING = (warning: HelmWarning) => {
  switch (warning.kind) {
    case 'overlap': {
      const [a, b] = warning.routes
      return `${versionOf(a)}'s route ${routeName(a)} and ${versionOf(b)}'s ${routeName(b)} both match some URLs${warning.more > 0 ? ` (and ${warning.more} more of their routes)` : ''}: on a page with both, both apps render there`
    }
    case 'query-keys': {
      const [a, b] = warning.versions
      return `${versionOf(a)} and ${versionOf(b)} both own ${keysText(warning.keys)} (fine if no URL is a route of both: the build could not read all their routes)`
    }
    case 'unread-route':
      return `${versionOf(warning.from)} links to ${warning.to}, which ${versionOf(warning.target)} does not declare where the build could read it (fine if it registers it at run time)`
    case 'extra-params':
      return `${versionOf(warning.from)} links to ${warning.to} with ${warning.params.join(', ')}, which ${versionOf(warning.target)}'s ${warning.pattern} does not have: left out of the URL`
  }
}

/** `sail build`: an app it built declares a route another app of the dir matches the URLs of */
export const ROUTE_CONFLICT = (own: HelmDeclaredRoute, other: HelmDeclaredRoute) =>
  `declares the route ${routeName(own)}, and ${versionOf(other)}'s ${routeName(other)} matches the same URLs: on a page with both, both apps render there (sail check)`

/** `sail build`: an app it built owns a query key another app of the dir owns too */
export const QUERY_CONFLICT = (other: HelmVersion, keys: string[]) =>
  `owns ${keysText(keys)}, and so does ${versionOf(other)}: on a page with both, each changes the other's (sail check)`

/** `sail build`: an app it built links to a route that breaks (the linking app's warning) */
export const ROUTE_LINK = (problem: HelmLinkProblem) => {
  switch (problem.kind) {
    case 'no-app':
      return `links to ${problem.to}, and no app ${targetOf(problem.to).app} is in the dir (sail check)`
    case 'no-route':
      return `links to ${problem.to}, which ${versionOf(problem.target)} does not have (sail check)`
    case 'missing-params':
      return `links to ${problem.to} without ${problem.params.join(', ')}, which ${versionOf(problem.target)}'s ${problem.pattern} requires (sail check)`
    case 'param-type':
      return `was built against ${problem.to} with ${problem.param} ${holdsText(problem.was)}: it is ${holdsText(problem.now)} in ${versionOf(problem.target)}'s ${problem.pattern} (sail check)`
  }
}

/**
 * `sail build`: an app it built no longer has a route another app links to, requires a param more, or holds something
 * else in one (the target's warning)
 */
export const ROUTE_LINKED = (problem: Exclude<HelmLinkProblem, { kind: 'no-app' }>) => {
  const { name } = targetOf(problem.to)
  switch (problem.kind) {
    case 'no-route':
      return `has no route ${name}, which ${versionOf(problem.from)} links to (sail check)`
    case 'missing-params':
      return `requires ${problem.params.join(', ')} in ${problem.pattern} (${name}), which ${versionOf(problem.from)}'s link to it does not give (sail check)`
    case 'param-type':
      return `has ${problem.param} ${holdsText(problem.now)} in ${problem.pattern} (${name}), which was ${holdsText(problem.was)} when ${versionOf(problem.from)} was built (sail check)`
  }
}

/**
 * `sail build`'s `helm-conflict`, `helm-query` and `helm-link` warnings, one per problem the apps built now take part
 * in: a conflict or a query key, the first of its apps (by name) that was built and is live; a link, the linking app's
 * when it was built, else its target's (it dropped the route, requires a param more, or changed one's type)
 */
export const routeCheckWarnings = (helm: HelmReport | null, built: ReadonlySet<string>) => {
  const warnings: { app: string; warning: BuildWarning }[] = []
  const isBuilt = (version: HelmVersion) => built.has(version.app) && version.version === 'live'
  for (const problem of helm?.problems ?? []) {
    if (problem.kind === 'conflict') {
      const index = problem.routes.findIndex(isBuilt)
      if (index === -1) continue
      warnings.push({
        app: problem.routes[index].app,
        warning: { code: 'helm-conflict', message: ROUTE_CONFLICT(problem.routes[index], problem.routes[1 - index]) },
      })
    } else if (problem.kind === 'query-keys') {
      const index = problem.versions.findIndex(isBuilt)
      if (index === -1) continue
      warnings.push({
        app: problem.versions[index].app,
        warning: { code: 'helm-query', message: QUERY_CONFLICT(problem.versions[1 - index], problem.keys) },
      })
    } else if (isBuilt(problem.from)) {
      warnings.push({ app: problem.from.app, warning: { code: 'helm-link', message: ROUTE_LINK(problem) } })
    } else if (problem.kind !== 'no-app' && isBuilt(problem.target)) {
      warnings.push({ app: problem.target.app, warning: { code: 'helm-link', message: ROUTE_LINKED(problem) } })
    }
  }
  return warnings
}
