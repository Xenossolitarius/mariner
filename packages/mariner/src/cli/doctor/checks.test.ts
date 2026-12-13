import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { defineMarinerConfig, type MarinerUserConfig } from '../../config'
import {
  appsCheck,
  certificateCheck,
  devViteServers,
  configsCheck,
  DOCTOR_GROUPS,
  type DoctorContext,
  fleetAppsCheck,
  fleetConfigCheck,
  fleetOptionsCheck,
  hmrCheck,
  hostTemplateCheck,
  importMapCheck,
  islandCheck,
  linksCheck,
  namesCheck,
  navigatorsCheck,
  nodeCheck,
  portCheck,
  releasesCheck,
  cacheStoreCheck,
  cargoCheck,
  exportsCheck,
  ssrCheck,
  settingsCheck,
  sharedInstalledCheck,
  sharedRangesCheck,
  typescriptCheck,
  typesCheck,
  viteCheck,
} from './checks'
import type { DoctorApp } from './workspace'
import { CARGO_INLINE_LINE } from '../../constants'
import { createNamesOnlyImportMapScript } from '../../server/import-map/names-only'

let cwd: string
const at = (...parts: string[]) => path.join(cwd, ...parts)
const write = (file: string, content: unknown = '') => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true })
  fs.writeFileSync(at(file), typeof content === 'string' ? content : JSON.stringify(content))
}
/** A package installed for the folder */
const install = (folder: string, name: string, version: string, extra: object = {}) =>
  write(`${folder}/node_modules/${name}/package.json`, { name, version, ...extra })
/** Sets a file's modification time, seconds from now */
const touch = (file: string, seconds: number) => {
  const time = new Date(Date.now() + seconds * 1000)
  fs.utimesSync(at(file), time, time)
}

/** A config as its file exports it: Vite calls what `defineMarinerConfig` returns */
const defined = (options: MarinerUserConfig) =>
  defineMarinerConfig(options)({ command: 'serve', mode: 'development' }) as MarinerUserConfig

const app = (name: string, options: Partial<DoctorApp> = {}): DoctorApp => ({
  name,
  folder: `apps/${name}`,
  root: at('apps', name),
  configFile: 'mariner.config.ts',
  navigator: 'navigator.ts',
  config: { mariner: name },
  ...options,
})

const context = (overrides: Partial<DoctorContext> = {}): DoctorContext => ({
  cwd,
  apps: [],
  fleets: null,
  node: '26.14.0',
  cli: {
    engines: { node: '^22.18.0 || ^24.11.0 || >=26.0.0' },
    peerDependencies: { vite: '^8.0.0', typescript: '>=5' },
  },
  port: 3000,
  hostname: 'localhost',
  distRoot: at('dist'),
  rootBase: '',
  now: Date.now(),
  portFree: async () => true,
  ...overrides,
})

beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-doctor-')))
  // No lock file here: the fixes name npm, not the package manager running the tests
  vi.stubEnv('npm_config_user_agent', undefined)
})
afterEach(() => {
  fs.rmSync(cwd, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe('environment', () => {
  it("checks Node against mariner-fe's engines", () => {
    expect(nodeCheck(context())).toMatchObject({ status: 'ok', title: expect.stringMatching(/^Node 26.14.0/) })
    expect(nodeCheck(context({ node: '20.19.0' }))).toMatchObject({
      status: 'fail',
      title: 'Node 20.19.0: mariner-fe needs ^22.18.0 || ^24.11.0 || >=26.0.0',
      fix: expect.stringMatching(/^Switch to a Node.js version/),
    })
    expect(nodeCheck(context({ cli: {} })).status).toBe('skip')
  })

  it('checks the TypeScript of each TypeScript app (sail generate runs it)', () => {
    install('apps/a', 'typescript', '7.0.2')
    install('apps/b', 'typescript', '4.9.5')
    const js = app('js', { navigator: 'navigator.js' })
    expect(typescriptCheck(context({ apps: [app('a'), js] }))).toMatchObject({
      status: 'ok',
      title: 'TypeScript 7.0.2 for 1 TypeScript app',
    })
    const check = typescriptCheck(context({ apps: [app('a'), app('b'), app('c')] }))
    expect(check).toMatchObject({ status: 'warn', fix: expect.stringContaining('npm install -D typescript') })
    expect(check.details).toEqual([
      'b: TypeScript 4.9.5, sail generate needs >=5',
      'c: no TypeScript installed (apps/c)',
    ])
    expect(typescriptCheck(context({ apps: [js] })).status).toBe('skip')
  })
})

describe('workspace', () => {
  it('needs apps', () => {
    expect(appsCheck(context())).toMatchObject({ status: 'fail', fix: expect.stringContaining('sail create') })
    expect(appsCheck(context({ apps: [app('a'), app('b')] }))).toMatchObject({ status: 'ok', title: '2 apps: a, b' })
  })

  it('reports configs that fail to load', () => {
    expect(configsCheck(context({ apps: [app('a')] })).status).toBe('ok')
    const broken = app('b', { config: undefined, configError: 'Cannot find module x' })
    expect(configsCheck(context({ apps: [app('a'), broken] }))).toMatchObject({
      status: 'fail',
      details: ['apps/b/mariner.config.ts: Cannot find module x'],
    })
  })

  it('warns about apps without a navigator', () => {
    expect(navigatorsCheck(context({ apps: [app('a')] })).status).toBe('ok')
    expect(navigatorsCheck(context({ apps: [app('a', { navigator: undefined })] }))).toMatchObject({
      status: 'warn',
      details: ['a: no navigator.ts or navigator.js in apps/a'],
    })
  })

  it('fails on two apps with one name', () => {
    expect(namesCheck(context({ apps: [app('a'), app('b')] })).status).toBe('ok')
    expect(namesCheck(context({ apps: [app('a'), app('a', { folder: 'other/a' })] }))).toMatchObject({
      status: 'fail',
      details: ['a: apps/a, other/a'],
    })
  })

  it("fails on an app named like one of Mariner's own URL segments", () => {
    expect(namesCheck(context({ apps: [app('a'), app('_preview'), app('_shared')] }))).toMatchObject({
      status: 'fail',
      title: "Apps named like a URL segment of Mariner's own (/_preview/, /_shared/)",
      details: ['_preview: apps/_preview', '_shared: apps/_shared'],
      fix: expect.stringContaining('_shared, _fleet, _preview, _releases, _mariner'),
    })
    // Another name starting with _ is an app's like any other
    expect(namesCheck(context({ apps: [app('_admin')] })).status).toBe('ok')
    // With two apps of one name too, every problem is listed
    expect(namesCheck(context({ apps: [app('a'), app('a', { folder: 'other/a' }), app('_fleet')] })).details).toEqual([
      'a: apps/a, other/a',
      '_fleet: apps/_fleet',
    ])
  })

  it('checks the fleet config and the apps its fleets name', () => {
    expect(fleetConfigCheck(context()).status).toBe('skip')
    const fleets = { web: { apps: ['a', 'appp'], mode: 'shared' as const } }
    expect(fleetConfigCheck(context({ fleetFile: 'fleet.config.ts', fleets }))).toMatchObject({
      status: 'ok',
      title: 'fleet.config.ts: 1 fleet (web)',
    })
    expect(
      fleetConfigCheck(
        context({ fleetFile: 'fleet.config.json', fleetProblem: 'Ignoring fleet.config.json: it is not valid JSON' }),
      ),
    ).toMatchObject({ status: 'fail', title: 'fleet.config.json: it is not valid JSON' })
    const check = fleetAppsCheck(context({ apps: [app('a'), app('app')], fleets }))
    expect(check.status).toBe('warn')
    expect(check.details).toHaveLength(1)
    expect(check.details[0]).toContain('appp')
    expect(fleetAppsCheck(context({ apps: [app('a'), app('appp')], fleets })).status).toBe('ok')
  })

  it('says a fleet config no command runs with stops them', () => {
    const problem = 'fleet.config.ts: "dev.prot" is no setting (Did you mean port?)'
    expect(fleetConfigCheck(context({ fleetFile: 'fleet.config.ts', fleetProblem: problem }))).toMatchObject({
      status: 'fail',
      title: problem,
      fix: expect.stringContaining('until then sail stops'),
    })
  })

  it('lists the settings in effect', () => {
    expect(settingsCheck(context())).toMatchObject({ status: 'skip', title: "No settings: each option's default" })
    const settings = { lines: ['dev.port: 3100', 'SAIL_MODE: staging'], fromFile: 1, fromEnv: 1 }
    expect(settingsCheck(context({ settings, fleetFile: 'fleet.config.ts' }))).toMatchObject({
      status: 'ok',
      title: 'Settings: 1 from fleet.config.ts, 1 from the environment (a flag wins over both)',
      details: settings.lines,
    })
    expect(settingsCheck(context({ settings: { lines: ['SAIL_MODE: staging'], fromFile: 0, fromEnv: 1 } })).title).toBe(
      'Settings: 1 from the environment (a flag wins over both)',
    )
  })

  it('warns about options a shared fleet does not take, and the defaults of a second fleet', async () => {
    expect((await fleetOptionsCheck(context())).status).toBe('skip')
    const own = defined({
      mariner: 'a',
      shared: ['vue'],
      plugins: [],
      resolve: { alias: { '@': '/a' } },
      build: { rolldownOptions: { external: ['x'] } },
    })
    const fleets = {
      web: { apps: ['a', 'b'], mode: 'shared' as const },
      solo: { apps: ['c'], mode: 'isolated' as const },
    }
    const styled = defined({
      mariner: 'b',
      define: { X: '1' },
      css: {},
      resolve: { dedupe: ['vue'] },
      build: { sourcemap: true, rolldownOptions: { treeshake: false } },
    })
    const alone = app('c', { config: { mariner: 'c', define: { X: '1' } } })
    expect(await fleetOptionsCheck(context({ apps: [app('a', { config: own }), alone], fleets }))).toMatchObject({
      status: 'ok',
    })
    expect(
      await fleetOptionsCheck(
        context({
          // The defaults in `config` are the fleet's to give: only the app's own count
          apps: [app('a', { config: { ...own, define: {} }, own }), app('b', { config: styled }), alone],
          fleets,
          fleetConfig: {
            fleets: { web: { apps: ['a', 'b'], defaults: {} }, again: { apps: ['b'], defaults: {} }, solo: ['c'] },
          },
        }),
      ),
    ).toMatchObject({
      status: 'warn',
      details: [
        'b: define, css, resolve.dedupe, build.sourcemap, build.rolldownOptions.treeshake in its mariner.config, while the shared fleet web runs it',
        'b: the defaults of again (it takes those of web, the first fleet that lists it)',
      ],
    })
  })

  it("checks each app's Vite against mariner-fe's peer range", () => {
    install('apps/a', 'vite', '8.4.1')
    install('apps/b', 'vite', '7.1.0')
    expect(viteCheck(context({ apps: [app('a')] }))).toMatchObject({
      status: 'ok',
      title: 'Vite 8.4.1 (mariner-fe needs ^8.0.0)',
    })
    expect(viteCheck(context({ apps: [app('a'), app('b'), app('c')] }))).toMatchObject({
      status: 'fail',
      details: ['b: vite 7.1.0', 'c: no vite installed'],
      fix: 'Install a Vite the range takes in each (npm install -D vite@^8.0.0)',
    })
  })
})

describe('shared dependencies', () => {
  const sharing = (name: string, shared: MarinerUserConfig['shared']) =>
    app(name, { config: { mariner: name, shared } })

  it('skips without shared packages', () => {
    expect(sharedInstalledCheck(context({ apps: [app('a')] })).status).toBe('skip')
    expect(sharedRangesCheck(context({ apps: [app('a')] })).status).toBe('skip')
  })

  it('warns about a shared package that is not installed for its app', () => {
    install('apps/a', 'vue', '3.5.47')
    expect(sharedInstalledCheck(context({ apps: [sharing('a', ['vue'])] }))).toMatchObject({
      status: 'ok',
      title: 'Shared and installed: vue',
    })
    expect(sharedInstalledCheck(context({ apps: [sharing('a', ['vue', 'pinia'])] }))).toMatchObject({
      status: 'warn',
      details: ['a shares pinia, which is not installed for it'],
      fix: expect.stringContaining('npm install pinia in apps/a'),
    })
  })

  it('warns when an app does not accept the version shared (the highest installed per line)', () => {
    install('apps/a', 'vue', '3.5.47')
    install('apps/b', 'vue', '3.4.0')
    write('apps/a/package.json', { dependencies: { vue: '^3.5.0' } })
    write('apps/b/package.json', { dependencies: { vue: '~3.4.0' } })
    const check = sharedRangesCheck(context({ apps: [sharing('a', ['vue']), sharing('b', ['vue'])] }))
    expect(check.status).toBe('warn')
    expect(check.details).toEqual([expect.stringMatching(/^b accepts vue "~3.4.0", but the shared vue@3 is 3.5.47/)])
    // A range in the config wins over package.json's
    expect(
      sharedRangesCheck(context({ apps: [sharing('a', ['vue']), sharing('b', { vue: '^3.4.0' })] })),
    ).toMatchObject({
      status: 'ok',
      title: 'Every app accepts the version shared: vue@3 (3.5.47)',
    })
  })
})

describe('dev server', () => {
  it('checks the dev port and the HMR ports of the apps', async () => {
    const apps = [app('a'), app('b'), app('c', { navigator: undefined })]
    expect(await portCheck(context())).toMatchObject({ status: 'ok', title: 'Port 3000 on localhost is free' })
    expect(await hmrCheck(context({ apps }))).toMatchObject({ status: 'ok', title: 'HMR ports 10001–10002 are free' })
    const busy = new Set([3000, 10002])
    const portFree = async (port: number) => !busy.has(port)
    expect(await portCheck(context({ portFree }))).toMatchObject({
      status: 'warn',
      fix: expect.stringContaining('--port'),
    })
    expect(await hmrCheck(context({ apps, portFree }))).toMatchObject({
      status: 'warn',
      title: 'HMR ports in use: 10002',
    })
    // Port 3001 has its own block
    expect(await hmrCheck(context({ apps: [app('a')], port: 3001 }))).toMatchObject({ title: 'HMR port 10101 is free' })
    expect((await hmrCheck(context())).status).toBe('skip')
  })

  it("counts one HMR port per Vite server: a shared fleet's apps share one, for sail dev's last selection", async () => {
    const apps = [app('a'), app('b'), app('c'), app('d')]
    const fleets = {
      vue: { mode: 'shared' as const, apps: ['a', 'b', 'c'] },
      legacy: { mode: 'isolated' as const, apps: ['c', 'd'] },
    }
    // No selection remembered: every app on its own server
    expect(await hmrCheck(context({ apps, fleets }))).toMatchObject({
      title: 'HMR ports 10001–10004 are free',
      details: ['4 Vite servers for every app (sail dev --all)'],
    })
    // --all --fleet vue: a, b and c on one server, d on its own
    expect(await hmrCheck(context({ apps, fleets, devSelection: { all: true, fleet: 'vue' } }))).toMatchObject({
      title: 'HMR ports 10001–10002 are free',
      details: ["2 Vite servers for sail dev's last selection, fleet vue's apps on one"],
    })
    // --fleet vue alone: its apps, one server
    expect(await hmrCheck(context({ apps, fleets, devSelection: { fleet: 'vue' } }))).toMatchObject({
      title: 'HMR port 10001 is free',
    })
    // An isolated fleet, or named apps: one each
    expect(devViteServers(context({ apps, fleets, devSelection: { fleet: 'legacy' } })).servers).toBe(2)
    expect(devViteServers(context({ apps, fleets, devSelection: { navigator: ['a', 'd'] } })).servers).toBe(2)
    expect(
      devViteServers(context({ apps, fleets, devSelection: { navigator: ['a', 'b', 'd'], fleet: 'vue' } })),
    ).toEqual({
      servers: 2,
      fleet: 'vue',
      remembered: true,
    })
  })

  it('reads mariner.host.html: none, with the <!-- mariner --> placeholder, without one', () => {
    expect(hostTemplateCheck(context())).toMatchObject({
      id: 'host-template',
      group: 'dev',
      status: 'skip',
      title: 'No mariner.host.html: preview pages show the apps on a plain page',
    })
    write('mariner.host.html', '<html><body><header>Site</header><!--  Mariner --></body></html>')
    expect(hostTemplateCheck(context())).toMatchObject({
      status: 'ok',
      title: 'mariner.host.html: preview pages show the apps in it, at <!-- mariner -->',
    })
    write('mariner.host.html', '<html><body><header>Site</header></body></html>')
    expect(hostTemplateCheck(context())).toMatchObject({
      status: 'warn',
      title: 'mariner.host.html has no <!-- mariner --> placeholder: preview pages put the apps at the end of <body>',
      fix: expect.stringContaining('<!-- mariner -->'),
    })
  })

  describe('certificateCheck', () => {
    const FILE = 'node_modules/.mariner/_pem.key'
    const DAY = 24 * 60 * 60 * 1000
    let expired: { pem: string; validTo: number }

    beforeAll(async () => {
      // A certificate that expired yesterday
      const { generate } = await import('selfsigned')
      const notAfterDate = new Date(Date.now() - DAY)
      const notBeforeDate = new Date(Date.now() - 40 * DAY)
      const { private: key, cert } = await generate([{ name: 'commonName', value: 'localhost' }], {
        keySize: 2048,
        algorithm: 'sha256',
        notBeforeDate,
        notAfterDate,
      })
      expired = { pem: key + cert, validTo: notAfterDate.getTime() }
    })

    it('skips without one, and tells a valid one from one the next sail dev --https replaces, by its dates', () => {
      expect(certificateCheck(context()).status).toBe('skip')
      write(FILE, expired.pem)
      // Valid for more than two days
      expect(certificateCheck(context({ now: expired.validTo - 5 * DAY }))).toMatchObject({
        status: 'ok',
        title: expect.stringMatching(/^HTTPS certificate valid until \d{4}-\d\d-\d\d$/),
      })
      // Expires within two days: replaced on the next start
      expect(certificateCheck(context({ now: expired.validTo - DAY }))).toMatchObject({
        status: 'ok',
        title: expect.stringMatching(
          /^HTTPS certificate expires on \d{4}-\d\d-\d\d: sail dev --https makes a new one$/,
        ),
      })
      // Expired, whatever the file's age: replaced on the next start
      expect(certificateCheck(context())).toMatchObject({
        status: 'ok',
        title: expect.stringMatching(
          /^HTTPS certificate expired on \d{4}-\d\d-\d\d: sail dev --https makes a new one$/,
        ),
      })
    })

    it('says a file without a certificate is replaced', () => {
      write(FILE, 'not a certificate')
      expect(certificateCheck(context())).toMatchObject({
        status: 'ok',
        title: `${FILE} holds no certificate: sail dev --https makes a new one`,
      })
    })
  })
})

describe('types', () => {
  const declaring = (...names: string[]) => names.map((name) => `declare module 'navigator:${name}' {}`).join('\n')

  it('needs .mariner/mariner.d.ts newer than every TypeScript navigator', () => {
    const apps = [app('a'), app('b'), app('js', { navigator: 'navigator.js' })]
    write('apps/a/navigator.ts')
    write('apps/b/navigator.ts')
    touch('apps/a/navigator.ts', -60)
    touch('apps/b/navigator.ts', -60)
    expect(typesCheck(context({ apps }))).toMatchObject({
      status: 'warn',
      title: 'No .mariner/mariner.d.ts: navigator: imports have no types',
    })

    write('.mariner/mariner.d.ts', declaring('a', 'b'))
    expect(typesCheck(context({ apps }))).toMatchObject({
      status: 'ok',
      title: '.mariner/mariner.d.ts: 2 apps, up to date',
    })

    touch('apps/b/navigator.ts', 60)
    write('.mariner/mariner.d.ts', declaring('a', 'gone'))
    touch('.mariner/mariner.d.ts', 0)
    expect(typesCheck(context({ apps }))).toMatchObject({
      status: 'warn',
      title: '.mariner/mariner.d.ts is out of date',
      details: ['b: not in it', 'gone: no such app any more'],
      fix: 'sail generate --all (sail dev keeps them current as navigators change; t generates them all)',
    })
    write('.mariner/mariner.d.ts', declaring('a', 'b'))
    touch('.mariner/mariner.d.ts', 0)
    expect(typesCheck(context({ apps })).details).toEqual(['b: apps/b/navigator.ts changed after it'])
    expect(typesCheck(context({ apps: [apps[2]] })).status).toBe('skip')
  })
})

describe('build', () => {
  const built = (name: string) => write(`dist/${name}/mariner-manifest.json`, { name })

  it('skips without a build; an --import-map build needs no map, but a stale one is out of date', () => {
    expect(importMapCheck(context())).toMatchObject({ status: 'skip', title: 'No build in dist' })
    write('dist/_shared/x.js')
    expect(importMapCheck(context())).toMatchObject({ status: 'skip', title: 'No built apps in dist' })

    built('a')
    built('b')
    touch('dist/a/mariner-manifest.json', -60)
    touch('dist/b/mariner-manifest.json', -60)
    expect(importMapCheck(context())).toMatchObject({
      status: 'ok',
      title: 'dist: 2 built apps, no import map (optional: pages load the pointers)',
    })

    write('dist/importmap.json', {
      imports: { 'navigator:a': '/a/navigator-1.js', 'navigator:b': '/b/navigator-2.js' },
    })
    expect(importMapCheck(context())).toMatchObject({
      status: 'ok',
      title: 'dist: 2 built apps, import map up to date',
    })

    built('c')
    touch('dist/b/mariner-manifest.json', 60)
    expect(importMapCheck(context())).toMatchObject({
      status: 'warn',
      title: 'dist/importmap.json is out of date',
      details: ['b: built after it', 'c: not in it'],
      fix: 'sail map (sail build --import-map writes it too)',
    })
  })

  it('a linked build has the names-only importmap.js, naming each live app; a full map left there is flagged', () => {
    write('dist/a/mariner-manifest.json', { name: 'a', entry: 'navigator.js', links: 'pinned' })
    touch('dist/a/mariner-manifest.json', -60)
    expect(importMapCheck(context())).toMatchObject({
      status: 'skip',
      title: 'dist: linked, no importmap.js (optional: sail link writes the names-only one)',
    })
    write('dist/importmap.js', createNamesOnlyImportMapScript({ apps: ['a'], releases: {}, fallback: '/' }))
    expect(importMapCheck(context())).toMatchObject({
      status: 'ok',
      title: 'dist/importmap.js: the names-only map, naming 1 app',
    })
    write('dist/b/mariner-manifest.json', { name: 'b', entry: 'navigator.js', links: 'pinned' })
    expect(importMapCheck(context())).toMatchObject({
      status: 'warn',
      title: 'dist/importmap.js (the names-only map) is out of date',
      details: ['b: not in it'],
      fix: 'sail link (sail build writes it too)',
    })
    write('dist/importmap.json', { imports: {} })
    expect(importMapCheck(context())).toMatchObject({
      status: 'warn',
      title: "dist/importmap.json: an --import-map build's map, which linked code does not read",
    })
    // An --import-map build's importmap.js, without its json: the full map's script is told apart by its content
    fs.rmSync(at('dist/importmap.json'))
    write('dist/importmap.js', '// Generated by Mariner: adds the import map to this page.')
    expect(importMapCheck(context()).title).toBe(
      "dist/importmap.js: an --import-map build's map, which linked code does not read",
    )
  })

  it('says when the map takes overrides or has the overlay', () => {
    write('dist/a/mariner-manifest.json', { name: 'a', entry: 'navigator.js', links: 'pinned' })
    touch('dist/a/mariner-manifest.json', -60)
    write(
      'dist/importmap.js',
      createNamesOnlyImportMapScript({
        apps: ['a'],
        releases: {},
        fallback: '/',
        overlay: { a: { live: null, canary: null, recent: [] } },
      }),
    )
    expect(importMapCheck(context()).details).toEqual([
      expect.stringContaining('it takes ?mariner= overrides'),
      expect.stringContaining('it has the overlay (built with --overlay)'),
    ])
  })

  it('checks the island runtime: its record and copy are there, and no app was built by a newer mariner-fe', () => {
    expect(islandCheck(context())).toMatchObject({ status: 'skip', title: 'No build in dist' })
    write('dist/a/mariner-manifest.json', { name: 'a', mariner: '3.0.0' })
    expect(islandCheck(context())).toMatchObject({
      status: 'warn',
      title: 'dist/mariner-island.js (the <mariner-island> runtime) is missing or has no record',
      fix: expect.stringContaining('sail link'),
    })
    write('dist/mariner-island.js', '/*! mariner-island.js · mariner-fe 3.0.0 */\n')
    const record = {
      version: 1,
      mariner: '3.0.0',
      file: 'mariner-island-AbCdEfGh.js',
      integrity: 'sha384-x',
      map: null,
    }
    write('dist/mariner-island.json', record)
    expect(islandCheck(context())).toMatchObject({
      status: 'warn',
      title: 'dist/mariner-island.js names mariner-island-AbCdEfGh.js, which is not there',
    })
    write('dist/mariner-island-AbCdEfGh.js', '/*! mariner-island.js · mariner-fe 3.0.0 */\n')
    expect(islandCheck(context())).toMatchObject({
      status: 'ok',
      title: 'dist/mariner-island.js: mariner-fe 3.0.0 (mariner-island-AbCdEfGh.js, immutable)',
    })
    write('dist/b/mariner-manifest.json', { name: 'b', mariner: '3.1.0' })
    expect(islandCheck(context())).toMatchObject({
      status: 'warn',
      title: 'dist/mariner-island.js is mariner-fe 3.0.0, older than what built some apps',
      details: ['b: built by mariner-fe 3.1.0'],
    })
  })

  it("checks the cargo: the configs' modes, and what a runtime or inline build needs; names the apps sail serve runs", () => {
    expect(cargoCheck(context())).toMatchObject({ status: 'skip' })
    const built = (name: string, cargo: string | null, code = 'export const navigator = 1\n') => {
      write(`dist/${name}/navigator.js`, code)
      write(`dist/${name}/mariner-manifest.json`, { name, entry: 'navigator.js', files: [], integrity: {}, cargo })
    }
    built('a', 'build')
    expect(cargoCheck(context())).toMatchObject({
      status: 'ok',
      title: 'dist: no app gets its cargo per request (cargo mode build: in its code)',
    })
    // Only page apps besides: the page gives theirs
    built('q', 'page')
    expect(cargoCheck(context())).toMatchObject({
      status: 'ok',
      title: "dist: cargo from the page: q (a render call's cargo, or the script the backend embeds; else null)",
      details: [],
    })
    fs.rmSync(at('dist/q'), { recursive: true })
    built('b', 'inline', `${CARGO_INLINE_LINE}export const navigator = 1\n`)
    write('dist/b/cargo.mjs', 'export const cargo = () => 1')
    built('c', 'runtime')
    // Built by an earlier mariner-fe: its cargo.js counts as well
    write('dist/c/cargo.js', 'export const cargo = () => 1')
    const served = cargoCheck(context())
    expect(served.status).toBe('ok')
    expect(served.title).toContain('sail serve runs the cargo of b (inline), c (runtime) per request')
    expect(served.title).toContain('on a static host inline cargo is null and there is no cargo-data.js')
    expect(served.details).toEqual([])

    // Cargo from the page: the built page apps, and a page app's cargo.ts noted as dev's sample
    built('p', 'page')
    write('apps/p/cargo.ts', 'export default () => ({ sample: true })')
    const page: DoctorApp = {
      name: 'p',
      folder: 'apps/p',
      root: at('apps/p'),
      configFile: 'mariner.config.ts',
      config: { mariner: 'p', cargo: { mode: 'page' } },
    }
    expect(cargoCheck(context({ apps: [page] })).details).toEqual([
      "cargo from the page: p (a render call's cargo, or the script the backend embeds; else null)",
      'p: its cargo.ts is sample data for sail dev only (cargo mode page: never built)',
    ])

    // A config whose cargo is not a mode, an inline app without its line, a runtime one without its built cargo
    built('b', 'inline')
    fs.rmSync(at('dist/c/cargo.js'))
    const configured: DoctorApp = {
      name: 'a',
      folder: 'apps/a',
      root: at('apps/a'),
      configFile: 'mariner.config.ts',
      config: { mariner: 'a', cargo: { mode: 'ssr' as 'build' } },
    }
    const failed = cargoCheck(context({ apps: [configured] }))
    expect(failed).toMatchObject({ status: 'fail', fix: expect.stringContaining('cargo: { mode:') })
    expect(failed.details).toEqual([
      'apps/a/mariner.config.ts: cargo.mode must be one of build, runtime, inline, page, got "ssr"',
      'b: built with inline cargo, but its navigator.js does not start with the cargo line (changed after the build?)',
      'c: built with runtime cargo, but its built cargo (cargo.mjs) is missing (sail serve has nothing to run)',
    ])
  })

  it("checks server rendering: the ssr apps' configs and imports, and whether the build has their server modules", async () => {
    // This block's `app` writes a built app: the workspace's apps here
    const source = (name: string, config: DoctorApp['config']): DoctorApp => ({
      name,
      folder: `apps/${name}`,
      root: at('apps', name),
      configFile: 'mariner.config.ts',
      navigator: 'navigator.ts',
      config,
    })
    expect(await ssrCheck(context({ apps: [source('a', { mariner: 'a' })] }))).toMatchObject({
      status: 'skip',
      title: 'No app renders on the server (ssr: true in its mariner.config)',
    })

    const tides = source('tides', { mariner: 'tides', ssr: true })
    write('apps/tides/navigator.ts', "import App from './src/App.vue'\nexport const navigator = App\n")
    write(
      'apps/tides/src/App.vue',
      [
        '<script setup lang="ts">',
        "import type { Cart } from 'navigator:types-only'",
        "// import { old } from 'navigator:commented'",
        "import { tideOf } from './tide'",
        'defineProps<{ cart?: Cart }>()',
        '</script>',
        '<template><p>{{ tideOf() }}</p></template>',
      ].join('\n'),
    )
    write('apps/tides/src/tide.ts', "export const tideOf = () => 'high'\n")
    expect(await ssrCheck(context({ apps: [tides] }))).toMatchObject({
      status: 'ok',
      title: 'tides renders on the server (ssr: true, experimental)',
    })

    // Built before ssr: true: no server module
    write('dist/tides/navigator.js', 'export const navigator = 1\n')
    write('dist/tides/mariner-manifest.json', { name: 'tides', entry: 'navigator.js', files: [] })
    expect(await ssrCheck(context({ apps: [tides] }))).toMatchObject({
      status: 'warn',
      title:
        'dist has tides built without its server module: built before ssr: true (sail serve --render cannot render it)',
      fix: 'sail build -n tides',
    })
    write('dist/tides/mariner-manifest.json', {
      name: 'tides',
      entry: 'navigator.js',
      files: [],
      ssr: { server: 'server-a.mjs', css: [] },
    })
    expect(await ssrCheck(context({ apps: [tides] }))).toMatchObject({
      status: 'ok',
      title: 'tides renders on the server (ssr: true, experimental): dist has its server module',
    })

    // Its imports of other apps (reached by relative imports, import() of a string too): one with ssr: true loaded
    // with it at render time, one of its shared fleet bundled, one this workspace does not have a warning
    write(
      'apps/tides/src/tide.ts',
      "export { cart } from 'navigator:shop'\nimport { bell } from 'navigator:buoy'\nexport const tideOf = () => bell\n",
    )
    write('apps/tides/src/lazy.ts', "export const lazy = () => import('navigator:later')\n")
    write(
      'apps/tides/navigator.ts',
      "import App from './src/App.vue'\nimport './src/lazy'\nexport const navigator = App\n",
    )
    write('apps/shop/navigator.ts', 'export const navigator = {}\n')
    const shop = source('shop', { mariner: 'shop', ssr: true })
    const buoy = source('buoy', { mariner: 'buoy' })
    const fleets = { coast: { apps: ['tides', 'buoy'], mode: 'shared' as const } }
    expect(await ssrCheck(context({ apps: [tides, shop, buoy], fleets }))).toMatchObject({
      status: 'warn',
      title:
        'tides imports navigator:later, not in this workspace: the dist dir the render service reads needs its server module',
      details: [
        'tides imports shop (its server module loaded with it) and buoy (in its shared fleet: bundled into its server module)',
      ],
    })
    expect(
      await ssrCheck(context({ apps: [tides, shop, buoy, source('later', { mariner: 'later', ssr: true })], fleets })),
    ).toMatchObject({
      status: 'ok',
      title: 'tides, shop, later render on the server (ssr: true, experimental): dist has 1 of their server modules',
      details: [
        'tides imports later, shop (their server modules loaded with it) and buoy (in its shared fleet: bundled into its server module)',
      ],
    })

    // What fails: an import of an app without ssr: true outside its shared fleet (its renders load that app's server
    // module, never built), export * from another app (its server build refuses it), an ssr that is no boolean
    const later = source('later', { mariner: 'later' })
    write('apps/tides/src/all.ts', "export * from 'navigator:shop'\n")
    write(
      'apps/tides/navigator.ts',
      "import App from './src/App.vue'\nimport './src/lazy'\nexport * from './src/all'\nexport const navigator = App\n",
    )
    const vite = source('vite-ssr', { mariner: 'vite-ssr', ssr: { noExternal: true } as never })
    const failed = await ssrCheck(context({ apps: [tides, shop, later, vite] }))
    expect(failed).toMatchObject({
      status: 'fail',
      title: 'Apps with ssr: true whose server module cannot be built',
      fix: 'Set ssr to true, false or { cache, prerender }; give later ssr: true, or drop its import from the apps with ssr: true; export { a, b } from "navigator:…" in place of export * from it',
    })
    expect(failed.details).toEqual([
      "apps/vite-ssr/mariner.config.ts: ssr has no option noExternal: true, false or { cache?, prerender? } (server rendering). Vite's ssr options go in environments.ssr",
      'tides: apps/tides/src/all.ts has export * from "navigator:shop", which a server module cannot have (sail build fails it): re-export the names one by one',
      'tides: apps/tides/src/lazy.ts imports "navigator:later", and later has no ssr: true: its renders load later\'s server module, which is not built (they fail, the islands mount in the browser)',
    ])

    // A failure still names an app built before its ssr: true, and only the fixes for what failed
    write(
      'apps/tides/navigator.ts',
      "import App from './src/App.vue'\nimport './src/lazy'\nexport const navigator = App\n",
    )
    write('dist/tides/mariner-manifest.json', { name: 'tides', entry: 'navigator.js', files: [] })
    const both = await ssrCheck(context({ apps: [tides, later] }))
    expect(both).toMatchObject({
      status: 'fail',
      fix: 'Give later ssr: true, or drop its import from the apps with ssr: true; sail build -n tides',
    })
    expect(both.details.at(-1)).toBe(
      'dist has tides built without its server module: built before ssr: true (sail serve --render cannot render it)',
    )
    expect(await ssrCheck(context({ apps: [vite] }))).toMatchObject({
      status: 'fail',
      fix: 'Set ssr to true, false or { cache, prerender }',
    })
  })

  it('names the apps whose renders the render service keeps (ssr: { cache }), and a build with another policy', async () => {
    const source = (name: string, config: DoctorApp['config']): DoctorApp => ({
      name,
      folder: `apps/${name}`,
      root: at('apps', name),
      configFile: 'mariner.config.ts',
      navigator: 'navigator.ts',
      config,
    })
    write('apps/tides/navigator.ts', 'export const navigator = {}\n')
    write('apps/buoy/navigator.ts', 'export const navigator = {}\n')
    const tides = source('tides', {
      mariner: 'tides',
      ssr: { cache: { maxAge: 30, vary: { headers: ['Accept-Language'], cookies: ['region', 'unit'] } } },
    })
    const buoy = source('buoy', { mariner: 'buoy', ssr: { cache: true } })
    expect(await ssrCheck(context({ apps: [tides, buoy] }))).toMatchObject({
      status: 'ok',
      title: 'tides, buoy render on the server (ssr: true, experimental)',
      details: [
        "tides: its islands' renders kept 30 s by the render service (ssr.cache), per the header accept-language and the cookies region, unit",
        "buoy: its islands' renders kept 60 s by the render service (ssr.cache)",
      ],
    })

    // Built with the policy it has now, and with none (before its ssr.cache)
    const policy = { maxAge: 30, vary: { headers: ['accept-language'], cookies: ['region', 'unit'] } }
    for (const [app, cache] of [
      ['tides', policy],
      ['buoy', undefined],
    ] as const) {
      write(`dist/${app}/navigator.js`, 'export const navigator = 1\n')
      write(`dist/${app}/mariner-manifest.json`, {
        name: app,
        entry: 'navigator.js',
        files: [],
        ssr: { server: 'server-a.mjs', css: [], ...(cache && { cache }) },
      })
    }
    expect(await ssrCheck(context({ apps: [tides, buoy] }))).toMatchObject({
      status: 'warn',
      title:
        'dist has buoy built with another ssr.cache than its config says (the render service keeps its renders as built)',
      fix: 'sail build -n buoy',
    })
  })

  it("fails a Preact app with ssr: true without preact-render-to-string, its server entry's renderer", async () => {
    const glow: DoctorApp = {
      name: 'glow',
      folder: 'apps/glow',
      root: at('apps', 'glow'),
      configFile: 'mariner.config.ts',
      navigator: 'navigator.ts',
      config: { mariner: 'glow', ssr: true },
    }
    write('apps/glow/navigator.ts', 'export const navigator = {}\n')
    write('apps/glow/node_modules/preact/package.json', { name: 'preact', version: '11.3.0' })
    const failed = await ssrCheck(context({ apps: [glow] }))
    expect(failed).toMatchObject({
      status: 'fail',
      title: 'Apps with ssr: true whose server module cannot be built',
      details: [
        'glow (apps/glow): a Preact app with ssr: true, and preact-render-to-string is not installed: its server module renders with it (sail build cannot resolve it)',
      ],
      fix: expect.stringMatching(
        /^Install preact-render-to-string in apps\/glow \(\w+ (?:add|install) preact-render-to-string\)$/,
      ),
    })
    // Installed (here or further up): renders; an app without Preact needs none
    write('apps/glow/node_modules/preact-render-to-string/package.json', {
      name: 'preact-render-to-string',
      version: '6.8.4',
    })
    expect(await ssrCheck(context({ apps: [glow] }))).toMatchObject({ status: 'ok' })
    fs.rmSync(at('apps/glow/node_modules'), { recursive: true })
    expect(await ssrCheck(context({ apps: [glow] }))).toMatchObject({ status: 'ok' })
  })

  it('fails a Svelte app with ssr: true on a Svelte without idPrefix (before 5.20)', async () => {
    const tide: DoctorApp = {
      name: 'tide',
      folder: 'apps/tide',
      root: at('apps', 'tide'),
      configFile: 'mariner.config.ts',
      navigator: 'navigator.ts',
      config: { mariner: 'tide', ssr: true },
    }
    write('apps/tide/navigator.ts', 'export const navigator = {}\n')
    write('apps/tide/node_modules/svelte/package.json', { name: 'svelte', version: '5.19.4' })
    expect(await ssrCheck(context({ apps: [tide] }))).toMatchObject({
      status: 'fail',
      details: [
        "tide (apps/tide): a Svelte app with ssr: true on svelte 5.19.4: its server render and hydration need 5.20.0 or later ($props.id() and render()'s idPrefix: the ids hydration finds)",
      ],
      fix: expect.stringMatching(/^Upgrade svelte in apps\/tide \(\w+ (?:add|install) svelte@\^5\.20\.0\)$/),
    })
    write('apps/tide/node_modules/svelte/package.json', { name: 'svelte', version: '5.60.2' })
    expect(await ssrCheck(context({ apps: [tide] }))).toMatchObject({ status: 'ok' })
  })

  it('fails a Solid app with ssr: true before Solid 2 or without @solidjs/web; warns about its plugin without ssr', async () => {
    const lamp: DoctorApp = {
      name: 'lamp',
      folder: 'apps/lamp',
      root: at('apps', 'lamp'),
      configFile: 'mariner.config.ts',
      navigator: 'navigator.ts',
      config: { mariner: 'lamp', ssr: true },
    }
    write('apps/lamp/navigator.ts', 'export const navigator = {}\n')
    write('apps/lamp/node_modules/solid-js/package.json', { name: 'solid-js', version: '1.9.9' })
    expect(await ssrCheck(context({ apps: [lamp] }))).toMatchObject({
      status: 'fail',
      details: [
        'lamp (apps/lamp): a Solid app with ssr: true on solid-js 1.9.9: mariner-fe/navigator/solid is for Solid 2 (solid-js and @solidjs/web 2)',
      ],
      fix: expect.stringMatching(
        /^Upgrade Solid in apps\/lamp \(\w+ (?:add|install) solid-js@\^2\.0\.0 @solidjs\/web@\^2\.0\.0\)$/,
      ),
    })
    write('apps/lamp/node_modules/solid-js/package.json', { name: 'solid-js', version: '2.0.5' })
    expect(await ssrCheck(context({ apps: [lamp] }))).toMatchObject({
      status: 'fail',
      details: [
        'lamp (apps/lamp): a Solid app with ssr: true, and @solidjs/web is not installed: its server module renders with it (sail build cannot resolve it)',
      ],
      fix: expect.stringMatching(/^Install @solidjs\/web in apps\/lamp \(\w+ (?:add|install) @solidjs\/web\)$/),
    })
    write('apps/lamp/node_modules/@solidjs/web/package.json', { name: '@solidjs/web', version: '2.0.5' })
    expect(await ssrCheck(context({ apps: [lamp] }))).toMatchObject({ status: 'ok' })

    // The plugin made without ssr: true (its main plugin, not the one ssr: true adds)
    const plugins = (ssr: boolean) => [
      [{ name: 'solid:boundary-modules' }, { name: 'solid' }, ...(ssr ? [{ name: 'solid:client-build-first' }] : [])],
    ]
    const plain = { ...lamp, config: { ...lamp.config, plugins: plugins(false) } } as DoctorApp
    expect(await ssrCheck(context({ apps: [plain] }))).toMatchObject({
      status: 'warn',
      title:
        'lamp (apps/lamp): a Solid app with ssr: true whose @solidjs/vite-plugin is made without { ssr: true }: its components compile without hydration keys, so every island is rendered again in the browser',
      fix: 'solid({ ssr: true }) in its mariner.config',
    })
    const made = { ...lamp, config: { ...lamp.config, plugins: plugins(true) } } as DoctorApp
    expect(await ssrCheck(context({ apps: [made] }))).toMatchObject({ status: 'ok' })
  })

  it('fails a Lit app with ssr: true without @lit-labs/ssr (its server renderer, experimental)', async () => {
    const glow: DoctorApp = {
      name: 'glow',
      folder: 'apps/glow',
      root: at('apps', 'glow'),
      configFile: 'mariner.config.ts',
      navigator: 'navigator.ts',
      config: { mariner: 'glow', ssr: true },
    }
    write('apps/glow/navigator.ts', 'export const navigator = {}\n')
    write('apps/glow/node_modules/lit/package.json', { name: 'lit', version: '3.3.3' })
    expect(await ssrCheck(context({ apps: [glow] }))).toMatchObject({
      status: 'fail',
      details: [
        'glow (apps/glow): a Lit app with ssr: true, and @lit-labs/ssr is not installed: its server module renders with it (sail build cannot resolve it)',
      ],
      fix: expect.stringMatching(/^Install @lit-labs\/ssr in apps\/glow \(\w+ (?:add|install) @lit-labs\/ssr\)$/),
    })
    write('apps/glow/node_modules/@lit-labs/ssr/package.json', { name: '@lit-labs/ssr', version: '4.1.0' })
    expect(await ssrCheck(context({ apps: [glow] }))).toMatchObject({ status: 'ok' })
  })

  it('checks the releases: each can go live, the live ones are recorded, the index and canaries match', async () => {
    expect(releasesCheck(context())).toMatchObject({ status: 'skip', title: 'No build in dist' })
    write('dist/a/navigator.js', 'export const navigator = 1')
    write('dist/a/navigator-Aaaaaaaa.js', 'export const navigator = 1')
    expect(releasesCheck(context())).toMatchObject({
      status: 'skip',
      title: 'dist: no releases (sail build records one per app)',
    })
    const manifest = {
      version: 1,
      name: 'a',
      entry: 'navigator-Aaaaaaaa.js',
      exports: ['navigator'],
      files: ['navigator-Aaaaaaaa.js'],
      integrity: {},
      navigators: [],
      shared: {},
      cargo: null,
      links: 'pinned',
    }
    const record = (id: string, extra: object = {}) =>
      write(`dist/_releases/a/${id}/release.json`, {
        version: 1,
        app: 'a',
        id,
        at: '2026-12-01T10:00:00.000Z',
        manifest,
        ...extra,
      })
    record('v1')
    record('v2', { manifest: { ...manifest, entry: 'navigator-Bbbbbbbb.js', files: ['navigator-Bbbbbbbb.js'] } })
    write('dist/a/mariner-manifest.json', {
      ...manifest,
      entry: 'navigator.js',
      files: [],
      release: { id: 'v1', at: '' },
    })
    write('dist/_releases/a/canary.json', { release: 'v9', share: 10 })
    expect(releasesCheck(context())).toMatchObject({
      status: 'warn',
      title: 'dist: releases that cannot go live, or an index out of date',
      details: [
        '_releases/mariner-releases.json does not match the records (a merged dir)',
        'a@v2: 1 file missing (a/navigator-Bbbbbbbb.js)',
        'a: its canary names v9, which it does not have',
      ],
    })
    write('dist/_releases/a/canary.json', { release: 'v2', share: 10 })
    write('dist/a/navigator-Bbbbbbbb.js', 'export const navigator = 2')
    const { indexReleases } = await import('../../server/releases/records')
    await indexReleases(at('dist'))
    expect(releasesCheck(context())).toMatchObject({
      status: 'ok',
      title: 'dist: 2 releases of 1 app, canary a@v2 10%',
    })

    // A shared package's releases: counted, and each must have its files
    const sharedRecord = (id: string, file: string) =>
      write(`dist/_releases/_shared/vue@3/${id}/release.json`, {
        version: 1,
        package: 'vue@3',
        id,
        at: '2026-12-01T10:00:00.000Z',
        manifest: { name: 'vue', version: '3.5.0', line: '3', entries: { vue: file }, files: [file] },
      })
    sharedRecord('s1', 'vue@3/index-Vvvvvvv1.js')
    sharedRecord('s2', 'vue@3/index-Vvvvvvv2.js')
    write('dist/_shared/vue@3/index-Vvvvvvv2.js', 'export default 2')
    await indexReleases(at('dist'))
    expect(releasesCheck(context())).toMatchObject({
      status: 'warn',
      details: ['vue@3 s1: 1 file missing (_shared/vue@3/index-Vvvvvvv1.js)'],
    })
    write('dist/_shared/vue@3/index-Vvvvvvv1.js', 'export default 1')
    expect(releasesCheck(context())).toMatchObject({
      status: 'ok',
      title: 'dist: 2 releases of 1 app, 2 releases of 1 shared package, canary a@v2 10%',
    })

    // An app live with the shared packages of its build (sail rollback --with-shared): said, with the way back
    record('v1', {
      own: { entry: 'navigator-Aaaaaaaa.js', files: [], integrity: {}, pins: {}, shared: { 'vue@3': 's1' } },
    })
    write('dist/a/mariner-manifest.json', {
      ...manifest,
      entry: 'navigator.js',
      files: [],
      release: { id: 'v1', at: '' },
      ownPins: true,
    })
    await indexReleases(at('dist'))
    expect(releasesCheck(context())).toMatchObject({
      status: 'warn',
      title: 'dist: an app runs its own shared packages (sail rollback --with-shared)',
      details: ['a: v1 runs with the shared packages of its build (vue@3 s1), its own copy of each on a page'],
      fix: expect.stringContaining('sail promote <app> <id> (without --with-shared)'),
    })
  })

  it("checks each app's imports of the others against their exports, as sail check does", () => {
    expect(exportsCheck(context())).toMatchObject({ status: 'skip', title: 'No build in dist' })
    const manifest = (name: string, exports: string[], imports?: Record<string, string[]>) =>
      write(`dist/${name}/mariner-manifest.json`, {
        version: 1,
        name,
        entry: 'navigator.js',
        exports,
        files: [],
        integrity: {},
        navigators: [],
        shared: {},
        cargo: null,
        ...(imports && { imports }),
      })
    manifest('shared', ['pinia'])
    expect(exportsCheck(context())).toMatchObject({ status: 'skip', title: expect.stringContaining('built before') })

    manifest('app1', ['navigator'], { shared: ['pinia', 'useCounter'] })
    expect(exportsCheck(context())).toMatchObject({
      status: 'fail',
      title: "dist: 1 import of another app's navigator not exported",
      details: ['app1 imports useCounter from navigator:shared, which shared does not export'],
      fix: expect.stringContaining('sail check'),
    })
    manifest('shared', ['pinia', 'useCounter'])
    expect(exportsCheck(context())).toMatchObject({
      status: 'ok',
      title: "dist: every import of another app's navigator is exported (1 pair)",
    })
  })

  /** A built app: navigator.js is its code (linked), or a pointer to `navigator-h.js` (--import-map) */
  const app = (
    name: string,
    links: 'pinned' | 'pointer',
    code: string,
    pins: Record<string, string> = {},
    extra: Record<string, unknown> = {},
  ) => {
    const entry = links === 'pinned' ? 'navigator.js' : 'navigator-Hh00Hh00.js'
    write(`dist/${name}/${entry}`, code)
    if (links === 'pointer') write(`dist/${name}/navigator.js`, `export * from "./${entry}"\n`)
    write(`dist/${name}/mariner-manifest.json`, {
      version: 1,
      name,
      entry,
      ...(links === 'pointer' && { pointer: 'navigator.js' }),
      exports: ['navigator'],
      files: links === 'pointer' ? [entry] : [],
      integrity: {},
      navigators: [],
      shared: {},
      cargo: null,
      links,
      pins,
      ...extra,
    })
  }
  /** vue@3 in `_shared/`: its hashed entry, and its pointer (--import-map) */
  const vue = (links: 'pinned' | 'pointer') => {
    write('dist/_shared/vue@3/index-Vv00Vv00.js', 'export const ref = 1\n')
    if (links === 'pointer') write('dist/_shared/vue@3/index.js', 'export * from "./index-Vv00Vv00.js"\n')
    write('dist/_shared/vue@3/mariner-package.json', {
      name: 'vue',
      version: '3.5.0',
      line: '3',
      entries: { vue: 'vue@3/index-Vv00Vv00.js' },
      pointers: links === 'pointer' ? { vue: 'vue@3/index.js' } : {},
      files: ['vue@3/index-Vv00Vv00.js'],
      integrity: {},
      links,
      pins: {},
    })
  }

  it('skips without a build, and passes a linked build', async () => {
    expect(await linksCheck(context())).toMatchObject({ status: 'skip', title: 'No build in dist' })
    write('dist/_shared/x.js')
    expect(await linksCheck(context())).toMatchObject({ status: 'skip', title: 'No built apps in dist' })

    vue('pinned')
    app('a', 'pinned', 'import { ref } from "/_shared/vue@3/index-Vv00Vv00.js"\nexport const navigator = ref\n', {
      '/_shared/vue@3/index.js': '/_shared/vue@3/index-Vv00Vv00.js',
    })
    expect(await linksCheck(context())).toMatchObject({
      status: 'ok',
      title: 'dist: 1 built app, linked to _shared (1 import pinned)',
    })
    // An app live with the shared modules of its build (--with-shared) is built too; the link leaves it be
    app(
      'b',
      'pinned',
      'import { ref } from "/_shared/vue@3/index-Oo00Oo00.js"\nexport const navigator = ref\n',
      {},
      {
        ownPins: true,
      },
    )
    expect(await linksCheck(context())).toMatchObject({
      status: 'ok',
      title: 'dist: 2 built apps, linked to _shared (1 import pinned)',
    })
  })

  it('warns on a dir that is not linked yet, and fails on modules a page would miss', async () => {
    vue('pinned')
    app('a', 'pinned', 'import { ref } from "/_shared/vue@3/index.js"\nexport const navigator = ref\n')
    expect(await linksCheck(context())).toMatchObject({
      status: 'warn',
      title: 'dist is not linked: these files would change',
      details: ['a/navigator.js'],
      fix: expect.stringContaining('sail link'),
    })

    app('b', 'pinned', 'import { x } from "/_shared/pinia@3/index.js"\nexport const navigator = x\n')
    expect(await linksCheck(context())).toMatchObject({
      status: 'fail',
      title: 'dist: pages would load modules it does not have',
      details: ['shared "pinia@3" is loaded by b but is not in the shared dir'],
    })
  })

  it('passes an --import-map build, and warns on one mixed with linked builds', async () => {
    vue('pointer')
    app('a', 'pointer', 'import { ref } from "/_shared/vue@3/index.js"\nexport const navigator = ref\n')
    expect(await linksCheck(context())).toMatchObject({
      status: 'ok',
      title: 'dist: 1 built app, import-map mode (pointers)',
    })

    app('b', 'pinned', 'import { ref } from "/_shared/vue@3/index-Vv00Vv00.js"\nexport const navigator = ref\n')
    expect(await linksCheck(context())).toMatchObject({
      status: 'warn',
      title: 'dist mixes linked builds and --import-map builds',
      details: ['linked: b', '--import-map: a, vue@3'],
    })
  })

  it('reads URLs under the root base', async () => {
    write('dist/mfe/_shared/vue@3/index-Vv00Vv00.js', 'export const ref = 1\n')
    write('dist/mfe/_shared/vue@3/mariner-package.json', {
      name: 'vue',
      version: '3.5.0',
      line: '3',
      entries: { vue: 'vue@3/index-Vv00Vv00.js' },
      pointers: {},
      files: ['vue@3/index-Vv00Vv00.js'],
      integrity: {},
      links: 'pinned',
    })
    write(
      'dist/mfe/a/navigator.js',
      'import { ref } from "/mfe/_shared/vue@3/index-Vv00Vv00.js"\nexport const n = ref\n',
    )
    write('dist/mfe/a/mariner-manifest.json', {
      version: 1,
      name: 'a',
      entry: 'navigator.js',
      exports: ['n'],
      files: [],
      integrity: {},
      navigators: [],
      shared: {},
      cargo: null,
      links: 'pinned',
    })
    expect(await linksCheck(context({ distRoot: at('dist/mfe'), rootBase: 'mfe' }))).toMatchObject({
      status: 'ok',
      title: 'dist/mfe: 1 built app, linked to _shared (1 import pinned)',
    })
  })
})

describe('the cache store (SAIL_CACHE_STORE)', () => {
  const kept = (name: string) => app(name, { config: { mariner: name, ssr: { cache: { maxAge: 30 } } } })
  const peers = { vite: '^8.0.0', typescript: '>=5', unstorage: '^1.17.0 || ^2.0.0-beta.0' }
  const store = (overrides: Partial<DoctorContext> = {}) =>
    cacheStoreCheck(
      context({
        apps: [kept('shop'), app('plain')],
        cli: { peerDependencies: peers },
        marinerRoot: at('node_modules/mariner-fe'),
        reachable: async () => true,
        ...overrides,
      }),
    )

  it('is skipped without one, naming the apps each process keeps apart', async () => {
    expect(await store()).toMatchObject({
      status: 'skip',
      title: "No cache store (serve.cacheStore, SAIL_CACHE_STORE): each sail serve process keeps shop's renders apart",
    })
    expect(await store({ apps: [app('plain')], cacheStore: ' ' })).toMatchObject({
      status: 'skip',
      title: 'No cache store (serve.cacheStore, SAIL_CACHE_STORE)',
    })
  })

  it('fails a spec it cannot read', async () => {
    expect(await store({ cacheStore: 'memcached://localhost' })).toMatchObject({
      status: 'fail',
      title: 'The cache store (serve.cacheStore, SAIL_CACHE_STORE) cannot be used',
      details: [expect.stringContaining('redis://host:port')],
      fix: expect.stringContaining('fs:<dir>'),
    })
  })

  it('fails when unstorage or ioredis is not installed next to mariner-fe', async () => {
    install('node_modules/mariner-fe', 'placeholder', '1.0.0')
    expect(await store({ cacheStore: 'redis://:secret@localhost:6390/1' })).toMatchObject({
      status: 'fail',
      title:
        'Cache store redis://:***@localhost:6390/1: unstorage and ioredis are not installed next to mariner-fe (sail serve --cache-store fails at start)',
      fix: 'install unstorage and ioredis next to mariner-fe (npm install unstorage ioredis)',
    })
    install('', 'unstorage', '1.17.6')
    expect(await store({ cacheStore: 'redis://localhost:6390' })).toMatchObject({
      status: 'fail',
      fix: 'install ioredis next to mariner-fe (npm install ioredis)',
    })
    // A directory needs unstorage alone
    expect(await store({ cacheStore: 'fs:.cache/mariner' })).toMatchObject({
      status: 'ok',
      title: `Cache store fs:${at('.cache/mariner')} (unstorage 1.17.6): shop's renders shared between processes`,
    })
  })

  it('warns about a Redis nothing answers at, an unstorage outside the range and no app keeping renders', async () => {
    install('', 'unstorage', '1.17.6')
    install('', 'ioredis', '5.11.1')
    const asked: [string, number][] = []
    const nobody = async (host: string, port: number) => (asked.push([host, port]), false)
    expect(await store({ cacheStore: 'redis://[::1]', reachable: nobody })).toMatchObject({
      status: 'warn',
      title: 'Cache store redis://[::1]: nothing answers there (sail serve renders without it until it does)',
    })
    expect(asked).toEqual([['::1', 6379]])
    expect(await store({ cacheStore: 'redis://localhost:6390', apps: [app('plain')] })).toMatchObject({
      status: 'warn',
      title: expect.stringContaining('no app keeps its renders'),
    })
    install('', 'unstorage', '1.9.0')
    expect(await store({ cacheStore: 'redis://localhost:6390' })).toMatchObject({
      status: 'warn',
      title: "unstorage 1.9.0 is outside mariner-fe's range ^1.17.0 || ^2.0.0-beta.0",
    })
    install('', 'unstorage', '2.0.0-beta.0')
    expect(await store({ cacheStore: 'redis://localhost:6390' })).toMatchObject({
      status: 'ok',
      title: "Cache store redis://localhost:6390 (unstorage 2.0.0-beta.0): shop's renders shared between processes",
    })
  })
})

describe('DOCTOR_GROUPS', () => {
  it('runs every check once, group by group', async () => {
    const checks = []
    for (const [group, run] of DOCTOR_GROUPS) {
      for (const check of await run(context({ apps: [app('a')] }))) {
        expect(check.group).toBe(group)
        checks.push(check.id)
      }
    }
    expect(new Set(checks).size).toBe(checks.length)
    expect(checks).toEqual([
      'node',
      'typescript',
      'apps',
      'configs',
      'navigators',
      'names',
      'fleet-config',
      'fleet-apps',
      'fleet-options',
      'settings',
      'vite',
      'shared-installed',
      'shared-ranges',
      'dev-port',
      'hmr-ports',
      'https-cert',
      'host-template',
      'types',
      'links',
      'import-map',
      'island',
      'cargo',
      'ssr',
      'cache-store',
      'releases',
      'exports',
    ])
  })
})
