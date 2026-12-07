import { compile, type Part } from '../../helm/pattern'
import type { BuildWarning } from '../build/events'
import { pageRoutesOfApp, pageTableOf } from '../helm/tables'
import { type AppVersion, type CheckOrigin, type CheckReport, together, versionName } from './compare'

/**
 * `sail check`'s Helm section and `sail build`'s `helm-conflict` and `helm-link` warnings: what the apps declare of
 * routes and link to by name (the manifest's `helm`: its `tables` and `links`), over the versions `sail check`
 * compares, each pattern as Helm matches it (under its router's base). Problems: two apps a page may run together
 * declaring patterns that match the same URLs (on a page with both, both render there); a link by name to an app that
 * is not there, to a route a version of its app does not have, or without a param its pattern requires (`href` throws).
 * Warnings: patterns that only overlap (`/shop/:id` and `/shop/new`: both match `/shop/new`), a link to a route the
 * build could not read in its app (it may register it at run time), a param no pattern of the target has
 */

/** A version of an app, as the section names it */
export type HelmVersion = { app: string; version: string; origin: CheckOrigin }

/**
 * A route a version declares: its name (`route`; for a route with no usable name, the pattern as its table has it,
 * starting with `/`) and its pattern as Helm matches it, under its router's base
 */
export type HelmDeclaredRoute = HelmVersion & { route: string; pattern: string }

/**
 * Two apps a page may run together declaring patterns that match the same URLs: the same pattern, or an equivalent
 * one (the same once param names are ignored and each run of params between static segments is told by how many
 * segments it takes: `/shop/:id` and `/shop/:pid`, `/docs/:a/:b*` and `/docs/:path+`). On a page with both, both
 * apps render there. The routes ordered by app
 */
export type HelmConflict = { kind: 'conflict'; routes: [HelmDeclaredRoute, HelmDeclaredRoute] }

/**
 * A link by name (`href('app:name')`, `navigate`, `HelmLink`) a version makes that a version of its target app
 * breaks (`href` throws): no version of the app is there (`no-app`), the version has no route of that name
 * (`no-route`), or its pattern requires params the link does not give (`missing-params`: the params missing)
 */
export type HelmLinkProblem =
  | { kind: 'no-app'; from: HelmVersion; to: string }
  | { kind: 'no-route'; from: HelmVersion; to: string; target: HelmVersion }
  | { kind: 'missing-params'; from: HelmVersion; to: string; target: HelmVersion; pattern: string; params: string[] }

export type HelmProblem = HelmConflict | HelmLinkProblem

/**
 * `overlap`: two apps' patterns both match some URLs, neither equivalent to the other (`/shop/:id` and `/shop/new`),
 * once per pair of versions (the first pair of routes found, and how many more pairs of their routes overlap);
 * `unread-route`: a link to a route a version of the target app does not declare where the build could read it, while
 * part of its routes is unread (it may register the route at run time); `extra-params`: a link giving params its
 * target's pattern does not have (left out of the URL)
 */
export type HelmWarning =
  | { kind: 'overlap'; routes: [HelmDeclaredRoute, HelmDeclaredRoute]; more: number }
  | { kind: 'unread-route'; from: HelmVersion; to: string; target: HelmVersion }
  | { kind: 'extra-params'; from: HelmVersion; to: string; target: HelmVersion; pattern: string; params: string[] }

export type HelmReport = {
  /** The versions that declare routes or link to them by name */
  apps: HelmVersion[]
  /** The routes they declare (one per app and name, or unnamed pattern) */
  routes: number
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

/** One segment a path has, as two patterns' parts take it: a static one, exactly one, none or one, any number */
type Token = { text: string } | 'one' | 'maybe' | 'any'

/** A compiled pattern's segments as tokens: `:id` one, `:id?` none or one, `:id+` one then any, `:id*` any */
const tokensOf = (parts: Part[]): Token[] =>
  parts.flatMap((part): Token[] => {
    if (typeof part === 'string') return [{ text: part }]
    if (part[1] === '') return ['one']
    if (part[1] === '?') return ['maybe']
    return part[1] === '+' ? ['one', 'any'] : ['any']
  })

/**
 * What a pattern matches, as a key: its static segments, and each run of params between them as the fewest and the
 * most segments it takes (`[1, -1]`: one or more). Two patterns with one key match the same paths
 */
const shapeOf = (parts: Part[]) => {
  const shape: (string | [number, number])[] = []
  let run: [number, number] | null = null
  for (const part of parts) {
    if (typeof part === 'string') {
      if (run) shape.push(run)
      run = null
      shape.push(part)
      continue
    }
    run ??= [0, 0]
    const [least, most] = { '': [1, 1], '?': [0, 1], '+': [1, -1], '*': [0, -1] }[part[1]]
    run = [run[0] + least, run[1] === -1 || most === -1 ? -1 : run[1] + most]
  }
  if (run) shape.push(run)
  return JSON.stringify(shape)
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
    else if ((x === 'any' || x === 'maybe') && meet(i + 1, j)) met = true
    else if ((y === 'any' || y === 'maybe') && meet(i, j + 1)) met = true
    else if (x === undefined || y === undefined || (x === 'any' && y === 'any')) met = false
    // A segment both take: static text must be the same; `any` takes it and stays
    else if (typeof x === 'object' && typeof y === 'object' && x.text !== y.text) met = false
    else met = meet(x === 'any' ? i : i + 1, y === 'any' ? j : j + 1)
    known.set(key, met)
    return met
  }
  return meet(0, 0)
}

/** Whether two patterns match the same paths (`/shop/:id` and `/shop/:pid/`); throws for one Helm cannot compile */
export const equivalentPatterns = (a: string, b: string) => shapeOf(compile(a).parts) === shapeOf(compile(b).parts)

/** Whether some path matches both patterns (`/shop/:id` and `/shop/new`); throws for one Helm cannot compile */
export const overlappingPatterns = (a: string, b: string) =>
  overlapping(tokensOf(compile(a).parts), tokensOf(compile(b).parts))

/** The params a pattern has, each with whether it is required (`:name`, `:name+`) */
const paramsOf = (pattern: string): Map<string, boolean> | null => {
  try {
    return new Map(
      compile(pattern).parts.flatMap((part) =>
        typeof part === 'string' ? [] : [[part[0], part[1] === '' || part[1] === '+'] as const],
      ),
    )
  } catch {
    return null
  }
}

type Compared = HelmDeclaredRoute & { shape: string; tokens: Token[] }

/** A version's routes as the page matches them, each compiled (a pattern Helm cannot compile left out) */
const declaredOf = (version: AppVersion): Compared[] =>
  pageRoutesOfApp(version.helm).flatMap(({ route, pattern }) => {
    try {
      const { parts } = compile(pattern)
      return [{ ...named(version), route, pattern, shape: shapeOf(parts), tokens: tokensOf(parts) }]
    } catch {
      return []
    }
  })

const declared = ({ app, version, origin, route, pattern }: Compared): HelmDeclaredRoute => ({
  app,
  version,
  origin,
  route,
  pattern,
})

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

  // Patterns two apps a page may run together declare
  const routed = versions.flatMap((version) => {
    const declaredRoutes = declaredOf(version)
    return declaredRoutes.length > 0 ? [{ version, declared: declaredRoutes }] : []
  })
  routed.forEach((first, i) => {
    for (const second of routed.slice(i + 1)) {
      if (!together(first.version, second.version)) continue
      let overlap: [HelmDeclaredRoute, HelmDeclaredRoute] | null = null
      let more = 0
      for (const a of first.declared) {
        for (const b of second.declared) {
          const pair = [declared(a), declared(b)].sort(byVersion) as [HelmDeclaredRoute, HelmDeclaredRoute]
          if (a.shape === b.shape) problems.push({ kind: 'conflict', routes: pair })
          else if (overlapping(a.tokens, b.tokens)) {
            if (overlap) more++
            else overlap = pair
          }
        }
      }
      if (overlap) warnings.push({ kind: 'overlap', routes: overlap, more })
    }
  })

  // Links by name, against each version of their app a page may run with the linking one
  const byApp = new Map<string, AppVersion[]>()
  for (const version of versions) byApp.set(version.app, [...(byApp.get(version.app) ?? []), version])
  for (const from of versions) {
    for (const { to, params } of from.helm?.links?.targets ?? []) {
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
        const pattern = pageTableOf(target.helm)[name]
        if (pattern === undefined) {
          const unread = (target.helm?.unread?.length ?? 0) > 0
          if (unread) warnings.push({ kind: 'unread-route', from: named(from), to, target: named(target) })
          else problems.push({ kind: 'no-route', from: named(from), to, target: named(target) })
          continue
        }
        const wanted = paramsOf(pattern)
        if (!wanted || params === null) continue
        const missing = [...wanted].filter(([param, required]) => required && !params.includes(param))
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
  const links = new Set(
    routing.flatMap(({ app, helm }) =>
      (helm?.links?.targets ?? []).map(({ to, params }) => `${app} ${to} ${params?.join(',') ?? '?'}`),
    ),
  )
  return {
    apps: routing.map(named),
    routes: routes.size,
    links: links.size,
    problems: problems.sort(byEntry),
    warnings: warnings.sort(byEntry),
    dynamic: routing.filter((version) => version.helm?.links?.dynamic).map(named),
  }
}

const firstVersion = (entry: HelmProblem | HelmWarning) => ('routes' in entry ? entry.routes[0] : entry.from)

/** Problems and warnings by kind, then by the first version they name, its route or link, the second version */
const byEntry = (a: HelmProblem | HelmWarning, b: HelmProblem | HelmWarning) => {
  const order = a.kind.localeCompare(b.kind) || byVersion(firstVersion(a), firstVersion(b))
  if (order) return order
  if ('routes' in a && 'routes' in b)
    return a.routes[0].route.localeCompare(b.routes[0].route) || byVersion(a.routes[1], b.routes[1])
  if ('to' in a && 'to' in b) {
    return a.to.localeCompare(b.to) || ('target' in a && 'target' in b ? byVersion(a.target, b.target) : 0)
  }
  return 0
}

/** With the Helm section: not ok when two apps declare one URL's routes or a link breaks */
export const withHelm = (report: CheckReport, helm: HelmReport | null): CheckReport =>
  helm ? { ...report, ok: report.ok && helm.problems.length === 0, helm } : report

const versionOf = ({ app, version, origin }: HelmVersion) => versionName(app, version, origin)

/** A route as a line names it: `product (/shop/:id)`, or the pattern alone for a route with no name */
const routeName = ({ route, pattern }: Pick<HelmDeclaredRoute, 'route' | 'pattern'>) =>
  route.startsWith('/') ? pattern : `${route} (${pattern})`

/** `sail check`: two apps' routes matching the same URLs, a link that breaks */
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
  }
}

/** `sail check`: routes that overlap, a link the build cannot check against routes it did not read, an extra param */
export const ROUTE_WARNING = (warning: HelmWarning) => {
  switch (warning.kind) {
    case 'overlap': {
      const [a, b] = warning.routes
      return `${versionOf(a)}'s route ${routeName(a)} and ${versionOf(b)}'s ${routeName(b)} both match some URLs${warning.more > 0 ? ` (and ${warning.more} more of their routes)` : ''}: on a page with both, both apps render there`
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

/** `sail build`: an app it built links to a route that breaks (the linking app's warning) */
export const ROUTE_LINK = (problem: HelmLinkProblem) =>
  problem.kind === 'no-app'
    ? `links to ${problem.to}, and no app ${targetOf(problem.to).app} is in the dir (sail check)`
    : problem.kind === 'no-route'
      ? `links to ${problem.to}, which ${versionOf(problem.target)} does not have (sail check)`
      : `links to ${problem.to} without ${problem.params.join(', ')}, which ${versionOf(problem.target)}'s ${problem.pattern} requires (sail check)`

/**
 * `sail build`: an app it built no longer has a route another app links to, or requires a param more (the target's
 * warning)
 */
export const ROUTE_LINKED = (problem: Exclude<HelmLinkProblem, { kind: 'no-app' }>) =>
  problem.kind === 'no-route'
    ? `has no route ${targetOf(problem.to).name}, which ${versionOf(problem.from)} links to (sail check)`
    : `requires ${problem.params.join(', ')} in ${problem.pattern} (${targetOf(problem.to).name}), which ${versionOf(problem.from)}'s link to it does not give (sail check)`

/**
 * `sail build`'s `helm-conflict` and `helm-link` warnings, one per problem the apps built now take part in: a
 * conflict, the first of its apps (by name) that was built and is live; a link, the linking app's when it was built,
 * else its target's (it dropped the route, or requires a param more)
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
    } else if (isBuilt(problem.from)) {
      warnings.push({ app: problem.from.app, warning: { code: 'helm-link', message: ROUTE_LINK(problem) } })
    } else if (problem.kind !== 'no-app' && isBuilt(problem.target)) {
      warnings.push({ app: problem.target.app, warning: { code: 'helm-link', message: ROUTE_LINKED(problem) } })
    }
  }
  return warnings
}
