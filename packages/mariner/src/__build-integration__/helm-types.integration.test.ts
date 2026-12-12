import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import type { BuildReport } from '../server/build/events'
import type { AppManifest } from '../server/build/manifest'
import type { CheckReport } from '../server/check/compare'
import type { createMarinerHandler, createMarinerRenderer } from '../server/index'

// What a route's params and an app's query keys hold, and the route lookup a server asks, through the built CLI and the
// built `mariner-fe/server` (`pnpm build` first), in a workspace of its own in a temp dir: shop-app types a param as a
// number and one as a list and owns two query keys; link-app links to its product and reads it, and owns a key of its
// own; plain-app uses no Helm. The manifests, the import map, MarinerRoutes type-checking a consumer, sail check and
// sail build as a type or a key changes, and GET /{rootBase}/_mariner/route. Removed after

const pkgDir = path.resolve(__dirname, '../..')
const repoRoot = path.resolve(pkgDir, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cdn'

let workspace: string
// As a user runs it: NODE_ENV unset (Vitest's `test` would be the builds' NODE_ENV), so Vite builds for production
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}
const sail = (args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { cwd: workspace, encoding: 'utf-8', timeout: 180_000, env: ENV })
const build = (args: string[]) => {
  const result = sail(['build', ...args, '--json'])
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  return JSON.parse(result.stdout) as BuildReport
}
const dist = (rootBase = ROOT_BASE) => path.join(workspace, 'dist', rootBase)
const manifestOf = (app: string, rootBase = ROOT_BASE) =>
  JSON.parse(fs.readFileSync(path.join(dist(rootBase), app, 'mariner-manifest.json'), 'utf-8')) as AppManifest
const helmWarnings = (report: BuildReport) =>
  report.apps.flatMap(({ name, warnings }) =>
    warnings.filter(({ code }) => code.startsWith('helm-')).map(({ code, message }) => `${name} ${code}: ${message}`),
  )

const shopApp = (id = 'Number') =>
  write(
    'shop-app/navigator.ts',
    `import { defineQuery, defineRoutes } from 'mariner-fe/helm'

export const routes = defineRoutes({
  list: '/shop',
  product: { path: '/shop/:id', params: { id: ${id} } },
  section: { path: '/shop/in/:view/:rest*', params: { view: ['grid', 'list'] } },
})
export const query = defineQuery({ color: ['red', 'blue'], page: Number })

export const navigator = {
  mount(target: Element) {
    const stop = routes.subscribe((match) => {
      target.textContent = match?.name === 'product' ? \`product \${match.params.id}\` : \`page \${query.get().page ?? 1}\`
    })
    return { update() {}, unmount: stop }
  },
}
`,
  )
const linkApp = (key = 'q') =>
  write(
    'link-app/navigator.ts',
    `import { defineQuery, helm } from 'mariner-fe/helm'

const product = helm('shop-app:product')
export const query = defineQuery({ ${key}: String })

export const navigator = {
  mount(target: Element) {
    target.setAttribute('data-product', product.href({ id: 42 }))
    const stop = product.subscribe((match) => (target.textContent = String(match?.params.id)))
    return { update() {}, unmount: stop }
  },
}
`,
  )

beforeAll(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-helm-types-')))
  write('package.json', '{ "name": "it-helm-types", "private": true, "type": "module" }\n')
  fs.mkdirSync(path.join(workspace, 'node_modules'))
  fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'), 'junction')
  fs.symlinkSync(
    fs.realpathSync(path.join(repoRoot, 'node_modules/typescript')),
    path.join(workspace, 'node_modules/typescript'),
    'junction',
  )
  for (const app of ['shop-app', 'link-app', 'plain-app']) {
    write(`${app}/mariner.config.js`, `export default { mariner: '${app}' }\n`)
  }
  shopApp()
  linkApp()
  write('plain-app/navigator.js', 'export const navigator = { mount() { return { update() {}, unmount() {} } } }\n')
  expect(helmWarnings(build(['--all', '--rootBase', ROOT_BASE, '--release', 'v1']))).toEqual([])
}, 240_000)

afterAll(() => {
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
})

describe('typed params and query keys in a build', () => {
  it("the manifests: the patterns as ever, the params' types beside them, the query keys, what a link was built against", () => {
    expect(manifestOf('shop-app').helm).toEqual({
      tables: [
        {
          kind: 'defineRoutes',
          file: 'navigator.ts',
          routes: { list: '/shop', product: '/shop/:id', section: '/shop/in/:view/:rest*' },
          params: { product: { id: 'number' }, section: { view: ['grid', 'list'] } },
        },
      ],
      query: { color: ['red', 'blue'], page: 'number' },
    })
    expect(manifestOf('link-app').helm).toEqual({
      tables: [],
      query: { q: 'string' },
      links: { targets: [{ to: 'shop-app:product', params: ['id'], reads: true, types: { id: 'number' } }] },
    })
    expect(manifestOf('plain-app')).not.toHaveProperty('helm')
  })

  it("importmap.js notes the patterns where every Helm reads them, the params' types apart", () => {
    const window: { __MARINER__?: { helm?: unknown } } = {}
    const src = `https://mfe.example.com/${ROOT_BASE}/importmap.js`
    vm.runInNewContext(fs.readFileSync(path.join(dist(), 'importmap.js'), 'utf-8'), {
      window,
      document: {
        currentScript: { src, nonce: '', parentNode: {}, after() {} },
        querySelector: () => null,
        createElement: () => ({ setAttribute() {} }),
        head: { appendChild() {} },
        baseURI: src,
        readyState: 'complete',
        addEventListener() {},
      },
      location: { href: 'https://www.example.com/', search: '' },
      URL,
      URLSearchParams,
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      console: { info() {}, warn() {} },
    })
    expect(JSON.parse(JSON.stringify(window.__MARINER__!.helm))).toEqual({
      routes: { 'shop-app': { list: '/shop', product: '/shop/:id', section: '/shop/in/:view/:rest*' } },
      params: { 'shop-app': { product: { id: 'number' }, section: { view: ['grid', 'list'] } } },
    })
  })

  it('MarinerRoutes: a number and a union, which a consumer type-checks against', () => {
    const options = {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      strict: true,
      skipLibCheck: true,
      lib: ['ES2022', 'DOM'],
      types: [],
    }
    write('tsconfig.json', JSON.stringify({ compilerOptions: options, include: ['*-app/**/*.ts'] }))
    const generated = sail(['generate', '--all'])
    expect(generated.status, `${generated.stdout}\n${generated.stderr}`).toBe(0)
    const types = fs.readFileSync(path.join(workspace, '.mariner/mariner.d.ts'), 'utf-8')
    expect(types).toContain("  'shop-app:product': { id: number }\n")
    expect(types).toMatch(/ {2}'shop-app:section': \{ view: (['"])grid\1 \| (['"])list\2; rest\?: string \}\n/)

    write(
      'consumer/use.ts',
      `import { helm } from 'mariner-fe/helm'

export const href: string = helm('shop-app:product').href({ id: 42 })
export const id: number | undefined = helm('shop-app:product').get()?.params.id
export const view: 'grid' | 'list' | undefined = helm('shop-app:section').get()?.params.view
// @ts-expect-error a number, not its text
helm('shop-app:product').href({ id: '42' })
// @ts-expect-error not in the list
helm('shop-app:section').href({ view: 'map' })
`,
    )
    write(
      'consumer/tsconfig.json',
      JSON.stringify({ compilerOptions: { ...options, noEmit: true }, files: ['../.mariner/mariner.d.ts', 'use.ts'] }),
    )
    const tsc = path.join(workspace, 'node_modules/typescript/bin/tsc')
    const checked = spawnSync(process.execPath, [tsc, '-p', 'consumer', '--pretty', 'false'], {
      cwd: workspace,
      encoding: 'utf-8',
      timeout: 120_000,
    })
    expect(checked.status, `${checked.stdout}${checked.stderr}`).toBe(0)
  })
})

describe('sail check and sail build', () => {
  const check = (rootBase: string) => {
    const result = sail(['check', '--rootBase', rootBase])
    return { status: result.status, output: `${result.stdout}${result.stderr}` }
  }
  const copyDist = (rootBase: string) => fs.cpSync(dist(), dist(rootBase), { recursive: true })

  it('passes: the routes, the query keys, the link', () => {
    const { status, output } = check(ROOT_BASE)
    expect(status, output).toBe(0)
    expect(output).toContain(
      'Helm: 3 routes of 2 apps and 3 query keys, no URL two apps claim, 1 link by name to routes there with their params',
    )
  })

  it('a param typed otherwise breaks the app that links to it and was built before (exit 1, helm-link)', () => {
    const ROOT = 'it-param'
    copyDist(ROOT)
    shopApp("['compass', 'lantern']")
    try {
      expect(helmWarnings(build(['-n', 'shop-app', '--rootBase', ROOT]))).toEqual([
        'shop-app helm-link: has id one of compass, lantern in /shop/:id (product), which was a number when link-app was built (sail check)',
      ])
    } finally {
      shopApp()
    }
    const { status, output } = check(ROOT)
    expect(status).toBe(1)
    expect(output).toContain(
      "link-app was built when shop-app:product's id was a number: it is one of compass, lantern in shop-app's /shop/:id",
    )
    // Built again against the new route, it fits (its code is the app's own to change: TypeScript says where)
    shopApp("['compass', 'lantern']")
    try {
      expect(helmWarnings(build(['-n', 'link-app', '--rootBase', ROOT]))).toEqual([])
    } finally {
      shopApp()
    }
    expect(check(ROOT).status).toBe(0)
  })

  it('two apps owning one query key is a problem (exit 1, helm-query)', () => {
    const ROOT = 'it-query'
    copyDist(ROOT)
    linkApp('page')
    try {
      expect(helmWarnings(build(['-n', 'link-app', '--rootBase', ROOT]))).toEqual([
        "link-app helm-query: owns the query key page, and so does shop-app: on a page with both, each changes the other's (sail check)",
      ])
    } finally {
      linkApp()
    }
    const { status, output } = check(ROOT)
    expect(status).toBe(1)
    expect(output).toContain(
      "link-app and shop-app both own the query key page: on a page with both, each changes the other's (what both need is a Lighthouse beacon)",
    )
    const json = JSON.parse(sail(['check', '--rootBase', ROOT, '--json']).stdout) as CheckReport
    expect(json.helm!.problems).toEqual([
      {
        kind: 'query-keys',
        versions: [
          { app: 'link-app', version: 'live', origin: 'dist' },
          { app: 'shop-app', version: 'live', origin: 'dist' },
        ],
        keys: ['page'],
      },
    ])
  })
})

describe('the route lookup of the built server', () => {
  const server = async () =>
    (await import(pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href)) as {
      createMarinerHandler: typeof createMarinerHandler
      createMarinerRenderer: typeof createMarinerRenderer
    }

  it('GET /{rootBase}/_mariner/route answers which app has a page at a URL, and none', async () => {
    const handler = (await server()).createMarinerHandler({ dist: path.join(workspace, 'dist'), rootBase: ROOT_BASE })
    const ask = async (url: string) => {
      const query = new URLSearchParams({ url, origin: 'https://mfe.example.com' })
      const response = await handler(new Request(`http://mariner.test/${ROOT_BASE}/_mariner/route?${query}`))
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      return response.json()
    }
    try {
      // The module a visitor of that URL runs: its release's hashed copy
      const { matches, ...rest } = (await ask('/shop/42?color=red')) as { matches: { src: string }[] }
      const { src } = matches[0]
      expect(src).toMatch(new RegExp(`^https://mfe\\.example\\.com/${ROOT_BASE}/shop-app/navigator-[\\w-]{8}\\.js$`))
      expect((await handler(new Request(src))).status).toBe(200)
      expect(matches).toEqual([
        { app: 'shop-app', name: 'product', pattern: '/shop/:id', params: { id: 42 }, release: 'v1', src },
      ])
      expect(rest).toEqual({ unread: [], head: `<link rel="modulepreload" href="${src}">`, cookies: [] })
      // A value the type refuses, and a path no app has: a 404 for the backend
      for (const url of ['/shop/abc', '/shop/in/map', '/nowhere']) {
        expect(await ask(url), url).toEqual({ matches: [], unread: [], head: '', cookies: [] })
      }
    } finally {
      handler.close()
    }
  })

  it('createMarinerRenderer().matchRoutes answers the same in process', async () => {
    const renderer = (await server()).createMarinerRenderer({
      dist: path.join(workspace, 'dist'),
      rootBase: ROOT_BASE,
    })
    try {
      const { matches } = await renderer.matchRoutes('/fr/shop/in/grid/a/b', { base: '/fr' })
      expect(matches).toEqual([
        expect.objectContaining({ app: 'shop-app', name: 'section', params: { view: 'grid', rest: 'a/b' } }),
      ])
      expect(matches[0].src).toMatch(new RegExp(`^/${ROOT_BASE}/shop-app/navigator-[\\w-]{8}\\.js$`))
      await expect(renderer.matchRoutes('shop/42')).rejects.toThrow(TypeError)
    } finally {
      renderer.close()
    }
  })
})
