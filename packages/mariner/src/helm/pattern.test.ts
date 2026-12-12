import { describe, expect, it } from 'vitest'
import { buildPath, byRank, compile, matchPath, segmentsOf } from './pattern'

const match = (pattern: string, path: string) => {
  const segments = segmentsOf(path)
  return segments && matchPath(compile(pattern), segments)
}

describe('segmentsOf', () => {
  it('splits a path into decoded segments, one trailing slash ignored', () => {
    expect(segmentsOf('/')).toEqual([])
    expect(segmentsOf('/shop/a%20b/')).toEqual(['shop', 'a b'])
    expect(segmentsOf('/a%2Fb')).toEqual(['a/b'])
  })

  it('is undefined for an empty segment, a bad escape, or no path', () => {
    expect(segmentsOf('/a//b')).toBeUndefined()
    expect(segmentsOf('/%E0%A4%A')).toBeUndefined()
    expect(segmentsOf(null)).toBeUndefined()
  })
})

describe('matching the subset of URLPattern', () => {
  it('static segments, exactly (case-sensitive, a trailing slash allowed)', () => {
    expect(match('/shop', '/shop')).toEqual({})
    expect(match('/shop', '/shop/')).toEqual({})
    expect(match('/shop', '/Shop')).toBeUndefined()
    expect(match('/shop', '/shop/1')).toBeUndefined()
    expect(match('/', '/')).toEqual({})
    expect(match('/', '/shop')).toBeUndefined()
    expect(match('/café', '/caf%C3%A9')).toEqual({})
  })

  it(':name is one segment, decoded', () => {
    expect(match('/shop/:id', '/shop/42')).toEqual({ id: '42' })
    expect(match('/shop/:id', '/shop/a%20b')).toEqual({ id: 'a b' })
    expect(match('/shop/:id', '/shop')).toBeUndefined()
    expect(match('/shop/:id', '/shop/1/2')).toBeUndefined()
    expect(match('/:a/:b', '/x/y')).toEqual({ a: 'x', b: 'y' })
    // A - in a name, as React Router allows
    expect(match('/user/:user-id', '/user/7')).toEqual({ 'user-id': '7' })
  })

  it(':name? is none or one segment', () => {
    expect(match('/shop/:id/reviews/:page?', '/shop/1/reviews')).toEqual({ id: '1' })
    expect(match('/shop/:id/reviews/:page?', '/shop/1/reviews/2')).toEqual({ id: '1', page: '2' })
    expect(match('/shop/:id/reviews/:page?', '/shop/1/reviews/2/3')).toBeUndefined()
    expect(match('/:lang?/about', '/about')).toEqual({})
    expect(match('/:lang?/about', '/en/about')).toEqual({ lang: 'en' })
  })

  it(':name* is any number of segments, joined with /', () => {
    expect(match('/files/:path*', '/files')).toEqual({})
    expect(match('/files/:path*', '/files/a')).toEqual({ path: 'a' })
    expect(match('/files/:path*', '/files/a/b/c')).toEqual({ path: 'a/b/c' })
    expect(match('/files/:path*/raw', '/files/a/b/raw')).toEqual({ path: 'a/b' })
  })

  it(':name+ is one segment or more', () => {
    expect(match('/docs/:slug+', '/docs')).toBeUndefined()
    expect(match('/docs/:slug+', '/docs/a')).toEqual({ slug: 'a' })
    expect(match('/docs/:slug+', '/docs/a/b')).toEqual({ slug: 'a/b' })
  })

  it('refuses what is outside the subset: no leading /, a repeated name, the rest of the syntax', () => {
    expect(() => compile('shop')).toThrow('"shop" is not a path pattern')
    expect(() => compile('/:id/:id')).toThrow('names the param id twice')
    for (const pattern of ['/shop/(\\d+)', '/shop/*', '/file-:id', '/a/{b}?', '/a//b'])
      expect(() => compile(pattern), pattern).toThrow('mariner helm')
  })
})

describe('ranking: the most specific pattern first', () => {
  it('static before :name before :name? before :name+ before :name*; a pattern before one that only adds to it', () => {
    const sorted = ['/shop/:id', '/shop/:rest*', '/shop/new', '/shop/:id?', '/shop/:rest+', '/shop']
      .map((source) => compile(source))
      .sort(byRank)
      .map((pattern) => pattern.source)
    expect(sorted).toEqual(['/shop', '/shop/new', '/shop/:id', '/shop/:id?', '/shop/:rest+', '/shop/:rest*'])
    // What that means for a path both match: `/shop` is `/shop`, not `/shop/:id?`; `/shop/new` is not `/shop/:id`
    const first = (path: string) => sorted.find((pattern) => match(pattern, path))
    expect(first('/shop')).toBe('/shop')
    expect(first('/shop/new')).toBe('/shop/new')
    expect(first('/shop/7')).toBe('/shop/:id')
    expect(first('/shop/a/b')).toBe('/shop/:rest+')
  })
})

describe('buildPath', () => {
  it('puts the params in, encoded; a * or + param segment by segment', () => {
    expect(buildPath(compile('/shop/:id'), { id: 'a b' })).toBe('/shop/a%20b')
    expect(buildPath(compile('/files/:path*'), { path: 'a b/c' })).toBe('/files/a%20b/c')
    expect(buildPath(compile('/docs/:slug+'), { slug: 'x' })).toBe('/docs/x')
    expect(buildPath(compile('/'))).toBe('/')
    expect(buildPath(compile('/n/:n'), { n: 7 })).toBe('/n/7')
  })

  it('leaves a missing optional param out; a missing required one throws', () => {
    expect(buildPath(compile('/shop/:id/reviews/:page?'), { id: '1' })).toBe('/shop/1/reviews')
    expect(buildPath(compile('/files/:path*'))).toBe('/files')
    expect(() => buildPath(compile('/shop/:id'))).toThrow('"/shop/:id" needs the param id')
    expect(() => buildPath(compile('/docs/:slug+'), { slug: '' })).toThrow('needs the param slug')
  })

  it('a built path matches its pattern with the same params', () => {
    const pattern = compile('/a/:x/:y?/:rest*')
    const params = { x: 'one two', y: 'é', rest: 'p/q' }
    expect(matchPath(pattern, segmentsOf(buildPath(pattern, params))!)).toEqual(params)
  })
})
