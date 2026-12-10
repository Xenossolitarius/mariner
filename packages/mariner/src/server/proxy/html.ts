import { utf8Text } from './bytes'

// Mariner in front of the page (server rendering, experimental): an HTML page's tags as a browser's tokenizer finds
// them, read as the page's bytes arrive (in chunks split anywhere: in a tag, a comment, a script's text, a character
// reference, a UTF-8 sequence). It builds no tree: comments, doctypes and processing instructions are skipped, the text
// of raw text and RCDATA elements (a script's JSON, a style, a title) is no markup, attribute values may be quoted
// either way or not at all, and the character references in them are decoded. It reads bytes, never the page as text:
// offsets are byte offsets, as the Laravel package's `Html\Scanner` (PHP) gives them for a whole page, names are lower
// case as ASCII (as a browser's tokenizer and PHP's `strtolower` make them), and only what is asked for is decoded (an
// attribute's value when read, a script's text), so the proxy edits the bytes the site sent and a page in another
// encoding keeps its own. No imports of Node: the serve handler runs at the edge too

/**
 * An attribute of a start tag: its name (lower case), where it is in the page (byte offsets), its value with its
 * character references decoded (null: written without one), decoded from the page's bytes when first read
 */
export class HtmlAttribute {
  readonly name: string
  readonly start: number
  readonly end: number
  readonly #bytes: Uint8Array | null
  readonly #valueStart: number
  readonly #valueEnd: number
  #value: string | null | undefined

  constructor(name: string, start: number, end: number, bytes: Uint8Array, valueStart: number, valueEnd: number) {
    this.name = name
    this.start = start
    this.end = end
    const valued = valueStart >= 0
    this.#bytes = valued ? bytes : null
    this.#valueStart = valueStart
    this.#valueEnd = valueEnd
    this.#value = valued ? undefined : null
  }

  get value(): string | null {
    // Most of a page's values are never read: each is decoded only once it is
    if (this.#value === undefined) {
      this.#value = decodeAttribute(utf8Text(this.#bytes!.subarray(this.#valueStart, this.#valueEnd)))
    }
    return this.#value
  }
}

/**
 * A start tag: `start` is the offset of its `<`, `end` the offset after its `>`, `close` where to write another
 * attribute (its `>`, or the `/` of `/>`). Its attributes in order, the first of each name (as a browser keeps it). A
 * raw text element (`script`, `style`, `textarea`, …) is read to its end tag: `contentEnd` where its text ends,
 * `elementEnd` the offset after its end tag, and a script's text as its bytes (`content`, `scriptText`). Offsets are
 * byte offsets in the page
 */
export type HtmlStartTag = {
  type: 'start'
  name: string
  start: number
  end: number
  close: number
  attributes: readonly HtmlAttribute[]
  selfClosing: boolean
  contentEnd: number | undefined
  elementEnd: number | undefined
  content: Uint8Array | undefined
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

/** The tag's attribute of that name (lower case), undefined when it has none */
export const tagAttribute = (tag: HtmlStartTag, name: string) => {
  const { attributes } = tag
  for (let index = 0; index < attributes.length; index++) {
    if (attributes[index]!.name === name) return attributes[index]
  }
  return undefined
}

/** An attribute's decoded value: `''` for one without a value, undefined when the tag has none of that name */
export const attributeOf = (tag: HtmlStartTag, name: string) => {
  const attribute = tagAttribute(tag, name)
  return attribute ? (attribute.value ?? '') : undefined
}

/** A script's text (its bytes as UTF-8), `''` for any other tag */
export const scriptText = (tag: HtmlStartTag) => (tag.content ? utf8Text(tag.content) : '')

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
  nbsp: '\u00a0',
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

const LT = 0x3c
const GT = 0x3e
const SLASH = 0x2f
const BANG = 0x21
const QUESTION = 0x3f
const DASH = 0x2d
const EQUALS = 0x3d
const DOUBLE_QUOTE = 0x22
const SINGLE_QUOTE = 0x27

// What each byte is to the tokenizer, as bit flags in one table (a byte that is part of a UTF-8 sequence is none)
const SPACE = 1
const ALPHA = 2
/** A tag name ends at it: a space, `/` or `>` */
const ENDS_TAG_NAME = 4
/** An attribute name ends at it: a space, `/`, `>` or `=` */
const ENDS_ATTRIBUTE_NAME = 8
/** An unquoted value ends at it: a space or `>` */
const ENDS_UNQUOTED = 16
const BYTE_CLASS = /* @__PURE__ */ (() => {
  const table = new Uint8Array(256)
  for (const byte of [0x09, 0x0a, 0x0c, 0x0d, 0x20]) {
    table[byte] = SPACE | ENDS_TAG_NAME | ENDS_ATTRIBUTE_NAME | ENDS_UNQUOTED
  }
  table[SLASH] = ENDS_TAG_NAME | ENDS_ATTRIBUTE_NAME
  table[GT] = ENDS_TAG_NAME | ENDS_ATTRIBUTE_NAME | ENDS_UNQUOTED
  table[EQUALS] = ENDS_ATTRIBUTE_NAME
  for (let byte = 0x41; byte <= 0x5a; byte++) table[byte] = table[byte + 0x20] = ALPHA
  return table
})()
/** Each byte as ASCII lower case (A to Z only) */
const LOWER = /* @__PURE__ */ (() => {
  const table = new Uint8Array(256)
  for (let byte = 0; byte < 256; byte++) table[byte] = byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte
  return table
})()

/** A search goes a byte at a time this far before it reads four at a time (most stretches between tags are short) */
const SHORT_SEARCH = 16
const LOW_BITS = 0x01010101
const HIGH_BITS = 0x80808080 | 0

/** The 32-bit words of the buffer `of` that a search reads four bytes at a time: `first` is where the first one starts */
type WordView = { of: Uint8Array | undefined; words: Uint32Array; first: number }
const wordView = (): WordView => ({ of: undefined, words: new Uint32Array(0), first: 0 })

/**
 * Where `byte` first is in `bytes` from `from` (before `to`), else `to`. Past a short stretch it reads the bytes four
 * at a time (the buffer's aligned words, made once per buffer in `view`): a word holds the byte when its XOR with the
 * byte four times has a zero byte, `(x - 0x01010101) & ~x & 0x80808080` (exact as a test; the word's bytes then say
 * which). Over text, five times faster than a byte at a time, and faster than `Uint8Array.prototype.indexOf` (half the
 * byte loop's speed in Node 26)
 */
const findByte = (bytes: Uint8Array, view: WordView, byte: number, from: number, to: number): number => {
  let at = from
  const stop = to - from > SHORT_SEARCH ? from + SHORT_SEARCH : to
  while (at < stop && bytes[at] !== byte) at++
  if (at < stop || at >= to) return at
  if (view.of !== bytes) {
    // The buffer holds more than SHORT_SEARCH bytes: its first aligned word is inside it
    view.of = bytes
    view.first = (4 - (bytes.byteOffset & 3)) & 3
    view.words = new Uint32Array(bytes.buffer, bytes.byteOffset + view.first, (bytes.length - view.first) >>> 2)
  }
  const { words, first } = view
  while ((at - first) & 3) {
    if (at >= to) return to
    if (bytes[at] === byte) return at
    at++
  }
  const pattern = byte * LOW_BITS
  let word = (at - first) >>> 2
  const whole = (to - first) >>> 2
  const last = whole < words.length ? whole : words.length
  while (word < last) {
    const x = words[word]! ^ pattern
    if (((x - LOW_BITS) & ~x & HIGH_BITS) !== 0) break
    word++
  }
  at = first + word * 4
  while (at < to && bytes[at] !== byte) at++
  return at
}

/** The page ends at `<` + `name` (any case) or later: it may hold a start tag of that name (lower case ASCII) */
export const mentionsTag = (bytes: Uint8Array, name: string) => {
  const last = bytes.length - name.length - 1
  const view = wordView()
  for (let at = findByte(bytes, view, LT, 0, last + 1); at <= last; at = findByte(bytes, view, LT, at + 1, last + 1)) {
    let matched = 0
    while (matched < name.length && LOWER[bytes[at + 1 + matched]!] === name.charCodeAt(matched)) matched++
    if (matched === name.length) return true
  }
  return false
}

// Tag and attribute names, lower case, by a hash of their bytes: a page names a few dozen, so most are made once per
// process, not once per tag. A slot keeps the last name hashed to it (no entry is ever another's: its length and every
// character are compared)
const NAME_SLOTS = 1024
const LONGEST_KEPT = 64
const names: (string | undefined)[] = new Array<string | undefined>(NAME_SLOTS).fill(undefined)

const newName = (bytes: Uint8Array, start: number, end: number) => {
  const lower = bytes.slice(start, end)
  for (let index = 0; index < lower.length; index++) lower[index] = LOWER[lower[index]!]!
  return utf8Text(lower)
}

/** The name the bytes from `start` to `end` are, lower case (ASCII) */
const nameAt = (bytes: Uint8Array, start: number, end: number) => {
  const length = end - start
  if (length > LONGEST_KEPT) return newName(bytes, start, end)
  let hash = length
  for (let index = start; index < end; index++) hash = (Math.imul(hash, 31) + LOWER[bytes[index]!]!) | 0
  const slot = hash & (NAME_SLOTS - 1)
  const known = names[slot]
  if (known !== undefined && known.length === length) {
    // A name decoded from UTF-8 that is not ASCII has fewer characters than bytes: only an ASCII one matches
    let index = 0
    while (index < length && known.charCodeAt(index) === LOWER[bytes[start + index]!]) index++
    if (index === length) return known
  }
  const name = newName(bytes, start, end)
  names[slot] = name
  return name
}

const NO_ATTRIBUTES: readonly HtmlAttribute[] = Object.freeze([])
/** The chunk ended in the construct: the next one reads it again */
const CUT = -1
/** The page ended in the tag: it is no tag, and the rest is text */
const ENDED = -2

/**
 * A page's tokens as its bytes arrive: `write(bytes)` gives the tokens the bytes complete (a construct cut by the
 * chunk's end waits for the next), `end()` the rest, read as a browser reads a document that ends there. Offsets count
 * the page's bytes from its first. `safe` is the offset up to which the page is read: before it, nothing is cut in a
 * tag, a comment or a raw text element's text. A chunk is read where it is, not copied, unless a construct the last
 * one cut goes on in it; no byte the scanner was given is ever changed (tokens keep views of them)
 */
export const createHtmlScanner = () => {
  const empty = new Uint8Array(0)
  /** The bytes not yet read, from the page's offset `base` */
  let buffer: Uint8Array = empty
  let base = 0
  /** Where reading goes on in the buffer: the start of a construct the bytes cut, or its end */
  let at = 0
  /** A `plaintext` element, or a tag the page ended in: the rest is text */
  let stopped = false
  let ended = false
  /** A search for the end of a long construct (a comment, a script's text) that the next chunk resumes: page offsets */
  let resume: { at: number; from: number } | undefined
  /**
   * The scanner's own bytes, where a construct cut by one chunk is joined with the next: `buffer` is a view of its
   * bytes up to `filled` when `inStore`, and a chunk that fits after them is written there (nothing written is moved)
   */
  let store: Uint8Array = empty
  let filled = 0
  let inStore = false
  /** What `tagEnd` read: the tag's attributes, where another goes, written `/>` */
  let tagAttributes = NO_ATTRIBUTES
  let tagClose = 0
  let tagSelfClosing = false
  /** Where the raw text element `rawTextEnd` read ends (after its end tag) */
  let rawElementEnd = 0
  /** The buffer's words, for searches over long stretches */
  const view = wordView()
  /** Where `byte` first is in the buffer from `from` (before `to`), else `to` */
  const find = (byte: number, from: number, to: number) => findByte(buffer, view, byte, from, to)

  const append = (chunk: Uint8Array) => {
    if (chunk.length === 0) return
    if (buffer.length === 0) {
      buffer = chunk
      inStore = false
      return
    }
    const length = buffer.length + chunk.length
    if (inStore && filled + chunk.length <= store.length) {
      store.set(chunk, filled)
      filled += chunk.length
      buffer = store.subarray(filled - length, filled)
      return
    }
    store = new Uint8Array(Math.max(length * 2, 16 * 1024))
    store.set(buffer)
    store.set(chunk, buffer.length)
    filled = length
    inStore = true
    buffer = store.subarray(0, length)
  }

  const run = (final: boolean) => {
    const tokens: HtmlToken[] = []
    while (!stopped) {
      const length = buffer.length
      const lt = find(LT, at, length)
      if (lt >= length) {
        at = length
        break
      }
      at = lt
      const next = token(lt, final, tokens)
      if (next === CUT) break
      at = next
    }
    if (stopped) at = buffer.length
    if (at > 0) {
      buffer = buffer.subarray(at)
      base += at
      at = 0
    }
    return tokens
  }

  /** One construct at `<` (`lt`): its token, if any, into `tokens`; where reading goes on, or `CUT` */
  const token = (lt: number, final: boolean, tokens: HtmlToken[]): number => {
    const length = buffer.length
    if (lt + 1 >= length) return final ? length : CUT
    const next = buffer[lt + 1]!
    if (next === BANG) {
      if (lt + 3 < length) {
        return buffer[lt + 2] === DASH && buffer[lt + 3] === DASH ? commentEnd(lt, lt + 4, final) : after(lt + 2, final)
      }
      // `<!` or `<!-` at the chunk's end may start a comment
      if (!final && (lt + 2 >= length || buffer[lt + 2] === DASH)) return CUT
      return after(lt + 2, final)
    }
    if (next === QUESTION) return after(lt + 2, final)
    if (next === SLASH) {
      if (lt + 2 >= length) return final ? length : CUT
      const first = buffer[lt + 2]!
      if (!(BYTE_CLASS[first]! & ALPHA)) return first === GT ? lt + 3 : after(lt + 2, final)
      const nameEnd = nameEndOf(lt + 2)
      if (nameEnd >= length && !final) return CUT
      const end = tagEnd(nameEnd, final)
      if (end === CUT) return CUT
      if (end === ENDED) {
        stopped = true
        return length
      }
      tokens.push({ type: 'end', name: nameAt(buffer, lt + 2, nameEnd), start: base + lt, end: base + end })
      return end
    }
    if (!(BYTE_CLASS[next]! & ALPHA)) return lt + 1

    const nameEnd = nameEndOf(lt + 1)
    if (nameEnd >= length && !final) return CUT
    const end = tagEnd(nameEnd, final)
    if (end === CUT) return CUT
    if (end === ENDED) {
      stopped = true
      return length
    }
    const name = nameAt(buffer, lt + 1, nameEnd)
    const tag: HtmlStartTag = {
      type: 'start',
      name,
      start: base + lt,
      end: base + end,
      close: base + tagClose,
      attributes: tagAttributes,
      selfClosing: tagSelfClosing,
      contentEnd: undefined,
      elementEnd: undefined,
      content: undefined,
    }
    if (RAW_TEXT_ELEMENTS.has(name)) {
      const contentEnd = rawTextEnd(lt, name, end, final)
      if (contentEnd === CUT) return CUT
      tag.contentEnd = base + contentEnd
      tag.elementEnd = base + rawElementEnd
      if (name === 'script') tag.content = buffer.subarray(end, contentEnd)
      tokens.push(tag)
      return rawElementEnd
    }
    tokens.push(tag)
    if (name === 'plaintext') stopped = true
    return end
  }

  /** The offset after a tag name that starts at `from`: at a space, `/` or `>` (or the buffer's end) */
  const nameEndOf = (from: number) => {
    const length = buffer.length
    let end = from
    while (end < length && !(BYTE_CLASS[buffer[end]!]! & ENDS_TAG_NAME)) end++
    return end
  }

  /** After the next `>` (a doctype, a processing instruction, a bogus comment; the page's end when it has none) */
  const after = (from: number, final: boolean) => {
    const length = buffer.length
    const close = find(GT, from, length)
    if (close < length) return close + 1
    return final ? length : CUT
  }

  /** After a comment whose text starts at `from` (`<!-->` and `<!--->` end at once) */
  const commentEnd = (lt: number, from: number, final: boolean) => {
    const length = buffer.length
    if (from >= length) return final ? length : CUT
    if (buffer[from] === GT) return from + 1
    if (buffer[from] === DASH) {
      if (from + 1 >= length) return final ? length : CUT
      if (buffer[from + 1] === GT) return from + 2
    }
    // `-->` at or after where the search starts: its `>`, then the two dashes before it
    const search = resume?.at === base + lt ? resume.from - base : from
    for (let close = find(GT, search + 2, length); close < length; close = find(GT, close + 1, length)) {
      if (buffer[close - 1] === DASH && buffer[close - 2] === DASH) {
        resume = undefined
        return close + 1
      }
    }
    if (final) return length
    resume = { at: base + lt, from: base + Math.max(from, length - 2) }
    return CUT
  }

  /**
   * A tag's attributes up to its `>` from `from` (after its name), into `tagAttributes`, `tagClose` and
   * `tagSelfClosing`: the offset after it, `ENDED` when the page ends first (read to its end), `CUT` when the chunk cut
   * it (the next one reads it again)
   */
  const tagEnd = (from: number, final: boolean): number => {
    const length = buffer.length
    const cut = final ? ENDED : CUT
    let attributes: HtmlAttribute[] | undefined
    let position = from
    for (;;) {
      while (position < length && BYTE_CLASS[buffer[position]!]! & SPACE) position++
      if (position >= length) return cut
      const char = buffer[position]!
      if (char === GT || (char === SLASH && position + 1 < length && buffer[position + 1] === GT)) {
        tagAttributes = attributes ?? NO_ATTRIBUTES
        tagClose = position
        tagSelfClosing = char === SLASH
        return char === GT ? position + 1 : position + 2
      }
      if (char === SLASH) {
        if (position + 1 >= length) return cut
        position++
        continue
      }
      // A name runs to a space, `/`, `>` or `=` (its first character may be `=`)
      const start = position
      position++
      while (position < length && !(BYTE_CLASS[buffer[position]!]! & ENDS_ATTRIBUTE_NAME)) position++
      if (position >= length) return cut
      const nameEnd = position
      let valueStart = -1
      let valueEnd = -1
      let equals = position
      while (equals < length && BYTE_CLASS[buffer[equals]!]! & SPACE) equals++
      if (equals >= length) return cut
      if (buffer[equals] === EQUALS) {
        position = equals + 1
        while (position < length && BYTE_CLASS[buffer[position]!]! & SPACE) position++
        if (position >= length) return cut
        const quote = buffer[position]!
        if (quote === DOUBLE_QUOTE || quote === SINGLE_QUOTE) {
          const close = find(quote, position + 1, length)
          if (close >= length) return cut
          valueStart = position + 1
          valueEnd = close
          position = close + 1
        } else {
          valueStart = position
          while (position < length && !(BYTE_CLASS[buffer[position]!]! & ENDS_UNQUOTED)) position++
          if (position >= length) return cut
          valueEnd = position
        }
      }
      const name = nameAt(buffer, start, nameEnd)
      attributes ??= []
      let known = false
      for (let index = 0; index < attributes.length && !known; index++) known = attributes[index]!.name === name
      if (!known) {
        attributes.push(new HtmlAttribute(name, base + start, base + position, buffer, valueStart, valueEnd))
      }
    }
  }

  /**
   * Where a raw text element's text ends (its end tag's `<`), a buffer offset, with the offset after its end tag in
   * `rawElementEnd`; `CUT` when the chunk cut it
   */
  const rawTextEnd = (lt: number, name: string, from: number, final: boolean): number => {
    const length = buffer.length
    const size = name.length
    let search = resume?.at === base + lt ? resume.from - base : from
    for (;;) {
      // `</name` in any case (the names are letters: a byte OR 0x20 is the letter's lower case)
      let tagAt = -1
      // The last place `</name` may start in the buffer
      const last = length - 2 - size
      for (let index = find(LT, search, last + 1); index <= last; index = find(LT, index + 1, last + 1)) {
        if (buffer[index + 1] !== SLASH) continue
        let matched = 0
        while (matched < size && (buffer[index + 2 + matched]! | 0x20) === name.charCodeAt(matched)) matched++
        if (matched === size) {
          tagAt = index
          break
        }
      }
      if (tagAt < 0) {
        if (final) {
          rawElementEnd = length
          return length
        }
        // An end tag the chunk cut (`</scr`) is read again with the next
        resume = { at: base + lt, from: base + Math.max(from, length - size - 1) }
        return CUT
      }
      const afterName = tagAt + 2 + size
      const following = afterName < length ? buffer[afterName]! : -1
      if (following === -1 || following === SLASH || following === GT || BYTE_CLASS[following]! & SPACE) {
        if (following === -1 && !final) {
          resume = { at: base + lt, from: base + tagAt }
          return CUT
        }
        const end = tagEnd(afterName, final)
        if (end === CUT) {
          resume = { at: base + lt, from: base + tagAt }
          return CUT
        }
        resume = undefined
        rawElementEnd = end === ENDED ? length : end
        return tagAt
      }
      search = tagAt + 2
    }
  }

  return {
    /** The tokens the bytes complete */
    write: (bytes: Uint8Array): HtmlToken[] => {
      if (ended) throw new Error('the page has ended')
      if (stopped) {
        // The rest is text: nothing to keep
        base += buffer.length - at + bytes.length
        buffer = empty
        at = 0
        return []
      }
      append(bytes)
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

const encoder = new TextEncoder()

/** Every token of a whole page (a string: its UTF-8) */
export const htmlTokens = (page: Uint8Array | string) => {
  const scanner = createHtmlScanner()
  return [...scanner.write(typeof page === 'string' ? encoder.encode(page) : page), ...scanner.end()]
}
