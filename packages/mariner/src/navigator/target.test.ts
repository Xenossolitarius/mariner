// @vitest-environment jsdom
import { afterEach, describe, it, expect } from 'vitest'
import { resolveTarget } from './target'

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
