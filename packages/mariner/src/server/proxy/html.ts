// Mariner in front of the page (server rendering, experimental): an HTML page's tags as a browser's tokenizer finds
// them, read as the page arrives (in chunks split anywhere: in a tag, a comment, a script's text, a character
// reference). It builds no tree: comments, doctypes and processing instructions are skipped, the text of raw text and
// RCDATA elements (a script's JSON, a style, a title) is no markup, attribute values may be quoted either way or not
// at all, and the character references in them are decoded. The Laravel package's `Html\Scanner` (PHP) reads a whole
// page the same way. No imports of Node: the serve handler runs at the edge too

/** An attribute of a start tag: its value decoded (null: written without one), where it is in the page */
export type HtmlAttribute = { value: string | null; start: number; end: number }

/**
 * A start tag: `start` is the offset of its `<`, `end` the offset after its `>`, `close` where to write another
 * attribute (its `>`, or the `/` of `/>`). Its attributes by lower-case name, the first of each name (as a browser
 * keeps it). A raw text element (`script`, `style`, `textarea`, …) is read to its end tag: `contentEnd` where its text
 * ends, `elementEnd` the offset after its end tag, and a script's text as written
 */
export type HtmlStartTag = {
  type: 'start'
  name: string
  start: number
  end: number
  close: number
  attributes: Map<string, HtmlAttribute>
  selfClosing: boolean
  contentEnd?: number
  elementEnd?: number
  text?: string
}

export type HtmlEndTag = { type: 'end'; name: string; start: number; end: number }

export type HtmlToken = HtmlStartTag | HtmlEndTag

/** Elements that have no end tag */
export const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
])

/** Elements whose content is text up to their end tag: a tag written in it is no tag */
export const RAW_TEXT_ELEMENTS = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
])

/** The element ends where its start tag does: void, a raw text element read to its end tag, or written `/>` */
export const selfContained = (tag: HtmlStartTag) =>
  tag.selfClosing || tag.elementEnd !== undefined || VOID_ELEMENTS.has(tag.name)

/** An attribute's decoded value: `''` for one without a value, undefined when the tag has none of that name */
export const attributeOf = (tag: HtmlStartTag, name: string) => {
  const attribute = tag.attributes.get(name)
  return attribute ? (attribute.value ?? '') : undefined
}

const isSpace = (char: string | undefined) =>
  char === ' ' || char === '\t' || char === '\n' || char === '\f' || char === '\r'
const isAlpha = (char: string | undefined) =>
  char !== undefined && ((char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z'))

// The character references a template engine writes (`htmlspecialchars`, Jinja's, Razor's, Rails'), and `&nbsp;`; any
// other named reference stays as written. Numeric ones are all decoded
const NAMED: Record<string, string> = {
  amp: '&',
  AMP: '&',
  lt: '<',
  LT: '<',
  gt: '>',
  GT: '>',
  quot: '"',
  QUOT: '"',
  apos: "'",
  nbsp: ' ',
}
/** Names a browser decodes without their `;` (in an attribute, not before `=`) */
const LEGACY = new Set(['amp', 'AMP', 'lt', 'LT', 'gt', 'GT', 'quot', 'QUOT', 'nbsp'])
/** Numeric references to C1 controls, as windows-1252 reads them (the HTML standard's table) */
const C1: Record<number, number> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
}
const REFERENCE = /&(?:#([0-9]+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*))(;?)/g

const codePoint = (code: number) => {
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�'
  return String.fromCodePoint(C1[code] ?? code)
}

/** An attribute's value with its character references decoded, as a browser decodes it */
export const decodeAttribute = (value: string) =>
  value.includes('&')
    ? value.replace(
        REFERENCE,
        (
          whole,
          decimal: string | undefined,
          hex: string | undefined,
          name: string | undefined,
          semicolon: string,
          at: number,
        ) => {
          if (decimal !== undefined) return codePoint(Math.min(Number.parseInt(decimal, 10), 0x110000))
          if (hex !== undefined) return codePoint(Math.min(Number.parseInt(hex, 16), 0x110000))
          if (semicolon) return NAMED[name!] ?? whole
          // Without its `;`: a legacy name, unless `=` follows (an attribute keeps `&amp=` as written)
          return LEGACY.has(name!) && value[at + whole.length] !== '=' ? NAMED[name!]! : whole
        },
      )
    : value

type Step = { next: number; token?: HtmlToken; stop?: true }
type TagEnd = { attributes: Map<string, HtmlAttribute>; end: number; close: number; selfClosing: boolean }

/**
 * A page's tokens as its text arrives: `write(text)` gives the tokens the text completes (a construct cut by the
 * chunk's end waits for the next), `end()` the rest, read as a browser reads a document that ends there. Offsets
 * count from the page's first character (UTF-16 code units of the text written). `safe` is the offset up to which the
 * text is read: before it, nothing is cut in a tag, a comment or a raw text element's text
 */
export const createHtmlScanner = () => {
  /** The text not yet read, from the page's offset `base` */
  let buffer = ''
  let base = 0
  /** Where reading goes on in the buffer: the start of a construct the text cut, or its end */
  let at = 0
  /** A `plaintext` element, or a tag the page ended in: the rest is text */
  let stopped = false
  let ended = false
  /** A search for the end of a long construct (a comment, a script's text) that the next chunk resumes: page offsets */
  let resume: { at: number; from: number } | undefined

  const run = (final: boolean) => {
    const tokens: HtmlToken[] = []
    while (!stopped) {
      const lt = buffer.indexOf('<', at)
      if (lt < 0) {
        at = buffer.length
        break
      }
      at = lt
      const step = token(lt, final)
      if (!step) break
      if (step.token) tokens.push(step.token)
      if (step.stop) stopped = true
      at = step.next
    }
    if (stopped) at = buffer.length
    if (at > 0) {
      buffer = buffer.slice(at)
      base += at
      at = 0
    }
    return tokens
  }

  /** One construct at `<` (`lt`): its token, if any, and where reading goes on; undefined when the text cut it */
  const token = (lt: number, final: boolean): Step | undefined => {
    const length = buffer.length
    const next = buffer[lt + 1]
    if (next === undefined) return final ? { next: length } : undefined
    if (next === '!') {
      if (!final && length - lt < 4 && '<!--'.startsWith(buffer.slice(lt))) return undefined
      return buffer.startsWith('<!--', lt) ? commentEnd(lt, lt + 4, final) : after(lt + 2, final)
    }
    if (next === '?') return after(lt + 2, final)
    if (next === '/') {
      const first = buffer[lt + 2]
      if (first === undefined) return final ? { next: length } : undefined
      if (!isAlpha(first)) return first === '>' ? { next: lt + 3 } : after(lt + 2, final)
      const nameEnd = nameEndOf(lt + 2)
      if (nameEnd >= length && !final) return undefined
      const tag = tagEnd(nameEnd, final)
      if (tag === undefined) return undefined
      if (tag === null) return { next: length, stop: true }
      const name = buffer.slice(lt + 2, nameEnd).toLowerCase()
      return { next: tag.end, token: { type: 'end', name, start: base + lt, end: base + tag.end } }
    }
    if (!isAlpha(next)) return { next: lt + 1 }

    const nameEnd = nameEndOf(lt + 1)
    if (nameEnd >= length && !final) return undefined
    const tag = tagEnd(nameEnd, final)
    if (tag === undefined) return undefined
    if (tag === null) return { next: length, stop: true }
    const name = buffer.slice(lt + 1, nameEnd).toLowerCase()
    const start: HtmlStartTag = {
      type: 'start',
      name,
      start: base + lt,
      end: base + tag.end,
      close: base + tag.close,
      attributes: tag.attributes,
      selfClosing: tag.selfClosing,
    }
    if (RAW_TEXT_ELEMENTS.has(name)) {
      const raw = rawTextEnd(lt, name, tag.end, final)
      if (!raw) return undefined
      start.contentEnd = base + raw.contentEnd
      start.elementEnd = base + raw.elementEnd
      if (name === 'script') start.text = buffer.slice(tag.end, raw.contentEnd)
      return { next: raw.elementEnd, token: start }
    }
    return { next: tag.end, token: start, ...(name === 'plaintext' && { stop: true as const }) }
  }

  /** The offset after a tag name that starts at `from`: at a space, `/` or `>` (or the buffer's end) */
  const nameEndOf = (from: number) => {
    let end = from
    while (end < buffer.length) {
      const char = buffer[end]
      if (isSpace(char) || char === '/' || char === '>') break
      end++
    }
    return end
  }

  /** After the next `>` (a doctype, a processing instruction, a bogus comment; the page's end when it has none) */
  const after = (from: number, final: boolean): Step | undefined => {
    const close = buffer.indexOf('>', from)
    if (close >= 0) return { next: close + 1 }
    return final ? { next: buffer.length } : undefined
  }

  /** After a comment whose text starts at `from` (`<!-->` and `<!--->` end at once) */
  const commentEnd = (lt: number, from: number, final: boolean): Step | undefined => {
    const length = buffer.length
    if (from >= length) return final ? { next: length } : undefined
    if (buffer[from] === '>') return { next: from + 1 }
    if (buffer[from] === '-') {
      if (from + 1 >= length) return final ? { next: length } : undefined
      if (buffer[from + 1] === '>') return { next: from + 2 }
    }
    const searchFrom = resume?.at === base + lt ? resume.from - base : from
    const close = buffer.indexOf('-->', searchFrom)
    if (close >= 0) {
      resume = undefined
      return { next: close + 3 }
    }
    if (final) return { next: length }
    resume = { at: base + lt, from: base + Math.max(from, length - 2) }
    return undefined
  }

  /**
   * A tag's attributes up to its `>` from `from` (after its name): null when the page ends first (read to its end),
   * undefined when the text cut it (the next chunk reads it again)
   */
  const tagEnd = (from: number, final: boolean): TagEnd | null | undefined => {
    const length = buffer.length
    const cut = () => (final ? null : undefined)
    const attributes = new Map<string, HtmlAttribute>()
    let position = from
    for (;;) {
      while (isSpace(buffer[position])) position++
      if (position >= length) return cut()
      const char = buffer[position]
      if (char === '>') return { attributes, end: position + 1, close: position, selfClosing: false }
      if (char === '/') {
        if (position + 1 >= length) return cut()
        if (buffer[position + 1] === '>') return { attributes, end: position + 2, close: position, selfClosing: true }
        position++
        continue
      }
      // A name runs to a space, `/`, `>` or `=` (its first character may be `=`)
      const start = position
      position++
      while (position < length) {
        const one = buffer[position]
        if (isSpace(one) || one === '/' || one === '>' || one === '=') break
        position++
      }
      if (position >= length) return cut()
      const name = buffer.slice(start, position).toLowerCase()
      let value: string | null = null
      let equals = position
      while (isSpace(buffer[equals])) equals++
      if (equals >= length) return cut()
      if (buffer[equals] === '=') {
        position = equals + 1
        while (isSpace(buffer[position])) position++
        if (position >= length) return cut()
        const quote = buffer[position]
        if (quote === '"' || quote === "'") {
          const close = buffer.indexOf(quote, position + 1)
          if (close < 0) return cut()
          value = decodeAttribute(buffer.slice(position + 1, close))
          position = close + 1
        } else {
          const valueStart = position
          while (position < length && !isSpace(buffer[position]) && buffer[position] !== '>') position++
          if (position >= length) return cut()
          value = decodeAttribute(buffer.slice(valueStart, position))
        }
      }
      if (!attributes.has(name)) attributes.set(name, { value, start: base + start, end: base + position })
    }
  }

  const endTags = new Map<string, RegExp>()

  /**
   * Where a raw text element's text ends (its end tag's `<`) and the offset after its end tag: buffer offsets,
   * undefined when the text cut it
   */
  const rawTextEnd = (lt: number, name: string, from: number, final: boolean) => {
    const length = buffer.length
    let pattern = endTags.get(name)
    if (!pattern) endTags.set(name, (pattern = new RegExp(`</${name}`, 'gi')))
    pattern.lastIndex = resume?.at === base + lt ? resume.from - base : from
    for (;;) {
      const found = pattern.exec(buffer)
      if (!found) {
        if (final) return { contentEnd: length, elementEnd: length }
        // An end tag the chunk cut (`</scr`) is read again with the next
        resume = { at: base + lt, from: base + Math.max(from, length - name.length - 1) }
        return undefined
      }
      const tagAt = found.index
      const following = buffer[tagAt + 2 + name.length]
      if (following === undefined || following === '/' || following === '>' || isSpace(following)) {
        if (following === undefined && !final) {
          resume = { at: base + lt, from: base + tagAt }
          return undefined
        }
        const tag = tagEnd(tagAt + 2 + name.length, final)
        if (tag === undefined) {
          resume = { at: base + lt, from: base + tagAt }
          return undefined
        }
        resume = undefined
        return { contentEnd: tagAt, elementEnd: tag === null ? length : tag.end }
      }
      pattern.lastIndex = tagAt + 2
    }
  }

  return {
    /** The tokens the text completes */
    write: (text: string): HtmlToken[] => {
      if (ended) throw new Error('the page has ended')
      buffer += text
      return run(false)
    },
    /** The page ends: the tokens of what is left */
    end: (): HtmlToken[] => {
      if (ended) return []
      ended = true
      return run(true)
    },
    /** The offset up to which the page is read: no construct is cut before it */
    get safe() {
      return base + at
    },
  }
}

/** Every token of a whole page */
export const htmlTokens = (html: string) => {
  const scanner = createHtmlScanner()
  return [...scanner.write(html), ...scanner.end()]
}
