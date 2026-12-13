import { FILES } from '../../constants'
import {
  type ArrayNode,
  appsNode,
  memberOf,
  namesIn,
  type ObjectNode,
  parseSpans,
  scriptSpans,
} from '../../setup/spans'
import { holdsWorkspace, parseWorkspace } from '../../setup/workspace'
import type { FleetChoice } from './answers'

/*
 * Adds an app to the fleet config by editing its text, so the rest of the file stays as it was written
 * (`"apps": ["app1", "app2"]` on one line, its indentation, its key order, a script's code). A JSON file's result is
 * validated before anything is written; a script's is read again.
 */

/** How the file writes names and keys: JSON's double quotes, or a script's own */
type Style = { quote: (text: string) => string; key: (name: string) => string; trailing: string }

const JSON_STYLE: Style = { quote: (text) => JSON.stringify(text), key: (name) => JSON.stringify(name), trailing: '' }

const scriptStyle = (text: string): Style => {
  const mark = text.split('"').length > text.split("'").length ? '"' : "'"
  const quote = (name: string) => `${mark}${name}${mark}`
  return { quote, key: (name) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : quote(name)), trailing: ',' }
}

/** The whitespace a line starts with, for the line holding `offset` */
const indentAt = (text: string, offset: number) => {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1
  return /^[ \t]*/.exec(text.slice(lineStart))![0]
}

const insert = (text: string, at: number, what: string) => text.slice(0, at) + what + text.slice(at)

/** Adds `app` to an array of names, in the array's own style (on one line, or one name per line) */
const addToArray = (text: string, array: ArrayNode, app: string, { quote }: Style) => {
  const name = quote(app)
  const last = array.items.at(-1)
  if (!last) return text.slice(0, array.start) + `[${name}]` + text.slice(array.end)
  if (text.slice(array.start, array.end).includes('\n'))
    return insert(text, last.end, `,\n${indentAt(text, last.start)}${name}`)
  const separator =
    array.items.length > 1 && !/\s/.test(text.slice(array.items[0].end + 1, array.items[1].start)) ? ',' : ', '
  return insert(text, last.end, `${separator}${name}`)
}

type NewFleet = Extract<FleetChoice, { kind: 'new' }>

/** A fleet's entry, at an indentation (`unit`: one more) */
const fleetEntry = (fleet: NewFleet, app: string, indent: string, unit: string, { quote, key, trailing }: Style) =>
  [
    `${indent}${key(fleet.name)}: {`,
    `${indent}${unit}${key('apps')}: [${quote(app)}],`,
    `${indent}${unit}${key('mode')}: ${quote(fleet.mode)}${trailing}`,
    `${indent}}`,
  ].join('\n')

/**
 * Adds a member to an object, last, at the indentation its members have; an empty object, or one on a line of its own,
 * is written out over several lines, keeping the members it has
 */
const addMember = (text: string, node: ObjectNode, unit: string, member: (indent: string) => string) => {
  const last = node.members.at(-1)
  if (last && text.slice(node.start, node.members[0].keyStart).includes('\n')) {
    return insert(text, last.value.end, `,\n${member(indentAt(text, node.members[0].keyStart))}`)
  }
  const outer = indentAt(text, node.start)
  const indent = `${outer}${unit}`
  const members = last ? text.slice(node.start + 1, last.value.end).trim() : ''
  return `${text.slice(0, node.start)}{\n${members ? `${indent}${members},\n` : ''}${member(indent)}\n${outer}}${text.slice(node.end)}`
}

/** A new fleet.config.json holding one fleet, with the schema's path for the editor when there is one */
const newConfig = (fleet: NewFleet, app: string, schema: string | undefined) =>
  [
    '{',
    ...(schema === undefined ? [] : [`  "$schema": ${JSON.stringify(schema)},`]),
    '  "fleets": {',
    fleetEntry(fleet, app, '    ', '  ', JSON_STYLE),
    '  }',
    '}\n',
  ].join('\n')

/** The file cannot be edited where the fleet stands: the app is added by hand */
export class UneditableFleetConfig extends Error {}

/** The text with the app in its fleet; `fleets`: the object that holds them (none yet: added to `root`) */
const edited = (
  text: string,
  root: ObjectNode,
  fleets: ObjectNode | undefined,
  app: string,
  choice: Exclude<FleetChoice, { kind: 'none' }>,
  style: Style,
  file: string,
) => {
  const entry = memberOf(fleets, choice.name)
  if (choice.kind === 'join') {
    const apps = appsNode(entry)
    if (!entry && !fleets?.open) throw new Error(`${file} has no fleet named "${choice.name}"`)
    if (!apps || (apps.open && apps.items.length === 0)) {
      throw new UneditableFleetConfig(`${file}: "${choice.name}" has no list of apps`)
    }
    return namesIn(apps).includes(app) ? text : addToArray(text, apps, app, style)
  }
  if (entry) throw new Error(`${file} already has a fleet named "${choice.name}"`)
  if (fleets?.open && fleets.members.length === 0)
    throw new UneditableFleetConfig(`${file}: its fleets are not written out`)

  const multiline = root.members[0] && text.slice(root.start, root.members[0].keyStart).includes('\n')
  const unit = (multiline && indentAt(text, root.members[0].keyStart)) || '  '
  if (fleets) return addMember(text, fleets, unit, (indent) => fleetEntry(choice, app, indent, unit, style))
  return addMember(
    text,
    root,
    unit,
    (indent) =>
      `${indent}${style.key('fleets')}: {\n${fleetEntry(choice, app, `${indent}${unit}`, unit, style)}${style.trailing}\n${indent}}`,
  )
}

/** Line endings as the file has them */
const withLineEndings = (text: string, next: string) => (text.includes('\r\n') ? next.replace(/\r?\n/g, '\r\n') : next)

/**
 * fleet.config.json's text with the app added: to an existing fleet's apps, or as a new fleet (at the
 * end). `text` is the current file (null when there is none: `schema` is then the JSON schema's path for the editor).
 * Throws when the file is not a valid fleet config, or names no such fleet; returns the text unchanged when the fleet
 * already lists the app.
 */
export const addToFleetConfig = (
  text: string | null,
  app: string,
  choice: Exclude<FleetChoice, { kind: 'none' }>,
  schema?: string,
) => {
  if (text === null) {
    if (choice.kind === 'join') throw new Error(`There is no ${FILES.fleet} with a fleet named "${choice.name}"`)
    return newConfig(choice, app, schema)
  }
  const { problem } = parseWorkspace(text)
  if (problem) throw new Error(problem)
  const root = parseSpans(text)
  if (root.type !== 'object') throw new Error(`${FILES.fleet} is not an object of fleets`)

  // The fleets are the file's, or under `fleets` beside the commands' options
  const fleets = holdsWorkspace(JSON.parse(text)) ? (memberOf(root, 'fleets') as ObjectNode | undefined) : root
  const next = withLineEndings(text, edited(text, root, fleets, app, choice, JSON_STYLE, FILES.fleet))

  // A bug here must never write a broken config
  const result = parseWorkspace(next)
  if (result.problem || !result.fleet?.[choice.name]?.apps.includes(app)) {
    throw new Error(`Could not add ${app} to ${FILES.fleet}: ${result.problem ?? 'the edit did not take'}`)
  }
  return next
}

/**
 * A `fleet.config.ts`'s or `.js`'s text with the app added, as {@link addToFleetConfig}. Throws
 * {@link UneditableFleetConfig} when the code does not write the fleet out where it can be edited
 */
export const addToFleetScript = async (
  text: string,
  file: string,
  app: string,
  choice: Exclude<FleetChoice, { kind: 'none' }>,
) => {
  const root = await scriptSpans(text, file)
  const fleets = memberOf(root, 'fleets')
  if (!root || (fleets ? fleets.type !== 'object' : root.open)) {
    throw new UneditableFleetConfig(`${file}: its fleets are not written out`)
  }
  const next = withLineEndings(
    text,
    edited(text, root, fleets as ObjectNode | undefined, app, choice, scriptStyle(text), file),
  )
  const result = memberOf(await scriptSpans(next, file), 'fleets')
  if (!namesIn(appsNode(memberOf(result, choice.name))).includes(app)) {
    throw new UneditableFleetConfig(`${file}: the edit did not take`)
  }
  return next
}
