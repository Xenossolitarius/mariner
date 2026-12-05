import { describe, it, expect, expectTypeOf } from 'vitest'
import { defineNavigator } from './config'

describe('defineNavigator', () => {
  it('returns the navigator passed in', () => {
    const navigator = { mount: () => {}, unmount: () => {} }
    expect(defineNavigator(navigator)).toBe(navigator)
  })

  it('types mount and keeps other members', () => {
    const navigator = defineNavigator({
      mount(id) {
        expectTypeOf(id).toEqualTypeOf<string>()
      },
      unmount() {},
      version: 2,
    })
    expectTypeOf(navigator.version).toEqualTypeOf<number>()
  })
})
