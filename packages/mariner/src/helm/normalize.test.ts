// The normalizers: vue-router's, React Router's and TanStack Router's path syntax as Helm's patterns, each case, and what a
// pattern cannot say reported. Every pattern they give is one pattern.ts compiles
import { describe, expect, it } from 'vitest'
import {
  ELSEWHERE,
  ELSEWHERE_PATH,
  fromReactPath,
  fromVuePath,
  fromTanStackPath,
  reactRouterTable,
  tanstackRouteName,
  tanstackRouterTable,
  tableUnder,
  underBase,
  vueRouterTable,
} from './normalize'
import { compile } from './pattern'

const compiles = (table: Record<string, string>) => {
  for (const pattern of Object.values(table)) expect(() => compile(pattern), pattern).not.toThrow()
}

describe('vue-router paths', () => {
  it('static segments, :id, :id?, :id+, :id* as they are; one trailing slash dropped', () => {
    expect(fromVuePath('/')).toEqual({ patterns: ['/'] })
    expect(fromVuePath('/shop/about')).toEqual({ patterns: ['/shop/about'] })
    expect(fromVuePath('/shop/')).toEqual({ patterns: ['/shop'] })
    expect(fromVuePath('/shop/:id')).toEqual({ patterns: ['/shop/:id'] })
    expect(fromVuePath('/shop/:id?')).toEqual({ patterns: ['/shop/:id?'] })
    expect(fromVuePath('/docs/:slug+')).toEqual({ patterns: ['/docs/:slug+'] })
    expect(fromVuePath('/files/:path*')).toEqual({ patterns: ['/files/:path*'] })
    expect(fromVuePath('/:lang?/about/:page?')).toEqual({ patterns: ['/:lang?/about/:page?'] })
  })

  it('the catch-alls: (.*) is any segments, (.+) one or more', () => {
    expect(fromVuePath('/:pathMatch(.*)*')).toEqual({ patterns: ['/:pathMatch*'] })
    expect(fromVuePath('/shop/:rest(.*)*')).toEqual({ patterns: ['/shop/:rest*'] })
    expect(fromVuePath('/shop/:rest(.*)')).toEqual({ patterns: ['/shop/:rest*'] })
    expect(fromVuePath('/shop/:rest(.+)')).toEqual({ patterns: ['/shop/:rest+'] })
    expect(fromVuePath('/shop/:rest(.+)?')).toEqual({ patterns: ['/shop/:rest*'] })
  })

  it('a custom RegExp: the param kept, the RegExp dropped and reported (it matches more); one that is a segment anyway is not', () => {
    expect(fromVuePath('/user/:id(\\d+)')).toEqual({
      patterns: ['/user/:id'],
      loosened: 'has a custom RegExp a pattern cannot hold, dropped: :id(\\d+) match any segment',
    })
    expect(fromVuePath('/user/:ids(\\d+)+')).toMatchObject({ patterns: ['/user/:ids+'], loosened: expect.any(String) })
    expect(fromVuePath('/user/:id([^/]+)')).toEqual({ patterns: ['/user/:id'] })
    // An escaped parenthesis inside the RegExp, as vue-router reads it
    expect(fromVuePath('/v/:id(a\\)b)')).toMatchObject({ patterns: ['/v/:id'], loosened: expect.any(String) })
  })

  it('what a pattern cannot say: a param sharing its segment, an empty segment, a reserved character, a name, a relative path', () => {
    const problem = (path: string) => fromVuePath(path).problem
    expect(problem('/file-:id')).toMatch('sharing its segment')
    expect(problem('/:id.json')).toMatch('sharing its segment')
    expect(problem('/:a-:b')).toMatch('sharing its segment')
    expect(problem('/a//b')).toBe('has an empty segment')
    expect(problem('/a\\:b')).toMatch('characters a pattern cannot hold')
    expect(problem('/:0')).toMatch('whose name a pattern cannot hold')
    expect(problem('/:id/:id')).toBe('names the param id twice')
    expect(problem('/:id(\\d+')).toMatch('unfinished RegExp')
    expect(problem('shop')).toBe('is not an absolute path')
  })

  it('router.getRoutes() (flat): names, an alias record unnamed, a Symbol name unnamed, elsewhereRoute() left out', () => {
    const product = { path: '/shop/:id', name: 'product' }
    const { table, issues } = vueRouterTable(
      [
        { path: '/shop', name: 'shop' },
        product,
        { path: '/item/:id', name: 'product', aliasOf: product },
        { path: '/about', name: Symbol('about') },
        { path: '/old', redirect: '/shop' },
        { path: ELSEWHERE_PATH, name: Symbol.for(ELSEWHERE) },
        { path: '/file-:id', name: 'file' },
      ],
      { flat: true },
    )
    expect(table).toEqual({
      shop: '/shop',
      product: '/shop/:id',
      '/item/:id': '/item/:id',
      '/about': '/about',
      '/old': '/old',
    })
    expect(issues).toEqual([
      { path: '/file-:id', name: 'file', problem: expect.stringMatching('sharing its segment'), outcome: 'skipped' },
    ])
    compiles(table)
  })

  it('records as written (nested): children joined to each of their parent’s paths, aliases unnamed, a parent without a component only a prefix', () => {
    const { table } = vueRouterTable([
      {
        path: '/shop',
        alias: '/store',
        component: {},
        children: [
          { path: '', name: 'shop', component: {} },
          { path: ':id', name: 'product', alias: 'p/:id', component: {} },
          { path: '/deals', name: 'deals', component: {} },
        ],
      },
      { path: '/docs', children: [{ path: ':page*', name: 'docs', component: {} }] },
    ])
    expect(table).toEqual({
      '/shop': '/shop',
      '/store': '/store',
      shop: '/shop',
      product: '/shop/:id',
      '/shop/p/:id': '/shop/p/:id',
      '/store/:id': '/store/:id',
      '/store/p/:id': '/store/p/:id',
      deals: '/deals',
      docs: '/docs/:page*',
    })
    compiles(table)
  })
})

describe('React Router paths', () => {
  it(':id and :id? as they are, a trailing * as the param splat, a - in a name kept', () => {
    expect(fromReactPath('/')).toEqual({ patterns: ['/'] })
    expect(fromReactPath('/shop/:id')).toEqual({ patterns: ['/shop/:id'] })
    expect(fromReactPath('/shop/:id?')).toEqual({ patterns: ['/shop/:id?'] })
    expect(fromReactPath('/files/*')).toEqual({ patterns: ['/files/:splat*'] })
    expect(fromReactPath('*')).toEqual({ patterns: ['/:splat*'] })
    expect(fromReactPath('/user/:user-id')).toEqual({ patterns: ['/user/:user-id'] })
    // React Router reads `/files*` as `/files/*`
    expect(fromReactPath('/files*')).toEqual({ patterns: ['/files/:splat*'] })
  })

  it('an optional static segment, spelled out: the whole path first', () => {
    expect(fromReactPath('/en?/about')).toEqual({ patterns: ['/en/about', '/about'] })
    expect(fromReactPath('/project/task?/:id')).toEqual({ patterns: ['/project/task/:id', '/project/:id'] })
    expect(fromReactPath('/a?/b?')).toEqual({ patterns: ['/a/b', '/b', '/a', '/'] })
  })

  it('what a pattern cannot say: a param sharing its segment, a * before the end, a reserved character, a name', () => {
    const problem = (path: string) => fromReactPath(path).problem
    expect(problem('/:id.json')).toMatch('sharing its segment')
    expect(problem('/a/*/b')).toBe('has a * before its end')
    expect(problem('/a:b')).toMatch('characters a pattern cannot hold')
    expect(problem('/:1st')).toMatch('whose name a pattern cannot hold')
    expect(problem('/:splat/*')).toBe('names the param splat twice')
  })

  it('a route tree: children joined, index routes at their parent’s path, layouts without a path only a prefix, ids as names', () => {
    const { table, issues } = reactRouterTable([
      {
        path: '/shop',
        id: 'shop',
        children: [
          { index: true, id: 'shop-home' },
          { path: ':id', id: 'product' },
          { path: '/shop/deals' },
          {
            id: 'layout',
            children: [{ path: 'cart', id: 'cart' }],
          },
          { path: '', id: 'empty' },
        ],
      },
      { path: 'docs/*', id: 'docs' },
      { path: '/other', children: [{ path: '/elsewhere' }] },
      { id: ELSEWHERE, path: ELSEWHERE_PATH },
    ])
    expect(table).toEqual({
      shop: '/shop',
      'shop-home': '/shop',
      product: '/shop/:id',
      '/shop/deals': '/shop/deals',
      cart: '/shop/cart',
      empty: '/shop',
      docs: '/docs/:splat*',
      '/other': '/other',
    })
    expect(issues).toEqual([
      { path: '/elsewhere', problem: "is absolute but not under its parent's path /other", outcome: 'skipped' },
    ])
    compiles(table)
  })

  it('ids React Router made up from the place in the tree are no names (a data router’s routes)', () => {
    const { table } = reactRouterTable([
      {
        id: '0',
        path: '/',
        children: [
          { id: '0-0', index: true },
          { id: '0-1', path: 'a' },
          { id: 'b', path: 'b' },
        ],
      },
      { id: '1', path: '/c' },
    ])
    expect(table).toEqual({ '/': '/', '/a': '/a', b: '/b', '/c': '/c' })
  })
})

describe('TanStack Router paths', () => {
  it('$id and {$id} as :id, {-$id} as :id?, $ and {$} as :_splat*, a trailing slash dropped', () => {
    expect(fromTanStackPath('/')).toEqual({ patterns: ['/'] })
    expect(fromTanStackPath('/posts/')).toEqual({ patterns: ['/posts'] })
    expect(fromTanStackPath('/posts/$postId')).toEqual({ patterns: ['/posts/:postId'] })
    expect(fromTanStackPath('/posts/{$postId}/edit')).toEqual({ patterns: ['/posts/:postId/edit'] })
    expect(fromTanStackPath('/{-$lang}/about')).toEqual({ patterns: ['/:lang?/about'] })
    expect(fromTanStackPath('/files/$')).toEqual({ patterns: ['/files/:_splat*'] })
    expect(fromTanStackPath('/files/{$}')).toEqual({ patterns: ['/files/:_splat*'] })
    // Not a param for TanStack either: a $ inside a static segment
    expect(fromTanStackPath('/price-$5')).toEqual({ patterns: ['/price-$5'] })
    for (const { patterns } of [fromTanStackPath('/{-$lang}/about'), fromTanStackPath('/files/$')]) {
      for (const pattern of patterns) expect(() => compile(pattern)).not.toThrow()
    }
  })

  it('what a pattern cannot say: a param sharing its segment, a splat before the end, a name, a relative path', () => {
    expect(fromTanStackPath('/files/{$id}.json').problem).toMatch(/sharing its segment/)
    expect(fromTanStackPath('/files/file-{-$id}').problem).toMatch(/sharing its segment/)
    expect(fromTanStackPath('/files/$/edit').problem).toBe('has a splat before its end')
    expect(fromTanStackPath('/files/$id.json').problem).toMatch(/whose name a pattern cannot hold: "id.json"/)
    expect(fromTanStackPath('/$id/$id').problem).toBe('names the param id twice')
    expect(fromTanStackPath('posts').problem).toBe('is not an absolute path')
  })

  it('names as flat-file routing names the files: dots for slashes, index for a trailing slash', () => {
    expect(tanstackRouteName('/')).toBe('index')
    expect(tanstackRouteName('/posts')).toBe('posts')
    expect(tanstackRouteName('/posts/')).toBe('posts.index')
    expect(tanstackRouteName('/posts/$postId')).toBe('posts.$postId')
    expect(tanstackRouteName('/_auth/dashboard')).toBe('_auth.dashboard')
    expect(tanstackRouteName('/{-$lang}/about')).toBe('{-$lang}.about')
    expect(tanstackRouteName('__root__')).toBeUndefined()
    expect(tanstackRouteName('/a:b')).toBeUndefined()
  })

  it('a route tree: pathless routes and the root left out, an index route before its parent, the sentinel left out', () => {
    const routes = [
      { id: '__root__', fullPath: '/' },
      { id: '/', fullPath: '/', path: '/' },
      { id: '/posts', fullPath: '/posts', path: 'posts' },
      { id: '/posts/', fullPath: '/posts/', path: '/' },
      { id: '/posts/$postId', fullPath: '/posts/$postId', path: '$postId' },
      { id: '/_auth', fullPath: '/' },
      { id: '/_auth/dashboard', fullPath: '/dashboard', path: 'dashboard' },
      { id: '/files/{$id}.json', fullPath: '/files/{$id}.json', path: 'files/{$id}.json' },
      { id: ELSEWHERE_PATH, fullPath: ELSEWHERE_PATH, path: ELSEWHERE_PATH.slice(1) },
    ]
    const { table, issues } = tanstackRouterTable(routes)
    expect(Object.entries(table)).toEqual([
      ['posts.index', '/posts'],
      ['posts.$postId', '/posts/:postId'],
      ['_auth.dashboard', '/dashboard'],
      ['index', '/'],
      ['posts', '/posts'],
    ])
    expect(issues).toEqual([
      {
        path: '/files/{$id}.json',
        name: 'files.{$id}.json',
        problem: 'has a param sharing its segment with other text: a pattern holds whole segments',
        outcome: 'skipped',
      },
    ])
    compiles(table)
  })
})

describe('tables under a base', () => {
  it('every pattern prefixed, an unnamed route’s key with it', () => {
    expect(underBase('', '/x')).toBe('/x')
    expect(underBase('/shop', '/')).toBe('/shop')
    expect(underBase('/shop', '/x')).toBe('/shop/x')
    expect(tableUnder('/app', { home: '/', '/about': '/about' })).toEqual({ home: '/app', '/app/about': '/app/about' })
    expect(tableUnder('', { home: '/' })).toEqual({ home: '/' })
  })
})
