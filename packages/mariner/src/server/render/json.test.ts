import { describe, expect, it } from 'vitest'
import { hasKeys, jsonLoss, sameValue } from './json'

describe('jsonLoss', () => {
  it('passes what JSON gives back as it is: plain objects and arrays of strings, finite numbers, booleans, null', () => {
    expect(jsonLoss(null)).toBeUndefined()
    expect(jsonLoss('text')).toBeUndefined()
    expect(jsonLoss(0)).toBeUndefined()
    expect(jsonLoss(false)).toBeUndefined()
    expect(jsonLoss([])).toBeUndefined()
    expect(jsonLoss({})).toBeUndefined()
    expect(jsonLoss(Object.create(null))).toBeUndefined()
    const shared = { tide: 'high' }
    expect(
      jsonLoss({ list: [1, 'a', true, null, { at: [shared, shared] }], nested: { deep: { deeper: [[[]]] } } }),
    ).toBe(undefined)
  })

  it("lets a member be undefined (JSON leaves it out, as the core's notJson): only the value itself is lost", () => {
    expect(jsonLoss(undefined)).toBe('undefined')
    expect(jsonLoss({ a: undefined })).toBeUndefined()
    expect(jsonLoss([undefined, 1])).toBeUndefined()
    // eslint-disable-next-line no-sparse-arrays
    expect(jsonLoss([1, , 3])).toBeUndefined()
  })

  it('names the value itself when it is lost: a number JSON cannot write, another type, a class instance', () => {
    expect(jsonLoss(Number.NaN)).toBe('NaN')
    expect(jsonLoss(Infinity)).toBe('Infinity')
    expect(jsonLoss(() => 1)).toBe('a function')
    expect(jsonLoss(Symbol('s'))).toBe('a symbol')
    expect(jsonLoss(1n)).toBe('a bigint')
    expect(jsonLoss(new Date(0))).toBe('the value')
    expect(jsonLoss(new Map())).toBe('the value')
  })

  it('names the path of the first member lost, in key order', () => {
    expect(jsonLoss({ ok: 1, when: new Date(0), later: () => 1 })).toBe('when')
    expect(jsonLoss({ list: [1, { f: () => 1 }] })).toBe('list[1].f')
    expect(jsonLoss([[0, [Number.NaN]]])).toBe('[0][1][0]')
    expect(jsonLoss({ a: { b: { c: new Set() } } })).toBe('a.b.c')
    expect(jsonLoss({ s: Symbol('s') })).toBe('s')
    // Not an array's index: a member JSON leaves out, still named (in brackets, as an array's)
    const list = Object.assign([1, 2], { extra: () => 1 })
    expect(jsonLoss(list)).toBe('[extra]')
    expect(jsonLoss({ list })).toBe('list[extra]')
  })

  it('says a cycle when JSON.stringify throws on the value: a cycle, a bigint member, a getter that throws', () => {
    const cycle: Record<string, unknown> = { a: 1 }
    cycle.self = cycle
    expect(jsonLoss(cycle)).toBe('a cycle')
    const deep: Record<string, unknown> = { list: [{}] }
    ;(deep.list as Record<string, unknown>[])[0]!.back = deep
    expect(jsonLoss(deep)).toBe('a cycle')
    expect(jsonLoss({ count: 1n })).toBe('a cycle')
    const getter = Object.defineProperty({}, 'bad', {
      enumerable: true,
      get: () => {
        throw new Error('no')
      },
    })
    expect(jsonLoss(getter)).toBe('a cycle')
  })

  it('counts undefined as lost where the path is still empty: under keys that are empty strings', () => {
    expect(jsonLoss({ '': undefined })).toBe('undefined')
    expect(jsonLoss({ '': { '': undefined } })).toBe('undefined')
    expect(jsonLoss({ '': [undefined] })).toBeUndefined()
    expect(jsonLoss({ a: { '': undefined } })).toBeUndefined()
    expect(jsonLoss({ '': Number.NaN })).toBe('NaN')
  })

  it('walks a value deeper than any page would hold (no cycle) as JSON does', () => {
    let deep: unknown = 'end'
    for (let level = 0; level < 2000; level++) deep = { next: deep }
    expect(jsonLoss(deep)).toBeUndefined()
    let lost: unknown = () => 1
    for (let level = 0; level < 1500; level++) lost = [lost]
    expect(jsonLoss(lost)).toBe(`${'[0]'.repeat(1500)}`)
  })
})

describe('hasKeys and sameValue', () => {
  it('says whether an object has an own enumerable key, and whether two values are the same as the page gets them', () => {
    expect(hasKeys({})).toBe(false)
    expect(hasKeys({ a: undefined })).toBe(true)
    expect(hasKeys(Object.create({ inherited: 1 }) as object)).toBe(false)
    expect(sameValue({ a: [1] }, { a: [1] })).toBe(true)
    expect(sameValue({ a: 1 }, { a: 2 })).toBe(false)
    expect(sameValue(Number.NaN, Number.NaN)).toBe(true)
    expect(
      sameValue(
        () => 1,
        () => 1,
      ),
    ).toBe(false)
  })
})
