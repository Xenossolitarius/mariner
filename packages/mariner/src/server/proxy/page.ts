import { EMBEDDED_CARGO } from '../../constants/render'
import { escapeHtml } from '../utils/html'
import { ByteWriter } from './bytes'
import { attributeOf, type HtmlStartTag, type HtmlToken, scriptText, selfContained, tagAttribute } from './html'

// Mariner in front of the page (server rendering, experimental): what the proxy reads of a page's tokens (its islands,
// the elements by id for `props-from`, where its head ends and its body starts, the cargo scripts it embeds) and how
// it edits the page's bytes in place (byte offsets: the page as the site sent it, only the text written in encoded).
// The Laravel package's `Html\Page` and `PageRenderer` (PHP) do the same. No imports of Node

/**
 * A `<mariner-island>` of the page: its start tag, where its content ends (its end tag's `<`), the offset after its
 * end tag, and its first direct child holding props (`<script type="application/json">`, not `data-mariner="cargo"`)
 */
export type PageIsland = { tag: HtmlStartTag; contentEnd: number; end: number; script: HtmlStartTag | null }

/**
 * What one token told the reader: an island opened (its start tag) or closed (the whole island), or the page's body
 * ended (`</body>` outside the islands and templates: where its `<`)
 */
export type PageEvent = { opened?: HtmlStartTag; closed?: PageIsland; bodyEnd?: number }

/** A `<script type="application/json">` whose `data-mariner`, if any, is `props` (as the island runtime reads it) */
export const isPropsScript = (tag: HtmlStartTag) =>
  tag.name === 'script' &&
  (attributeOf(tag, 'type') ?? '').toLowerCase() === 'application/json' &&
  (attributeOf(tag, 'data-mariner') ?? 'props') === 'props'

/** An app's embedded cargo (`<script type="application/json" data-mariner="cargo" data-app="{app}">`): its app */
const cargoScriptApp = (tag: HtmlStartTag) =>
  tag.name === 'script' &&
  (attributeOf(tag, 'type') ?? '').toLowerCase() === 'application/json' &&
  attributeOf(tag, EMBEDDED_CARGO.attribute) === EMBEDDED_CARGO.value
    ? attributeOf(tag, EMBEDDED_CARGO.app) || undefined
    : undefined

/**
 * Reads a page's tokens in order, as they come: its islands (none inside a `<template>`: inert until a script clones
 * it), the first element of each id (`getElementById`'s), where its head ends and its body starts, and the first
 * cargo script of each app outside the islands (what the browser's `querySelector` finds first)
 */
export const createPageReader = () => {
  const islands: PageIsland[] = []
  const ids = new Map<string, HtmlStartTag>()
  /** App → its embedded cargo's text, as written */
  const cargo = new Map<string, string>()
  let headEnd: number | undefined
  let bodyStart: number | undefined
  let open: HtmlStartTag | null = null
  let stack: string[] = []
  let script: HtmlStartTag | null = null
  /** `<template>` elements open outside the islands */
  let templates = 0

  /** Closes the innermost open element of that name and those inside it; false when none is open */
  const pop = (name: string) => {
    const at = stack.lastIndexOf(name)
    if (at < 0) return false
    stack = stack.slice(0, at)
    return true
  }

  const read = (token: HtmlToken): PageEvent | undefined => {
    if (token.type === 'end') {
      if (open === null) {
        if (token.name === 'template' && templates > 0) templates--
        else if (templates === 0 && token.name === 'head') headEnd ??= token.start
        else if (templates === 0 && token.name === 'body') return { bodyEnd: token.start }
        return undefined
      }
      if (pop(token.name)) return undefined
      if (token.name !== 'mariner-island') return undefined
      const island: PageIsland = { tag: open, contentEnd: token.start, end: token.end, script }
      islands.push(island)
      open = null
      return { closed: island }
    }
    if (open === null) {
      if (token.name === 'template' && !selfContained(token)) {
        templates++
        return undefined
      }
      if (templates > 0) return undefined
      const id = attributeOf(token, 'id')
      if (id && !ids.has(id)) ids.set(id, token)
      if (token.name === 'mariner-island') {
        open = token
        stack = []
        script = null
        return { opened: token }
      }
      if (token.name === 'body') bodyStart ??= token.end
      const app = cargoScriptApp(token)
      if (app !== undefined && !cargo.has(app)) cargo.set(app, scriptText(token))
      return undefined
    }
    // Inside an island: its direct children are the tags met while no element of its content is open
    const id = attributeOf(token, 'id')
    if (id && !ids.has(id)) ids.set(id, token)
    if (stack.length === 0 && script === null && isPropsScript(token)) script = token
    if (!selfContained(token)) stack.push(token.name)
    return undefined
  }

  return {
    read,
    islands,
    ids,
    cargo,
    get headEnd() {
      return headEnd
    },
    get bodyStart() {
      return bodyStart
    },
  }
}

/** A JSON object's text read back: the object, or why it is none */
const jsonObject = (text: string, where: string): Record<string, unknown> => {
  let value: unknown
  try {
    value = JSON.parse(text.trim())
  } catch (error) {
    throw new TypeError(`${where} is not JSON (${error instanceof Error ? error.message : String(error)})`, {
      cause: error,
    })
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${where} is not a JSON object`)
  }
  return value as Record<string, unknown>
}

/**
 * What the render service gets for an island, as the browser reads it: its app (its `name`, trimmed), its props (the
 * `props` attribute, else the script `props-from` names when `ids` is given (a whole page), else its JSON script child)
 * and its `id`. Throws a `TypeError` saying why the island cannot be sent (no name, props that are no JSON object, a
 * `props-from` the reader cannot follow)
 */
export const islandInput = (island: PageIsland, ids?: ReadonlyMap<string, HtmlStartTag>) => {
  const { tag } = island
  const app = (attributeOf(tag, 'name') ?? '').trim()
  if (!app) throw new TypeError('it has no name')
  let props: Record<string, unknown> | undefined
  const attribute = attributeOf(tag, 'props')
  const from = attributeOf(tag, 'props-from')
  if (attribute !== undefined) props = jsonObject(attribute, 'the props attribute')
  else if (from !== undefined) {
    if (!ids) throw new TypeError('props-from is read in buffered mode only')
    const found = ids.get(from)
    if (!found || !isPropsScript(found))
      throw new TypeError(`props-from: no <script type="application/json"> with id "${from}"`)
    props = jsonObject(scriptText(found), `the script #${from}`)
  } else if (island.script) props = jsonObject(scriptText(island.script), 'its JSON script')
  const id = attributeOf(tag, 'id')
  return { app, ...(props && { props }), ...(id && { id }) }
}

/** A replacement of the page's bytes between two offsets with a text (an insertion when they are the same) */
export type Edit = { start: number; end: number; text: string }

/**
 * The page's bytes from `from` to `to` with the edits inside that range applied, the edits' text as UTF-8 (offsets
 * are the page's; `bytes` holds the page from `base`)
 */
export const applyEdits = (bytes: Uint8Array, edits: readonly Edit[], from = 0, to = from + bytes.length, base = 0) => {
  const sorted = edits
    .map((edit, order) => ({ edit, order }))
    .filter(({ edit }) => edit.start >= from && edit.end <= to)
    .sort((a, b) => a.edit.start - b.edit.start || a.order - b.order)
  let size = to - from
  for (const { edit } of sorted) size += edit.text.length
  const writer = new ByteWriter(size)
  let at = from
  for (const { edit } of sorted) {
    if (edit.start < at) continue
    writer.bytes(bytes.subarray(at - base, edit.start - base))
    writer.text(edit.text)
    at = edit.end
  }
  writer.bytes(bytes.subarray(at - base, to - base))
  return writer.done()
}

/** A space in HTML: tab, line feed, form feed, carriage return, space */
const isSpace = (byte: number | undefined) =>
  byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d

/** An attribute as a tag takes it: the name alone for an empty value, else the value escaped and quoted */
export const attributeText = (name: string, value: string) => (value === '' ? name : `${name}="${escapeHtml(value)}"`)

/** An attribute name the page may take from an answer: no space, quote, `=`, `<`, `>` or `/` */
const ATTRIBUTE_NAME = /^[^\s"'<>/=]+$/

/** Removes a tag's `ssr` attribute and the space before it (`bytes` from the page's offset `base`) */
export const removeSsr = (edits: Edit[], tag: HtmlStartTag, bytes: Uint8Array, base = 0) => {
  const ssr = tagAttribute(tag, 'ssr')
  if (!ssr) return
  let start = ssr.start
  while (start > tag.start && isSpace(bytes[start - 1 - base])) start--
  edits.push({ start, end: ssr.end, text: '' })
}

/**
 * Sets the answer's attributes on the tag (in place of the same name, else before its `>`); `ssr` stays only when the
 * attributes have it
 */
export const setAttributes = (
  edits: Edit[],
  tag: HtmlStartTag,
  attributes: Record<string, string>,
  bytes: Uint8Array,
  base = 0,
) => {
  let added = ''
  for (const [name, value] of Object.entries(attributes)) {
    if (!ATTRIBUTE_NAME.test(name) || typeof value !== 'string') continue
    const existing = tagAttribute(tag, name.toLowerCase())
    if (existing) edits.push({ start: existing.start, end: existing.end, text: attributeText(name, value) })
    else added += ` ${attributeText(name, value)}`
  }
  if (!Object.hasOwn(attributes, 'ssr')) removeSsr(edits, tag, bytes, base)
  if (added) edits.push({ start: tag.close, end: tag.close, text: added })
}

/**
 * The island's content replaced by its HTML, its props script kept before it as written (the island runtime reads its
 * props there): the bytes before the script and after it replaced
 */
export const replaceContent = (edits: Edit[], island: PageIsland, html: string) => {
  const { tag, script, contentEnd } = island
  if (!script) {
    edits.push({ start: tag.end, end: contentEnd, text: html })
    return
  }
  edits.push(
    { start: tag.end, end: script.start, text: '' },
    { start: script.elementEnd ?? script.end, end: contentEnd, text: html },
  )
}
