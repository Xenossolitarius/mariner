import { describe, it, expect } from 'vitest'
import type { ResolvedConfig } from 'vite'
import { devExternalUrl, prefixFilter } from './vite'

const config = (origin?: string) => ({ server: { origin } }) as ResolvedConfig

describe('devExternalUrl', () => {
  it("is the path on the dev server's origin", () => {
    expect(devExternalUrl(config('http://localhost:3000'), '/shared/navigator.js')).toBe(
      'http://localhost:3000/shared/navigator.js',
    )
    expect(devExternalUrl(config('https://localhost:3000/'), '/_shared/vue@3/index.js')).toBe(
      'https://localhost:3000/_shared/vue@3/index.js',
    )
  })

  it('fails without server.origin, naming what needs it', () => {
    expect(() => devExternalUrl(config(), '/shared/navigator.js')).toThrow(/\/shared\/navigator\.js.*server\.origin/)
  })
})

describe('prefixFilter', () => {
  it('matches ids starting with any of the prefixes, literally', () => {
    const filter = prefixFilter('navigator:', '\0virtual:a.b')
    expect(filter.test('navigator:app1')).toBe(true)
    expect(filter.test('\0virtual:a.b?x')).toBe(true)
    expect(filter.test('\0virtual:aXb')).toBe(false)
    expect(filter.test('./navigator:app1')).toBe(false)
  })
})
