import { describe, expect, it } from 'vitest'
import type { HelmLinkTarget, HelmTable, HelmUsage, HelmValueType } from '../helm/types'
import { type AppVersion, compareImports } from './compare'
import {
  checkHelm,
  equivalentPatterns,
  overlappingPatterns,
  ROUTE_PROBLEM,
  ROUTE_WARNING,
  routeCheckWarnings,
  withHelm,
} from './helm'

const table = (routes: Record<string, string>, extra: Partial<HelmTable> = {}): HelmTable => ({
  kind: 'defineRoutes',
  file: 'navigator.ts',
  routes,
  ...extra,
})

const version = (
  app: string,
  routes?: HelmTable[] | HelmUsage,
  links?: HelmLinkTarget[],
  extra: Partial<AppVersion> = {},
): AppVersion => ({
  app,
  version: 'live',
  origin: 'dist',
  exports: ['navigator'],
  ...((routes || links) && {
    helm: {
      ...(Array.isArray(routes) ? { tables: routes } : (routes ?? { tables: [] })),
      ...(links && { links: { targets: links } }),
    },
  }),
  ...extra,
})

const live = (app: string) => ({ app, version: 'live', origin: 'dist' })

describe('equivalentPatterns, overlappingPatterns', () => {
  it('the same paths: param names ignored, each run of params told by how many segments it takes', () => {
    expect(equivalentPatterns('/shop/:id', '/shop/:pid')).toBe(true)
    expect(equivalentPatterns('/shop/:id', '/shop/:id/')).toBe(true)
    expect(equivalentPatterns('/a%20b/:id', '/a b/:x')).toBe(true)
    expect(equivalentPatterns('/docs/:a/:b*', '/docs/:path+')).toBe(true)
    expect(equivalentPatterns('/docs/:a?/:b+', '/docs/:path+')).toBe(true)
    expect(equivalentPatterns('/:a*/:b*', '/:rest*')).toBe(true)
    expect(equivalentPatterns('/:a?/:b?', '/:rest*')).toBe(false)
    expect(equivalentPatterns('/shop/:id', '/shop/new')).toBe(false)
    expect(equivalentPatterns('/shop/:id?', '/shop/:id')).toBe(false)
    expect(equivalentPatterns('/:a/x', '/x/:a')).toBe(false)
  })

  it('an overlap: some path both match', () => {
    expect(overlappingPatterns('/shop/:id', '/shop/new')).toBe(true)
    expect(overlappingPatterns('/shop/:id?', '/shop')).toBe(true)
    expect(overlappingPatterns('/:rest*', '/anything/at/all')).toBe(true)
    expect(overlappingPatterns('/:a*/x/:b*', '/y/x')).toBe(true)
    expect(overlappingPatterns('/:a+/x', '/x')).toBe(false)
    expect(overlappingPatterns('/shop/:id', '/cart/:id')).toBe(false)
    expect(overlappingPatterns('/shop/:id', '/shop/:id/reviews')).toBe(false)
    expect(overlappingPatterns('/', '/:a?')).toBe(true)
    expect(overlappingPatterns('/', '/:a+')).toBe(false)
  })

  it('a typed param: the same paths only as one of its type, an overlap where some value fits both', () => {
    const id = { path: '/shop/:id', params: { id: 'number' as const } }
    const view = (...views: string[]) => ({ path: '/shop/:view', params: { view: views } })
    expect(equivalentPatterns(id, { path: '/shop/:pid/', params: { pid: 'number' } })).toBe(true)
    expect(equivalentPatterns(view('list', 'grid'), view('grid', 'list', 'grid'))).toBe(true)
    expect(equivalentPatterns(view('list', 'grid'), view('list'))).toBe(false)
    expect(equivalentPatterns(id, '/shop/:id')).toBe(false)
    expect(equivalentPatterns(id, { path: '/shop/:id?', params: { id: 'number' } })).toBe(false)

    expect(overlappingPatterns(id, '/shop/:id')).toBe(true)
    expect(overlappingPatterns(id, '/shop/42')).toBe(true)
    expect(overlappingPatterns(id, '/shop/new')).toBe(false)
    expect(overlappingPatterns(id, view('list', 'grid'))).toBe(false)
    expect(overlappingPatterns(view('list', '7'), id)).toBe(true)
    expect(overlappingPatterns(view('list', 'grid'), view('grid', 'map'))).toBe(true)
    expect(overlappingPatterns(view('list', 'grid'), view('map'))).toBe(false)
    expect(overlappingPatterns(view('list'), '/shop/list')).toBe(true)
    expect(overlappingPatterns(id, '/:rest*')).toBe(true)
    // Left out, it is no segment at all
    expect(overlappingPatterns({ path: '/shop/:id?', params: { id: 'number' } }, '/shop')).toBe(true)
  })
})

describe('checkHelm: patterns', () => {
  it('nothing to say when no version routes', () => {
    expect(checkHelm([version('app1'), version('app2')])).toBeNull()
  })

  it('two apps declaring one pattern, or an equivalent one, are a problem once per pair of versions', () => {
    const report = checkHelm([
      version('shop', [table({ product: '/shop/:id', home: '/shop' })]),
      version('deals', [table({ item: '/shop/:pid' })]),
      version('deals', [table({ item: '/shop/:pid' })], undefined, { version: 'canary r2' }),
      version('docs', [table({ page: '/docs/:a/:rest*' })]),
      version('wiki', [table({ '/docs/:path+': '/docs/:path+' })]),
    ])!
    expect(report.problems).toEqual([
      {
        kind: 'conflict',
        routes: [
          { ...live('deals'), version: 'canary r2', route: 'item', pattern: '/shop/:pid' },
          { ...live('shop'), route: 'product', pattern: '/shop/:id' },
        ],
      },
      {
        kind: 'conflict',
        routes: [
          { ...live('deals'), route: 'item', pattern: '/shop/:pid' },
          { ...live('shop'), route: 'product', pattern: '/shop/:id' },
        ],
      },
      {
        kind: 'conflict',
        routes: [
          { ...live('docs'), route: 'page', pattern: '/docs/:a/:rest*' },
          // A route with no name (its key a pattern) takes part
          { ...live('wiki'), route: '/docs/:path+', pattern: '/docs/:path+' },
        ],
      },
    ])
    expect(report).toMatchObject({ routes: 5, links: 0, warnings: [], dynamic: [] })
    expect(ROUTE_PROBLEM(report.problems[1])).toBe(
      "deals's route item (/shop/:pid) and shop's product (/shop/:id) match the same URLs: on a page with both, both apps render there",
    )
    expect(ROUTE_PROBLEM(report.problems[2])).toBe(
      "docs's route page (/docs/:a/:rest*) and wiki's /docs/:path+ match the same URLs: on a page with both, both apps render there",
    )
  })

  it("compares each pattern under its router's base, as the page matches it", () => {
    const vue = table({ home: '/', item: '/item/:id' }, { kind: 'vue-router', base: '/vr' })
    expect(checkHelm([version('vr-app', [vue]), version('other', [table({ start: '/vr' })])])!.problems).toEqual([
      {
        kind: 'conflict',
        routes: [
          { ...live('other'), route: 'start', pattern: '/vr' },
          { ...live('vr-app'), route: 'home', pattern: '/vr' },
        ],
      },
    ])
    // Each app under a base of its own: no URL two apps claim
    const react = table({ root: '/', order: '/orders/:id' }, { kind: 'react-router', base: '/rr' })
    expect(checkHelm([version('vr-app', [vue]), version('rr-app', [react])])).toMatchObject({
      problems: [],
      warnings: [],
      routes: 4,
    })
  })

  it('patterns that only overlap are a warning, once per pair of versions, with how many more', () => {
    const report = checkHelm([
      version('shop', [table({ product: '/shop/:id', reviews: '/shop/:id/reviews' })]),
      version('admin', [table({ create: '/shop/new', edit: '/shop/new/reviews', other: '/admin' })]),
    ])!
    expect(report.problems).toEqual([])
    expect(report.warnings).toEqual([
      {
        kind: 'overlap',
        routes: [
          { ...live('admin'), route: 'create', pattern: '/shop/new' },
          { ...live('shop'), route: 'product', pattern: '/shop/:id' },
        ],
        more: 1,
      },
    ])
    expect(ROUTE_WARNING(report.warnings[0])).toBe(
      "admin's route create (/shop/new) and shop's product (/shop/:id) both match some URLs (and 1 more of their routes): on a page with both, both apps render there",
    )
  })

  it("never compares an app's own versions, two deployed versions, or two releases only an override runs", () => {
    const routes = [table({ home: '/home' })]
    expect(
      checkHelm([
        version('app1', routes),
        version('app1', routes, undefined, { version: 'canary r2' }),
        version('app2', routes, undefined, { origin: 'deployed' }),
        version('app3', routes, undefined, { origin: 'deployed' }),
        version('app4', routes, undefined, { version: 'release r1' }),
        version('app5', routes, undefined, { version: 'release r1' }),
      ])!.problems.map((problem) =>
        problem.kind === 'conflict' ? problem.routes.map((route) => `${route.app} ${route.version}`).join(' + ') : '',
      ),
    ).toEqual([
      'app1 canary r2 + app2 live',
      'app1 canary r2 + app3 live',
      'app1 canary r2 + app4 release r1',
      'app1 canary r2 + app5 release r1',
      'app1 live + app2 live',
      'app1 live + app3 live',
      'app1 live + app4 release r1',
      'app1 live + app5 release r1',
      'app2 live + app4 release r1',
      'app2 live + app5 release r1',
      'app3 live + app4 release r1',
      'app3 live + app5 release r1',
    ])
  })
})

describe('checkHelm: typed params', () => {
  it('two apps on one URL by type: the same type a problem, any text beside it a warning, types apart nothing', () => {
    const byId = table({ product: '/shop/:id' }, { params: { product: { id: 'number' } } })
    const report = checkHelm([
      version('shop', [byId]),
      version('deals', [table({ item: '/shop/:n' }, { params: { item: { n: 'number' } } })]),
      version('wiki', [table({ page: '/shop/:slug' })]),
      version('views', [table({ view: '/shop/:view' }, { params: { view: { view: ['list', 'grid'] } } })]),
    ])!
    expect(report.problems.map(ROUTE_PROBLEM)).toEqual([
      "deals's route item (/shop/:n, n a number) and shop's product (/shop/:id, id a number) match the same URLs: on a page with both, both apps render there",
    ])
    expect(report.problems[0]).toMatchObject({ routes: [{ params: { n: 'number' } }, { params: { id: 'number' } }] })
    expect(report.warnings.map(ROUTE_WARNING)).toEqual([
      "deals's route item (/shop/:n, n a number) and wiki's page (/shop/:slug) both match some URLs: on a page with both, both apps render there",
      "shop's route product (/shop/:id, id a number) and wiki's page (/shop/:slug) both match some URLs: on a page with both, both apps render there",
      "views's route view (/shop/:view, view one of list, grid) and wiki's page (/shop/:slug) both match some URLs: on a page with both, both apps render there",
    ])
  })

  /** The problems of a link built when `id` held `was` (`id` given, or the match read) against one that holds `now` */
  const changed = (was: HelmValueType, now: HelmValueType, link: Partial<HelmLinkTarget> = {}) =>
    checkHelm([
      version('shop', [table({ product: '/shop/:id' }, now === 'string' ? {} : { params: { product: { id: now } } })]),
      version('orders', undefined, [{ to: 'shop:product', params: ['id'], types: { id: was }, ...link }]),
    ])!.problems

  it('a link built when a param held something else: a problem when a value it may give no longer fits', () => {
    expect(changed('string', 'number')).toEqual([
      {
        kind: 'param-type',
        from: live('orders'),
        to: 'shop:product',
        target: live('shop'),
        pattern: '/shop/:id',
        param: 'id',
        was: 'string',
        now: 'number',
      },
    ])
    expect(changed('string', 'number').map(ROUTE_PROBLEM)).toEqual([
      "orders was built when shop:product's id was any text: it is a number in shop's /shop/:id",
    ])
    expect(changed('number', ['1', '2'])).toHaveLength(1)
    expect(changed(['a', 'b'], ['a'])).toHaveLength(1)
    expect(changed(['a', 'b'], 'number')).toHaveLength(1)
    // Every value it may give still fits
    expect(changed('number', 'string')).toEqual([])
    expect(changed(['a'], ['b', 'a'])).toEqual([])
    expect(changed(['a', 'b'], 'string')).toEqual([])
    expect(changed(['1', '2'], 'number')).toEqual([])
    expect(changed('number', 'number')).toEqual([])
    expect(changed(['a', 'b'], ['b', 'a'])).toEqual([])
  })

  it('a match the app reads: a problem when a number becomes text or the reverse; a param it does not give is not', () => {
    expect(changed('number', 'string', { reads: true })).toHaveLength(1)
    expect(changed('number', 'string', { params: null })).toHaveLength(1)
    expect(changed(['1', '2'], 'number', { reads: true })).toHaveLength(1)
    expect(changed(['a', 'b'], 'string', { reads: true })).toEqual([])
    // Nothing given or read of the param
    expect(changed('string', 'number', { params: [] }).map(({ kind }) => kind)).toEqual(['missing-params'])
    // Built before the types were recorded, or a param the route no longer has
    expect(changed('string', 'number', { types: undefined })).toEqual([])
    expect(changed('string', 'number', { types: { gone: 'number' } })).toEqual([])
  })

  it('says a changed param once for an app, however many links it has to the route', () => {
    const types: HelmLinkTarget['types'] = { id: 'string', tab: 'string' }
    const report = checkHelm([
      version('shop', [table({ product: '/shop/:id/:tab?' }, { params: { product: { id: 'number' } } })]),
      version('orders', undefined, [
        { to: 'shop:product', params: ['id'], types },
        { to: 'shop:product', params: ['id', 'tab'], types },
      ]),
    ])!
    expect(report.problems).toHaveLength(1)
    expect(report.links).toBe(2)
  })
})

describe('checkHelm: query keys', () => {
  const query = { page: 'number' as const, color: ['red', 'blue'] }
  const both = { kind: 'query-keys', versions: [live('deals'), live('shop')] }

  it('one key in two apps a URL may show together is a problem; keys of their own are not', () => {
    const report = checkHelm([
      version('shop', { tables: [table({ list: '/shop' })], query }),
      version('deals', {
        tables: [table({ all: '/:rest*' })],
        query: { page: 'string', sort: 'string', color: 'string' },
      }),
      version('help', { tables: [table({ home: '/help' })], query: { q: 'string' } }),
    ])!
    expect(report.problems).toEqual([{ ...both, keys: ['page', 'color'] }])
    expect(report.queryKeys).toBe(6)
    expect(ROUTE_PROBLEM(report.problems[0])).toBe(
      "deals and shop both own the query keys page and color: on a page with both, each changes the other's (what both need is a Lighthouse beacon)",
    )
  })

  it('an app with no route reads its keys on any page; apps on URLs of their own share none', () => {
    const shop = version('shop', { tables: [table({ list: '/shop' })], query: { page: 'number' } })
    expect(checkHelm([shop, version('deals', { tables: [], query })])!.problems).toEqual([{ ...both, keys: ['page'] }])
    const apart = checkHelm([shop, version('deals', { tables: [table({ list: '/deals' })], query })])!
    expect([apart.problems, apart.warnings]).toEqual([[], []])
  })

  it('a warning when the build could not read the routes of one', () => {
    const unread = [{ file: 'navigator.ts', message: 'a computed table' }]
    const report = checkHelm([
      version('shop', { tables: [table({ list: '/shop' })], query }),
      version('deals', { tables: [], unread, query: { page: 'number' } }),
    ])!
    expect(report.problems).toEqual([])
    expect(report.warnings).toEqual([{ ...both, keys: ['page'] }])
    expect(ROUTE_WARNING(report.warnings[0])).toBe(
      'deals and shop both own the query key page (fine if no URL is a route of both: the build could not read all their routes)',
    )
  })
})

describe('checkHelm: links', () => {
  const vr = version('vr-app', [
    table({ home: '/', item: '/item/:id', files: '/files/:path*', docs: '/docs/:slug+/:page?' }, { base: '/vr' }),
  ])

  it('a link to a route with its required params passes; optional ones may be left out', () => {
    const report = checkHelm([
      vr,
      version('def-app', undefined, [
        { to: 'vr-app:item', params: ['id'] },
        { to: 'vr-app:home', params: [] },
        { to: 'vr-app:files', params: [] },
        { to: 'vr-app:docs', params: ['slug'] },
      ]),
    ])!
    expect(report).toMatchObject({ problems: [], warnings: [], routes: 4, links: 4 })
    expect(report.apps).toEqual([live('vr-app'), live('def-app')])
  })

  it('a link to an app not here, to a route its version does not have, or without a required param fails', () => {
    const report = checkHelm([
      vr,
      version('vr-app', [table({ home: '/' }, { base: '/vr' })], undefined, { version: 'canary r2' }),
      version('def-app', undefined, [
        { to: 'gone-app:home', params: [] },
        { to: 'vr-app:item', params: [] },
        { to: 'vr-app:docs', params: ['page'] },
        { to: 'vr-app:nope', params: null },
      ]),
    ])!
    expect(report.problems).toEqual([
      {
        kind: 'missing-params',
        from: live('def-app'),
        to: 'vr-app:docs',
        target: live('vr-app'),
        pattern: '/vr/docs/:slug+/:page?',
        params: ['slug'],
      },
      {
        kind: 'missing-params',
        from: live('def-app'),
        to: 'vr-app:item',
        target: live('vr-app'),
        pattern: '/vr/item/:id',
        params: ['id'],
      },
      { kind: 'no-app', from: live('def-app'), to: 'gone-app:home' },
      {
        kind: 'no-route',
        from: live('def-app'),
        to: 'vr-app:docs',
        target: { ...live('vr-app'), version: 'canary r2' },
      },
      {
        kind: 'no-route',
        from: live('def-app'),
        to: 'vr-app:item',
        target: { ...live('vr-app'), version: 'canary r2' },
      },
      {
        kind: 'no-route',
        from: live('def-app'),
        to: 'vr-app:nope',
        target: { ...live('vr-app'), version: 'canary r2' },
      },
      { kind: 'no-route', from: live('def-app'), to: 'vr-app:nope', target: live('vr-app') },
    ])
    expect(report.problems.map(ROUTE_PROBLEM)).toEqual([
      "def-app links to vr-app:docs without slug, which vr-app's /vr/docs/:slug+/:page? requires",
      "def-app links to vr-app:item without id, which vr-app's /vr/item/:id requires",
      'def-app links to gone-app:home, and no app gone-app is here (--against <url> checks a deployed one)',
      'def-app links to vr-app:docs, which vr-app (canary r2) does not have',
      'def-app links to vr-app:item, which vr-app (canary r2) does not have',
      'def-app links to vr-app:nope, which vr-app (canary r2) does not have',
      'def-app links to vr-app:nope, which vr-app does not have',
    ])
  })

  it('warns about a param no pattern has, and a route the build did not read in an app that has unread routes', () => {
    const report = checkHelm([
      version('vr-app', {
        tables: [table({ item: '/item/:id' })],
        unread: [{ file: 'navigator.ts', message: 'a route added at run time (addRoute)' }],
      }),
      version('def-app', undefined, [
        { to: 'vr-app:item', params: ['color', 'id'] },
        { to: 'vr-app:late', params: [] },
      ]),
    ])!
    expect(report.problems).toEqual([])
    expect(report.warnings).toEqual([
      {
        kind: 'extra-params',
        from: live('def-app'),
        to: 'vr-app:item',
        target: live('vr-app'),
        pattern: '/item/:id',
        params: ['color'],
      },
      { kind: 'unread-route', from: live('def-app'), to: 'vr-app:late', target: live('vr-app') },
    ])
    expect(report.warnings.map(ROUTE_WARNING)).toEqual([
      "def-app links to vr-app:item with color, which vr-app's /item/:id does not have: left out of the URL",
      'def-app links to vr-app:late, which vr-app does not declare where the build could read it (fine if it registers it at run time)',
    ])
  })

  it("an app's own links against its own version; a deployed app's links to an app not here say nothing", () => {
    const report = checkHelm([
      version('def-app', [table({ product: '/p/:id' })], [{ to: 'def-app:product', params: ['id'] }]),
      version('def-app', [table({ other: '/o' })], [{ to: 'def-app:other', params: [] }], {
        version: 'canary r2',
      }),
      version('old-app', undefined, [{ to: 'gone-app:home', params: [] }], { origin: 'deployed' }),
    ])!
    expect(report.problems).toEqual([])
    expect(report.links).toBe(3)
  })

  it('counts the versions whose link targets the build could not read', () => {
    const report = checkHelm([
      { ...version('def-app'), helm: { tables: [], links: { targets: [], dynamic: 2 } } },
      version('vr-app', [table({ home: '/' })]),
    ])!
    expect(report.dynamic).toEqual([live('def-app')])
  })
})

describe('withHelm, routeCheckWarnings', () => {
  it('a problem makes the check fail; warnings do not', () => {
    const base = compareImports([version('app1')])
    expect(withHelm(base, null)).toBe(base)
    const overlap = checkHelm([version('a', [table({ x: '/x/:id' })]), version('b', [table({ y: '/x/new' })])])
    expect(withHelm(base, overlap)).toMatchObject({ ok: true, helm: { warnings: [{ kind: 'overlap' }] } })
    const conflict = checkHelm([version('a', [table({ x: '/x' })]), version('b', [table({ y: '/x' })])])
    expect(withHelm(base, conflict).ok).toBe(false)
  })

  it("sail build: a conflict on the first app built and live; a link on the linking app, else on its target's", () => {
    const report = checkHelm([
      version('shop', [table({ product: '/shop/:id' })]),
      version('deals', [table({ item: '/shop/:pid' })]),
      version('def-app', undefined, [
        { to: 'shop:product', params: [] },
        { to: 'shop:gone', params: [] },
      ]),
    ])
    expect(routeCheckWarnings(report, new Set(['shop']))).toEqual([
      {
        app: 'shop',
        warning: {
          code: 'helm-conflict',
          message:
            "declares the route product (/shop/:id), and deals's item (/shop/:pid) matches the same URLs: on a page with both, both apps render there (sail check)",
        },
      },
      {
        app: 'shop',
        warning: {
          code: 'helm-link',
          message: "requires id in /shop/:id (product), which def-app's link to it does not give (sail check)",
        },
      },
      {
        app: 'shop',
        warning: { code: 'helm-link', message: 'has no route gone, which def-app links to (sail check)' },
      },
    ])
    expect(routeCheckWarnings(report, new Set(['def-app', 'deals'])).map(({ app, warning }) => [app, warning])).toEqual(
      [
        [
          'deals',
          {
            code: 'helm-conflict',
            message:
              "declares the route item (/shop/:pid), and shop's product (/shop/:id) matches the same URLs: on a page with both, both apps render there (sail check)",
          },
        ],
        [
          'def-app',
          {
            code: 'helm-link',
            message: "links to shop:product without id, which shop's /shop/:id requires (sail check)",
          },
        ],
        ['def-app', { code: 'helm-link', message: 'links to shop:gone, which shop does not have (sail check)' }],
      ],
    )
    expect(routeCheckWarnings(null, new Set(['shop']))).toEqual([])
  })

  it('sail build: a query key on the first app built and live; a changed param on the linking app, else the target', () => {
    const report = checkHelm([
      version('shop', {
        tables: [table({ product: '/shop/:id' }, { params: { product: { id: 'number' } } })],
        query: { page: 'number' },
      }),
      version('deals', { tables: [], query: { page: 'number' } }),
      version('orders', undefined, [{ to: 'shop:product', params: ['id'], types: { id: 'string' } }]),
    ])
    const shop = routeCheckWarnings(report, new Set(['shop']))
    expect(shop).toEqual([
      {
        app: 'shop',
        warning: {
          code: 'helm-link',
          message: 'has id a number in /shop/:id (product), which was any text when orders was built (sail check)',
        },
      },
      {
        app: 'shop',
        warning: {
          code: 'helm-query',
          message:
            "owns the query key page, and so does deals: on a page with both, each changes the other's (sail check)",
        },
      },
    ])
    expect(
      routeCheckWarnings(report, new Set(['orders', 'deals'])).map(({ app, warning }) => [app, warning.message]),
    ).toEqual([
      ['orders', "was built against shop:product with id any text: it is a number in shop's /shop/:id (sail check)"],
      [
        'deals',
        "owns the query key page, and so does shop: on a page with both, each changes the other's (sail check)",
      ],
    ])
  })
})
