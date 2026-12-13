import type { ESTree } from 'rolldown/utils'
import { loadParser } from '../server/link/specifiers'

/*
 * The fleet config's text with the place of each value, to edit it in place (`sail create`) or to read its names
 * without running it (shell completion): JSON with a small parser, TypeScript and JavaScript with Rolldown's.
 */

type Span = { start: number; end: number }

/** An object's members by key. `open`: the source adds others this does not see (`...base`, `[name]: …`) */
export type ObjectNode = Span & {
  type: 'object'
  members: { key: string; keyStart: number; value: SourceNode }[]
  open?: boolean
}

/** A list's items. `open`: the source adds others this does not see (`...names`) */
export type ArrayNode = Span & { type: 'array'; items: SourceNode[]; open?: boolean }

/** A value where it stands in a file's text; `value`: a string's */
export type SourceNode = ObjectNode | ArrayNode | (Span & { type: 'value'; value?: string })

/** The JSON text's values with their offsets (`end` is past the last character). Throws on invalid JSON */
export const parseSpans = (text: string): SourceNode => {
  let index = 0
  const fail = (): never => {
    throw new SyntaxError(`Unexpected ${index < text.length ? `"${text[index]}"` : 'end'} at ${index}`)
  }
  const skip = () => {
    while (/\s/.test(text[index] ?? '')) index++
  }
  const string = () => {
    const start = index
    index++
    while (index < text.length && text[index] !== '"') index += text[index] === '\\' ? 2 : 1
    if (text[index] !== '"') fail()
    index++
    return { start, end: index, value: JSON.parse(text.slice(start, index)) as string }
  }
  const value = (): SourceNode => {
    skip()
    const start = index
    const char = text[index]
    if (char === '{') {
      index++
      const members: { key: string; keyStart: number; value: SourceNode }[] = []
      skip()
      if (text[index] === '}') return { type: 'object', start, end: ++index, members }
      while (true) {
        skip()
        if (text[index] !== '"') fail()
        const key = string()
        skip()
        if (text[index++] !== ':') fail()
        members.push({ key: key.value, keyStart: key.start, value: value() })
        skip()
        if (text[index] === ',') index++
        else if (text[index] === '}') return { type: 'object', start, end: ++index, members }
        else fail()
      }
    }
    if (char === '[') {
      index++
      const items: SourceNode[] = []
      skip()
      if (text[index] === ']') return { type: 'array', start, end: ++index, items }
      while (true) {
        items.push(value())
        skip()
        if (text[index] === ',') index++
        else if (text[index] === ']') return { type: 'array', start, end: ++index, items }
        else fail()
      }
    }
    if (char === '"') return { type: 'value', ...string() }
    const literal = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(index))
    if (!literal) fail()
    index += literal![0].length
    return { type: 'value', start, end: index }
  }
  const root = value()
  skip()
  if (index < text.length) fail()
  return root
}

type Expression = ESTree.Node

/** Without what TypeScript and `defineFleetConfig()` put around it; a variable: what it was declared with */
const unwrapped = (node: Expression | null | undefined, body: ESTree.Node[]): Expression | undefined => {
  switch (node?.type) {
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'ParenthesizedExpression':
      return unwrapped(node.expression, body)
    case 'CallExpression':
      return unwrapped(node.arguments[0], body)
    case 'Identifier': {
      for (const statement of body) {
        if (statement.type !== 'VariableDeclaration') continue
        for (const { id, init } of statement.declarations) {
          if (id.type === 'Identifier' && id.name === node.name) return unwrapped(init, body)
        }
      }
      return undefined
    }
    default:
      return node ?? undefined
  }
}

const nodeOf = (given: Expression, body: ESTree.Node[]): SourceNode => {
  const node = given.type === 'TSAsExpression' || given.type === 'TSSatisfiesExpression' ? given.expression : given
  const { start, end } = node
  if (node.type === 'ObjectExpression') {
    const object: ObjectNode = { type: 'object', start, end, members: [] }
    for (const property of node.properties) {
      const name =
        property.type === 'Property' && !property.computed
          ? property.key.type === 'Identifier'
            ? property.key.name
            : property.key.type === 'Literal' && typeof property.key.value === 'string'
              ? property.key.value
              : undefined
          : undefined
      if (name === undefined || property.type !== 'Property') object.open = true
      else object.members.push({ key: name, keyStart: property.start, value: nodeOf(property.value, body) })
    }
    return object
  }
  if (node.type === 'ArrayExpression') {
    const array: ArrayNode = { type: 'array', start, end, items: [] }
    for (const element of node.elements) {
      if (!element || element.type === 'SpreadElement') array.open = true
      else array.items.push(nodeOf(element, body))
    }
    return array
  }
  return {
    type: 'value',
    start,
    end,
    ...(node.type === 'Literal' && typeof node.value === 'string' && { value: node.value }),
  }
}

/**
 * The object a `fleet.config.ts` or `.js` exports by default, where the file writes it out (`defineFleetConfig({ … })`,
 * an object, or a constant that is one); undefined when the code makes it some other way, or does not parse
 */
export const scriptSpans = async (text: string, file: string): Promise<ObjectNode | undefined> => {
  const { program, errors } = (await loadParser())(file, text)
  if (errors.length > 0) return undefined
  const exported = program.body.find((statement) => statement.type === 'ExportDefaultDeclaration')
  const config = unwrapped(exported?.declaration, program.body)
  const node = config && nodeOf(config, program.body)
  return node?.type === 'object' ? node : undefined
}

/** A member of an object, by key */
export const memberOf = (node: SourceNode | undefined, key: string) =>
  node?.type === 'object' ? node.members.find((member) => member.key === key)?.value : undefined

/** The names in a fleet's list of apps: an array of strings, or an object's `apps` */
export const appsNode = (fleet: SourceNode | undefined): ArrayNode | undefined => {
  const apps = fleet?.type === 'object' ? memberOf(fleet, 'apps') : fleet
  return apps?.type === 'array' ? apps : undefined
}

export const namesIn = (array: ArrayNode | undefined) =>
  array?.items.flatMap((item) => (item.type === 'value' && item.value !== undefined ? [item.value] : [])) ?? []
