import { describe, it, expect, expectTypeOf } from 'vitest'
import { defineNavigator } from './config'
import type { AnyProps, MountedNavigator, Navigator, NavigatorProps } from './types'

const handle = { update: () => {}, unmount: () => {} }

describe('defineNavigator', () => {
  it('returns the navigator passed in', () => {
    const navigator = { mount: () => handle }
    expect(defineNavigator(navigator)).toBe(navigator)
  })

  it('types mount and keeps other members', () => {
    const navigator = defineNavigator({
      mount(target, props) {
        expectTypeOf(target).toEqualTypeOf<string | Element>()
        expectTypeOf(props).toEqualTypeOf<AnyProps | undefined>()
        return handle
      },
      version: 2,
    })
    expectTypeOf(navigator.version).toEqualTypeOf<number>()
    expectTypeOf(navigator.mount).returns.toEqualTypeOf<{ update: () => void; unmount: () => void }>()
  })

  it('takes the props from a generic, or from what mount annotates', () => {
    const typed = defineNavigator<{ title: string }>({
      mount(_target, props) {
        expectTypeOf(props).toEqualTypeOf<{ title: string } | undefined>()
        return handle
      },
    })
    expectTypeOf(typed).toEqualTypeOf<Navigator<{ title: string }>>()

    const annotated = defineNavigator({
      mount: (_target: string | Element, _props?: { count: number }): MountedNavigator<{ count: number }> => handle,
    })
    expectTypeOf<NavigatorProps<typeof annotated>>().toEqualTypeOf<{ count: number }>()
  })

  it('a v1 navigator (mount returns nothing) is not one', () => {
    // @ts-expect-error mount must return the mounted instance's { update, unmount }
    defineNavigator({ mount() {}, unmount() {} })
  })
})
