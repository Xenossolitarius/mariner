import { describe, expect, it, vi } from 'vitest'
import { rendersOnServer, withoutSsrFlag } from './ssr'
import { serverRendered, ssrCachePolicy, ssrConfigProblem } from './ssr-cache'
import { prerenderEntries } from './ssr-prerender'

describe('ssr (server rendering, experimental)', () => {
  it('opts an app in with ssr: true, { cache } or { prerender }; absent or false renders in the browser only', () => {
    expect(rendersOnServer({ ssr: true })).toBe(true)
    expect(rendersOnServer({ ssr: {} })).toBe(true)
    expect(rendersOnServer({ ssr: { cache: true } })).toBe(true)
    expect(rendersOnServer({ ssr: { prerender: false } })).toBe(true)
    expect(rendersOnServer({ ssr: false })).toBe(false)
    expect(rendersOnServer({})).toBe(false)
    expect(serverRendered({ cache: { maxAge: 5 }, prerender: [{ name: 'a' }] })).toBe(true)
    // Never throws: an invalid value is no server rendering here (the build's check reports it)
    expect(serverRendered({ noExternal: true })).toBe(false)
    expect(serverRendered('yes')).toBe(false)
  })

  it("refuses what is neither a boolean nor { cache, prerender } (Vite's ssr options go in environments.ssr): the build fails", () => {
    expect(ssrConfigProblem(undefined)).toBeUndefined()
    expect(ssrConfigProblem(true)).toBeUndefined()
    expect(ssrConfigProblem({ cache: { maxAge: 30, vary: { headers: ['Accept-Language'] } } })).toBeUndefined()
    expect(ssrConfigProblem({ noExternal: true })).toBe(
      "ssr has no option noExternal: true, false or { cache?, prerender? } (server rendering). Vite's ssr options go in environments.ssr",
    )
    expect(ssrConfigProblem('yes')).toBe(
      'ssr must be true, false or { cache?, prerender? } (server rendering), got "yes"',
    )
    expect(() => rendersOnServer({ ssr: 'yes' })).toThrow(TypeError)
    expect(() => rendersOnServer({ ssr: { noExternal: true } })).toThrow('ssr has no option noExternal')
    // Its cache is ssrCachePolicy's to check (loaded only for such an app): the build fails there
    expect(rendersOnServer({ ssr: { cache: false } })).toBe(true)
    expect(() => ssrCachePolicy({ ssr: { cache: false } })).toThrow(TypeError)
  })

  it('checks the cache policy: maxAge in seconds above 0, vary as header and cookie names', () => {
    expect(ssrConfigProblem({ cache: false })).toBe(
      "ssr.cache must be true or { maxAge?, vary? } (server rendering's cache), got false",
    )
    expect(ssrConfigProblem({ cache: { ttl: 5 } })).toBe('ssr.cache has no option ttl: { maxAge?, vary? }')
    expect(ssrConfigProblem({ cache: { maxAge: 0 } })).toBe(
      'ssr.cache.maxAge must be a number of seconds above 0, got 0',
    )
    expect(ssrConfigProblem({ cache: { maxAge: '60' } })).toBe(
      'ssr.cache.maxAge must be a number of seconds above 0, got "60"',
    )
    expect(ssrConfigProblem({ cache: { vary: ['cookie'] } })).toBe('ssr.cache.vary must be { headers?, cookies? }')
    expect(ssrConfigProblem({ cache: { vary: { query: [] } } })).toBe(
      'ssr.cache.vary has no option query: { headers?, cookies? }',
    )
    expect(ssrConfigProblem({ cache: { vary: { headers: 'accept' } } })).toBe(
      'ssr.cache.vary.headers must be an array of header names',
    )
    expect(ssrConfigProblem({ cache: { vary: { headers: ['bad header'] } } })).toBe(
      'ssr.cache.vary.headers: "bad header" is no header name',
    )
    expect(ssrConfigProblem({ cache: { vary: { headers: ['Cookie'] } } })).toBe(
      'ssr.cache.vary.headers: name the cookies in ssr.cache.vary.cookies (the cookie header would key every visitor apart)',
    )
    expect(ssrConfigProblem({ cache: { vary: { cookies: ['a;b'] } } })).toBe(
      'ssr.cache.vary.cookies: "a;b" is no cookie name',
    )
  })

  it("gives the manifest's policy: maxAge 60 s by default, header names lower case, names sorted and once", () => {
    expect(ssrCachePolicy({ ssr: true })).toBeUndefined()
    expect(ssrCachePolicy({ ssr: {} })).toBeUndefined()
    expect(ssrCachePolicy({})).toBeUndefined()
    expect(ssrCachePolicy({ ssr: { cache: true } })).toEqual({ maxAge: 60 })
    expect(
      ssrCachePolicy({
        ssr: {
          cache: {
            maxAge: 300,
            vary: { headers: ['X-Tenant', 'accept-language', 'x-tenant'], cookies: ['theme', 'Locale', 'theme'] },
          },
        },
      }),
    ).toEqual({ maxAge: 300, vary: { headers: ['accept-language', 'x-tenant'], cookies: ['Locale', 'theme'] } })
    expect(ssrCachePolicy({ ssr: { cache: { vary: { headers: [] } } } })).toEqual({ maxAge: 60 })
    expect(() => ssrCachePolicy({ ssr: { cache: { maxAge: -1 } } })).toThrow(TypeError)
  })

  it('checks the renders of --prerender: named files, JSON props, a path, no option it does not know', () => {
    const problem = (prerender: unknown) => ssrConfigProblem({ prerender })
    for (const fine of [true, false, [], [{ name: 'default' }], [{ name: 'Product-42_v1.b', url: '/shop/42?q=1' }]]) {
      expect(problem(fine)).toBeUndefined()
    }
    expect(
      problem([{ name: 'a', props: { n: 1 }, url: '/', cargo: null, id: 'top', loading: 'visible' }]),
    ).toBeUndefined()
    expect(problem('/')).toBe(
      'ssr.prerender must be true, false, a list of renders ({ name, props?, url? }) or a function that gives one, got "/"',
    )
    expect(problem(['/shop'])).toBe('ssr.prerender[0] must be { name, props?, url?, cargo?, id?, loading? }')
    expect(problem([{ name: 'a' }, { name: 'b', path: '/b' }])).toBe(
      'ssr.prerender[1] has no option path: { name, props?, url?, cargo?, id?, loading? }',
    )
    // A file name, never a path
    for (const name of [undefined, '', 'a/b', '../a', '.hidden', 'a b']) {
      expect(problem([{ name }])).toContain('ssr.prerender[0].name must be a file name of letters, digits')
    }
    expect(problem([{ name: 'a', props: [1] }])).toBe('ssr.prerender[0].props must be an object')
    for (const url of ['shop', 'https://other.example/', '//other.example/a']) {
      expect(problem([{ name: 'a', url }])).toContain('ssr.prerender[0].url must be a path on the page')
    }
    expect(problem([{ name: 'a', id: '' }])).toBe('ssr.prerender[0].id must be a string')
    expect(problem([{ name: 'a', loading: 'lazy' }])).toBe(
      'ssr.prerender[0].loading must be eager, visible or idle, got "lazy"',
    )
    // One file on macOS and Windows
    expect(problem([{ name: 'Home' }, { name: 'home' }])).toBe('ssr.prerender names "home" twice')
  })

  it('gives the renders of an app: its list, else one named default; none with prerender: false or without ssr', async () => {
    const list = [{ name: 'home' }, { name: 'shop-42', url: '/shop/42', props: { tab: 'all' }, loading: 'idle' }]
    expect(await prerenderEntries({ ssr: true })).toEqual([{ name: 'default' }])
    expect(await prerenderEntries({ ssr: {} })).toEqual([{ name: 'default' }])
    expect(await prerenderEntries({ ssr: { cache: true, prerender: true } })).toEqual([{ name: 'default' }])
    expect(await prerenderEntries({ ssr: { prerender: list } })).toEqual(list)
    expect(await prerenderEntries({ ssr: { prerender: [] } })).toEqual([])
    expect(await prerenderEntries({ ssr: { prerender: false } })).toBeUndefined()
    expect(await prerenderEntries({ ssr: false })).toBeUndefined()
    expect(await prerenderEntries({})).toBeUndefined()
    await expect(prerenderEntries({ ssr: { prerender: [{ name: 'a/b' }] } })).rejects.toThrow(TypeError)
  })

  it('takes a function for the list, called for the renders alone, and checks what it gives', async () => {
    const list = vi.fn(async () => [{ name: 'one' }, { name: 'two' }])
    const given = (prerender: () => unknown) => prerenderEntries({ ssr: { prerender } })
    // What every command does with a config
    expect(ssrConfigProblem({ prerender: list })).toBeUndefined()
    expect(serverRendered({ prerender: list })).toBe(true)
    expect(ssrCachePolicy({ ssr: { prerender: list } })).toBeUndefined()
    expect(list).not.toHaveBeenCalled()

    expect(await given(list)).toEqual([{ name: 'one' }, { name: 'two' }])
    expect(list).toHaveBeenCalledTimes(1)
    expect(await given(() => [])).toEqual([])
    await expect(given(() => ({ name: 'one' }))).rejects.toThrow(
      'ssr.prerender() must give a list of renders ({ name, props?, url? }), got {"name":"one"}',
    )
    await expect(given(() => [{ name: 'one' }, { name: 'One' }])).rejects.toThrow('ssr.prerender() names "One" twice')
    await expect(given(() => [{ path: '/' }])).rejects.toThrow('ssr.prerender()[0] has no option path')
    await expect(given(() => Promise.reject(new Error('no such table')))).rejects.toThrow(
      'ssr.prerender() failed: no such table',
    )
    // A refused connection, as Node gives it: its message is in the errors it holds
    const refused = new AggregateError([new Error('connect ECONNREFUSED ::1:5432')])
    await expect(given(() => Promise.reject(refused))).rejects.toThrow('failed: connect ECONNREFUSED ::1:5432')
  })

  it("leaves Mariner's flag out of a config Vite takes, and anything else as it is", () => {
    const config = { mariner: 'app1', ssr: true, base: '/x/' }
    expect(withoutSsrFlag(config)).toEqual({ mariner: 'app1', base: '/x/' })
    expect(withoutSsrFlag({ mariner: 'app1', ssr: { cache: { maxAge: 5 } } })).toEqual({ mariner: 'app1' })
    const plain: { mariner: string; ssr?: boolean } = { mariner: 'app1' }
    expect(withoutSsrFlag(plain)).toBe(plain)
    const vite = { mariner: 'app1', ssr: { noExternal: true } }
    expect(withoutSsrFlag(vite)).toBe(vite)
  })
})
