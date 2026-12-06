import { FILES } from '../../constants'
import { parseFleetConfig } from '../../setup/fleet'
import type { FleetChoice } from './answers'

/*
 * Adds an app to fleet.config.json by editing its text, so the rest of the file stays as it was written
 * (`"apps": ["app1", "app2"]` on one line, its indentation, its key order). The JSON is located with a
 * small parser that records where each value starts and ends; the result is validated against the
 * fleet schema before anything is written.
 */

type Span = { start: number; end: number }
type JsonNode =
  | (Span & { type: 'object'; members: { key: string; keyStart: number; value: JsonNode }[] })
  | (Span & { type: 'array'; items: JsonNode[] })
  | (Span & { type: 'value' })

/** The JSON text's values with their offsets (`end` is past the last character). Throws on invalid JSON */
export const parseSpans = (text: string): JsonNode => {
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
  const value = (): JsonNode => {
    skip()
    const start = index
    const char = text[index]
    if (char === '{') {
      index++
      const members: { key: string; keyStart: number; value: JsonNode }[] = []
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
      const items: JsonNode[] = []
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

/** The whitespace a line starts with, for the line holding `offset` */
const indentAt = (text: string, offset: number) => {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1
  return /^[ \t]*/.exec(text.slice(lineStart))![0]
}

const insert = (text: string, at: number, what: string) => text.slice(0, at) + what + text.slice(at)

/** Adds `app` to an array of names, in the array's own style (on one line, or one name per line) */
const addToArray = (text: string, array: Extract<JsonNode, { type: 'array' }>, app: string) => {
  const name = JSON.stringify(app)
  const last = array.items.at(-1)
  if (!last) return text.slice(0, array.start) + `[${name}]` + text.slice(array.end)
  if (text.slice(array.start, array.end).includes('\n'))
    return insert(text, last.end, `,\n${indentAt(text, last.start)}${name}`)
  const separator =
    array.items.length > 1 && !/\s/.test(text.slice(array.items[0].end + 1, array.items[1].start)) ? ',' : ', '
  return insert(text, last.end, `${separator}${name}`)
}

/** A new fleet entry, at the root object's indentation (`unit`) */
const fleetEntry = (fleet: string, mode: string, app: string, indent: string, unit: string) =>
  [
    `${indent}${JSON.stringify(fleet)}: {`,
    `${indent}${unit}"apps": [${JSON.stringify(app)}],`,
    `${indent}${unit}"mode": ${JSON.stringify(mode)}`,
    `${indent}}`,
  ].join('\n')

/** A new fleet.config.json holding one fleet */
const newConfig = (fleet: string, mode: string, app: string) => `{\n${fleetEntry(fleet, mode, app, '  ', '  ')}\n}\n`

/**
 * fleet.config.json's text with the app added: to an existing fleet's apps, or as a new fleet (at the
 * end). `text` is the current file (null when there is none). Throws when the file is not a valid fleet
 * config, or names no such fleet; returns the text unchanged when the fleet already lists the app.
 */
export const addToFleetConfig = (text: string | null, app: string, choice: Exclude<FleetChoice, { kind: 'none' }>) => {
  if (text === null) {
    if (choice.kind === 'join') throw new Error(`There is no ${FILES.fleet} with a fleet named "${choice.name}"`)
    return newConfig(choice.name, choice.mode, app)
  }
  const { problem } = parseFleetConfig(text)
  if (problem) throw new Error(problem)
  const root = parseSpans(text)
  if (root.type !== 'object') throw new Error(`${FILES.fleet} is not an object of fleets`)
  const member = root.members.find(({ key }) => key === choice.name)

  let next: string
  if (choice.kind === 'join') {
    if (!member) throw new Error(`${FILES.fleet} has no fleet named "${choice.name}"`)
    const apps =
      member.value.type === 'array'
        ? member.value
        : member.value.type === 'object'
          ? member.value.members.find(({ key }) => key === 'apps')?.value
          : undefined
    if (apps?.type !== 'array') throw new Error(`${FILES.fleet}: "${choice.name}" has no list of apps`)
    if (JSON.parse(text.slice(apps.start, apps.end)).includes(app)) return text
    next = addToArray(text, apps, app)
  } else {
    if (member) throw new Error(`${FILES.fleet} already has a fleet named "${choice.name}"`)
    const last = root.members.at(-1)
    const multiline = text.slice(root.start, root.members[0]?.keyStart ?? root.end).includes('\n')
    if (!last || !multiline) {
      // `{}`, or a fleet config on one line: written out as a new file would be, keeping the fleets it has
      const fleets = last ? text.slice(root.start + 1, last.value.end).trim() : ''
      const indent = '  '
      const entry = fleetEntry(choice.name, choice.mode, app, indent, indent)
      next = `${text.slice(0, root.start)}{\n${fleets ? `${indent}${fleets},\n` : ''}${entry}\n}${text.slice(root.end)}`
    } else {
      const indent = indentAt(text, root.members[0].keyStart)
      next = insert(text, last.value.end, `,\n${fleetEntry(choice.name, choice.mode, app, indent, indent || '  ')}`)
    }
  }

  // Line endings as the file has them
  if (text.includes('\r\n')) next = next.replace(/\r?\n/g, '\r\n')

  // A bug here must never write a broken config
  const result = parseFleetConfig(next)
  if (result.problem || !result.fleet?.[choice.name]?.apps.includes(app)) {
    throw new Error(`Could not add ${app} to ${FILES.fleet}: ${result.problem ?? 'the edit did not take'}`)
  }
  return next
}
