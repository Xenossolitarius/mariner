import { describe, expect, it } from 'vitest'
import { pageRoutesOf, pageRoutesOfApp, pageTableOf, routeNotes } from './tables'
import type { HelmUsage } from './types'
import { routeWarnings } from './warnings'

// What the maps carry of the manifests' routes, and the build's warnings about them

const helm: HelmUsage = {
  tables: [
    {
      kind: 'vue-router',
      file: 'src/router.ts',
      base: 'shop/',
      routes: { home: '/', product: '/p/:id', '/about': '/about' },
      issues: [
        { path: '/files/file-:name', name: 'file', problem: 'has a param sharing its segment', outcome: 'skipped' },
      ],
    },
    { kind: 'defineRoutes', file: 'src/widgets.ts', routes: { home: '/elsewhere', cart: '/cart' } },
  ],
  unread: [{ file: 'src/router.ts', message: 'adds routes at run time (addRoute)' }],
}

describe('pageTableOf, pageRoutesOf: the tables an import map carries', () => {
  it("an app's named routes under each router's base (as the histories normalize it), the first name winning", () => {
    expect(pageTableOf(helm)).toEqual({ home: '/shop', product: '/shop/p/:id', cart: '/cart' })
    expect(pageTableOf(undefined)).toEqual({})
    expect(pageTableOf({ tables: [{ kind: 'defineRoutes', file: 'a.ts', routes: { '/x': '/x' } }] })).toEqual({})
  })

  it('every app with named routes, sorted; the others left out', () => {
    expect(
      pageRoutesOf([
        { name: 'zeta', helm },
        { name: 'alpha', helm: { tables: [{ kind: 'react-router', file: 'a.tsx', base: '/', routes: { a: '/' } }] } },
        { name: 'plain' },
      ]),
    ).toEqual({ alpha: { a: '/' }, zeta: { home: '/shop', product: '/shop/p/:id', cart: '/cart' } })
  })
})

describe('typed params: a route with its types beside its pattern', () => {
  const typed: HelmUsage = {
    tables: [
      {
        kind: 'defineRoutes',
        file: 'src/routes.ts',
        base: '/shop',
        routes: { home: '/', product: '/p/:id', '/unnamed/:n': '/unnamed/:n' },
        params: { product: { id: 'number' }, '/unnamed/:n': { n: ['a', 'b'] } },
      },
    ],
  }

  it('goes through the tables under their base, named and unnamed', () => {
    expect(pageTableOf(typed)).toEqual({
      home: '/shop',
      product: { path: '/shop/p/:id', params: { id: 'number' } },
    })
    expect(pageRoutesOfApp(typed)).toEqual([
      { route: 'home', pattern: '/shop' },
      { route: 'product', pattern: '/shop/p/:id', params: { id: 'number' } },
      { route: '/unnamed/:n', pattern: '/shop/unnamed/:n', params: { n: ['a', 'b'] } },
    ])
  })

  it("the page's notes: the patterns alone, which a Helm before the types reads, the types beside them when there are some", () => {
    expect(routeNotes(pageRoutesOf([{ name: 'shop', helm: typed }]))).toEqual({
      routes: { shop: { home: '/shop', product: '/shop/p/:id' } },
      params: { shop: { product: { id: 'number' } } },
    })
    expect(routeNotes({ shop: { home: '/' } })).toEqual({ routes: { shop: { home: '/' } }, params: undefined })
  })
})

describe('routeWarnings: what sail build says of an app’s routes', () => {
  it('helm-table for what it could not read, helm-pattern for what a pattern cannot say', () => {
    expect(routeWarnings({ helm })).toEqual([
      { code: 'helm-table', message: 'src/router.ts: adds routes at run time (addRoute)' },
      {
        code: 'helm-pattern',
        message:
          'src/router.ts: the vue-router route /files/file-:name (file) has a param sharing its segment: not registered, its URLs load the page',
      },
    ])
    expect(
      routeWarnings({
        helm: {
          tables: [
            {
              kind: 'react-router',
              file: 'a.tsx',
              routes: {},
              issues: [{ path: '/x/:id(\\d+)', problem: 'drops a RegExp', outcome: 'loosened' }],
            },
          ],
        },
      }),
    ).toEqual([
      {
        code: 'helm-pattern',
        message:
          'a.tsx: the react-router route /x/:id(\\d+) drops a RegExp: registered with a pattern that matches more',
      },
    ])
    expect(routeWarnings({})).toEqual([])
    expect(routeWarnings(null)).toEqual([])
  })
})
