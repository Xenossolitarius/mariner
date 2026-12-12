import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadParser, type Parser } from '../link/specifiers'
import { readModuleRoutes, TANSTACK_UNREAD, templateLinks } from './module-routes'
import { scanAppRoutes, vueScript } from './scan'

// What the build reads of an app's routes and links: temp apps on disk, read as `sail build` and `sail dev` do

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-helm-scan-')))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

let parser: Parser
beforeAll(async () => {
  parser = await loadParser()
})

/** An app of files (`navigator.ts` first): the scan of it */
const scan = async (app: string, files: Record<string, string>, extra: string[] = []) => {
  const dir = path.join(root, app)
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  return scanAppRoutes({
    root: dir,
    entry: path.join(dir, Object.keys(files)[0]),
    extra: extra.map((file) => path.join(dir, file)),
  })
}

describe('scanAppRoutes: vue-router', () => {
  it("reads createRouter's routes on Helm's history, one import away, normalized as the history registers them", async () => {
    const result = await scan('vue-app', {
      'navigator.ts': `
        import { createVueNavigator } from 'mariner-fe/navigator/vue'
        import { router } from './src/router'
        import App from './src/App.vue'
        export const navigator = createVueNavigator(App, { name: 'vue-app', setup: (app) => app.use(router) })
      `,
      'src/router.ts': `
        import { createRouter } from 'vue-router'
        import { createHelmHistory, elsewhereRoute } from 'mariner-fe/helm/vue-router'
        import { routes } from './routes'
        export const router = createRouter({
          history: createHelmHistory({ base: '/shop' }),
          routes: [...routes, { path: '/about', component: () => import('./About.vue') }, elsewhereRoute()],
        })
      `,
      'src/routes.ts': `
        const Home = {}
        export const routes = [
          { path: '/', name: 'home', component: Home },
          {
            path: '/products',
            component: Home,
            children: [
              { path: '', name: 'products', component: Home },
              { path: ':id(\\\\d+)', name: 'product', component: Home },
            ],
          },
          { path: '/files/file-:name', name: 'file', component: Home },
          { path: '/old', redirect: '/' },
        ] as const
      `,
      'src/App.vue': '<template><RouterView /></template>',
    })
    expect(result.helm).toEqual({
      tables: [
        {
          kind: 'vue-router',
          file: 'src/router.ts',
          base: '/shop',
          routes: {
            home: '/',
            '/products': '/products',
            products: '/products',
            product: '/products/:id',
            '/old': '/old',
            '/about': '/about',
          },
          issues: [
            expect.objectContaining({ path: '/products/:id(\\d+)', name: 'product', outcome: 'loosened' }),
            expect.objectContaining({ path: '/files/file-:name', name: 'file', outcome: 'skipped' }),
          ],
        },
      ],
    })
    // The history's default: the table as the router declares it (the history puts it under its base)
    expect(result.defaults).toEqual({ 'vue-router': { routes: result.helm!.tables[0].routes } })
    expect(result.helm?.links).toBeUndefined()
    expect(result.files.map((file) => path.relative(path.join(root, 'vue-app'), file)).sort()).toEqual([
      'navigator.ts',
      path.join('src', 'App.vue'),
      path.join('src', 'router.ts'),
      path.join('src', 'routes.ts'),
    ])
  })

  it('says what it cannot read: a computed list, addRoute, a history no createRouter uses', async () => {
    const result = await scan('vue-unread', {
      'navigator.ts': `
        import { createRouter } from 'vue-router'
        import { createHelmHistory } from 'mariner-fe/helm/vue-router'
        const routes = makeRoutes()
        export const router = createRouter({ history: createHelmHistory(), routes })
        router.addRoute({ path: '/late', name: 'late', component: {} })
        export const spare = createHelmHistory({ app: 'other' })
        export const navigator = {}
      `,
    })
    expect(result.helm?.tables).toEqual([])
    expect(result.helm?.unread?.map((entry) => entry.file)).toEqual(['navigator.ts', 'navigator.ts', 'navigator.ts'])
    expect(result.helm?.unread?.map((entry) => entry.message)).toEqual([
      expect.stringContaining('addRoute'),
      expect.stringContaining('no createRouter({ history, routes }) in this module uses it'),
      expect.stringContaining('createRouter’s routes are not a list the build can read'),
    ])
    expect(result.defaults).toEqual({})
  })

  it('a router on another history is not Helm’s: nothing read, nothing said', async () => {
    const result = await scan('vue-own-history', {
      'navigator.ts': `
        import { createRouter, createWebHistory } from 'vue-router'
        import { href } from 'mariner-fe/helm'
        export const router = createRouter({ history: createWebHistory(), routes: [{ path: '/', component: {} }] })
        export const link = href('shop:home')
      `,
    })
    expect(result.helm).toEqual({ tables: [], links: { targets: [{ to: 'shop:home', params: [] }] } })
  })
})

describe('scanAppRoutes: React Router', () => {
  it("a data router: createHelmRouter's routes and basename (ids as names, an index at its parent's path)", async () => {
    const result = await scan('react-data', {
      'navigator.tsx': `
        import { createHelmRouter, elsewhereRoute } from 'mariner-fe/helm/react-router'
        export const router = createHelmRouter(
          [
            {
              path: '/',
              id: 'root',
              element: <div />,
              children: [
                { index: true, id: 'home', element: <div /> },
                { path: 'items/:id', id: 'item', loader: () => null },
                { path: 'files/*', id: 'files' },
              ],
            },
            elsewhereRoute(),
          ],
          { basename: '/react' },
        )
      `,
    })
    expect(result.helm).toEqual({
      tables: [
        {
          kind: 'react-router',
          file: 'navigator.tsx',
          base: '/react',
          routes: { root: '/', home: '/', item: '/items/:id', files: '/files/:splat*' },
        },
      ],
    })
    // A data router registers its array itself: no history defaults
    expect(result.defaults).toEqual({})
  })

  it('a data router from createRoutesFromElements(<Route>…)', async () => {
    const result = await scan('react-elements', {
      'navigator.tsx': `
        import { createRoutesFromElements, Route } from 'react-router'
        import { createHelmRouter } from 'mariner-fe/helm/react-router'
        export const router = createHelmRouter(
          createRoutesFromElements(
            <Route path="/" id="root">
              <Route path="about" id="about" />
            </Route>,
          ),
        )
      `,
    })
    expect(result.helm?.tables).toEqual([
      { kind: 'react-router', file: 'navigator.tsx', routes: { root: '/', about: '/about' } },
    ])
  })

  it("declarative: the <Route>s of the module that makes createHelmHistory(), the history's defaults", async () => {
    const result = await scan('react-declarative', {
      'navigator.tsx': `
        import { Routes, Route, unstable_HistoryRouter as HistoryRouter } from 'react-router'
        import { createHelmHistory, elsewhereRoute } from 'mariner-fe/helm/react-router'
        const history = createHelmHistory()
        export const App = () => (
          <HistoryRouter history={history} basename="/shop">
            <Routes>
              <Route path="/" id="home" element={<div />} />
              <Route path="/p/:id" id="product" element={<div />} />
              <Route path="/legacy" element={<Routes><Route path="x" /></Routes>} />
              <Route {...elsewhereRoute()} />
            </Routes>
          </HistoryRouter>
        )
      `,
    })
    expect(result.helm).toEqual({
      tables: [
        {
          kind: 'react-router',
          file: 'navigator.tsx',
          base: '/shop',
          routes: { home: '/', product: '/p/:id', '/legacy': '/legacy' },
        },
      ],
      unread: [{ file: 'navigator.tsx', message: expect.stringContaining('<Route path="/legacy"> renders <Route>s') }],
    })
    expect(result.defaults).toEqual({
      'react-router': { routes: { home: '/', product: '/p/:id', '/legacy': '/legacy' }, basename: '/shop' },
    })
  })
})

describe('scanAppRoutes: TanStack Router', () => {
  it("createHelmRouter's tree is the app's at run time: said once, no table, no defaults, its links read", async () => {
    const result = await scan('tanstack-app', {
      'navigator.tsx': `
        import { createRootRoute, createRoute } from '@tanstack/react-router'
        import { createHelmRouter } from 'mariner-fe/helm/tanstack-router'
        import { href } from 'mariner-fe/helm'
        const root = createRootRoute()
        const order = createRoute({ getParentRoute: () => root, path: '/orders/$orderId' })
        export const router = createHelmRouter({ routeTree: root.addChildren([order]) })
        export const other = createHelmRouter({ routeTree: root.addChildren([order]), basepath: '/b' })
        export const help = href('help:topic', { slug: 'returns' })
      `,
    })
    expect(result.helm).toEqual({
      tables: [],
      unread: [{ file: 'navigator.tsx', message: TANSTACK_UNREAD }],
      links: { targets: [{ to: 'help:topic', params: ['slug'] }] },
    })
    expect(result.defaults).toEqual({})
  })
})

describe('scanAppRoutes: defineRoutes and links', () => {
  it("defineRoutes()' table, its patterns checked as Helm compiles them", async () => {
    const result = await scan('define-app', {
      'navigator.ts': `
        import { defineRoutes, forApp } from 'mariner-fe/helm'
        export const routes = defineRoutes({ home: '/', product: '/shop/:id', bad: '/x(.*)' })
        export const more = forApp('define-app').defineRoutes({ cart: \`/cart\` })
      `,
    })
    expect(result.helm).toEqual({
      tables: [
        {
          kind: 'defineRoutes',
          file: 'navigator.ts',
          routes: { home: '/', product: '/shop/:id' },
          issues: [
            {
              path: '/x(.*)',
              name: 'bad',
              problem: expect.stringContaining('has a segment Helm does not read'),
              outcome: 'skipped',
            },
          ],
        },
        { kind: 'defineRoutes', file: 'navigator.ts', routes: { cart: '/cart' } },
      ],
    })
  })

  it("a route's object form: its path, and its params' types in writing; a type it cannot read or Helm refuses said", async () => {
    const result = await scan('typed-app', {
      'navigator.ts': `
        import { defineRoutes } from 'mariner-fe/helm'
        import { VIEWS } from './src/views'
        const tabs = ['info', 'care'] as const
        export const routes = defineRoutes({
          home: '/shop',
          plain: { path: '/plain/:slug' },
          product: { path: '/shop/:id/:tab?', params: { id: Number, tab: tabs } },
          text: { path: '/text/:slug', params: { slug: String } },
          list: { path: '/list/:view', params: { view: VIEWS } },
          custom: { path: '/custom/:day', params: { day: (text) => new Date(text) } },
          typo: { path: '/typo/:id', params: { idd: Number } },
          rest: { path: '/rest/:path*', params: { path: Number } },
          computed: { path: '/x' + suffix },
        })
      `,
      'src/views.ts': "export const VIEWS = ['list', 'grid']",
    })
    expect(result.helm).toEqual({
      tables: [
        {
          kind: 'defineRoutes',
          file: 'navigator.ts',
          routes: {
            home: '/shop',
            plain: '/plain/:slug',
            product: '/shop/:id/:tab?',
            text: '/text/:slug',
            list: '/list/:view',
            custom: '/custom/:day',
          },
          // Any text is no type to record
          params: { product: { id: 'number', tab: ['info', 'care'] }, list: { view: ['list', 'grid'] } },
          issues: [
            {
              path: '/typo/:id',
              name: 'typo',
              problem: '"/typo/:id" takes no such type for the param idd',
              outcome: 'skipped',
            },
            {
              path: '/rest/:path*',
              name: 'rest',
              problem: '"/rest/:path*" takes no such type for the param path',
              outcome: 'skipped',
            },
          ],
        },
      ],
      unread: [
        {
          file: 'navigator.ts',
          message:
            'the type of day in the route custom of defineRoutes is not Number, String or a list of strings the build can read',
        },
        {
          file: 'navigator.ts',
          message: 'the route computed of defineRoutes has a pattern that is not a literal the build can read',
        },
      ],
    })
  })

  it('a Number of the module is not the type: what it names is read', async () => {
    const result = await scan('shadowed-app', {
      'navigator.ts': `
        import { defineRoutes } from 'mariner-fe/helm'
        const Number = ['one', 'two']
        export const routes = defineRoutes({ item: { path: '/:n', params: { n: Number } } })
      `,
    })
    expect(result.helm?.tables[0].params).toEqual({ item: { n: ['one', 'two'] } })
  })

  it("defineQuery()'s keys, every call's together, sorted; a key whose type it cannot read is any text, said", async () => {
    const result = await scan('query-app', {
      'navigator.ts': `
        import { defineQuery, forApp } from 'mariner-fe/helm'
        import './src/more'
        export const filters = defineQuery({ page: Number, color: ['red', 'blue'], q: String })
        export const other = forApp('query-app').defineQuery({ day: parse })
      `,
      'src/more.ts': `
        import { defineQuery } from 'mariner-fe/helm'
        export const sorting = defineQuery({ sort: ['price', 'name'] })
        export const computed = defineQuery(keys())
      `,
    })
    expect(result.helm).toEqual({
      tables: [],
      query: { color: ['red', 'blue'], day: 'string', page: 'number', q: 'string', sort: ['price', 'name'] },
      unread: [
        {
          file: 'navigator.ts',
          message: 'the type of the query key day is not Number, String or a list of strings the build can read',
        },
        { file: 'src/more.ts', message: 'defineQuery’s keys are not an object literal the build can read' },
      ],
    })
  })

  it("route handles: helm(key)'s href and navigate are links with their params; the handle alone and useHelm(key) without", async () => {
    const result = await scan('handles-app', {
      'navigator.ts': `
        import { helm, forApp } from 'mariner-fe/helm'
        import { useHelm } from 'mariner-fe/helm/vue'
        import { routes } from './src/routes'
        const order = helm('orders:order')
        export const toOrder = (id: string) => order.href({ id })
        export const go = () => order.navigate({ id: '1' }, { replace: true })
        export const shipping = helm('help:topic').href({ topic: 'shipping' })
        export const care = forApp('handles-app').helm('help:topic').navigate({ topic: 'care' })
        export const cart = helm('shop:cart').get()
        export const reading = () => useHelm('catalog:item', (item) => item?.params.id)
        export const own = () => useHelm(routes)
        const key = pick()
        export const unknown = helm(key).href({ id: '1' })
      `,
      'src/routes.ts':
        "import { defineRoutes } from 'mariner-fe/helm'\nexport const routes = defineRoutes({ home: '/' })",
    })
    expect(result.helm?.links).toEqual({
      targets: [
        { to: 'catalog:item', params: null },
        { to: 'help:topic', params: ['topic'] },
        { to: 'orders:order', params: ['id'] },
        { to: 'shop:cart', params: null },
      ],
      dynamic: 1,
    })
  })

  it('a route only named in one module, linked with its params in another: the link with params alone', async () => {
    const result = await scan('named-app', {
      'navigator.ts': `
        import { useHelm } from 'mariner-fe/helm/vue'
        import { toOrder } from './src/links'
        export const following = () => useHelm('orders:order', (order) => order?.params.id)
        export const watching = () => useHelm('orders:list')
        export { toOrder }
      `,
      'src/links.ts':
        "import { href } from 'mariner-fe/helm'\nexport const toOrder = href('orders:order', { id: '2' })",
    })
    expect(result.helm?.links).toEqual({
      targets: [
        { to: 'orders:list', params: null },
        // Its match read in the other module
        { to: 'orders:order', params: ['id'], reads: true },
      ],
    })
  })

  it("a link whose route's match the app reads says so: get, peek, subscribe, useHelm; a handle that only links does not", async () => {
    const result = await scan('reads-app', {
      'navigator.ts': `
        import { helm } from 'mariner-fe/helm'
        import { useHelm } from 'mariner-fe/helm/react'
        const order = helm('orders:order')
        export const a = [order.href({ id: 1 }), order.get()?.params.id]
        export const b = [helm('help:topic').href({ topic: 'a' }), helm('help:topic').peek()]
        export const c = [helm('shop:item').href({ id: 1 }), helm('shop:item').subscribe(() => {})]
        export const d = () => [helm('shop:sale').href({ id: 1 }), useHelm('shop:sale')]
        export const e = helm('shop:cart').href({ id: 1 })
      `,
    })
    expect(result.helm?.links?.targets).toEqual([
      { to: 'help:topic', params: ['topic'], reads: true },
      { to: 'orders:order', params: ['id'], reads: true },
      { to: 'shop:cart', params: ['id'] },
      { to: 'shop:item', params: ['id'], reads: true },
      { to: 'shop:sale', params: ['id'], reads: true },
    ])
  })

  it("the links by name: href, navigate, forApp's, useHelmNavigate's, HelmLink; a computed target counted", async () => {
    const result = await scan('links-app', {
      'navigator.tsx': `
        import { href, navigate, forApp } from 'mariner-fe/helm'
        import { HelmLink, useHelmNavigate } from 'mariner-fe/helm/react'
        const target = 'app3:cart'
        export const a = href('app3:product', { id: 1, color: 'red' })
        export const b = () => navigate('app2:home')
        export const c = (to: string) => navigate(to)
        export const d = () => navigate(target, { replace: true, params: { step: 2 } })
        export const e = forApp('links-app').href('app4:about')
        export const f = () => navigate((url) => url)
        export const g = () => navigate('/plain/url')
        export const Nav = () => {
          const go = useHelmNavigate()
          return (
            <nav onClick={() => go('app5:page', { params: { n: 1 } })}>
              <HelmLink to="app3:product" params={{ id: 2, color: 'blue' }}>One</HelmLink>
              <HelmLink to={target}>Cart</HelmLink>
              <HelmLink to={pick()}>Dynamic</HelmLink>
            </nav>
          )
        }
      `,
    })
    expect(result.helm?.tables).toEqual([])
    expect(result.helm?.unread).toBeUndefined()
    expect(result.helm?.links).toEqual({
      targets: [
        { to: 'app2:home', params: [] },
        { to: 'app3:cart', params: [] },
        { to: 'app3:cart', params: ['step'] },
        { to: 'app3:product', params: ['color', 'id'] },
        { to: 'app4:about', params: [] },
        { to: 'app5:page', params: ['n'] },
      ],
      dynamic: 2,
    })
  })

  it("Preact's and Svelte's bindings: a Preact component's HelmLink and useHelm, a Svelte component's script", async () => {
    const result = await scan('bound-links', {
      'navigator.ts':
        "import App from './App.svelte'\nimport { Nav } from './Nav'\nexport const navigator = [App, Nav]",
      'Nav.tsx': `
        import { HelmLink, useHelm, useHelmNavigate } from 'mariner-fe/helm/preact'
        export const Nav = () => {
          const go = useHelmNavigate()
          const order = useHelm('orders:order')
          return <HelmLink to="help:topic" params={{ topic: 'care' }} onClick={() => go('app5:page')}>Care</HelmLink>
        }
      `,
      'App.svelte': `<script lang="ts">
  import { HelmLink, useHelm, useHelmNavigate } from 'mariner-fe/helm/svelte'
  const item = useHelm('catalog:item')
  const go = useHelmNavigate()
</script>

<button onclick={() => go('orders:list')}>Orders</button>
<HelmLink to="shop:cart">Cart</HelmLink>
`,
    })
    // A Svelte template's HelmLink tags are not read (its script's calls are)
    expect(result.helm?.links).toEqual({
      targets: [
        { to: 'app5:page', params: [] },
        { to: 'catalog:item', params: null },
        { to: 'help:topic', params: ['topic'] },
        { to: 'orders:order', params: null },
      ],
    })
  })

  it("Lit's bindings: the host first (useHelm(this, key), helmLink(this, to, { params }), a field's navigate)", async () => {
    const result = await scan('lit-links', {
      'navigator.ts': "import { Shop } from './Shop'\nexport const navigator = Shop",
      'Shop.ts': `
        import { html, LitElement } from 'lit'
        import { helmLink, useHelm, useHelmNavigate } from 'mariner-fe/helm/lit'
        export class Shop extends LitElement {
          #order = useHelm(this, 'orders:order')
          #go = useHelmNavigate(this)
          render() {
            const care = helmLink(this, 'help:topic', { params: { topic: 'care' } })
            const cart = helmLink(this, 'shop:cart')
            const unknown = helmLink(this, 'shop:item', options)
            return html\`<a href=\${care.href} @click=\${() => this.#go('app5:page')}>Care</a>\${cart.href}\${unknown.href}\`
          }
        }
      `,
    })
    expect(result.helm?.links).toEqual({
      targets: [
        { to: 'app5:page', params: [] },
        { to: 'help:topic', params: ['topic'] },
        { to: 'orders:order', params: null },
        { to: 'shop:cart', params: [] },
        // Options the build cannot read: the name checked, not the params
        { to: 'shop:item', params: null },
      ],
    })
  })

  it("a Vue component's links: its script's calls and its template's HelmLink tags", async () => {
    const result = await scan('vue-links', {
      'navigator.ts': "import App from './App.vue'\nexport const navigator = App",
      'App.vue': `
        <script setup lang="ts">
        import { HelmLink } from 'mariner-fe/helm/vue'
        import { href } from 'mariner-fe/helm'
        const url = href('app1:home')
        </script>
        <template>
          <HelmLink to="app3:product" :params="{ id: 1 }">Product</HelmLink>
          <helm-link :to="'app3:cart'">Cart</helm-link>
          <HelmLink :to="someName">Dynamic</HelmLink>
          <RouterLink to="/x">Not ours</RouterLink>
        </template>
      `,
    })
    expect(result.helm?.links).toEqual({
      targets: [
        { to: 'app1:home', params: [] },
        { to: 'app3:cart', params: [] },
        { to: 'app3:product', params: ['id'] },
      ],
      dynamic: 1,
    })
  })

  it('an app that never names Helm: nothing, and no defaults', async () => {
    const result = await scan('plain-app', {
      'navigator.js': "import { x } from './x.js'\nexport const navigator = x",
      'x.js': 'export const x = 1',
    })
    expect(result).toEqual({ defaults: {}, files: expect.any(Array) })
    expect(result.files).toHaveLength(2)
  })

  it('a module relative imports do not reach (the build saw it by an alias): read, and its history said', async () => {
    const result = await scan(
      'alias-app',
      {
        'navigator.ts': "import { router } from '@/router'\nexport const navigator = router",
        'src/router.ts': `
          import { createRouter } from 'vue-router'
          import { createHelmHistory } from 'mariner-fe/helm/vue-router'
          export const router = createRouter({ history: createHelmHistory(), routes: [{ path: '/', name: 'home', component: {} }] })
        `,
      },
      ['src/router.ts'],
    )
    expect(result.helm?.tables).toEqual([{ kind: 'vue-router', file: 'src/router.ts', routes: { home: '/' } }])
    expect(result.helm?.unread).toEqual([
      {
        file: 'src/router.ts',
        message: expect.stringContaining('is not reached by relative imports from the navigator'),
      },
    ])
    // Its history was made before it was read: no defaults from it
    expect(result.defaults).toEqual({})
  })

  it('a module that does not parse is said, not guessed', async () => {
    const result = await scan('broken-app', {
      'navigator.ts': "import { href } from 'mariner-fe/helm'\nexport const x = href('a:b'",
    })
    expect(result.helm?.unread).toEqual([{ file: 'navigator.ts', message: expect.stringContaining('does not parse') }])
  })
})

describe('the reader, one module at a time', () => {
  it('vueScript joins script and script setup, in the language they are in', () => {
    expect(
      vueScript('<script lang="ts">export default {}</script><script setup lang="ts">const a = 1</script>'),
    ).toEqual({ code: 'export default {}\nconst a = 1', language: 'ts' })
    expect(vueScript('<template><div /></template>')).toEqual({ code: '', language: 'jsx' })
  })

  it('a namespace import of Helm reads like the named ones', () => {
    const read = readModuleRoutes(
      parser,
      "import * as core from 'mariner-fe/helm'\ncore.defineRoutes({ a: '/a' })\ncore.href('x:y', { id })\ncore.helm('x:z').href({ page })",
      'ts',
    )
    expect(read?.tables).toEqual([{ kind: 'defineRoutes', value: { a: '/a' } }])
    expect(read?.links).toEqual([
      { to: 'x:y', params: ['id'] },
      { to: 'x:z', params: ['page'] },
    ])
  })

  it('params the build cannot read are null; a spread in them too', () => {
    const read = readModuleRoutes(
      parser,
      "import { href, navigate } from 'mariner-fe/helm'\nhref('x:y', params)\nhref('x:z', { ...rest })\nnavigate('x:w', options)",
      'ts',
    )
    expect(read?.links).toEqual([
      { to: 'x:y', params: null },
      { to: 'x:z', params: null },
      { to: 'x:w', params: null },
    ])
  })

  it('templateLinks without HelmLink imported reads nothing', () => {
    expect(templateLinks('<HelmLink to="a:b" />', [], parser)).toEqual({ links: [], dynamic: 0 })
  })
})
