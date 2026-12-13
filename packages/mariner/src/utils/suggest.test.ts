import { describe, it, expect } from 'vitest'
import { didYouMean, editDistance, suggest } from './suggest'

describe('editDistance', () => {
  it('counts inserts, deletes, replacements and swaps of neighbours', () => {
    expect(editDistance('app1', 'app1')).toBe(0)
    expect(editDistance('ap1', 'app1')).toBe(1)
    expect(editDistance('app11', 'app1')).toBe(1)
    expect(editDistance('app2', 'app1')).toBe(1)
    expect(editDistance('biuld', 'build')).toBe(1)
    expect(editDistance('', 'abc')).toBe(3)
  })
})

describe('suggest', () => {
  const apps = ['app1', 'app2', 'app3', 'shared', 'tailwind-vue', 'js-test']

  it('names close names, closest first', () => {
    expect(suggest('ap1', apps)[0]).toBe('app1')
    expect(suggest('shrd', apps)).toEqual(['shared'])
    expect(suggest('shared-veu', ['test', 'shared-vue', 'standalone'])).toEqual(['shared-vue'])
  })

  it('names the ones that start with what was typed', () => {
    expect(suggest('tailwind', apps)).toEqual(['tailwind-vue'])
  })

  it('names nothing for unrelated input', () => {
    expect(suggest('xyz', apps)).toEqual([])
    expect(suggest('a', ['build'])).toEqual([])
  })

  it('ignores case', () => {
    expect(suggest('APP1x', apps)[0]).toBe('app1')
  })
})

describe('didYouMean', () => {
  it('is the sentence end for the closest name, or nothing', () => {
    expect(didYouMean('ap1', ['app1', 'app2'])).toBe(', did you mean app1?')
    expect(didYouMean('xyz', ['app1'])).toBe('')
  })
})
