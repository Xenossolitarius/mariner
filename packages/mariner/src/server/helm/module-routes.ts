import type { ESTree } from 'rolldown/utils'
import { HELM_BINDINGS, HELM_HISTORIES, HELM_SPECIFIER } from '../../helm/exports'
import { ELSEWHERE, ELSEWHERE_PATH } from '../../helm/normalize'
import type { Parser } from '../link/specifiers'
import type { HelmLinkTarget } from './types'

// What one module declares of routes and links, read from its syntax tree (Rolldown's parser): the tables of
// vue-router's `createRouter({ history: createHelmHistory(), routes })`, React Router's `createHelmRouter(routes)`
// and `<Route>`s next to its `createHelmHistory()`, `defineRoutes({ … })`; the query keys of `defineQuery({ … })`; the
// links by name of `href`, `navigate`,
// `HelmLink` and a route handle (`helm('app:name')`: its `href`/`navigate`, or the handle itself and
// `useHelm('app:name')`, a link without params). A value is followed to its literal in the module or one import
// away (`load`); what it cannot read is said (`unread`), never guessed. Loaded with `import()` (`scan.ts`), only for
// an app whose code names Helm

/** A language Rolldown's parser takes */
export type Language = 'ts' | 'tsx' | 'jsx'

/** What the build could not read of a value: a call, a function, a computed member */
export const OPAQUE: unique symbol = Symbol('opaque')

/** A value imported from another module: read only when what reads it needs it (`deref`) */
export class Ref {
  #read: (() => Value) | undefined
  #value: Value
  constructor(read: () => Value) {
    this.#read = read
  }
  get value(): Value {
    if (this.#read) {
      this.#value = this.#read()
      this.#read = undefined
    }
    return this.#value
  }
}

/**
 * A value as the source spells it: JavaScript's literals, the global `Number` and `String` (a param's type), {@link
 * OPAQUE} for the rest, {@link Ref} one import away
 */
export type Value =
  | string
  | NumberConstructor
  | StringConstructor
  | number
  | boolean
  | null
  | undefined
  | typeof OPAQUE
  | Ref
  | Value[]
  | { [key: string]: Value }

/** The value itself (an import read now) */
export const deref = (value: Value): Value => (value instanceof Ref ? value.value : value)

export const isObject = (value: Value): value is { [key: string]: Value } =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Ref)

/** A table as one module declares it, before the paths are normalized (`scan.ts`) */
export type ReadTable = {
  kind: 'vue-router' | 'react-router' | 'defineRoutes'
  /** vue-router's records, React Router's route objects, or `defineRoutes`' table */
  value: Value
  /** vue-router's history `base`, React Router's `basename`, when a literal */
  base?: string
  /** React Router's `<Route>`s next to `createHelmHistory()`: the declarative history's table */
  declarative?: true
}

export type ModuleRoutes = {
  tables: ReadTable[]
  /** The query keys `defineQuery` declares: each call's object */
  queries: Value[]
  links: HelmLinkTarget[]
  /** Calls and links whose target is not a literal the build can read */
  dynamicLinks: number
  /** What the build could not read, said for a warning */
  unread: string[]
  /** The names `HelmLink` is imported as (a Vue template's tags) */
  linkComponents: string[]
}

/** Another module, one import away: its code, or null (not a relative import, not found) */
export type LoadModule = (specifier: string) => { code: string; language: Language } | null

/** What the build says of a TanStack router: its routes are the app's at run time only */
export const TANSTACK_UNREAD =
  'makes a TanStack Router router on Helm: the build does not read its route tree (it registers its routes as it is made), so links to them are checked when the page runs'

/** A route name as Helm takes it: `'app:name'` (`runtime.ts` `NAME`) */
export const ROUTE_NAME = /^[^\s/?#:]+:[^\s/?#:]+$/

type Role =
  | 'createRouter'
  | 'vueHistory'
  | 'reactRouter'
  | 'reactHistory'
  | 'tanstackRouter'
  | 'elsewhere'
  | 'Route'
  | 'fromElements'
  | 'HistoryRouter'
  | 'defineRoutes'
  | 'defineQuery'
  | 'route'
  | 'useRoute'
  | 'href'
  | 'navigate'
  | 'forApp'
  | 'Link'
  | 'useNavigate'
  | 'hostRoute'
  | 'hostLink'

const [VUE_HISTORY, REACT_HISTORY, TANSTACK_HISTORY] = HELM_HISTORIES
const REACT_ROUTER: Record<string, Role> = {
  Route: 'Route',
  createRoutesFromElements: 'fromElements',
  createRoutesFromChildren: 'fromElements',
  unstable_HistoryRouter: 'HistoryRouter',
}
const BINDINGS: Record<string, Role> = { HelmLink: 'Link', useHelmNavigate: 'useNavigate', useHelm: 'useRoute' }
/** Lit's bindings: controllers and a link's attributes, their host first (`helmLink(this, 'orders:order', { params })`) */
const HOST_BINDINGS: Record<string, Role> = {
  helmLink: 'hostLink',
  useHelmNavigate: 'useNavigate',
  useHelm: 'hostRoute',
}

/** The roles of what a module imports, by its source */
const ROLES: Record<string, Record<string, Role>> = {
  'vue-router': { createRouter: 'createRouter' },
  [VUE_HISTORY]: { createHelmHistory: 'vueHistory', elsewhereRoute: 'elsewhere' },
  [REACT_HISTORY]: {
    createHelmRouter: 'reactRouter',
    createHelmHistory: 'reactHistory',
    elsewhereRoute: 'elsewhere',
  },
  [TANSTACK_HISTORY]: { createHelmRouter: 'tanstackRouter', createHelmHistory: 'tanstackRouter' },
  'react-router': REACT_ROUTER,
  'react-router-dom': REACT_ROUTER,
  [HELM_SPECIFIER]: {
    defineRoutes: 'defineRoutes',
    defineQuery: 'defineQuery',
    helm: 'route',
    href: 'href',
    navigate: 'navigate',
    forApp: 'forApp',
  },
  ...Object.fromEntries(
    HELM_BINDINGS.map((binding) => [binding, binding === `${HELM_SPECIFIER}/lit` ? HOST_BINDINGS : BINDINGS]),
  ),
}

/** The methods of `forApp(app)` that read like the plain functions */
const FOR_APP: Record<string, Role> = {
  defineRoutes: 'defineRoutes',
  defineQuery: 'defineQuery',
  helm: 'route',
  href: 'href',
  navigate: 'navigate',
}

/** The methods of a route handle (`helm('app:name')`) that make a link: their first argument is the params */
const HANDLE_LINKS = new Set(['href', 'navigate'])

/** The methods that give its match */
const HANDLE_READS = new Set(['get', 'peek', 'subscribe'])

type Node = { type: string; [key: string]: unknown }

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string'

/** Every node of the tree, depth first; `visit` returning false skips a node's children */
const walk = (node: unknown, visit: (node: Node) => boolean | void) => {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit)
    return
  }
  if (!isNode(node)) return
  if (visit(node) === false) return
  for (const key in node) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'range') continue
    const value = node[key]
    if (typeof value === 'object' && value !== null) walk(value, visit)
  }
}

/** An expression without what types or parentheses wrap it in */
const unwrap = (node: unknown): unknown => {
  let current = node
  while (
    isNode(current) &&
    ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'ParenthesizedExpression'].includes(current.type)
  ) {
    current = current.expression
  }
  return current
}

/** The name of a property key (`path`, `'name'`), null when computed */
const keyName = (property: Node): string | null => {
  const key = property.key as Node
  if (property.computed) return key.type === 'Literal' && typeof key.value === 'string' ? key.value : null
  if (key.type === 'Identifier') return key.name as string
  if (key.type === 'Literal' && (typeof key.value === 'string' || typeof key.value === 'number'))
    return String(key.value)
  return null
}

/** A module's names: its module-level declarations and its imports, and how to read another module */
type Scope = {
  consts: Map<string, Node>
  imports: Map<string, { source: string; name: string }>
  roles: Map<string, Role>
  namespaces: Map<string, Record<string, Role>>
  load: LoadModule | null
  parser: Parser
  /** Identifiers being read (a cycle reads as OPAQUE) */
  reading: Set<string>
}

const parse = (parser: Parser, code: string, language: Language) => {
  const result = parser(`module.${language}`, code)
  return result.errors.length === 0 ? result.program : null
}

const scopeOf = (program: ESTree.Program, parser: Parser, load: LoadModule | null): Scope => {
  const scope: Scope = {
    consts: new Map(),
    imports: new Map(),
    roles: new Map(),
    namespaces: new Map(),
    load,
    parser,
    reading: new Set(),
  }
  for (const statement of program.body as unknown as Node[]) {
    if (statement.type === 'ImportDeclaration') {
      if (statement.importKind === 'type') continue
      const source = (statement.source as Node).value as string
      const roles = Object.hasOwn(ROLES, source) ? ROLES[source] : undefined
      for (const specifier of statement.specifiers as Node[]) {
        const local = (specifier.local as Node).name as string
        if (specifier.type === 'ImportNamespaceSpecifier') {
          if (roles) scope.namespaces.set(local, roles)
          scope.imports.set(local, { source, name: '*' })
          continue
        }
        if (specifier.importKind === 'type') continue
        const imported =
          specifier.type === 'ImportDefaultSpecifier'
            ? 'default'
            : (((specifier.imported as Node).name ?? (specifier.imported as Node).value) as string)
        scope.imports.set(local, { source, name: imported })
        const role = roles && Object.hasOwn(roles, imported) ? roles[imported] : undefined
        if (role) scope.roles.set(local, role)
      }
      continue
    }
    const declaration = statement.type === 'ExportNamedDeclaration' ? (statement.declaration as Node | null) : statement
    if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue
    for (const declarator of declaration.declarations as Node[]) {
      const id = declarator.id as Node
      if (id.type === 'Identifier' && declarator.init) scope.consts.set(id.name as string, declarator.init as Node)
    }
  }
  return scope
}

/** The role of a callee or a JSX tag: an import's, a namespace member's, `forApp(…).defineRoutes`'s */
const roleOf = (node: unknown, scope: Scope): Role | undefined => {
  const target = unwrap(node)
  if (!isNode(target)) return undefined
  if (target.type === 'Identifier' || target.type === 'JSXIdentifier') return scope.roles.get(target.name as string)
  if (target.type !== 'MemberExpression' && target.type !== 'JSXMemberExpression') return undefined
  const object = unwrap(target.object)
  const property = target.property as Node
  const member = target.computed ? null : ((property.name as string | undefined) ?? null)
  if (member === null || !isNode(object)) return undefined
  // `this.#go(…)`: a class field holding one (a Lit element's `#go = useHelmNavigate(this)`)
  if (object.type === 'ThisExpression') {
    return scope.roles.get(`this.${property.type === 'PrivateIdentifier' ? '#' : ''}${member}`)
  }
  if (object.type === 'Identifier' || object.type === 'JSXIdentifier') {
    const roles = scope.namespaces.get(object.name as string)
    return roles && Object.hasOwn(roles, member) ? roles[member] : undefined
  }
  // forApp('app').href(…): as the plain function
  if (object.type === 'CallExpression' && roleOf(object.callee, scope) === 'forApp') {
    return Object.hasOwn(FOR_APP, member) ? FOR_APP[member] : undefined
  }
  return undefined
}

/** An identifier followed to the node a module-level `const` gives it (a cycle: itself) */
const nodeOf = (node: unknown, scope: Scope, seen = new Set<string>()): unknown => {
  const value = unwrap(node)
  if (!isNode(value) || value.type !== 'Identifier') return value
  const name = value.name as string
  const init = scope.consts.get(name)
  if (!init || seen.has(name)) return value
  seen.add(name)
  return nodeOf(init, scope, seen)
}

/** The value an expression has, as far as its literal says */
const valueOf = (node: unknown, scope: Scope): Value => {
  const value = unwrap(node)
  if (!isNode(value)) return OPAQUE
  switch (value.type) {
    case 'Literal':
      return typeof value.value === 'string' ||
        typeof value.value === 'number' ||
        typeof value.value === 'boolean' ||
        value.value === null
        ? (value.value as Value)
        : OPAQUE
    case 'TemplateLiteral':
      return (value.expressions as unknown[]).length === 0
        ? ((value.quasis as ESTree.TemplateElement[])[0]?.value.cooked ?? OPAQUE)
        : OPAQUE
    case 'UnaryExpression':
      if (value.operator === 'void') return undefined
      if (value.operator === '!' || value.operator === '-') {
        const inner = deref(valueOf(value.argument, scope))
        if (value.operator === '!' && (typeof inner === 'number' || typeof inner === 'boolean')) return !inner
        if (value.operator === '-' && typeof inner === 'number') return -inner
      }
      return OPAQUE
    case 'Identifier':
      return identifierValue(value.name as string, scope)
    case 'ArrayExpression': {
      const items: Value[] = []
      for (const element of value.elements as (Node | null)[]) {
        if (element === null) continue
        if (element.type !== 'SpreadElement') {
          items.push(valueOf(element, scope))
          continue
        }
        const spread = deref(valueOf(element.argument, scope))
        if (Array.isArray(spread)) items.push(...spread)
        else items.push(OPAQUE)
      }
      return items
    }
    case 'ObjectExpression': {
      const object: Record<string, Value> = {}
      for (const property of value.properties as Node[]) {
        if (property.type === 'SpreadElement') {
          const spread = deref(valueOf(property.argument, scope))
          if (isObject(spread)) Object.assign(object, spread)
          else if (spread !== undefined && spread !== null) return OPAQUE
          continue
        }
        const name = keyName(property)
        if (name === null) return OPAQUE
        object[name] = property.method || property.kind !== 'init' ? OPAQUE : valueOf(property.value, scope)
      }
      return object
    }
    case 'CallExpression':
      // `elsewhereRoute()`: the route both normalizers leave out
      return roleOf(value.callee, scope) === 'elsewhere' ? { path: ELSEWHERE_PATH, id: ELSEWHERE } : OPAQUE
    default:
      return OPAQUE
  }
}

/** A name's value: `undefined`, a module-level `const`, an import (read when needed), or the global `Number`, `String` */
const identifierValue = (name: string, scope: Scope): Value => {
  if (name === 'undefined') return undefined
  const init = scope.consts.get(name)
  if (init) {
    if (scope.reading.has(name)) return OPAQUE
    scope.reading.add(name)
    try {
      return valueOf(init, scope)
    } finally {
      scope.reading.delete(name)
    }
  }
  const imported = scope.imports.get(name)
  if (!imported) return name === 'Number' ? Number : name === 'String' ? String : OPAQUE
  const load = scope.load
  if (imported.name === '*' || !load) return OPAQUE
  return new Ref(() => exportedValue(scope.parser, load, imported.source, imported.name))
}

/** What another module exports as `name`, read in that module (no further import followed) */
const exportedValue = (parser: Parser, load: LoadModule, source: string, name: string): Value => {
  const loaded = load(source)
  const program = loaded ? parse(parser, loaded.code, loaded.language) : null
  if (!program) return OPAQUE
  const scope = scopeOf(program, parser, null)
  for (const statement of program.body as unknown as Node[]) {
    if (statement.type === 'ExportDefaultDeclaration' && name === 'default') {
      return valueOf(statement.declaration, scope)
    }
    if (statement.type !== 'ExportNamedDeclaration' || statement.source) continue
    const declaration = statement.declaration as Node | null
    if (declaration?.type === 'VariableDeclaration') {
      for (const declarator of declaration.declarations as Node[]) {
        const id = declarator.id as Node
        if (id.type === 'Identifier' && id.name === name) return valueOf(declarator.init, scope)
      }
    }
    for (const specifier of (statement.specifiers as Node[] | undefined) ?? []) {
      const exported = specifier.exported as Node
      if (((exported.name ?? exported.value) as string) !== name) continue
      return identifierValue((specifier.local as Node).name as string, scope)
    }
  }
  return OPAQUE
}

/** A string an expression has (a literal, a template without substitutions, a `const` of one), else null */
const stringOf = (node: unknown, scope: Scope) => {
  const value = deref(valueOf(node, scope))
  return typeof value === 'string' ? value : null
}

/** An options object literal's properties by name (null: not an object literal, or one with a spread) */
const optionsOf = (node: unknown, scope: Scope): Map<string, unknown> | null => {
  const value = nodeOf(node, scope)
  if (!isNode(value) || value.type !== 'ObjectExpression') return null
  const properties = new Map<string, unknown>()
  for (const property of value.properties as Node[]) {
    if (property.type !== 'Property') return null
    const name = keyName(property)
    if (name !== null) properties.set(name, property.value)
  }
  return properties
}

/** A JSX element's tag and attributes (an attribute without a value is `true`; `spread`: it has `{...x}`) */
const jsxOf = (element: Node) => {
  const opening = element.openingElement as Node
  const attributes = new Map<string, unknown>()
  let spread: Node | undefined
  for (const attribute of opening.attributes as Node[]) {
    if (attribute.type === 'JSXSpreadAttribute') {
      spread = attribute.argument as Node
      continue
    }
    const name = (attribute.name as Node).name as string
    const value = attribute.value as Node | null
    attributes.set(
      name,
      value === null
        ? { type: 'Literal', value: true }
        : value.type === 'JSXExpressionContainer'
          ? value.expression
          : value,
    )
  }
  return { tag: opening.name as Node, attributes, spread }
}

/** A link's param keys: the keys of an object literal (null: not one, or one with a spread), none without params */
const paramKeysOf = (node: unknown, scope: Scope): string[] | null => {
  if (node === undefined) return []
  const value = nodeOf(node, scope)
  if (!isNode(value) || value.type !== 'ObjectExpression') return null
  const keys: string[] = []
  for (const property of value.properties as Node[]) {
    const name = property.type === 'Property' ? keyName(property) : null
    if (name === null) return null
    keys.push(name)
  }
  return [...new Set(keys)].sort()
}

/**
 * What one module declares of routes and links. `load` reads a module it imports (one import away: that module's own
 * imports are not followed). null: the module does not parse as `language`
 */
export const readModuleRoutes = (
  parser: Parser,
  code: string,
  language: Language,
  load: LoadModule | null = null,
): ModuleRoutes | null => {
  const program = parse(parser, code, language)
  if (!program) return null
  const scope = scopeOf(program, parser, load)
  const result: ModuleRoutes = { tables: [], queries: [], links: [], dynamicLinks: 0, unread: [], linkComponents: [] }
  result.linkComponents = [...scope.roles].filter(([, role]) => role === 'Link').map(([name]) => name)

  // `const go = useHelmNavigate()`: `go(…)` is a navigate; `const order = helm('orders:order')`: a route handle
  const handles = new Map<string, Node>()
  walk(program, (node) => {
    // A class field (`#go = useHelmNavigate(this)`): `this.#go(…)` is a navigate
    if (node.type === 'PropertyDefinition' && !node.computed) {
      const key = node.key as Node
      const value = unwrap(node.value)
      if (isNode(value) && value.type === 'CallExpression' && roleOf(value.callee, scope) === 'useNavigate') {
        scope.roles.set(`this.${key.type === 'PrivateIdentifier' ? '#' : ''}${key.name as string}`, 'navigate')
      }
      return
    }
    if (node.type !== 'VariableDeclarator') return
    const id = node.id as Node
    const init = unwrap(node.init)
    if (id.type === 'Identifier' && isNode(init) && init.type === 'CallExpression') {
      const role = roleOf(init.callee, scope)
      if (role === 'useNavigate') scope.roles.set(id.name as string, 'navigate')
      if (role === 'route') handles.set(id.name as string, init)
    }
  })

  /** The `helm(key)` call a method's object is (the call itself, or a name bound to it), else undefined */
  const handleCall = (object: unknown) => {
    const target = unwrap(object)
    if (!isNode(target)) return undefined
    if (target.type === 'Identifier') return handles.get(target.name as string)
    return target.type === 'CallExpression' && roleOf(target.callee, scope) === 'route' ? target : undefined
  }

  /** The keys of route handles (`helm(key)`, `useHelm(key)`): links without params unless one of their own has some */
  const referenced: string[] = []
  /** Those whose match the module reads (`helm(key).get()`, `useHelm(key)`) */
  const matched = new Set<string>()

  const link = (target: unknown, params: unknown) => {
    const resolved = nodeOf(target, scope)
    if (isNode(resolved) && ['ArrowFunctionExpression', 'FunctionExpression'].includes(resolved.type)) return
    const to = deref(valueOf(target, scope))
    if (typeof to !== 'string') {
      // A URL object or anything computed: the build cannot tell where it goes
      result.dynamicLinks++
      return
    }
    if (ROUTE_NAME.test(to)) result.links.push({ to, params: paramKeysOf(params, scope) })
  }

  const vueHistories = new Set<Node>()
  const usedHistories = new Set<Node>()
  let reactHistory: Node | undefined

  walk(program, (node) => {
    if (node.type === 'JSXElement') {
      const { tag, attributes } = jsxOf(node)
      if (roleOf(tag, scope) === 'Link') {
        if (attributes.has('to')) link(attributes.get('to'), attributes.get('params'))
      }
      return
    }
    if (node.type !== 'CallExpression') return
    const args = node.arguments as Node[]
    const role = roleOf(node.callee, scope)
    const callee = unwrap(node.callee)
    // `helm('orders:order').href({ id })`, `order.navigate({ id }, options)`: a link with the handle's params (a key
    // the build cannot read is counted once, at the `helm()` call)
    if (!role && isNode(callee) && callee.type === 'MemberExpression' && !callee.computed) {
      const method = (callee.property as Node).name as string
      if (HANDLE_READS.has(method)) {
        const key = deref(valueOf((handleCall(callee.object)?.arguments as Node[] | undefined)?.[0], scope))
        if (typeof key === 'string') matched.add(key)
      }
      const call = HANDLE_LINKS.has(method) ? handleCall(callee.object) : undefined
      if (call) {
        const key = (call.arguments as Node[])[0]
        if (typeof deref(valueOf(key, scope)) === 'string') link(key, args[0])
        return
      }
    }
    if (!role) {
      // `router.addRoute(…)`: routes the build cannot know
      if (isNode(callee) && callee.type === 'MemberExpression' && (callee.property as Node).name === 'addRoute') {
        result.unread.push(
          'adds routes at run time (addRoute): they are not in the build’s table (registerRoutes(router) registers them)',
        )
      }
      // `h(HelmLink, { to, params })`, a render function's or a compiled template's
      if (args.length > 1 && roleOf(args[0], scope) === 'Link') {
        const props = optionsOf(args[1], scope)
        if (props?.has('to')) link(props.get('to'), props.get('params'))
      }
      return
    }
    switch (role) {
      case 'vueHistory':
        vueHistories.add(node)
        return
      case 'reactHistory':
        reactHistory ??= node
        return
      case 'tanstackRouter':
        // Its tree is routes made by calls (`createRoute`, a generated `routeTree.gen.ts`), which the build does not
        // read: registered as the router is made, in the browser and on the server
        if (!result.unread.includes(TANSTACK_UNREAD)) result.unread.push(TANSTACK_UNREAD)
        return
      case 'createRouter': {
        const options = optionsOf(args[0], scope)
        const history = nodeOf(options?.get('history'), scope)
        if (!isNode(history) || history.type !== 'CallExpression' || roleOf(history.callee, scope) !== 'vueHistory') {
          // vue-router on another history (or options the build cannot read): not Helm's
          if (!options) result.unread.push('createRouter’s options are not an object literal the build can read')
          return
        }
        usedHistories.add(history)
        const base = stringOf(
          optionsOf(history.arguments && (history.arguments as Node[])[0], scope)?.get('base'),
          scope,
        )
        if (!options!.has('routes')) {
          result.unread.push('createRouter has no routes the build can read')
          return
        }
        result.tables.push({
          kind: 'vue-router',
          value: deref(valueOf(options!.get('routes'), scope)),
          ...(base !== null && { base }),
        })
        return
      }
      case 'reactRouter': {
        const routes = nodeOf(args[0], scope)
        const basename = stringOf(optionsOf(args[1], scope)?.get('basename'), scope)
        const value =
          isNode(routes) && routes.type === 'CallExpression' && roleOf(routes.callee, scope) === 'fromElements'
            ? routesOfJsx((routes.arguments as Node[])[0], scope, result.unread)
            : deref(valueOf(args[0], scope))
        result.tables.push({ kind: 'react-router', value, ...(basename !== null && { base: basename }) })
        return
      }
      case 'defineRoutes':
        result.tables.push({ kind: 'defineRoutes', value: deref(valueOf(args[0], scope)) })
        return
      case 'defineQuery':
        result.queries.push(deref(valueOf(args[0], scope)))
        return
      case 'route': {
        // The handle itself (its match read, or kept): a link to the route without params
        const to = deref(valueOf(args[0], scope))
        if (typeof to === 'string') referenced.push(to)
        else result.dynamicLinks++
        return
      }
      case 'useRoute':
      case 'hostRoute': {
        // `useHelm('orders:order')` (Lit's `useHelm(this, 'orders:order')`); `useHelm(routes)` is the app's own
        // table, no link
        const to = deref(valueOf(args[role === 'hostRoute' ? 1 : 0], scope))
        if (typeof to !== 'string') return
        referenced.push(to)
        matched.add(to)
        return
      }
      case 'hostLink': {
        // `helmLink(this, 'orders:order', { params })` (options the build cannot read: params it cannot tell)
        const options = args[2] === undefined ? new Map<string, unknown>() : optionsOf(args[2], scope)
        link(args[1], options ? options.get('params') : { type: 'Identifier', name: '' })
        return
      }
      case 'href':
        link(args[0], args[1])
        return
      case 'navigate': {
        if (!args[0]) return
        const options = args[1] === undefined ? new Map<string, unknown>() : optionsOf(args[1], scope)
        // Options the build cannot read: params it cannot tell (an object literal `paramKeysOf` refuses)
        link(args[0], options ? options.get('params') : { type: 'Identifier', name: '' })
        return
      }
    }
  })

  for (const to of new Set(referenced)) {
    if (ROUTE_NAME.test(to) && !result.links.some((link) => link.to === to)) result.links.push({ to, params: null })
  }
  for (const link of result.links) if (matched.has(link.to)) link.reads = true

  for (const history of vueHistories) {
    if (!usedHistories.has(history)) {
      result.unread.push(
        'makes createHelmHistory() for vue-router, but no createRouter({ history, routes }) in this module uses it: the build reads no table for it',
      )
    }
  }

  if (reactHistory) {
    // Declarative React Router: the `<Route>`s of this module are the history's table
    const value = routesOfJsx(program, scope, result.unread)
    const basename =
      stringOf(optionsOf((reactHistory.arguments as Node[])[0], scope)?.get('basename'), scope) ??
      historyRouterBasename(program, scope)
    if (Array.isArray(value) && value.length > 0) {
      result.tables.push({
        kind: 'react-router',
        value,
        declarative: true,
        ...(basename !== null && { base: basename }),
      })
    } else {
      result.unread.push(
        'makes createHelmHistory() for React Router, but this module has no <Route> the build can read: give the history its routes',
      )
    }
  }
  return result
}

/**
 * The route objects of the `<Route>` trees under `node` (the outermost `<Route>`s: their children are their nested
 * routes), as React Router's `createRoutesFromElements` makes them: `path`, `id`, `index`, `children`. A `<Route>`
 * inside a route's `element` (descendant `<Routes>`) is not read (said in `unread`)
 */
const routesOfJsx = (node: unknown, scope: Scope, unread: string[]): Value => {
  const routes: Value[] = []
  walk(node, (child) => {
    if (child.type !== 'JSXElement') return
    const { tag } = jsxOf(child)
    if (roleOf(tag, scope) !== 'Route') return
    routes.push(routeOfJsx(child, scope, unread))
    return false
  })
  return routes
}

const routeOfJsx = (element: Node, scope: Scope, unread: string[]): Value => {
  const { attributes, spread } = jsxOf(element)
  // `<Route {...elsewhereRoute()} />`
  if (spread && isNode(unwrap(spread)) && roleOf((unwrap(spread) as Node).callee, scope) === 'elsewhere') {
    return { path: ELSEWHERE_PATH, id: ELSEWHERE }
  }
  const route: Record<string, Value> = {}
  for (const key of ['path', 'id', 'index'] as const) {
    if (attributes.has(key)) route[key] = deref(valueOf(attributes.get(key), scope))
  }
  for (const [key, value] of attributes) {
    if (key === 'path' || key === 'id' || key === 'index') continue
    let nested = false
    walk(value, (child) => {
      if (child.type === 'JSXElement' && roleOf(jsxOf(child).tag, scope) === 'Route') nested = true
    })
    if (nested) {
      unread.push(
        `<Route${typeof route.path === 'string' ? ` path="${route.path}"` : ''}> renders <Route>s in its ${key} (descendant routes): the build does not read them`,
      )
    }
  }
  const children: Value[] = []
  for (const child of element.children as Node[]) {
    if (child.type === 'JSXElement') {
      if (roleOf(jsxOf(child).tag, scope) === 'Route') children.push(routeOfJsx(child, scope, unread))
    } else if (child.type === 'JSXFragment' || child.type === 'JSXExpressionContainer') {
      const inner = routesOfJsx(child, scope, unread)
      if (Array.isArray(inner)) children.push(...inner)
    }
  }
  if (children.length > 0) route.children = children
  return route
}

/** `<HistoryRouter basename="…">`'s basename, when a literal (null: none) */
const historyRouterBasename = (program: ESTree.Program, scope: Scope) => {
  let basename: string | null = null
  walk(program, (node) => {
    if (basename !== null || node.type !== 'JSXElement') return
    const { tag, attributes } = jsxOf(node)
    if (roleOf(tag, scope) === 'HistoryRouter' && attributes.has('basename')) {
      basename = stringOf(attributes.get('basename'), scope)
    }
  })
  return basename
}

/**
 * The links a Vue template's `HelmLink` tags make (`tags`: the names it is imported as, PascalCase; kebab-case
 * matches too): `to="app:name"` or `:to="'app:name'"`, with `:params="{ … }"`. `expression` parses a bound value
 */
export const templateLinks = (
  template: string,
  tags: string[],
  parser: Parser,
): { links: HelmLinkTarget[]; dynamic: number } => {
  const links: HelmLinkTarget[] = []
  let dynamic = 0
  if (tags.length === 0) return { links, dynamic }
  const names = new Set(tags.flatMap((tag) => [tag, tag.replace(/[A-Z]/g, (c, i) => (i ? '-' : '') + c.toLowerCase())]))
  const empty = scopeOf(parse(parser, '', 'ts')!, parser, null)
  const expression = (text: string) => {
    const program = parse(parser, `(${text})`, 'ts')
    const statement = program?.body[0] as unknown as Node | undefined
    return statement?.type === 'ExpressionStatement' ? (statement.expression as Node) : null
  }
  for (const [tag, start] of openingTags(template)) {
    if (!names.has(tag)) continue
    const attributes = tagAttributes(template, start)
    const literal = attributes.get('to')
    const bound = attributes.get(':to') ?? attributes.get('v-bind:to')
    const paramsText = attributes.get(':params') ?? attributes.get('v-bind:params')
    const params = paramsText === undefined ? [] : paramKeysOf(expression(paramsText) ?? undefined, empty)
    let to: string | null = null
    if (literal !== undefined) to = literal
    else if (bound !== undefined) to = stringOf(expression(bound), empty)
    else continue
    if (to === null) dynamic++
    else if (ROUTE_NAME.test(to))
      links.push({ to, params: paramsText !== undefined && params === null ? null : params })
  }
  return { links, dynamic }
}

/** Each opening tag of a template: its name and where its attributes start */
const openingTags = (template: string) =>
  [...template.matchAll(/<([A-Za-z][\w.-]*)/g)].map((match) => [match[1], match.index + match[0].length] as const)

/** A tag's attributes up to its `>` (quotes kept whole): name → value (`''` for none) */
const tagAttributes = (template: string, start: number) => {
  const attributes = new Map<string, string>()
  const pattern = /\s*(?:([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?|(\/?>))/y
  pattern.lastIndex = start
  let match: RegExpExecArray | null
  while ((match = pattern.exec(template)) && !match[5]) {
    if (match[0] === '') break
    attributes.set(match[1], match[2] ?? match[3] ?? match[4] ?? '')
  }
  return attributes
}
