import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import vm from 'node:vm'
import type { AppBuildReport, BuildReport } from '../server/build/events'
import type { AppManifest } from '../server/build/manifest'
import type { CheckReport } from '../server/check/compare'
import type { MarinerHandler, MarinerHandlerOptions } from '../server/serve/handler'
import type { ReleaseRecord } from '../server/releases/types'
import type { SharedPackageManifest } from '../server/shared/types'

// Helm through the built CLI (`pnpm build` first), in a workspace of its own in a temp dir (the package, the repo's
// TypeScript, Vue, React, vue-router 5.6.1 and React Router 8.5.3 linked in, the same installs the package's own
// copies resolve to): vr-app, vue-router on Helm's history (a route a pattern cannot say, and one added at run
// time); rr-app, a React Router data router; def-app, a `defineRoutes` table and links by name to the other two; js-app
// (JavaScript) never routes. A linked build, then an --import-map build; then sail check's route rules
// (broken copies of the dir, a kept release, --against a served dir), the build's warnings, and MarinerRoutes from
// sail generate type-checking a consumer. Removed after

const pkgDir = path.resolve(__dirname, '../..')
const repoRoot = path.resolve(pkgDir, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cdn'
const LINE = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8')).version.split('.')[0] as string
const CORE = `mariner-fe@${LINE}`
const ROUTING = ['vr-app', 'rr-app', 'def-app']

let workspace: string
let report: BuildReport
// As a user runs it: NODE_ENV unset (Vitest's `test` would be the builds' NODE_ENV), so Vite builds for production
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}
const link = (name: string, target: string) =>
  fs.symlinkSync(fs.realpathSync(target), path.join(workspace, 'node_modules', name), 'junction')
const sail = (args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { cwd: workspace, encoding: 'utf-8', timeout: 180_000, env: ENV })
/** The same, while this process answers HTTP (--against a server of the test) */
const sailAsync = async (args: string[]) => {
  try {
    const run = promisify(execFile)
    const { stdout, stderr } = await run(process.execPath, [cli, ...args], {
      cwd: workspace,
      encoding: 'utf-8',
      env: ENV,
    })
    return { status: 0, stdout, stderr }
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string }
    return { status: failed.code, stdout: failed.stdout, stderr: failed.stderr }
  }
}
const build = (args: string[]) => {
  const result = sail(['build', ...args, '--json'])
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  return JSON.parse(result.stdout) as BuildReport
}
const dist = (rootBase = ROOT_BASE) => path.join(workspace, 'dist', rootBase)
const read = (file: string, rootBase = ROOT_BASE) => fs.readFileSync(path.join(dist(rootBase), file), 'utf-8')
const manifestOf = (app: string, rootBase = ROOT_BASE) =>
  JSON.parse(read(`${app}/mariner-manifest.json`, rootBase)) as AppManifest
const coreManifest = (rootBase = ROOT_BASE) =>
  JSON.parse(read(`_shared/${CORE}/mariner-package.json`, rootBase)) as SharedPackageManifest
/** An app's code: its entry and every file its manifest lists */
const codeOf = (app: string, rootBase = ROOT_BASE) => {
  const manifest = manifestOf(app, rootBase)
  return [manifest.entry, ...manifest.files]
    .filter((file) => file.endsWith('.js'))
    .map((file) => read(path.posix.join(app, file), rootBase))
    .join('\n')
}

/** The apps a module's facade binds Helm to: `forApp("def-app")`, as minified (`e(\`def-app\`)`) */
const boundTo = (code: string) => {
  const aliases = [...code.matchAll(/import\s*\{[^}]*\bforApp(?:\s+as\s+(\w+))?[^}]*\}\s*from\s*"[^"]*\/helm[^"]*"/g)]
  const apps = aliases.flatMap(([, alias = 'forApp']) =>
    [...code.matchAll(new RegExp(`\\b${alias}\\(["\`]([^"\`]+)["\`]\\)`, 'g'))].map(([, app]) => app),
  )
  return [...new Set(apps)]
}

/** What a map script notes for the page, run as a page would load it from `src` */
const pageOf = (source: string, src: string) => {
  const inserted: { textContent?: string }[] = []
  const window: { __MARINER__?: { helm?: { routes?: Record<string, Record<string, string>> } } } = {}
  vm.runInNewContext(source, {
    window,
    document: {
      currentScript: { src, nonce: '', parentNode: {}, after: (node: object) => inserted.push(node) },
      querySelector: () => null,
      createElement: () => ({ setAttribute() {} }),
      head: { appendChild: (node: object) => inserted.push(node) },
      baseURI: src,
      readyState: 'complete',
      addEventListener: () => {},
    },
    location: { href: 'https://www.example.com/', search: '' },
    URL,
    URLSearchParams,
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    console: { info() {}, warn() {} },
  })
  return {
    imports: (JSON.parse(inserted[0].textContent!) as { imports: Record<string, string> }).imports,
    routes: window.__MARINER__?.helm?.routes,
  }
}

/**
 * def-app's navigator: a table, links by name to the other apps (a route handle and the href shortcut). Broken: a
 * route on vr-app's URLs, and the link to vr-app:item without its id (a cast: TypeScript would refuse it once
 * MarinerRoutes types it)
 */
const defApp = (broken = false) =>
  write(
    'def-app/navigator.ts',
    `import { defineRoutes, helm, href, navigate } from 'mariner-fe/helm'

export const routes = defineRoutes({ home: '/def', product: '/def/p/:id'${broken ? ", clash: '/vr/item/:pid'" : ''} })

const order = helm('rr-app:order')
export const go = (to: string) => navigate(to)
export const toOrder = () => order.navigate({ id: '7' })

export const navigator = {
  mount(target: Element) {
    target.setAttribute('data-item', href('vr-app:item', ${broken ? '{} as never' : "{ id: '1' }"}))
    const stop = routes.subscribe(() => {})
    return { update() {}, unmount: stop }
  },
}
`,
  )

/** The apps' named routes under each router's base, as the maps carry them */
const PAGE_ROUTES = {
  'def-app': { home: '/def', product: '/def/p/:id' },
  'rr-app': { root: '/rr', order: '/rr/orders/:id' },
  'vr-app': { home: '/vr', item: '/vr/item/:id' },
}

beforeAll(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-helm-')))
  write('package.json', '{ "name": "it-helm", "private": true, "type": "module" }\n')
  fs.mkdirSync(path.join(workspace, 'node_modules'))
  fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'), 'junction')
  link('typescript', path.join(repoRoot, 'node_modules/typescript'))
  for (const name of ['vue', 'react', 'react-dom', 'vue-router', 'react-router']) {
    link(name, path.join(pkgDir, 'node_modules', name))
  }
  for (const app of [...ROUTING, 'js-app']) write(`${app}/mariner.config.js`, `export default { mariner: '${app}' }\n`)
  write(
    'vr-app/navigator.ts',
    `import { createApp, h } from 'vue'
import { createRouter, RouterView } from 'vue-router'
import { createHelmHistory, elsewhereRoute } from 'mariner-fe/helm/vue-router'

const Page = { render: () => h('p', 'page') }

export const router = createRouter({
  history: createHelmHistory({ base: '/vr' }),
  routes: [
    { path: '/', name: 'home', component: Page },
    { path: '/item/:id', name: 'item', component: Page },
    { path: '/files/file-:name', name: 'file', component: Page },
    elsewhereRoute(),
  ],
})
router.addRoute({ path: '/late', name: 'late', component: Page })

export const navigator = {
  mount(target: Element) {
    const app = createApp({ render: () => h(RouterView) })
    app.use(router)
    app.mount(target)
    return { update() {}, unmount: () => app.unmount() }
  },
}
`,
  )
  write(
    'rr-app/navigator.ts',
    `import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'
import { createHelmRouter, elsewhereRoute } from 'mariner-fe/helm/react-router'

const page = (text: string) => createElement('p', null, text)

export const router = createHelmRouter(
  [
    { path: '/', id: 'root', element: page('root'), children: [{ path: 'orders/:id', id: 'order', element: page('order') }] },
    elsewhereRoute(),
  ],
  { basename: '/rr' },
)

export const navigator = {
  mount(target: Element) {
    const root = createRoot(target)
    root.render(createElement(RouterProvider, { router }))
    return { update() {}, unmount: () => root.unmount() }
  },
}
`,
  )
  defApp()
  write(
    'js-app/navigator.js',
    "export const navigator = { mount(target) { target.textContent = 'plain'; return { update() {}, unmount() {} } } }\n",
  )
  report = build(['--all', '--rootBase', ROOT_BASE])
}, 240_000)

afterAll(() => {
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
})

describe('Helm in a build', () => {
  it(`builds the core into _shared/${CORE}/ with Lighthouse's (production, pinned), importing it: one graph`, () => {
    const pkg = coreManifest()
    expect(Object.keys(pkg.entries).sort()).toEqual(['mariner-fe/helm', 'mariner-fe/lighthouse'])
    const file = pkg.entries['mariner-fe/helm']
    expect(file).toMatch(new RegExp(`^${CORE}/helm-[\\w-]{8}\\.js$`))
    const core = read(`_shared/${file}`)
    expect(core).not.toContain('process.env')
    expect(core).toContain('Symbol.for(`mariner.helm`)')
    // Lighthouse is not in Helm's module: it imports the module that holds Lighthouse's code
    expect(core).not.toContain('Symbol.for(`mariner.lighthouse`)')
    const imported = [...core.matchAll(/from\s*"([^"]+)"/g)].map(([, url]) => url)
    const lighthouse = imported.map((url) => read(`_shared/${CORE}/${path.posix.basename(url)}`))
    expect(lighthouse.some((code) => code.includes('Symbol.for(`mariner.lighthouse`)'))).toBe(true)
    // Pinned: no pointer, and each routing app's code imports the hashed module
    expect(fs.existsSync(path.join(dist(), `_shared/${CORE}/helm.js`))).toBe(false)
    const hashed = `/${ROOT_BASE}/_shared/${file}`
    for (const app of ROUTING) {
      expect(codeOf(app), app).toContain(hashed)
      expect(manifestOf(app).pins).toMatchObject({ [`/${ROOT_BASE}/_shared/${CORE}/helm.js`]: hashed })
      // React Router's history reads the server's hydration data (`serverValue`) from Lighthouse's pinned module: the
      // one Helm's core imports, one graph
      expect(manifestOf(app).shared[CORE].specifiers, app).toEqual(
        app === 'rr-app' ? ['mariner-fe/helm', 'mariner-fe/lighthouse'] : ['mariner-fe/helm'],
      )
      if (app === 'rr-app') {
        expect(manifestOf(app).pins).toMatchObject({
          [`/${ROOT_BASE}/_shared/${CORE}/lighthouse.js`]: `/${ROOT_BASE}/_shared/${pkg.entries['mariner-fe/lighthouse']}`,
        })
        expect(imported.map((url) => path.posix.basename(url))).toContain(
          path.posix.basename(pkg.entries['mariner-fe/lighthouse']!),
        )
      }
    }
    expect(codeOf('js-app')).not.toContain('_shared')
    expect(manifestOf('js-app').shared).toEqual({})
  })

  it("gives each app its own module: the facade bound to its name, the histories' defaults from its source", () => {
    expect(boundTo(codeOf('def-app'))).toEqual(['def-app'])
    // vue-router: the app and the table read from createRouter({ routes }), under the history's own base option
    expect(codeOf('vr-app')).toMatch(
      /\{\s*app:\s*["`]vr-app["`],\s*routes:\s*\{\s*home:\s*["`]\/["`],\s*item:\s*["`]\/item\/:id["`]\s*\}\s*\}/,
    )
    // A data router registers its own array: only the app
    expect(codeOf('rr-app')).toMatch(/\{\s*app:\s*["`]rr-app["`]\s*\}/)
    expect(codeOf('rr-app')).not.toMatch(/routes:\s*\{\s*root:/)
  })

  it("records each app's routes and links in its manifest and release; an app that never routes, nothing", () => {
    expect(manifestOf('vr-app').helm).toEqual({
      tables: [
        {
          kind: 'vue-router',
          file: 'navigator.ts',
          base: '/vr',
          routes: { home: '/', item: '/item/:id' },
          issues: [expect.objectContaining({ path: '/files/file-:name', name: 'file', outcome: 'skipped' })],
        },
      ],
      unread: [{ file: 'navigator.ts', message: expect.stringContaining('addRoute') }],
    })
    expect(manifestOf('rr-app').helm).toEqual({
      tables: [
        { kind: 'react-router', file: 'navigator.ts', base: '/rr', routes: { root: '/', order: '/orders/:id' } },
      ],
    })
    expect(manifestOf('def-app').helm).toEqual({
      tables: [{ kind: 'defineRoutes', file: 'navigator.ts', routes: { home: '/def', product: '/def/p/:id' } }],
      links: {
        targets: [
          { to: 'rr-app:order', params: ['id'], types: { id: 'string' } },
          { to: 'vr-app:item', params: ['id'], types: { id: 'string' } },
        ],
        dynamic: 1,
      },
    })
    expect(manifestOf('vr-app').helm).not.toHaveProperty('links')
    expect(manifestOf('js-app')).not.toHaveProperty('helm')

    for (const app of ROUTING) {
      const record = JSON.parse(read(`_releases/${app}/${manifestOf(app).release!.id}/release.json`)) as ReleaseRecord
      expect(record.manifest.helm, app).toEqual(manifestOf(app).helm)
    }
  })

  it('warns about what it could not read (helm-table) and a route a pattern cannot say (helm-pattern)', () => {
    const warnings = (app: string) => report.apps.find((built: AppBuildReport) => built.name === app)!.warnings
    expect(warnings('vr-app')).toEqual(
      expect.arrayContaining([
        { code: 'helm-table', message: expect.stringMatching(/^navigator\.ts: .*addRoute/) },
        {
          code: 'helm-pattern',
          message: expect.stringMatching(
            /^navigator\.ts: the vue-router route \/files\/file-:name \(file\) .*: not registered, its URLs load the page$/,
          ),
        },
      ]),
    )
    for (const app of ['rr-app', 'def-app', 'js-app']) {
      expect(
        warnings(app).filter((warning) => warning.code.startsWith('route-')),
        app,
      ).toEqual([])
    }
  })

  it("importmap.js (names only) maps mariner-fe/helm and notes the apps' routes; sail link keeps both", () => {
    const file = coreManifest().entries['mariner-fe/helm']
    const src = `https://mfe.example.com/${ROOT_BASE}/importmap.js`
    const expected = (source: string) => {
      const page = pageOf(source, src)
      expect(page.imports['mariner-fe/helm']).toBe(`https://mfe.example.com/${ROOT_BASE}/_shared/${file}`)
      expect(page.imports['mariner-fe/lighthouse']).toBe(
        `https://mfe.example.com/${ROOT_BASE}/_shared/${coreManifest().entries['mariner-fe/lighthouse']}`,
      )
      expect(page.routes).toEqual(PAGE_ROUTES)
    }
    expected(read('importmap.js'))
    const linked = sail(['link', '--rootBase', ROOT_BASE])
    expect(linked.status, `${linked.stdout}\n${linked.stderr}`).toBe(0)
    expected(read('importmap.js'))
  })

  it("sail check passes: the apps' routes, no URL two apps claim, the links by name with their params", () => {
    const result = sail(['check', '--rootBase', ROOT_BASE])
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain(
      'Helm: 6 routes of 3 apps, no URL two apps claim, 2 links by name to routes there with their params',
    )
    const json = sail(['check', '--rootBase', ROOT_BASE, '--json'])
    expect(json.status).toBe(0)
    const helm = (JSON.parse(json.stdout) as CheckReport).helm!
    expect(helm).toMatchObject({ routes: 6, links: 2, problems: [], warnings: [] })
    expect(helm.apps.map((app) => app.app)).toEqual(['def-app', 'rr-app', 'vr-app'])
    expect(helm.dynamic).toEqual([{ app: 'def-app', version: 'live', origin: 'dist' }])
  })
})

describe('Helm in an --import-map build', () => {
  const ROOT = 'it-map'
  const mapOf = () =>
    JSON.parse(read('importmap.json', ROOT)) as { imports: Record<string, string>; integrity: Record<string, string> }

  it("the core's pointer, its map entry with its integrity, the routes in importmap.js", () => {
    build(['--all', '--import-map', '--rootBase', ROOT])
    const file = coreManifest(ROOT).entries['mariner-fe/helm']
    expect(read(`_shared/${CORE}/helm.js`, ROOT)).toContain(`export * from "./${path.posix.basename(file)}"`)
    const map = mapOf()
    const stable = `/${ROOT}/_shared/${CORE}/helm.js`
    expect(map.imports[stable]).toBe(`/${ROOT}/_shared/${file}`)
    expect(map.imports['mariner-fe/helm']).toBe(`/${ROOT}/_shared/${file}`)
    expect(map.integrity[map.imports['mariner-fe/helm']]).toMatch(/^sha384-/)
    expect(codeOf('def-app', ROOT)).toContain(`"${stable}"`)
    expect(boundTo(codeOf('def-app', ROOT))).toEqual(['def-app'])
    expect(pageOf(read('importmap.js', ROOT), `https://mfe.example.com/${ROOT}/importmap.js`).routes).toEqual(
      PAGE_ROUTES,
    )
  })

  it('sail map keeps mariner-fe/helm and the routes in the map it rewrites', () => {
    const mapped = sail(['map', '--rootBase', ROOT])
    expect(mapped.status, `${mapped.stdout}\n${mapped.stderr}`).toBe(0)
    const map = mapOf()
    expect(map.imports['mariner-fe/helm']).toBe(`/${ROOT}/_shared/${coreManifest(ROOT).entries['mariner-fe/helm']}`)
    expect(map.integrity[map.imports['mariner-fe/helm']]).toMatch(/^sha384-/)
    expect(pageOf(read('importmap.js', ROOT), `https://mfe.example.com/${ROOT}/importmap.js`).routes).toEqual(
      PAGE_ROUTES,
    )
  })
})

describe("sail check and sail build: the apps' routes", () => {
  const servers: http.Server[] = []
  afterAll(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
    defApp()
  })

  const manifestFile = (rootBase: string, app: string) => path.join(dist(rootBase), app, 'mariner-manifest.json')
  const editManifest = (rootBase: string, app: string, edit: (manifest: AppManifest) => void) => {
    const manifest = manifestOf(app, rootBase)
    edit(manifest)
    fs.writeFileSync(manifestFile(rootBase, app), JSON.stringify(manifest, null, 2))
  }
  const copyDist = (rootBase: string) => fs.cpSync(dist(), dist(rootBase), { recursive: true })
  const checkJson = (args: string[]) => {
    const result = sail(['check', ...args, '--json'])
    return { status: result.status, report: JSON.parse(result.stdout) as CheckReport }
  }

  /** The served dir (`createMarinerHandler`, as `sail serve`), with or without its release index */
  const serve = async (releaseIndex: boolean) => {
    const { createMarinerHandler, toNodeListener } = (await import(
      pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href
    )) as {
      createMarinerHandler: (options: MarinerHandlerOptions) => MarinerHandler
      toNodeListener: (handler: MarinerHandler) => http.RequestListener
    }
    const handler = createMarinerHandler({ dist: path.join(workspace, 'dist'), rootBase: ROOT_BASE, releaseIndex })
    const server = http.createServer(toNodeListener(handler))
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/${ROOT_BASE}`
  }

  it('a broken copy fails (exit 1): two apps on one URL, a link to a route that is gone, one without its param', () => {
    const ROOT = 'it-broken'
    copyDist(ROOT)
    // rr-app dropped its order route; def-app took vr-app's URLs and links to vr-app:item without its id
    editManifest(ROOT, 'rr-app', (manifest) => {
      delete manifest.helm!.tables[0].routes.order
    })
    editManifest(ROOT, 'def-app', (manifest) => {
      manifest.helm!.tables[0].routes.clash = '/vr/item/:pid'
      manifest.helm!.links!.targets = manifest.helm!.links!.targets.map((target) =>
        target.to === 'vr-app:item' ? { ...target, params: [] } : target,
      )
    })

    const result = sail(['check', '--rootBase', ROOT])
    expect(result.status).toBe(1)
    const output = `${result.stdout}${result.stderr}`
    expect(output).toContain(
      "def-app's route clash (/vr/item/:pid) and vr-app's item (/vr/item/:id) match the same URLs: on a page with both, both apps render there",
    )
    expect(output).toContain('def-app links to rr-app:order, which rr-app does not have')
    expect(output).toContain("def-app links to vr-app:item without id, which vr-app's /vr/item/:id requires")
    expect(output).toContain('1 route conflict')
    expect(output).toContain('2 broken route links')

    const { status, report } = checkJson(['--rootBase', ROOT])
    expect(status).toBe(1)
    expect(report.ok).toBe(false)
    expect(report.helm!.problems.map((problem) => problem.kind)).toEqual(['conflict', 'missing-params', 'no-route'])
    expect(report.helm!.problems[1]).toEqual({
      kind: 'missing-params',
      from: { app: 'def-app', version: 'live', origin: 'dist' },
      to: 'vr-app:item',
      target: { app: 'vr-app', version: 'live', origin: 'dist' },
      pattern: '/vr/item/:id',
      params: ['id'],
    })
  })

  it('sail build warns helm-conflict and helm-link for the apps it builds', () => {
    const ROOT = 'it-warn'
    copyDist(ROOT)
    defApp(true)
    try {
      const built = build(['-n', 'def-app', '--rootBase', ROOT])
      const warnings = built.apps.find((app) => app.name === 'def-app')!.warnings
      expect(warnings.filter((warning) => warning.code.startsWith('helm-'))).toEqual([
        {
          code: 'helm-conflict',
          message:
            "declares the route clash (/vr/item/:pid), and vr-app's item (/vr/item/:id) matches the same URLs: on a page with both, both apps render there (sail check)",
        },
        {
          code: 'helm-link',
          message: "links to vr-app:item without id, which vr-app's /vr/item/:id requires (sail check)",
        },
      ])
    } finally {
      defApp()
    }
  })

  it('--all-releases finds a kept release that breaks; the live apps pass', () => {
    defApp(true)
    try {
      build(['-n', 'def-app', '--rootBase', ROOT_BASE, '--release', 'broken', '--no-promote'])
    } finally {
      defApp()
    }
    expect(sail(['check', '--rootBase', ROOT_BASE]).status).toBe(0)
    const { status, report } = checkJson(['--rootBase', ROOT_BASE, '--all-releases'])
    expect(status).toBe(1)
    expect(
      report.helm!.problems.map((problem) =>
        problem.kind === 'conflict'
          ? `conflict ${problem.routes.map((route) => `${route.app} ${route.version}`).join(' / ')}`
          : 'from' in problem
            ? `${problem.kind} ${problem.from.app} ${problem.from.version}`
            : problem.kind,
      ),
    ).toEqual(['conflict def-app release broken / vr-app live', 'missing-params def-app release broken'])
  })

  it('--against a served dir: an app built alone links to the deployed apps (both ways, the index or not)', async () => {
    const ROOT = 'it-solo'
    build(['-n', 'def-app', '--rootBase', ROOT])
    // Alone, its links name apps that are not there
    const alone = sail(['check', '--rootBase', ROOT])
    expect(alone.status).toBe(1)
    expect(`${alone.stdout}${alone.stderr}`).toContain(
      'def-app links to rr-app:order, and no app rr-app is here (--against <url> checks a deployed one)',
    )

    for (const releaseIndex of [true, false]) {
      const url = await serve(releaseIndex)
      const passing = await sailAsync(['check', '--rootBase', ROOT, '--against', url])
      expect(passing.status, `${passing.stdout}${passing.stderr}`).toBe(0)
      expect(passing.stdout).toContain('2 links by name to routes there with their params')
    }

    // What it would deploy over them, broken: the deployed vr-app is the one it conflicts with and links to
    editManifest(ROOT, 'def-app', (manifest) => {
      manifest.helm!.tables[0].routes.clash = '/vr/item/:pid'
      manifest.helm!.links!.targets = manifest.helm!.links!.targets.map((target) =>
        target.to === 'vr-app:item' ? { ...target, params: [] } : target,
      )
    })
    const url = await serve(true)
    const broken = await sailAsync(['check', '--rootBase', ROOT, '--against', url, '--json'])
    expect(broken.status).toBe(1)
    const report = JSON.parse(broken.stdout) as CheckReport
    expect(report.helm!.problems).toEqual([
      expect.objectContaining({
        kind: 'conflict',
        routes: [
          expect.objectContaining({ app: 'def-app', origin: 'dist', route: 'clash' }),
          expect.objectContaining({ app: 'vr-app', origin: 'deployed', route: 'item' }),
        ],
      }),
      expect.objectContaining({
        kind: 'missing-params',
        target: { app: 'vr-app', version: 'live', origin: 'deployed' },
      }),
    ])
  })
})

describe('MarinerRoutes: sail generate', () => {
  const tsconfig = (files: string[]) =>
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        lib: ['ES2022', 'DOM'],
        types: [],
      },
      files: ['../.mariner/mariner.d.ts', ...files],
    })
  const tsc = () =>
    spawnSync(
      process.execPath,
      [path.join(workspace, 'node_modules/typescript/bin/tsc'), '-p', 'consumer', '--pretty', 'false'],
      { cwd: workspace, encoding: 'utf-8', timeout: 120_000 },
    )

  it("writes every app's named routes with their params into .mariner/mariner.d.ts, the JavaScript app's types too", () => {
    // The TypeScript apps' declarations need a tsconfig (the nearest one up from each app)
    write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          skipLibCheck: true,
          lib: ['ES2022', 'DOM'],
        },
        include: ['*-app/**/*.ts'],
      }),
    )
    const generated = sail(['generate', '--all'])
    expect(generated.status, `${generated.stdout}\n${generated.stderr}`).toBe(0)
    expect(generated.stdout).toContain('6 routes in MarinerRoutes')
    const types = fs.readFileSync(path.join(workspace, '.mariner/mariner.d.ts'), 'utf-8')
    const block = types.slice(types.indexOf('interface MarinerRoutes {'))
    expect(block).toBe(
      [
        'interface MarinerRoutes {',
        '  /** /def */',
        "  'def-app:home': {}",
        '  /** /def/p/:id */',
        "  'def-app:product': { id: string }",
        '  /** /rr */',
        "  'rr-app:root': {}",
        '  /** /rr/orders/:id */',
        "  'rr-app:order': { id: string }",
        '  /** /vr */',
        "  'vr-app:home': {}",
        '  /** /vr/item/:id */',
        "  'vr-app:item': { id: string }",
        '}',
      ].join('\n') + (block.endsWith('\n') ? '\n' : ''),
    )
  })

  it("a consumer's href and navigate type-check with the right params, and fail without a required one", () => {
    write(
      'consumer/use.ts',
      `import { href, navigate } from 'mariner-fe/helm'

export const item: string = href('vr-app:item', { id: '1' })
export const home: string = href('def-app:home')
void navigate('rr-app:order', { params: { id: '7' } })
`,
    )
    write('consumer/tsconfig.json', tsconfig(['use.ts']))
    const passing = tsc()
    expect(passing.status, `${passing.stdout}${passing.stderr}`).toBe(0)

    write(
      'consumer/broken.ts',
      `import { href, navigate } from 'mariner-fe/helm'

export const item: string = href('vr-app:item')
void navigate('rr-app:order', { params: {} })
`,
    )
    write('consumer/tsconfig.json', tsconfig(['use.ts', 'broken.ts']))
    const failing = tsc()
    expect(failing.status).not.toBe(0)
    const errors = failing.stdout.split('\n').filter((line) => line.includes('error TS'))
    expect(
      errors.map((line) => line.slice(0, line.indexOf('('))),
      failing.stdout,
    ).toEqual(['consumer/broken.ts', 'consumer/broken.ts'])
  })
})
