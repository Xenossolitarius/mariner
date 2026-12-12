import { describe, it, expect, vi } from 'vitest'
import vm from 'node:vm'
import {
  appDirsOf,
  cargoModes,
  createFullImportMapScript,
  createNamesOnlyImportMapScript,
  inlineReleaseEntry,
  isNamesOnlyImportMap,
  islandNoteOf,
  islandRecordOf,
  lighthouseEntryOf,
  mapRoot,
  helmEntryOf,
  namesOnlyMapApps,
  OVERRIDES_MARKER,
  takesOverrides,
  withChosenReleases,
} from './names-only'
import { hasOverlay, overlayHistory } from './overlay'

/**
 * Runs an import map script as a page would: loaded from `src`, on a page at `href`. Resolves with the map
 * it inserted, what it kept for the tab, and what it logged
 */
const run = (
  source: string,
  options: {
    src?: string
    href?: string
    stored?: string
    nonce?: string
    metaNonce?: string
    /** es-module-shims' options on the page (`window.esmsInitOptions`) */
    esms?: { shimMode?: boolean }
    /** A `module-shim` or `importmap-shim` script on the page before this one */
    shimScript?: boolean
    /** The browser's Trusted Types (`window.trustedTypes`) */
    trustedTypes?: object
    /** What the page set in `window.__MARINER__` before the script */
    page?: object
  } = {},
) => {
  const href = options.href ?? 'https://www.example.com/page'
  const inserted: { type?: string; textContent?: string; nonce?: string }[] = []
  const storage = new Map<string, string>(options.stored ? [['mariner-releases', options.stored]] : [])
  const read = vi.fn((key: string) => storage.get(key) ?? null)
  const console = { info: vi.fn(), warn: vi.fn() }
  const window: {
    __MARINER__?: {
      releases?: Record<string, string>
      cargo?: Record<string, string>
      helm?: { base?: string; routes?: Record<string, Record<string, string>> }
      lighthouse?: {
        record?: boolean
        initial?: Record<string, unknown>
        actions?: Record<string, string[]>
        tasks?: Record<string, string[]>
      }
      island?: unknown
      dev?: Record<string, unknown>
    }
    esmsInitOptions?: object
  } = {
    ...(options.page ? { __MARINER__: options.page } : {}),
    ...(options.esms ? { esmsInitOptions: options.esms } : {}),
    ...(options.trustedTypes ? { trustedTypes: options.trustedTypes } : {}),
  }
  const listeners: string[] = []
  vm.runInNewContext(source, {
    window,
    document: {
      currentScript:
        options.src === undefined
          ? null
          : {
              src: options.src,
              nonce: options.nonce ?? '',
              parentNode: {},
              after: (node: object) => inserted.push(node),
            },
      // <meta property="csp-nonce" nonce="…">: the nonce property (the attribute is hidden once a policy applies)
      querySelector: (selector: string) => {
        if (selector.startsWith('meta') && options.metaNonce) {
          return { nonce: options.metaNonce, getAttribute: () => '', content: '' }
        }
        return selector.includes('module-shim') && options.shimScript ? {} : null
      },
      createElement: () => ({
        setAttribute(this: Record<string, string>, name: string, value: string) {
          this[name] = value
        },
      }),
      head: { appendChild: (node: object) => inserted.push(node) },
      baseURI: href,
      readyState: 'complete',
      addEventListener: (type: string) => listeners.push(type),
    },
    location: { href, search: new URL(href).search },
    URL,
    URLSearchParams,
    sessionStorage: {
      getItem: read,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    console,
  })
  const [map] = inserted
  return {
    map: JSON.parse(map.textContent!) as { imports: Record<string, string>; integrity?: Record<string, string> },
    type: map.type,
    nonce: map.nonce,
    storage,
    read,
    console,
    /** What it noted for the page: the release each app runs */
    releases: window.__MARINER__?.releases,
    /** And each app's cargo mode */
    cargo: window.__MARINER__?.cargo,
    /** Everything it noted for the page */
    page: window.__MARINER__,
    /** The events it listens to (the overlay's) */
    listeners,
  }
}

const SRC = 'https://mfe.example.com/cdn/importmap.js'
const releases = { app1: { v1: 'navigator-11111111.js', 'pr-123': 'navigator-pr123pr1.js' } }
const namesOnly = (chosen?: Record<string, string>) =>
  createNamesOnlyImportMapScript({ apps: ['app1', 'app2'], releases, chosen, fallback: '/cdn/' })
/** Without releases: overrides off (the default of a build) */
const closed = (chosen?: Record<string, string>) =>
  createNamesOnlyImportMapScript({ apps: ['app1', 'app2'], chosen, fallback: '/cdn/' })

describe('the names-only importmap.js', () => {
  it("maps navigator:<app> to each app's navigator.js, from its own URL (no pointers, no integrity)", () => {
    const { map, type } = run(namesOnly(), { src: SRC })
    expect(type).toBe('importmap')
    expect(map).toEqual({
      imports: {
        'navigator:app1': 'https://mfe.example.com/cdn/app1/navigator.js',
        'navigator:app2': 'https://mfe.example.com/cdn/app2/navigator.js',
      },
    })
    // Without currentScript (a module, run by hand): the dir's path on the page's origin
    expect(run(namesOnly()).map.imports['navigator:app1']).toBe('https://www.example.com/cdn/app1/navigator.js')
  })

  it('maps mariner-fe/lighthouse to the core the apps pin, next to the script, when the dir has one', () => {
    const source = createNamesOnlyImportMapScript({
      apps: ['app1'],
      lighthouse: '_shared/mariner-fe@2/lighthouse-Ab12Cd34.js',
      fallback: '/cdn/',
    })
    expect(run(source, { src: SRC }).map.imports).toEqual({
      'navigator:app1': 'https://mfe.example.com/cdn/app1/navigator.js',
      'mariner-fe/lighthouse': 'https://mfe.example.com/cdn/_shared/mariner-fe@2/lighthouse-Ab12Cd34.js',
    })
    // The apps it names are read as before (doctor, sail check)
    expect(namesOnlyMapApps(source)).toEqual(['app1'])
    expect(run(namesOnly(), { src: SRC }).map.imports).not.toHaveProperty('mariner-fe/lighthouse')
  })

  it("lighthouseEntryOf: the core's hashed module in the shared dir, the newest line of a merged dir; else null", () => {
    const core = (line: string) => ({
      name: 'mariner-fe',
      line,
      entries: { 'mariner-fe/lighthouse': `mariner-fe@${line}/lighthouse-${line}.js` },
    })
    const vue = { name: 'vue', line: '3', entries: { vue: 'vue@3/index-x.js' } }
    expect(lighthouseEntryOf([vue, core('2')])).toBe('mariner-fe@2/lighthouse-2.js')
    expect(lighthouseEntryOf([core('10'), core('2'), core('9')])).toBe('mariner-fe@10/lighthouse-10.js')
    expect(lighthouseEntryOf([vue])).toBeNull()
    // A build of mariner-fe without the core's entry (none is made, but a hand-made dir might have one)
    expect(lighthouseEntryOf([{ name: 'mariner-fe', line: '3', entries: {} }])).toBeNull()
  })

  it('maps mariner-fe/helm to the core the apps pin, as mariner-fe/lighthouse, when the dir has one', () => {
    const source = createNamesOnlyImportMapScript({
      apps: ['app1'],
      lighthouse: '_shared/mariner-fe@2/lighthouse-Ab12Cd34.js',
      helm: '_shared/mariner-fe@2/helm-Ef56Gh78.js',
      fallback: '/cdn/',
    })
    expect(run(source, { src: SRC }).map.imports).toEqual({
      'navigator:app1': 'https://mfe.example.com/cdn/app1/navigator.js',
      'mariner-fe/lighthouse': 'https://mfe.example.com/cdn/_shared/mariner-fe@2/lighthouse-Ab12Cd34.js',
      'mariner-fe/helm': 'https://mfe.example.com/cdn/_shared/mariner-fe@2/helm-Ef56Gh78.js',
    })
    expect(run(namesOnly(), { src: SRC }).map.imports).not.toHaveProperty('mariner-fe/helm')
    const core = (line: string, helm: boolean) => ({
      name: 'mariner-fe',
      line,
      entries: {
        'mariner-fe/lighthouse': `mariner-fe@${line}/lighthouse-${line}.js`,
        ...(helm && { 'mariner-fe/helm': `mariner-fe@${line}/helm-${line}.js` }),
      },
    })
    expect(helmEntryOf([core('2', true), core('10', true)])).toBe('mariner-fe@10/helm-10.js')
    // The newest line that has Helm: a line whose apps never route has only Lighthouse's core
    expect(helmEntryOf([core('2', true), core('10', false)])).toBe('mariner-fe@2/helm-2.js')
    expect(helmEntryOf([core('3', false)])).toBeNull()
  })

  it("notes the apps' route tables for the page (window.__MARINER__.helm.routes), in both scripts", () => {
    const routes = { shop: { product: '/shop/p/:id', home: '/shop' }, blog: { post: '/blog/:slug' } }
    const source = createNamesOnlyImportMapScript({ apps: ['shop', 'blog'], routes, fallback: '/cdn/' })
    expect(run(source, { src: SRC }).page?.helm?.routes).toEqual(routes)
    const full = createFullImportMapScript({ imports: {}, integrity: {} }, undefined, {}, {}, {}, { routes })
    expect(run(full, { src: SRC }).page?.helm?.routes).toEqual(routes)
    // A route with typed params: its pattern where every Helm reads it, the types beside it
    const typed = { shop: { home: '/shop', product: { path: '/shop/:id', params: { id: 'number' as const } } } }
    const notes = {
      routes: { shop: { home: '/shop', product: '/shop/:id' } },
      params: { shop: { product: { id: 'number' } } },
    }
    const names = createNamesOnlyImportMapScript({ apps: ['shop'], routes: typed, fallback: '/cdn/' })
    expect(run(names, { src: SRC }).page?.helm).toEqual(notes)
    const all = createFullImportMapScript({ imports: {}, integrity: {} }, undefined, {}, {}, {}, { routes: typed })
    expect(run(all, { src: SRC }).page?.helm).toEqual(notes)
    expect(source).not.toContain('params')
    // No app with routes: nothing written
    expect(createNamesOnlyImportMapScript({ apps: ['a'], routes: {}, fallback: '/cdn/' })).not.toContain('routes')
    expect(closed()).not.toContain('page.helm')
  })

  it("notes the apps' beacons for the page (window.__MARINER__.lighthouse), in both scripts, the page's own kept", () => {
    const beacons = { initial: { cart: [], theme: 'light' }, actions: { cart: ['add', 'clear'] } }
    const source = createNamesOnlyImportMapScript({ apps: ['app1'], beacons, fallback: '/cdn/' })
    const page = { lighthouse: { record: true, initial: { theme: 'dark' } } }
    expect(run(source, { src: SRC, page }).page?.lighthouse).toEqual({
      record: true,
      initial: { cart: [], theme: 'dark' },
      actions: { cart: ['add', 'clear'] },
    })
    const full = createFullImportMapScript({ imports: {}, integrity: {} }, undefined, {}, {}, {}, { beacons })
    expect(run(full, { src: SRC }).page?.lighthouse).toEqual(beacons)
    // The tasks' names, when an app has one
    const tasks = { ...beacons, tasks: { cart: ['addById'] } }
    const withTasks = createNamesOnlyImportMapScript({ apps: ['app1'], beacons: tasks, fallback: '/cdn/' })
    expect(run(withTasks, { src: SRC }).page?.lighthouse).toEqual(tasks)
    // No app defines a beacon: nothing written
    expect(closed()).not.toContain('page.lighthouse')
  })

  it('without releases (overrides off) has no release list and never reads ?mariner= or the tab', () => {
    const source = closed()
    expect(takesOverrides(source)).toBe(false)
    expect(source).not.toContain('var releases')
    expect(source).not.toContain('sessionStorage')
    const { map, read, console } = run(source, {
      src: SRC,
      stored: '{"app1":"v1"}',
      href: 'https://www.example.com/?mariner=app1@pr-123',
    })
    expect(map.imports['navigator:app1']).toBe('https://mfe.example.com/cdn/app1/navigator.js')
    expect(read).not.toHaveBeenCalled()
    expect(console.info).not.toHaveBeenCalled()
    // sail serve's choice still applies (a canary)
    expect(run(closed({ app1: 'navigator-11111111.js' }), { src: SRC }).map.imports['navigator:app1']).toMatch(
      /navigator-11111111\.js$/,
    )
    // With releases it says so in its first lines: what sail link and sail map keep
    expect(namesOnly().split('\n').slice(0, 2)).toEqual(['// mariner-import-map: names-only', OVERRIDES_MARKER])
    expect(takesOverrides(namesOnly())).toBe(true)
  })

  it("puts the page's CSP nonce on the import map: the csp-nonce meta, else its own script's", () => {
    expect(run(namesOnly(), { src: SRC }).nonce).toBeUndefined()
    expect(run(namesOnly(), { src: SRC, nonce: 'from-script' }).nonce).toBe('from-script')
    expect(run(namesOnly(), { src: SRC, nonce: 'from-script', metaNonce: 'from-meta' }).nonce).toBe('from-meta')
    expect(run(createFullImportMapScript({ imports: {}, integrity: {} }), { src: SRC, nonce: 'n1' }).nonce).toBe('n1')
  })

  it('is told apart from a full map by its first line', () => {
    expect(isNamesOnlyImportMap(namesOnly())).toBe(true)
    expect(namesOnlyMapApps(namesOnly())).toEqual(['app1', 'app2'])
    const full = createFullImportMapScript({ imports: {}, integrity: {} })
    expect(isNamesOnlyImportMap(full)).toBe(false)
    expect(namesOnlyMapApps(full)).toBeNull()
  })

  it('?mariner=app1@pr-123 on the page picks a release: the name and the stable URL (cross-app imports) both', () => {
    const { map, storage, console } = run(namesOnly(), {
      src: SRC,
      href: 'https://www.example.com/page?mariner=app1@pr-123',
    })
    const release = 'https://mfe.example.com/cdn/app1/navigator-pr123pr1.js'
    expect(map.imports['navigator:app1']).toBe(release)
    expect(map.imports['https://mfe.example.com/cdn/app1/navigator.js']).toBe(release)
    expect(map.imports['navigator:app2']).toBe('https://mfe.example.com/cdn/app2/navigator.js')
    // Kept for the tab, and said in the console
    expect(storage.get('mariner-releases')).toBe('{"app1":"pr-123"}')
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining('app1 runs release pr-123'))
  })

  it('keeps the override for the tab; app@current drops one, an empty ?mariner= all; an unknown release warns', () => {
    const stored = '{"app1":"v1"}'
    expect(run(namesOnly(), { src: SRC, stored }).map.imports['navigator:app1']).toMatch(/navigator-11111111\.js$/)
    const dropped = run(namesOnly(), { src: SRC, stored, href: 'https://www.example.com/?mariner=app1@current' })
    expect(dropped.map.imports['navigator:app1']).toMatch(/app1\/navigator\.js$/)
    expect(dropped.storage.has('mariner-releases')).toBe(false)
    expect(run(namesOnly(), { src: SRC, stored, href: 'https://www.example.com/?mariner=' }).storage.size).toBe(0)
    const unknown = run(namesOnly(), { src: SRC, href: 'https://www.example.com/?mariner=app1@nope' })
    expect(unknown.map.imports['navigator:app1']).toMatch(/app1\/navigator\.js$/)
    expect(unknown.console.warn).toHaveBeenCalledWith(expect.stringContaining('app1 has no release nope'))
  })

  it("takes sail serve's choice for the request, which an override on the page still wins over", () => {
    const chosen = namesOnly({ app1: 'navigator-11111111.js' })
    expect(run(chosen, { src: SRC }).map.imports['navigator:app1']).toMatch(/navigator-11111111\.js$/)
    const overridden = run(chosen, { src: SRC, href: 'https://www.example.com/?mariner=app1@pr-123' })
    expect(overridden.map.imports['navigator:app1']).toMatch(/navigator-pr123pr1\.js$/)
  })

  it('notes the release each app runs for the page (window.__MARINER__.releases): live, chosen, overridden', () => {
    const live = createNamesOnlyImportMapScript({
      apps: ['app1', 'app2'],
      releases,
      running: { app1: 'v1', app2: 'v7' },
      fallback: '/cdn/',
    })
    expect(run(live, { src: SRC }).releases).toEqual({ app1: 'v1', app2: 'v7' })
    // ?mariner= replaces its app's; an unknown release leaves it as it was
    expect(run(live, { src: SRC, href: 'https://www.example.com/?mariner=app1@pr-123' }).releases).toEqual({
      app1: 'pr-123',
      app2: 'v7',
    })
    expect(run(live, { src: SRC, href: 'https://www.example.com/?mariner=app2@nope' }).releases).toEqual({
      app1: 'v1',
      app2: 'v7',
    })
    // None known: an empty record, nothing invented
    expect(run(closed(), { src: SRC }).releases).toEqual({})
    // The full map's script too
    const full = createFullImportMapScript({ imports: {}, integrity: {} }, undefined, {}, { app1: 'canary-1' })
    expect(run(full, { src: SRC }).releases).toEqual({ app1: 'canary-1' })
  })
})

describe('inline cargo and cargo modes in the import maps', () => {
  it("notes each app's cargo mode for the page (window.__MARINER__.cargo): the island preloads runtime cargo", () => {
    const script = createNamesOnlyImportMapScript({
      apps: ['app1', 'app2', 'app3'],
      cargo: { app1: 'runtime', app2: 'inline' },
      fallback: '/cdn/',
    })
    expect(run(script, { src: SRC }).cargo).toEqual({ app1: 'runtime', app2: 'inline' })
    // None with a cargo: nothing written, nothing noted
    expect(closed()).not.toContain('page.cargo')
    expect(run(closed(), { src: SRC }).cargo).toBeUndefined()
    const full = createFullImportMapScript({ imports: {}, integrity: {} }, undefined, {}, {}, { app1: 'runtime' })
    expect(run(full, { src: SRC }).cargo).toEqual({ app1: 'runtime' })
    expect(
      cargoModes([
        { name: 'app1', cargo: 'runtime' },
        { name: 'app2', cargo: null },
        { name: 'app3', cargo: 'build' },
      ]),
    ).toEqual({ app1: 'runtime', app3: 'build' })
  })

  it('?mariner= picks an inline release by navigator.js with the override in its URL, without integrity', () => {
    expect(inlineReleaseEntry('app1', 'pr-1')).toBe('navigator.js?mariner=app1@pr-1')
    const map = {
      imports: { 'navigator:app1': '/cdn/app1/navigator.js' },
      integrity: {},
    }
    // An inline app has no pointer: its dir is where navigator:app1 goes
    const dirs = appDirsOf(map.imports, ['app1'])
    expect(dirs).toEqual({ app1: '/cdn/app1/' })
    const script = createFullImportMapScript(map, { app1: { 'pr-1': inlineReleaseEntry('app1', 'pr-1') } }, dirs)
    const { map: overridden } = run(script, { src: SRC, href: 'https://www.example.com/?mariner=app1@pr-1' })
    expect(overridden.imports).toEqual({
      '/cdn/app1/navigator.js': '/cdn/app1/navigator.js?mariner=app1@pr-1',
      'navigator:app1': '/cdn/app1/navigator.js?mariner=app1@pr-1',
    })
    expect(overridden.integrity).toEqual({})
  })

  it('withChosenReleases maps an inline release (an entry without integrity) to its navigator.js URL', () => {
    const map = {
      imports: { 'navigator:app1': '/cdn/app1/navigator.js' },
      integrity: { '/cdn/app2/navigator-Hhhhhhhh.js': 'sha384-app2' },
    }
    const chosen = withChosenReleases(map, { app1: '/cdn/app1/' }, { app1: { entry: 'navigator.js?mariner_seed=s1' } })
    expect(chosen.imports['navigator:app1']).toBe('/cdn/app1/navigator.js?mariner_seed=s1')
    expect(chosen.imports['/cdn/app1/navigator.js']).toBe('/cdn/app1/navigator.js?mariner_seed=s1')
    expect(chosen.integrity).toEqual(map.integrity)
  })
})

describe('the full importmap.js (--import-map)', () => {
  const map = {
    imports: {
      '/cdn/app1/navigator.js': '/cdn/app1/navigator-Hhhhhhhh.js',
      'navigator:app1': '/cdn/app1/navigator-Hhhhhhhh.js',
    },
    integrity: { '/cdn/app1/navigator-Hhhhhhhh.js': 'sha384-live' },
  }

  it('carries the releases, with their integrity, for ?mariner=', () => {
    const dirs = appDirsOf(map.imports, ['app1', 'app2'])
    expect(dirs).toEqual({ app1: '/cdn/app1/' })
    const script = createFullImportMapScript(map, { app1: { 'pr-1': ['navigator-Pppppppp.js', 'sha384-pr'] } }, dirs)
    expect(run(script, { src: SRC }).map).toEqual(map)
    const { map: overridden } = run(script, { src: SRC, href: 'https://www.example.com/?mariner=app1@pr-1' })
    expect(overridden.imports).toEqual({
      '/cdn/app1/navigator.js': '/cdn/app1/navigator-Pppppppp.js',
      'navigator:app1': '/cdn/app1/navigator-Pppppppp.js',
    })
    expect(overridden.integrity!['/cdn/app1/navigator-Pppppppp.js']).toBe('sha384-pr')
    expect(takesOverrides(script)).toBe(true)
    // Without releases: ?mariner= is ignored
    const closedFull = createFullImportMapScript(map, undefined, dirs)
    expect(takesOverrides(closedFull)).toBe(false)
    expect(run(closedFull, { src: SRC, href: 'https://www.example.com/?mariner=app1@pr-1' }).map).toEqual(map)
  })

  it('withChosenReleases maps the releases sail serve chose into a copy of the map', () => {
    const chosen = withChosenReleases(
      map,
      { app1: '/cdn/app1/' },
      { app1: { entry: 'navigator-Pppppppp.js', integrity: 'sha384-pr' } },
    )
    expect(chosen.imports['navigator:app1']).toBe('/cdn/app1/navigator-Pppppppp.js')
    expect(chosen.imports['/cdn/app1/navigator.js']).toBe('/cdn/app1/navigator-Pppppppp.js')
    expect(chosen.integrity['/cdn/app1/navigator-Pppppppp.js']).toBe('sha384-pr')
    expect(map.imports['navigator:app1']).toBe('/cdn/app1/navigator-Hhhhhhhh.js')
  })
})

describe('what both scripts note for the page besides the map', () => {
  const record = {
    version: 1 as const,
    mariner: '3.0.0',
    file: 'mariner-island-AbCd1234.js',
    integrity: 'sha384-island',
    map: 'mariner-island-AbCd1234.js.map',
  }
  const island = islandNoteOf(islandRecordOf(record))
  const full = { imports: { 'navigator:app1': '/cdn/app1/navigator-Hhhhhhhh.js' }, integrity: {} }

  it('reads an island record, and only one it knows', () => {
    expect(island).toEqual({ file: 'mariner-island-AbCd1234.js', integrity: 'sha384-island', version: '3.0.0' })
    expect(islandRecordOf({ ...record, file: '/elsewhere.js' })).toBeNull()
    expect(islandRecordOf({ ...record, version: 2 })).toBeNull()
    expect(islandRecordOf(null)).toBeNull()
    expect(islandNoteOf(null)).toBeUndefined()
  })

  it("notes the island runtime's content-hashed copy, from the script's own URL (or the dir's without one)", () => {
    const expected = {
      url: 'https://mfe.example.com/cdn/mariner-island-AbCd1234.js',
      integrity: 'sha384-island',
      version: '3.0.0',
    }
    const names = createNamesOnlyImportMapScript({ apps: ['app1'], fallback: '/cdn/', island })
    expect(run(names, { src: SRC }).page?.island).toEqual(expected)
    const script = createFullImportMapScript(full, undefined, { app1: '/cdn/app1/' }, {}, {}, { island })
    expect(run(script, { src: SRC }).page?.island).toEqual(expected)
    expect(run(script, { href: 'https://www.example.com/page' }).page?.island).toEqual({
      ...expected,
      url: 'https://www.example.com/cdn/mariner-island-AbCd1234.js',
    })
    // None without a record
    expect(run(closed(), { src: SRC }).page?.island).toBeUndefined()
  })

  it("finds the dir's URL from an app's dir in a full map, its origin kept", () => {
    expect(mapRoot({ app1: 'https://cdn.example.com/live/app1/' }, '/x/')).toBe('https://cdn.example.com/live/')
    expect(mapRoot({}, '/live/')).toBe('/live/')
  })

  it('puts the map through the Trusted Types policy "mariner"', () => {
    const createPolicy = vi.fn((_name: string, rules: { createScript: (text: string) => string }) => ({
      createScript: (text: string) => ({ toString: () => rules.createScript(text), trusted: true }),
    }))
    const { map } = run(closed(), { src: SRC, trustedTypes: { createPolicy } })
    expect(createPolicy).toHaveBeenCalledWith('mariner', expect.anything())
    expect(map.imports['navigator:app1']).toBe('https://mfe.example.com/cdn/app1/navigator.js')
  })

  it("with the overlay (--overlay): its line, each app's releases, and the shortcut; without, none of it", () => {
    const history = {
      app1: { live: 'r2', canary: { release: 'r3', share: 5 }, recent: [{ id: 'r3', at: '2026-12-03T00:00:00Z' }] },
    }
    for (const script of [
      createNamesOnlyImportMapScript({ apps: ['app1'], fallback: '/cdn/', overlay: history }),
      createFullImportMapScript(full, undefined, { app1: '/cdn/app1/' }, {}, {}, { overlay: history }),
    ]) {
      expect(hasOverlay(script)).toBe(true)
      const { page, listeners } = run(script, { src: SRC })
      expect(page?.dev).toMatchObject({
        mode: 'build',
        dir: 'https://mfe.example.com/cdn/',
        apps: ['app1'],
        history,
        versions: {},
      })
      expect(page?.dev).not.toHaveProperty('preview')
      expect(listeners).toContain('keydown')
    }
    expect(hasOverlay(closed())).toBe(false)
    const { page, listeners } = run(closed(), { src: SRC })
    expect(page?.dev).toBeUndefined()
    expect(listeners).toEqual([])
    expect(closed()).not.toContain('mariner-overlay')
  })
})

describe('overlayHistory', () => {
  it("keeps per app the live release, a canary's release and share, and the newest 10 by build time", () => {
    const releases = Array.from({ length: 12 }, (_, i) => ({
      id: `r${i}`,
      at: `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`,
      manifest: {},
    }))
    const history = overlayHistory(new Map([['app1', { live: 'r3', canary: { release: 'r11', share: 20 }, releases }]]))
    expect(history.app1.live).toBe('r3')
    expect(history.app1.canary).toEqual({ release: 'r11', share: 20 })
    expect(history.app1.recent.map(({ id }) => id)).toEqual([
      'r11',
      'r10',
      'r9',
      'r8',
      'r7',
      'r6',
      'r5',
      'r4',
      'r3',
      'r2',
    ])
    expect(history.app1.recent[0]).toEqual({ id: 'r11', at: '2026-12-12T00:00:00.000Z' })
  })
})

describe('es-module-shims in shim mode', () => {
  const full = createFullImportMapScript({ imports: { 'navigator:app1': '/cdn/app1/navigator-1.js' }, integrity: {} })

  it('both scripts insert an importmap-shim when the page asked for shim mode before them', () => {
    for (const source of [namesOnly(), full]) {
      expect(run(source, { src: SRC, esms: { shimMode: true } }).type).toBe('importmap-shim')
      expect(run(source, { src: SRC, shimScript: true }).type).toBe('importmap-shim')
    }
  })

  it('never otherwise: an importmap-shim would turn es-module-shims as a polyfill into shim mode', () => {
    for (const source of [namesOnly(), full]) {
      expect(run(source, { src: SRC }).type).toBe('importmap')
      expect(run(source, { src: SRC, esms: {} }).type).toBe('importmap')
      expect(run(source, { src: SRC, esms: { shimMode: false } }).type).toBe('importmap')
    }
  })
})
