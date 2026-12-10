import { CARGO_INLINE_LINE, CARGO_INLINE_MARKER } from '../../constants'

// Bytes as Uint8Array (a Buffer is one): the serve handler runs outside Node too

const encoder = new TextEncoder()

/** The first line of an inline cargo app's `navigator.js` as built, and the marker in it (both ASCII) */
const LINE = encoder.encode(CARGO_INLINE_LINE)
const MARKER_AT = CARGO_INLINE_LINE.indexOf(CARGO_INLINE_MARKER)
const MARKER_LENGTH = CARGO_INLINE_MARKER.length

// One scan of the JSON for both separators (two passes per request before); the function runs only on a match
const LINE_SEPARATORS = /[\u2028\u2029]/g
const escapeSeparator = (separator: string) => (separator === '\u2028' ? '\\u2028' : '\\u2029')

/**
 * A cargo's data as a JavaScript literal: its JSON (JSON is valid JavaScript), `null` for what JSON has no
 * text for (`undefined`, a function). U+2028 and U+2029 are escaped, as engines before ES2019 take them for
 * line ends. Throws what `JSON.stringify` throws (a BigInt, a cycle): the caller sends `null`
 */
export const cargoLiteral = (data: unknown) =>
  (JSON.stringify(data) ?? 'null').replace(LINE_SEPARATORS, escapeSeparator)

/** The module starts with the inline cargo line the build writes (its data not filled in) */
export const hasInlineCargoLine = (code: Uint8Array) => {
  if (code.length < LINE.length) return false
  // A loop, not `every`: no closure made per request
  for (let i = 0; i < LINE.length; i++) if (code[i] !== LINE[i]) return false
  return true
}

/**
 * An inline cargo app's `navigator.js` with the request's data in place of the marker on its first line (only
 * there: the code after it is never searched, and stays byte for byte as built). A module without the line
 * (not built with inline cargo) is returned as it is
 */
export const injectInlineCargo = (code: Uint8Array, literal: string): Uint8Array => {
  if (!hasInlineCargoLine(code)) return code
  const data = encoder.encode(literal)
  const served = new Uint8Array(code.length - MARKER_LENGTH + data.length)
  served.set(code.subarray(0, MARKER_AT))
  served.set(data, MARKER_AT)
  served.set(code.subarray(MARKER_AT + MARKER_LENGTH), MARKER_AT + data.length)
  return served
}
