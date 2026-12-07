// What Lighthouse does with the values it is given: the development freeze, the JSON check of `persist`, and the
// changed keys of the inspector's log

/** A plain object (its prototype `Object.prototype` or null) or an array */
const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') return false
  if (Array.isArray(value)) return true
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Freezes `value` and the plain objects and arrays in it, so a change made inside a value throws at once (the
 * change would notify no one). Other objects (a `Map`, a class instance, a typed array) are left as they are. A
 * frozen object is not entered again: that is what makes it safe for cycles, and quick for Immer's results (deeply
 * frozen already) and for the parts a new value shares with the old one
 */
export const deepFreeze = (value: unknown) => {
  if (!isPlain(value) || Object.isFrozen(value)) return
  Object.freeze(value)
  for (const key of Object.keys(value)) deepFreeze(value[key])
}

/**
 * Where `value` holds something JSON does not give back as it was: its path (`the value` for the value itself,
 * `items[2].added`), or undefined when it survives. JSON keeps strings, finite numbers, booleans, null, and plain
 * objects and arrays of them (a key whose value is `undefined` is left out, which reads the same). Run it on a value
 * `JSON.stringify` accepted: a cycle has thrown already
 */
export const notJson = (value: unknown, path = ''): string | undefined => {
  if (value === null || value === undefined || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number' && Number.isFinite(value)) return
  if (!isPlain(value)) return path || 'the value'
  for (const key of Object.keys(value)) {
    const found = notJson(value[key], Array.isArray(value) ? `${path}[${key}]` : path ? `${path}.${key}` : key)
    if (found) return found
  }
}

/** The top-level keys whose values differ (`Object.is`), when both values are plain objects */
export const changedKeys = (before: unknown, after: unknown): string[] | undefined => {
  if (!isPlain(before) || !isPlain(after) || Array.isArray(before) || Array.isArray(after)) return
  return Object.keys({ ...before, ...after }).filter((key) => !Object.is(before[key], after[key]))
}
