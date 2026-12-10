// Not global: `test` keeps no `lastIndex`
const SPECIAL = /[&<>"']/
const SPECIAL_ALL = /[&<>"']/g
const REFERENCES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/**
 * Text for HTML, in an element's content or a quoted attribute value: `&`, `<`, `>`, `"` and `'` as character
 * references. What a plain JavaScript navigator's `render` (server rendering, experimental) builds its HTML with,
 * since a template string escapes nothing: any value is `String(value)`, `null` and `undefined` are `''`
 */
export const escapeHtml = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  // oxlint-disable-next-line typescript/no-base-to-string -- any value, as a template string takes it (its toString())
  const text = String(value)
  // Most text has none of the five: one scan, no callback, the same string back
  return SPECIAL.test(text) ? text.replace(SPECIAL_ALL, (char) => REFERENCES[char] ?? char) : text
}
