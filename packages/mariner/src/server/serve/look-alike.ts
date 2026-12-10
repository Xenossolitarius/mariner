// Look-alikes of fetch's classes: objects that pass for a Request, Headers or Response (`instanceof`,
// `Object.prototype.toString`) and answer what the server asks of them from what they hold, building fetch's object
// only when something else is asked. The node adapter's request (`node-adapter.ts`) and the handler's responses over
// bytes in memory (`bytes-response.ts`) are made this way. No imports (the handler runs on Workers too)

/** The fetch object behind a look-alike, made when something it does not do itself is asked */
export const REAL = Symbol('mariner.real')

export type LookAlike = { [REAL]: () => object }

/**
 * Makes a look-alike class pass for `real`'s (`instanceof`, `Object.prototype.toString`): every member of `real`'s
 * prototype it does not define goes to its real object (a fetch object of a later runtime that has more)
 */
export const passFor = (lookAlike: { prototype: object }, real: { prototype: object }) => {
  for (const key of Reflect.ownKeys(real.prototype)) {
    if (key === 'constructor' || Object.hasOwn(lookAlike.prototype, key)) continue
    // Taken off the prototype to be applied to the real object (`Reflect.apply`): property signatures, not methods
    const descriptor = Object.getOwnPropertyDescriptor(real.prototype, key) as { value?: unknown; get?: () => unknown }
    if (typeof descriptor.value === 'function') {
      const method = descriptor.value as (...args: unknown[]) => unknown
      Object.defineProperty(lookAlike.prototype, key, {
        configurable: true,
        writable: true,
        value(this: LookAlike, ...args: unknown[]) {
          return Reflect.apply(method, this[REAL](), args)
        },
      })
    } else if (descriptor.get) {
      const get = descriptor.get
      Object.defineProperty(lookAlike.prototype, key, {
        configurable: true,
        get(this: LookAlike) {
          return Reflect.apply(get, this[REAL](), [])
        },
      })
    }
  }
  Object.setPrototypeOf(lookAlike.prototype, real.prototype)
}
