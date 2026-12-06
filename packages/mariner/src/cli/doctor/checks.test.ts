import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MarinerUserConfig } from '../../config'
import {
  appsCheck,
  certificateCheck,
  configsCheck,
  defineConfigCheck,
  DOCTOR_GROUPS,
  type DoctorContext,
  fleetAppsCheck,
  fleetConfigCheck,
  hmrCheck,
  importMapCheck,
  keepsExports,
  linksCheck,
  namesCheck,
  navigatorsCheck,
  nodeCheck,
  portCheck,
  sharedInstalledCheck,
  sharedRangesCheck,
  typescriptCheck,
  typesCheck,
  viteCheck,
} from './checks'
import type { DoctorApp } from './workspace'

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

/** What defineMarinerConfig() adds: the setting the define-config check looks for */
const DEFINED = { build: { rolldownOptions: { preserveEntrySignatures: 'exports-only' } } } as MarinerUserConfig

const app = (name: string, options: Partial<DoctorApp> = {}): DoctorApp => ({
  name,
  folder: `apps/${name}`,
  root: at('apps', name),
  configFile: 'mariner.config.ts',
  navigator: 'navigator.ts',
  config: { ...DEFINED, mariner: name },
  ...options,
})

const context = (overrides: Partial<DoctorContext> = {}): DoctorContext => ({
  cwd,
  apps: [],
  fleetText: null,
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

  it("fails on a config without defineMarinerConfig(): its build would drop the navigator's exports", () => {
    expect(keepsExports(DEFINED)).toBe(true)
    expect(keepsExports({ mariner: 'x' })).toBe(false)
    expect(keepsExports({ build: { rolldownOptions: { preserveEntrySignatures: false } } } as MarinerUserConfig)).toBe(
      false,
    )
    expect(defineConfigCheck(context({ apps: [app('a')] })).status).toBe('ok')
    expect(
      defineConfigCheck(context({ apps: [app('a'), app('plain', { config: { mariner: 'plain' } })] })),
    ).toMatchObject({
      status: 'fail',
      details: ['plain: apps/plain/mariner.config.ts'],
      fix: expect.stringContaining('defineMarinerConfig'),
    })
    // A config that did not load is the configs check's
    expect(defineConfigCheck(context({ apps: [app('a', { config: undefined })] })).status).toBe('skip')
  })

  it('checks fleet.config.json and the apps its fleets name', () => {
    expect(fleetConfigCheck(context()).status).toBe('skip')
    const fleets = { web: { apps: ['a', 'appp'], mode: 'shared' as const } }
    expect(fleetConfigCheck(context({ fleetText: '{}', fleets }))).toMatchObject({
      status: 'ok',
      title: 'fleet.config.json: 1 fleet (web)',
    })
    expect(
      fleetConfigCheck(context({ fleetText: '{', fleetProblem: 'Ignoring fleet.config.json: it is not valid JSON' })),
    ).toMatchObject({ status: 'fail', title: 'fleet.config.json: it is not valid JSON' })
    const check = fleetAppsCheck(context({ apps: [app('a'), app('app')], fleets }))
    expect(check.status).toBe('warn')
    expect(check.details).toHaveLength(1)
    expect(check.details[0]).toContain('appp')
    expect(fleetAppsCheck(context({ apps: [app('a'), app('appp')], fleets })).status).toBe('ok')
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
    app(name, { config: { ...DEFINED, mariner: name, shared } })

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

    it('skips without one, and tells a valid, a renewed and a stuck one apart', () => {
      expect(certificateCheck(context()).status).toBe('skip')
      write(FILE, expired.pem)
      // Before it expired
      expect(certificateCheck(context({ now: expired.validTo - 2 * DAY }))).toMatchObject({
        status: 'ok',
        title: expect.stringMatching(/^HTTPS certificate valid until \d{4}-\d\d-\d\d$/),
      })
      // Expired in a file sail dev --https still reuses (younger than 30 days): browsers refuse it
      expect(certificateCheck(context())).toMatchObject({
        status: 'warn',
        title: expect.stringMatching(/and sail dev --https still uses it$/),
        fix: `Delete ${FILE}: sail dev --https makes a new one`,
      })
      // Expired in an old file: replaced on the next start
      expect(certificateCheck(context({ now: Date.now() + 31 * DAY }))).toMatchObject({
        status: 'ok',
        title: expect.stringMatching(/sail dev --https makes a new one$/),
      })
    })

    it('warns about a file without a certificate', () => {
      write(FILE, 'not a certificate')
      expect(certificateCheck(context())).toMatchObject({ status: 'warn', title: `${FILE} holds no certificate` })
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
      fix: 'sail generate --all (in sail dev, press t)',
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

  it('a linked build needs no import map, and does not read one', () => {
    write('dist/a/mariner-manifest.json', { name: 'a', links: 'pinned' })
    expect(importMapCheck(context())).toMatchObject({ status: 'skip', title: 'dist: linked, no import map needed' })
    write('dist/importmap.json', { imports: {} })
    expect(importMapCheck(context())).toMatchObject({
      status: 'warn',
      title: 'dist/importmap.json: linked code does not read it',
    })
  })

  /** A built app: navigator.js is its code (linked), or a pointer to `navigator-h.js` (--import-map) */
  const app = (name: string, links: 'pinned' | 'pointer', code: string, pins: Record<string, string> = {}) => {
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
      'define-config',
      'fleet-config',
      'fleet-apps',
      'vite',
      'shared-installed',
      'shared-ranges',
      'dev-port',
      'hmr-ports',
      'https-cert',
      'types',
      'links',
      'import-map',
    ])
  })
})
