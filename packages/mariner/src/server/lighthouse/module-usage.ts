import type { ESTree } from 'rolldown/utils'
import { BEACON_MEMBERS, LIGHTHOUSE_BINDINGS, LIGHTHOUSE_SPECIFIER } from '../../lighthouse/exports'
import type { Parser } from '../link/specifiers'
import type { LighthouseDefinition, ModuleUsage } from './usage'

// What one module does with Lighthouse, read from its source: loaded by the build plugin (`usage.ts`) only for a
// module whose code names `mariner-fe/lighthouse` (or imports a module that exports a beacon), so the build worker
// of an app without Lighthouse never loads it

/** What a call of a function Lighthouse exports does */
type CallKind = 'define' | 'beacon' | 'use' | 'emit' | 'on' | 'app' | 'use-host' | 'on-host'

/** The functions whose calls name beacons and events, by the module that exports them */
const CORE_CALLS: Record<string, CallKind> = {
  defineBeacon: 'define',
  lighthouse: 'beacon',
  emit: 'emit',
  on: 'on',
  forApp: 'app',
}
const BINDING_CALLS: Record<string, CallKind> = {
  useLighthouse: 'use',
  useLighthousePending: 'use',
  useLighthouseEvent: 'on',
}
/** Lit's bindings: controllers, their host first (`useLighthouse(this, 'cart')`) */
const HOST_CALLS: Record<string, CallKind> = {
  useLighthouse: 'use-host',
  useLighthousePending: 'use-host',
  useLighthouseEvent: 'on-host',
}
const LIT_BINDING = `${LIGHTHOUSE_SPECIFIER}/lit`

const MEMBERS: readonly string[] = BEACON_MEMBERS

const callsOf = (source: string) =>
  source === LIGHTHOUSE_SPECIFIER
    ? CORE_CALLS
    : source === LIT_BINDING
      ? HOST_CALLS
      : (LIGHTHOUSE_BINDINGS as readonly string[]).includes(source)
        ? BINDING_CALLS
        : null

type Node = { type: string; [key: string]: unknown }

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string'

/** Every node of the tree, depth first */
const walk = (node: unknown, visit: (node: Node) => void) => {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit)
    return
  }
  if (!isNode(node)) return
  visit(node)
  for (const key in node) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'range') continue
    const value = node[key]
    if (typeof value === 'object' && value !== null) walk(value, visit)
  }
}

/** An expression without what types or parentheses wrap it in (`[] as Item[]`, `(key)`) */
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

/** The name of a property key (`initial`, `'owner'`), null when computed */
const keyName = (property: Node) => {
  if (property.computed) return null
  const key = property.key as Node
  if (key.type === 'Identifier') return key.name as string
  if (key.type === 'Literal' && (typeof key.value === 'string' || typeof key.value === 'number')) {
    return String(key.value)
  }
  return null
}

/** A member's name (`a.b`, `a['b']`), null when computed from something else */
const memberName = (member: Node) => {
  const property = unwrap(member.property)
  if (!isNode(property)) return null
  if (!member.computed) return property.type === 'Identifier' ? (property.name as string) : null
  return property.type === 'Literal' && typeof property.value === 'string' ? property.value : null
}

/** What a module-level `const` holds, followed through other constants (`const KEY = 'cart'`, `const EMPTY = []`) */
type Constants = Map<string, unknown>

/** An expression with a module-level constant's identifier replaced by its value, once per name */
const resolve = (node: unknown, constants: Constants, seen = new Set<string>()): unknown => {
  const value = unwrap(node)
  if (!isNode(value) || value.type !== 'Identifier') return value
  const name = value.name as string
  if (seen.has(name) || !constants.has(name)) return value
  seen.add(name)
  return resolve(constants.get(name), constants, seen)
}

/** A string the build can read: a literal, a template without substitutions, a module-level `const` of one */
const stringOf = (node: unknown, constants: Constants): string | null => {
  const value = resolve(node, constants)
  if (!isNode(value)) return null
  if (value.type === 'Literal' && typeof value.value === 'string') return value.value
  if (value.type === 'TemplateLiteral' && (value.expressions as unknown[]).length === 0) {
    const [quasi] = value.quasis as ESTree.TemplateElement[]
    return quasi?.value.cooked ?? null
  }
  return null
}

const isUndefined = (node: unknown) =>
  isNode(node) &&
  ((node.type === 'Identifier' && node.name === 'undefined') ||
    (node.type === 'UnaryExpression' && node.operator === 'void'))

/** Not a JSON literal */
const NOT_JSON = Symbol('not JSON')

/**
 * The JSON value an expression is written as (`[]`, `{ items: [], total: 0 }`, `'light'`, `-1`, `null`; casts and
 * module-level constants followed), `undefined` for `undefined`/`void 0`, else {@link NOT_JSON}: a call, a variable,
 * a regular expression, a bigint, a template with substitutions, a spread, a method, `undefined` inside
 */
const jsonOf = (node: unknown, constants: Constants, top = true): unknown => {
  const value = resolve(node, constants)
  if (!isNode(value)) return NOT_JSON
  if (top && isUndefined(value)) return undefined
  switch (value.type) {
    case 'Literal':
      return value.value === null ||
        typeof value.value === 'string' ||
        typeof value.value === 'boolean' ||
        (typeof value.value === 'number' && Number.isFinite(value.value))
        ? value.value
        : NOT_JSON
    case 'TemplateLiteral':
      return stringOf(value, constants) ?? NOT_JSON
    case 'UnaryExpression': {
      const argument = unwrap(value.argument)
      return value.operator === '-' &&
        isNode(argument) &&
        argument.type === 'Literal' &&
        typeof argument.value === 'number'
        ? -argument.value
        : NOT_JSON
    }
    case 'ArrayExpression': {
      const items: unknown[] = []
      for (const element of value.elements as unknown[]) {
        const item = element === null ? NOT_JSON : jsonOf(element, constants, false)
        if (item === NOT_JSON) return NOT_JSON
        items.push(item)
      }
      return items
    }
    case 'ObjectExpression': {
      const object: Record<string, unknown> = {}
      for (const property of value.properties as Node[]) {
        const name =
          property.type === 'Property' && property.kind === 'init' && !property.method ? keyName(property) : null
        const item = name === null ? NOT_JSON : jsonOf(property.value, constants, false)
        if (item === NOT_JSON || name === '__proto__') return NOT_JSON
        object[name!] = item
      }
      return object
    }
    default:
      return NOT_JSON
  }
}

/** An object literal's properties by name (null: not a literal, or one with a spread or a computed key) */
const propertiesOf = (node: unknown, constants: Constants) => {
  const value = resolve(node, constants)
  if (!isNode(value) || value.type !== 'ObjectExpression') return null
  const properties = new Map<string, unknown>()
  for (const property of value.properties as Node[]) {
    const name = property.type === 'Property' ? keyName(property) : null
    if (name === null) return null
    properties.set(name, property.value)
  }
  return properties
}

/** `owner`'s apps: a name or a list of names, sorted; undefined: no list the build can read */
const ownersOf = (node: unknown, constants: Constants): string[] | undefined => {
  const one = stringOf(node, constants)
  if (one !== null) return [one]
  const value = resolve(node, constants)
  if (!isNode(value) || value.type !== 'ArrayExpression') return undefined
  const owners: string[] = []
  for (const element of value.elements as unknown[]) {
    const owner = isNode(element) && element.type !== 'SpreadElement' ? stringOf(element, constants) : null
    if (owner === null) return undefined
    owners.push(owner)
  }
  return [...new Set(owners)].sort()
}

/** `defineBeacon(key, options)`'s definition, as the manifest records it */
const definitionOf = (key: string, options: unknown, constants: Constants): LighthouseDefinition => {
  const properties = options === undefined ? null : propertiesOf(options, constants)
  if (!properties) return { key, owners: null, actions: [], literal: false, dynamic: true }
  const owners = properties.has('owner') ? ownersOf(properties.get('owner'), constants) : null
  /** The names of `actions` or `tasks`, sorted; null: not something the build can read */
  const namesOf = (option: 'actions' | 'tasks') => {
    if (!properties.has(option)) return []
    const named = propertiesOf(properties.get(option), constants)
    return named && [...named.keys()].sort()
  }
  const actions = namesOf('actions')
  const tasks = namesOf('tasks')
  const initial = properties.has('initial') ? jsonOf(properties.get('initial'), constants) : NOT_JSON
  const persist = properties.has('persist') ? jsonOf(properties.get('persist'), constants) : undefined
  return {
    key,
    owners: owners ?? null,
    actions: actions ?? [],
    ...(tasks?.length && { tasks }),
    literal: initial !== NOT_JSON,
    ...(initial !== NOT_JSON && initial !== undefined && { initial }),
    ...(persist !== undefined && persist !== false && persist !== null && { persist: true as const }),
    ...((owners === undefined || !actions || !tasks) && { dynamic: true as const }),
  }
}

/** Module-level `const NAME = …` (and `export const`): what each holds */
const moduleConstants = (program: ESTree.Program) => {
  const constants: Constants = new Map()
  for (const statement of program.body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration' ? statement.declaration : (statement as unknown as Node)
    if (!isNode(declaration) || declaration.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue
    for (const declarator of declaration.declarations as Node[]) {
      const id = declarator.id as Node
      if (id.type === 'Identifier' && declarator.init) constants.set(id.name as string, declarator.init)
    }
  }
  return constants
}

/** The language to parse a module's code as, by its file: the ones to try, in order */
const languagesOf = (id: string) => {
  const file = id.split('?')[0]
  if (/\.[cm]?ts$/.test(file)) return ['ts']
  if (file.endsWith('.tsx')) return ['tsx']
  if (/\.[cm]?jsx?$/.test(file)) return ['jsx']
  return ['ts', 'tsx'] // a framework's file (`.vue`) as its plugin compiled it
}

const emptyUsage = (): ModuleUsage => ({
  defines: [],
  reads: new Set(),
  calls: [],
  emits: new Set(),
  listens: new Set(),
  exported: new Map(),
  imported: [],
  dynamic: false,
})

/** The import a local name is (not one of Lighthouse's, not a type) */
type ImportedName = { source: string; name: string }

/**
 * What one module does with Lighthouse: the calls of `defineBeacon`, `lighthouse`, `emit`, `on` (`forApp(…)`'s
 * too) of `mariner-fe/lighthouse` and of `useLighthouse`, `useLighthousePending`, `useLighthouseEvent` (`/vue`, `/react`, …; Lit's with the
 * host first: `useLighthouse(this, 'cart')`), by the names it
 * imports them as (renamed too) or through a namespace (`lh.lighthouse(…)`); the actions and tasks it calls on a beacon
 * (`lighthouse('cart').clear()`, a `const` holding one, `_unref(cart)`/`$setup.cart` as Vue's templates compile
 * them) and on a name it imports (joined by the plugin to the module that exports that beacon); the beacons it
 * exports. null: the module neither imports one of them nor calls a method on a name it imports, or its code does
 * not parse
 */
export const moduleUsage = (parser: Parser, id: string, code: string): ModuleUsage | null => {
  let program: ESTree.Program | undefined
  for (const language of languagesOf(id)) {
    const result = parser(`module.${language}`, code)
    if (result.errors.length === 0) {
      program = result.program
      break
    }
  }
  if (!program) return null

  const named = new Map<string, CallKind>()
  const namespaces = new Map<string, Record<string, CallKind>>()
  const importedNames = new Map<string, ImportedName>()
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue
    const calls = callsOf(statement.source.value)
    for (const specifier of statement.specifiers) {
      if (specifier.type === 'ImportNamespaceSpecifier') {
        if (calls) namespaces.set(specifier.local.name, calls)
        continue
      }
      if (specifier.type === 'ImportSpecifier' && specifier.importKind === 'type') continue
      const imported =
        specifier.type === 'ImportDefaultSpecifier'
          ? 'default'
          : specifier.imported.type === 'Identifier'
            ? specifier.imported.name
            : specifier.imported.value
      if (!calls) importedNames.set(specifier.local.name, { source: statement.source.value, name: imported })
      else if (Object.hasOwn(calls, imported)) named.set(specifier.local.name, calls[imported])
    }
  }
  if (named.size === 0 && namespaces.size === 0 && importedNames.size === 0) return null

  const constants = moduleConstants(program)
  const usage = emptyUsage()
  const kindOf = (callee: unknown): CallKind | undefined => {
    const target = unwrap(callee)
    if (!isNode(target)) return undefined
    if (target.type === 'Identifier') return named.get(target.name as string)
    if (target.type !== 'MemberExpression') return undefined
    const object = unwrap(target.object)
    const member = memberName(target)
    if (!isNode(object) || member === null) return undefined
    // `forApp('app1').lighthouse('cart')`: the core's functions, attributed
    const calls =
      object.type === 'Identifier'
        ? namespaces.get(object.name as string)
        : object.type === 'CallExpression' && kindOf(object.callee) === 'app'
          ? CORE_CALLS
          : undefined
    return calls && Object.hasOwn(calls, member) ? calls[member] : undefined
  }
  const keyOf = (call: Node, kind?: CallKind) => {
    const key = (call.arguments as Node[])[kind === 'use-host' || kind === 'on-host' ? 1 : 0]
    return key?.type === 'SpreadElement' ? null : stringOf(key, constants)
  }

  // The locals holding a beacon (`const cart = defineBeacon('cart', …)`, `const c = lighthouse('cart')`), by name
  const beaconLocals = new Map<string, string>()
  walk(program, (node) => {
    if (node.type !== 'VariableDeclarator' || (node.id as Node).type !== 'Identifier') return
    const init = unwrap(node.init)
    if (!isNode(init) || init.type !== 'CallExpression') return
    const kind = kindOf(init.callee)
    const key = kind === 'define' || kind === 'beacon' ? keyOf(init) : null
    if (key !== null) beaconLocals.set((node.id as Node).name as string, key)
  })

  /** The beacon (a key) or the imported name an expression is, as a method call's object */
  const holderOf = (node: unknown): { key: string } | ImportedName | undefined => {
    let value = unwrap(node)
    // Vue's compiled templates: `_unref(cart)` (inline), `$setup.cart` (not inline)
    if (isNode(value) && value.type === 'CallExpression') {
      const callee = unwrap(value.callee)
      const args = value.arguments as unknown[]
      if (
        isNode(callee) &&
        callee.type === 'Identifier' &&
        /^_?unref$/.test(callee.name as string) &&
        args.length === 1
      ) {
        value = unwrap(args[0])
      }
    }
    if (isNode(value) && value.type === 'MemberExpression') {
      const object = unwrap(value.object)
      const member = memberName(value)
      if (isNode(object) && object.type === 'Identifier' && object.name === '$setup' && member !== null) {
        value = { type: 'Identifier', name: member }
      }
    }
    if (!isNode(value)) return undefined
    if (value.type === 'CallExpression') {
      const kind = kindOf(value.callee)
      const key = kind === 'define' || kind === 'beacon' ? keyOf(value) : null
      return key === null ? undefined : { key }
    }
    if (value.type !== 'Identifier') return undefined
    const name = value.name as string
    const key = beaconLocals.get(name)
    if (key !== undefined) return { key }
    return importedNames.get(name)
  }

  // The `lighthouse(key)` calls whose beacon is only an action's object: calls, not reads
  const callObjects = new Set<unknown>()
  const calls = new Map<string, { key: string; action: string }>()
  const importedCalls = new Map<string, ImportedName & { action: string }>()
  const called = (holder: { key: string } | ImportedName, action: string, object: unknown) => {
    if (MEMBERS.includes(action)) return
    if ('key' in holder) {
      calls.set(`${holder.key}\0${action}`, { key: holder.key, action })
      const call = unwrap(object)
      if (isNode(call) && call.type === 'CallExpression' && kindOf(call.callee) === 'beacon') callObjects.add(call)
    } else {
      importedCalls.set(`${holder.source}\0${holder.name}\0${action}`, { ...holder, action })
    }
  }
  walk(program, (node) => {
    // `beacon.add(item)`
    if (node.type === 'CallExpression') {
      const callee = unwrap(node.callee)
      if (!isNode(callee) || callee.type !== 'MemberExpression') return
      const action = memberName(callee)
      const holder = action === null ? undefined : holderOf(callee.object)
      if (holder) called(holder, action!, callee.object)
    }
    // `const { add, clear } = lighthouse('cart')`: each action taken is called (and the beacon read)
    if (node.type === 'VariableDeclarator' && (node.id as Node).type === 'ObjectPattern') {
      const holder = holderOf(node.init)
      if (!holder) return
      for (const property of (node.id as Node).properties as Node[]) {
        const action = property.type === 'Property' ? keyName(property) : null
        if (action !== null) called(holder, action, null)
      }
    }
  })

  walk(program, (node) => {
    if (node.type !== 'CallExpression') return
    const kind = kindOf(node.callee)
    if (!kind || kind === 'app') return
    const key = keyOf(node, kind)
    if (key === null) {
      usage.dynamic = true
      return
    }
    if (kind === 'emit') usage.emits.add(key)
    else if (kind === 'on' || kind === 'on-host') usage.listens.add(key)
    else if (kind === 'define') {
      const args = node.arguments as Node[]
      if (args[1]?.type === 'SpreadElement') usage.dynamic = true
      usage.defines.push(definitionOf(key, args[1]?.type === 'SpreadElement' ? undefined : args[1], constants))
    } else if (!callObjects.has(node)) usage.reads.add(key)
  })

  // The beacons it exports: `export const cart = defineBeacon('cart', …)`, `export { cart }`, `export default …`
  for (const statement of program.body) {
    if (statement.type === 'ExportNamedDeclaration' && !statement.source) {
      const declaration = statement.declaration as Node | null
      if (declaration?.type === 'VariableDeclaration') {
        for (const declarator of declaration.declarations as Node[]) {
          const id = declarator.id as Node
          const key = id.type === 'Identifier' ? beaconLocals.get(id.name as string) : undefined
          if (key !== undefined) usage.exported.set(id.name as string, key)
        }
      }
      for (const specifier of statement.specifiers as unknown as Node[]) {
        const local = specifier.local as Node
        const exported = specifier.exported as Node
        const key = local.type === 'Identifier' ? beaconLocals.get(local.name as string) : undefined
        const name = exported.type === 'Identifier' ? (exported.name as string) : (exported.value as string)
        if (key !== undefined) usage.exported.set(name, key)
      }
    }
    if (statement.type === 'ExportDefaultDeclaration') {
      const holder = holderOf(statement.declaration)
      if (holder && 'key' in holder) usage.exported.set('default', holder.key)
    }
  }

  usage.calls = [...calls.values()]
  usage.imported = [...importedCalls.values()]
  // A module that imports none of Lighthouse's functions matters only for the methods it calls on imported names
  return named.size === 0 && namespaces.size === 0 && usage.imported.length === 0 ? null : usage
}
