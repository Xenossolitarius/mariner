import type { ESTree } from 'rolldown/utils'
import { LIGHTHOUSE_BINDINGS, LIGHTHOUSE_SPECIFIER } from '../../lighthouse/exports'
import type { Parser } from '../link/specifiers'
import type { ModuleUsage } from './usage'

// What one module does with Lighthouse, read from its source: loaded by the build plugin (`usage.ts`) only for a
// module whose code names `mariner-fe/lighthouse`, so the build worker of an app without Lighthouse never loads it

/** What a call of a function Lighthouse exports does */
type CallKind = 'slice' | 'use' | 'emit' | 'on'

/** The functions whose calls name slices and events, by the module that exports them */
const CORE_CALLS: Record<string, CallKind> = { lighthouse: 'slice', emit: 'emit', on: 'on' }
const BINDING_CALLS: Record<string, CallKind> = { useLighthouse: 'use', useLighthouseEvent: 'on' }

const callsOf = (source: string) =>
  source === LIGHTHOUSE_SPECIFIER
    ? CORE_CALLS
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

/** An expression without what types or parentheses wrap it in (`'cart' as const`, `(key)`) */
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

/** A string the build can read: a literal, a template without substitutions, a module-level `const` of one */
const stringOf = (node: unknown, constants: Map<string, string>): string | null => {
  const value = unwrap(node)
  if (!isNode(value)) return null
  if (value.type === 'Literal' && typeof value.value === 'string') return value.value
  if (value.type === 'TemplateLiteral' && (value.expressions as unknown[]).length === 0) {
    const [quasi] = value.quasis as ESTree.TemplateElement[]
    return quasi?.value.cooked ?? null
  }
  if (value.type === 'Identifier') return constants.get(value.name as string) ?? null
  return null
}

const isUndefined = (node: unknown) => {
  const value = unwrap(node)
  return (
    isNode(value) &&
    ((value.type === 'Identifier' && value.name === 'undefined') ||
      (value.type === 'UnaryExpression' && value.operator === 'void'))
  )
}

/** The name of a property key (`init`, `'owner'`), null when computed */
const keyName = (property: Node) => {
  if (property.computed) return null
  const key = property.key as Node
  if (key.type === 'Identifier') return key.name as string
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value
  return null
}

/** An options object literal: its properties by name (null: not a literal, or one with a spread) */
const optionsOf = (node: unknown) => {
  const value = unwrap(node)
  if (!isNode(value) || value.type !== 'ObjectExpression') return null
  const properties = new Map<string, unknown>()
  for (const property of value.properties as Node[]) {
    if (property.type !== 'Property') return null
    const name = keyName(property)
    if (name !== null) properties.set(name, property.value)
  }
  return properties
}

/** `owner`'s value: `true` → the app itself (null), a string → that app; undefined: no claim the build can read */
const ownerOf = (node: unknown): string | null | undefined => {
  const value = unwrap(node)
  if (!isNode(value) || value.type !== 'Literal') return undefined
  if (value.value === true) return null
  return typeof value.value === 'string' ? value.value : undefined
}

/** Module-level `const NAME = 'text'` (and `export const`) */
const stringConstants = (program: ESTree.Program) => {
  const constants = new Map<string, string>()
  for (const statement of program.body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration' ? statement.declaration : (statement as unknown as Node)
    if (!isNode(declaration) || declaration.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue
    for (const declarator of declaration.declarations as Node[]) {
      const id = declarator.id as Node
      if (id.type !== 'Identifier') continue
      const text = stringOf(declarator.init, constants)
      if (text !== null) constants.set(id.name as string, text)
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
  creates: new Set(),
  reads: new Set(),
  claims: new Map(),
  emits: new Set(),
  listens: new Set(),
  dynamic: false,
})

/**
 * What one module does with Lighthouse: the calls of `lighthouse`, `emit`, `on` (`mariner-fe/lighthouse`) and
 * `useLighthouse`, `useLighthouseEvent` (`/vue`, `/react`) by the names it imports them as (renamed too) or
 * through a namespace (`lh.lighthouse(…)`), classified by their first argument. null: the module imports none of
 * them, or its code does not parse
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
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue
    const calls = callsOf(statement.source.value)
    if (!calls) continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === 'ImportNamespaceSpecifier') namespaces.set(specifier.local.name, calls)
      if (specifier.type !== 'ImportSpecifier' || specifier.importKind === 'type') continue
      const imported = specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value
      const kind = Object.hasOwn(calls, imported) ? calls[imported] : undefined
      if (kind) named.set(specifier.local.name, kind)
    }
  }
  if (named.size === 0 && namespaces.size === 0) return null

  const constants = stringConstants(program)
  const usage = emptyUsage()
  const claim = (key: string, owner: string | null) => {
    let owners = usage.claims.get(key)
    if (!owners) usage.claims.set(key, (owners = new Set()))
    owners.add(owner)
  }
  const kindOf = (callee: unknown): CallKind | undefined => {
    const target = unwrap(callee)
    if (!isNode(target)) return undefined
    if (target.type === 'Identifier') return named.get(target.name as string)
    if (target.type !== 'MemberExpression') return undefined
    const object = unwrap(target.object)
    if (!isNode(object) || object.type !== 'Identifier') return undefined
    const calls = namespaces.get(object.name as string)
    const property = target.property as Node
    const member = target.computed ? stringOf(property, constants) : (property.name as string)
    return calls && member !== null && Object.hasOwn(calls, member) ? calls[member] : undefined
  }

  walk(program, (node) => {
    if (node.type !== 'CallExpression') return
    const kind = kindOf(node.callee)
    if (!kind) return
    const args = node.arguments as Node[]
    const key = args[0]?.type === 'SpreadElement' ? null : stringOf(args[0], constants)
    if (key === null) {
      usage.dynamic = true
      return
    }
    if (kind === 'emit') return void usage.emits.add(key)
    if (kind === 'on') return void usage.listens.add(key)

    let creates: boolean
    let owner: string | null | undefined
    if (kind === 'slice') {
      if (args.some((arg) => arg.type === 'SpreadElement')) usage.dynamic = true
      creates = args.length > 1 && args[1].type !== 'SpreadElement' && !isUndefined(args[1])
      owner = args.length > 2 ? ownerOf(optionsOf(args[2])?.get('owner')) : undefined
    } else {
      const options = args.length > 1 ? optionsOf(args[1]) : null
      creates = !!options?.has('init') && !isUndefined(options.get('init'))
      owner = options?.has('owner') ? ownerOf(options.get('owner')) : undefined
    }
    ;(creates ? usage.creates : usage.reads).add(key)
    if (owner !== undefined) claim(key, owner)
  })
  return usage
}
