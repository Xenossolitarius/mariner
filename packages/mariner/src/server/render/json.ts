// Server rendering (experimental): what JSON keeps of a value, for the state a page view embeds in the page and
// carries in its context (Lighthouse's beacons, Helm's loader data). No imports

/** Where JSON would not give the value back as it is (the core's `notJson`, and what `JSON.stringify` refuses) */
export const jsonLoss = (value: unknown, path = ''): string | undefined => {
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
    const found = jsonLoss(leaf, Array.isArray(value) ? `${path}[${key}]` : path ? `${path}.${key}` : key)
    if (found) return found
  }
  return undefined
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
