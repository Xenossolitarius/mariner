import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { buildDistRoot, escapeRegExp, servedBase, urlBase } from './paths'

describe('urlBase', () => {
  it('puts a slash in front of the root base, and is empty without one', () => {
    expect(urlBase('cdn')).toBe('/cdn')
    expect(urlBase('static/mfe')).toBe('/static/mfe')
    expect(urlBase('')).toBe('')
    expect(urlBase(undefined)).toBe('')
  })
})

describe('servedBase', () => {
  it("is the URL of an app's output directory, or of a fleet's, as Vite's base", () => {
    expect(servedBase('', 'app1')).toBe('/app1/')
    expect(servedBase('cdn', 'app1')).toBe('/cdn/app1/')
    expect(servedBase(undefined)).toBe('/')
    expect(servedBase('cdn')).toBe('/cdn/')
  })

  it('starts with the --public-url origin when there is one', () => {
    expect(servedBase('cdn', 'app1', 'https://cdn.example.com')).toBe('https://cdn.example.com/cdn/app1/')
    expect(servedBase('', undefined, 'https://cdn.example.com')).toBe('https://cdn.example.com/')
  })
})

describe('buildDistRoot', () => {
  it('is dist/{rootBase} in the working directory', () => {
    expect(buildDistRoot({ rootBase: 'cdn' })).toBe(path.join(process.cwd(), 'dist', 'cdn'))
    expect(buildDistRoot({})).toBe(path.join(process.cwd(), 'dist'))
  })

  it('is --dist instead of dist, from the working directory or anywhere', () => {
    expect(buildDistRoot({ dist: 'build/site', rootBase: 'cdn' })).toBe(
      path.join(process.cwd(), 'build', 'site', 'cdn'),
    )
    expect(buildDistRoot({ dist: '/srv/site' })).toBe(path.resolve('/srv/site'))
  })
})

describe('escapeRegExp', () => {
  it('makes a string match itself literally', () => {
    const value = '/a.b+(c)?[d]{e}*^$|\\'
    expect(new RegExp(`^${escapeRegExp(value)}$`).test(value)).toBe(true)
    expect(new RegExp(escapeRegExp('a.b')).test('axb')).toBe(false)
  })
})
