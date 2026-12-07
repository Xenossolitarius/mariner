import { describe, expect, it } from 'vitest'
import { changedKeys, deepFreeze, notJson } from './values'

describe('deepFreeze', () => {
  it('freezes plain objects and arrays, recursively, cycles included', () => {
    const value: Record<string, unknown> = { list: [{ deep: {} }], empty: Object.create(null) as object }
    value.self = value
    deepFreeze(value)
    expect(Object.isFrozen(value)).toBe(true)
    expect(Object.isFrozen((value.list as object[])[0])).toBe(true)
    expect(Object.isFrozen(value.empty)).toBe(true)
  })

  it('leaves other objects and primitives alone', () => {
    class Item {
      count = 0
    }
    const item = new Item()
    const bytes = new Uint8Array(2)
    deepFreeze({ item, bytes, map: new Map(), when: new Date() })
    item.count = 1
    bytes[0] = 1
    expect(item.count).toBe(1)
    expect(() => deepFreeze(1)).not.toThrow()
    expect(() => deepFreeze(null)).not.toThrow()
  })
})

describe('notJson', () => {
  it('passes what JSON gives back as it was', () => {
    expect(notJson({ a: [1, 'b', true, null, { c: undefined }], d: Object.create(null) as object })).toBeUndefined()
    expect(notJson('text')).toBeUndefined()
    expect(notJson(undefined)).toBeUndefined()
  })

  it('names the path of what it would lose', () => {
    expect(notJson(new Map())).toBe('the value')
    expect(notJson({ when: new Date() })).toBe('when')
    expect(notJson({ list: [1, Number.POSITIVE_INFINITY] })).toBe('list[1]')
    expect(notJson({ a: { b: () => {} } })).toBe('a.b')
    expect(notJson([1n])).toBe('[0]')
  })
})

describe('changedKeys', () => {
  it('the top-level keys whose values differ, for two plain objects', () => {
    const shared = { x: 1 }
    expect(changedKeys({ a: 1, b: shared, c: 3 }, { a: 2, b: shared, d: 4 })).toEqual(['a', 'c', 'd'])
    expect(changedKeys({ a: 1 }, { a: 1 })).toEqual([])
  })

  it('nothing for arrays or other values', () => {
    expect(changedKeys([1], [2])).toBeUndefined()
    expect(changedKeys(1, { a: 1 })).toBeUndefined()
    expect(changedKeys(undefined, { a: 1 })).toBeUndefined()
  })
})
