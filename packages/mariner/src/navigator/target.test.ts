// @vitest-environment jsdom
import { afterEach, describe, it, expect } from 'vitest'
import { instanceId, reactIdPrefix, resolveTarget, vueIdPrefix } from './target'

afterEach(() => {
  document.body.replaceChildren()
})

describe('resolveTarget', () => {
  it('returns an element as it is', () => {
    const element = document.createElement('section')
    expect(resolveTarget(element)).toBe(element)
  })

  it('finds the first element a CSS selector matches', () => {
    document.body.innerHTML = '<div class="slot" id="a"></div><div class="slot" id="b"></div>'
    expect(resolveTarget('#b').id).toBe('b')
    expect(resolveTarget('.slot').id).toBe('a')
  })

  it('throws naming the selector when nothing matches (an element id without # is a tag selector)', () => {
    document.body.innerHTML = '<div id="app3"></div>'
    expect(() => resolveTarget('app3')).toThrow('mariner: no element matches the mount target "app3"')
  })
})

describe("an instance's id prefix", () => {
  it("is the element's id, none without one", () => {
    const element = document.createElement('mariner-island')
    expect(instanceId(element)).toBeUndefined()
    element.id = 'logbook-2'
    expect(instanceId(element)).toBe('logbook-2')
  })

  it("adds the id after the app's own prefix, leaves the app's own without an id", () => {
    expect(reactIdPrefix(undefined, 'logbook-2')).toBe('logbook-2-')
    expect(reactIdPrefix('logbook-', 'a')).toBe('logbook-a-')
    expect(reactIdPrefix('logbook-', undefined)).toBe('logbook-')
    expect(reactIdPrefix(undefined, undefined)).toBeUndefined()
    // Vue's ids are `{idPrefix}-{n}`, its default prefix `v`
    expect(vueIdPrefix(undefined, 'tides-2')).toBe('v-tides-2')
    expect(vueIdPrefix('tides', 'a')).toBe('tides-a')
    expect(vueIdPrefix('tides', undefined)).toBe('tides')
    expect(vueIdPrefix(undefined, undefined)).toBeUndefined()
  })
})
