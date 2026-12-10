// Server rendering (experimental): what JSON keeps of a value, for the state a page view embeds in the page and
// carries in its context (Lighthouse's beacons, Helm's loader data). No imports

/** Nesting past which the quick walk stops and the long one answers (a cycle has no end) */
const MAX_DEPTH = 1000

/**
 * Whether JSON gives the value back as it is, as `lossOf` would find (no path built, no `JSON.stringify`): the quick
 * walk for the common case, a plain value. False, or a throw (a getter), sends `jsonLoss` the long way, which says what
 * is lost; a cycle ends at `MAX_DEPTH`. `bare`: the path so far is empty (only `''` keys of objects), where `lossOf`
 * counts `undefined` as lost. About 2.5 times as fast as the long way on the bench's cargo values (1.4 µs for three)
 */
const plainJson = (value: unknown, depth: number, bare: boolean): boolean => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (value === undefined) return !bare
  if (typeof value !== 'object' || depth > MAX_DEPTH) return false
  const array = Array.isArray(value)
  if (!array) {
    const proto: unknown = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) return false
  }
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!plainJson(record[key], depth + 1, bare && !array && key === '')) return false
  }
  return true
}

/** The long way: where JSON would not give the value back, its path built as it goes */
const lossOf = (value: unknown, path: string): string | undefined => {
  if (value === undefined) return path ? undefined : 'undefined'
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return undefined
  if (typeof value === 'number') return Number.isFinite(value) ? undefined : path || String(value)
  if (typeof value !== 'object') return path || `a ${typeof value}`
  const proto: unknown = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return path || 'the value'
  if (!path) {
    try {
      JSON.stringify(value)
    } catch {
      return 'a cycle'
    }
  }
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    // The path is built only for a value that has members or is lost: most leaves are plain
    const leaf = record[key]
    if (leaf === null || typeof leaf === 'string' || typeof leaf === 'boolean') continue
    if (typeof leaf === 'number' && Number.isFinite(leaf)) continue
    const found = lossOf(leaf, Array.isArray(value) ? `${path}[${key}]` : path ? `${path}.${key}` : key)
    if (found) return found
  }
  return undefined
}

/**
 * Where JSON would not give the value back as it is (the core's `notJson`, and what `JSON.stringify` refuses): its
 * path, `the value`/`a function`/… for the value itself, `a cycle` when `JSON.stringify` throws; undefined: nothing.
 * A plain value takes the quick walk alone
 */
export const jsonLoss = (value: unknown): string | undefined => {
  try {
    if (plainJson(value, 0, true)) return undefined
  } catch {
    // A getter threw: the long way says what JSON.stringify says
  }
  return lossOf(value, '')
}

/** Whether an object has an own enumerable key, as `Object.keys(value).length` says (no array of keys made) */
export const hasKeys = (value: object) => {
  for (const key in value) if (Object.hasOwn(value, key)) return true
  return false
}

/** The same value as the page gets it: the same object, or the same JSON */
export const sameValue = (a: unknown, b: unknown) => {
  if (Object.is(a, b)) return true
  try {
    const text = JSON.stringify(a)
    return text !== undefined && text === JSON.stringify(b)
  } catch {
    return false
  }
}
