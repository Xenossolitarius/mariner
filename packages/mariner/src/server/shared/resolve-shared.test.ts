import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Plugin, ResolvedConfig } from 'vite'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { MarinerProject } from '../../setup/setup'
import { callLoad, callResolveId, filteredOut } from '../plugins/__integration__/hooks'
import { MARINER_FE_LISTED, resolveShared, type ResolveSharedOptions } from './resolve-shared'

// Lighthouse's core, shared by every app without listing it: a fake mariner-fe 3.1.0 installed in a temp workspace

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-resolve-shared-')))
const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
}
const marinerFe = path.join(root, 'node_modules', 'mariner-fe')
write(path.join(marinerFe, 'package.json'), {
  name: 'mariner-fe',
  version: '3.1.0',
  type: 'module',
  peerDependencies: { vite: '^8.0.0', vue: '^3.3.0' },
  peerDependenciesMeta: { vue: { optional: true } },
})
const binding = path.join(marinerFe, 'dist', 'lighthouse', 'vue.mjs')
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const project = (mariner: string, dir = mariner): MarinerProject => ({
  mariner,
  root: path.join(root, dir),
  navigator: 'navigator.ts',
  isJs: false,
  isValid: true,
  packageJson: null,
  configFile: { path: path.join(root, dir, 'mariner.config.ts'), config: { mariner }, dependencies: [] },
})
const app1 = project('app1')
const app2 = project('app2')
write(path.join(app1.root, 'package.json'), { devDependencies: { 'mariner-fe': '^3.0.0' } })

const plugin = (options: Partial<ResolveSharedOptions> = {}) =>
  resolveShared({ projects: [app1], shared: new Map(), ...options })

/** `configResolved` as Vite calls it: `serve` with the dev server's origin, or `build` */
const resolved = (target: Plugin, command: 'serve' | 'build', warn = vi.fn()) => {
  const config = {
    command,
    server: { origin: 'http://localhost:3000' },
    build: { rolldownOptions: {} },
    logger: { warn },
  } as unknown as ResolvedConfig
  ;(target.configResolved as (config: ResolvedConfig) => void)(config)
  return warn
}

const importIn = (target: Plugin, importer: string, source = 'mariner-fe/lighthouse') =>
  callResolveId(target, source, importer, { kind: 'import-statement' })

describe("resolveShared: Lighthouse's core, shared without listing it", () => {
  it("an app's own import is its facade, which imports the shared URL attributed to the app", () => {
    const shared = plugin()
    expect(importIn(shared, path.join(app1.root, 'src', 'cart.ts'))).toEqual({ id: '\0mariner-lighthouse:app1' })
    // The facade id resolves to itself (Vite's dev server asks again by its /@id/ URL)
    expect(callResolveId(shared, '\0mariner-lighthouse:app1')).toBe('\0mariner-lighthouse:app1')

    const facade = callLoad(shared, '\0mariner-lighthouse:app1') as string
    expect(facade).toContain('import { forApp } from "/_shared/mariner-fe@3/lighthouse.js"')
    expect(facade).toContain('export { forApp, serverValue } from "/_shared/mariner-fe@3/lighthouse.js"')
    expect(facade).not.toContain('createRuntime')
    expect(facade).toContain('forApp("app1")')
    expect(facade).toContain('export const lighthouse = /* @__PURE__ */ bound("lighthouse")')
    // The facade's own import of the URL is external
    expect(callResolveId(shared, '/_shared/mariner-fe@3/lighthouse.js', '\0mariner-lighthouse:app1')).toEqual({
      id: '/_shared/mariner-fe@3/lighthouse.js',
      external: true,
    })

    expect(shared.usage('app1')).toEqual({
      'mariner-fe@3': {
        name: 'mariner-fe',
        range: '^3.0.0',
        version: '3.1.0',
        line: '3',
        specifiers: ['mariner-fe/lighthouse'],
      },
    })
  })

  it("a dependency's import (a binding in node_modules) takes the shared URL itself: no facade", () => {
    const shared = plugin({ rootBase: 'cdn' })
    expect(importIn(shared, binding)).toEqual({ id: '/cdn/_shared/mariner-fe@3/lighthouse.js', external: true })
    expect(shared.resolutions()).toEqual([
      expect.objectContaining({ mariner: null, specifier: 'mariner-fe/lighthouse' }),
    ])
    // Dependencies' imports count for the app (navigatorOutput keeps the core only where the app imports it)
    expect(Object.keys(shared.usage('app1'))).toEqual(['mariner-fe@3'])
  })

  it('in dev, the URLs are full URLs on the dev server, the facade imports one too', () => {
    const shared = plugin()
    resolved(shared, 'serve')
    expect(importIn(shared, binding)).toEqual({
      id: 'http://localhost:3000/_shared/mariner-fe@3/lighthouse.js',
      external: true,
    })
    expect(importIn(shared, path.join(app1.root, 'navigator.ts'))).toEqual({ id: '\0mariner-lighthouse:app1' })
    expect(callLoad(shared, '\0mariner-lighthouse:app1')).toContain(
      'import { forApp } from "http://localhost:3000/_shared/mariner-fe@3/lighthouse.js"',
    )
  })

  it("dev: the facade loads by the app's install too, before any import resolved (a page kept across a restart)", () => {
    expect(callLoad(plugin(), '\0mariner-lighthouse:app1')).toContain('/_shared/mariner-fe@3/lighthouse.js')
    expect(callLoad(plugin(), '\0mariner-lighthouse:unknown')).toBeNull()
  })

  it('dev: Vite pre-bundles neither the core nor what imports it by URL, even with nothing listed in shared', () => {
    const shared = plugin()
    type DevConfig = { optimizeDeps: { exclude: string[]; rolldownOptions: { plugins: Plugin[] } } }
    const config = (shared.config as (config: object, env: { command: string }) => DevConfig)(
      { optimizeDeps: { exclude: ['other'] } },
      { command: 'serve' },
    )
    expect(config.optimizeDeps.exclude).toEqual(['other', 'mariner-fe/lighthouse', 'mariner-fe/helm'])
    const [deps] = config.optimizeDeps.rolldownOptions.plugins
    resolved(shared, 'serve')
    // A pre-bundled binding imports the core by URL, root-relative (Vite caches the bundle across sessions, so no
    // origin in it); the deps' code never gets a facade
    expect(callResolveId(deps, 'mariner-fe/lighthouse', binding, { kind: 'import-statement' })).toEqual({
      id: '/_shared/mariner-fe@3/lighthouse.js',
      external: true,
    })
    // Served, the bundle's import goes through the plugin again: the session's full URL
    expect(callResolveId(shared, '/_shared/mariner-fe@3/lighthouse.js', binding, {})).toEqual({
      id: 'http://localhost:3000/_shared/mariner-fe@3/lighthouse.js',
      external: true,
    })
    expect(callResolveId(deps, 'mariner-fe/lighthouse', path.join(app1.root, 'a.ts'), {})).toMatchObject({
      external: true,
    })
    expect(callResolveId(deps, 'react', binding, {})).toBe(filteredOut)
    // A build has no dev config
    expect((shared.config as (config: object, env: { command: string }) => unknown)({}, { command: 'build' })).toBe(
      undefined,
    )
  })

  it('only the core: every other mariner-fe import stays bundled, and its peers warn about nothing', () => {
    const shared = plugin()
    expect(importIn(shared, path.join(app1.root, 'navigator.ts'), 'mariner-fe/lighthouse/vue')).toBe(filteredOut)
    expect(importIn(shared, path.join(app1.root, 'navigator.ts'), 'mariner-fe/navigator')).toBe(filteredOut)
    expect(importIn(shared, path.join(app1.root, 'navigator.ts'), 'mariner-fe')).toBe(filteredOut)
    expect(importIn(shared, path.join(app1.root, 'navigator.ts'), 'vite')).toBe(filteredOut)
    expect(resolved(shared, 'build')).not.toHaveBeenCalled()
  })

  it("shared: ['mariner-fe'] warns and changes nothing: the core shared, the rest bundled, no peer warning", () => {
    const shared = plugin({ shared: new Map([['mariner-fe', null]]) })
    const warn = resolved(shared, 'build')
    expect(warn).toHaveBeenCalledExactlyOnceWith(MARINER_FE_LISTED)
    expect(importIn(shared, path.join(app1.root, 'navigator.ts'), 'mariner-fe/navigator/vue')).toBe(filteredOut)
    expect(importIn(shared, binding)).toEqual({ id: '/_shared/mariner-fe@3/lighthouse.js', external: true })
    expect(importIn(shared, path.join(app1.root, 'navigator.ts'), 'vite')).toBe(filteredOut)
  })

  it('a shared fleet: each app its own facade, by root (the longest first)', () => {
    const nested = project('nested', path.join('app1', 'nested'))
    const shared = plugin({ projects: [app1, app2, nested] })
    expect(importIn(shared, path.join(app2.root, 'navigator.ts'))).toEqual({ id: '\0mariner-lighthouse:app2' })
    expect(importIn(shared, path.join(nested.root, 'navigator.ts'))).toEqual({ id: '\0mariner-lighthouse:nested' })
    expect(importIn(shared, path.join(app1.root, 'navigator.ts'))).toEqual({ id: '\0mariner-lighthouse:app1' })
    expect(callLoad(shared, '\0mariner-lighthouse:app2')).toContain('forApp("app2")')
    expect(Object.keys(shared.usage('nested'))).toEqual(['mariner-fe@3'])
  })

  it("a shared package's build takes the core by URL, the core's own build bundles itself", () => {
    const other = resolveShared({ projects: [], shared: new Map([['lib', null]]), self: 'lib', resolveFrom: root })
    expect(importIn(other, path.join(root, 'node_modules', 'lib', 'index.js'))).toEqual({
      id: '/_shared/mariner-fe@3/lighthouse.js',
      external: true,
    })
    const own = resolveShared({
      projects: [],
      shared: new Map([['mariner-fe', null]]),
      self: 'mariner-fe',
      resolveFrom: root,
    })
    // Its modules import each other by their bare names (Helm's Lighthouse): resolved from the install it is built
    // from, so Helm and Lighthouse's entry are one module graph
    const resolve = vi.fn((source: string) => ({ id: `/resolved/${source}` }))
    const helm = path.join(marinerFe, 'dist', 'helm', 'index.mjs')
    expect(callResolveId(own, 'mariner-fe/lighthouse', helm, {}, { resolve })).toEqual({
      id: '/resolved/mariner-fe/lighthouse',
    })
    expect(resolve).toHaveBeenCalledExactlyOnceWith('mariner-fe/lighthouse', path.join(root, '__mariner_shared__.js'), {
      skipSelf: true,
    })
    expect(callResolveId(own, 'vue', helm, {}, { resolve })).toBe(filteredOut)
  })

  it('a require() of the core goes through the ESM proxy, unattributed', () => {
    const shared = plugin()
    expect(
      callResolveId(shared, 'mariner-fe/lighthouse', path.join(app1.root, 'a.cjs'), { kind: 'require-call' }),
    ).toEqual({
      id: '\0mariner-shared-require:/_shared/mariner-fe@3/lighthouse.js',
    })
  })

  it('no mariner-fe installed: left to the normal resolver', () => {
    const lone = project('lone', '../elsewhere')
    const shared = resolveShared({ projects: [lone], shared: new Map(), resolveFrom: os.tmpdir() })
    expect(importIn(shared, path.join(lone.root, 'navigator.ts'))).toBeNull()
  })
})

describe("resolveShared: Helm's core, shared without listing it", () => {
  const helmBinding = path.join(marinerFe, 'dist', 'helm', 'vue.mjs')
  const routeIn = (target: Plugin, importer: string, source = 'mariner-fe/helm') =>
    callResolveId(target, source, importer, { kind: 'import-statement' })

  it("an app's own import is its facade: the page's Helm with every export but forApp and registerRoutes bound to the app", async () => {
    const shared = plugin()
    expect(routeIn(shared, path.join(app1.root, 'src', 'routes.ts'))).toEqual({ id: '\0mariner-helm:app1' })
    expect(callResolveId(shared, '\0mariner-helm:app1')).toBe('\0mariner-helm:app1')
    const facade = (await callLoad(shared, '\0mariner-helm:app1')) as string
    expect(facade).toContain('import { forApp } from "/_shared/mariner-fe@3/helm.js"')
    expect(facade).toContain('export { forApp, registerRoutes } from "/_shared/mariner-fe@3/helm.js"')
    expect(facade).toContain('forApp("app1")')
    expect(facade).toContain('export const href = /* @__PURE__ */ bound("href")')
    expect(facade).toContain('export const currentRoute = /* @__PURE__ */ bound("route")')
    expect(facade).toContain('export const setHelmBase = /* @__PURE__ */ bound("setBase")')
    expect(Object.keys(shared.usage('app1'))).toEqual(['mariner-fe@3'])
    expect(shared.usage('app1')['mariner-fe@3'].specifiers).toEqual(['mariner-fe/helm'])
  })

  it('a binding, a history or a library takes the plain URL; the bindings and histories themselves stay bundled', () => {
    const shared = plugin()
    expect(routeIn(shared, helmBinding)).toEqual({ id: '/_shared/mariner-fe@3/helm.js', external: true })
    for (const source of ['mariner-fe/helm/vue', 'mariner-fe/helm/react', 'mariner-fe/helm/vue-router']) {
      expect(routeIn(shared, path.join(app1.root, 'navigator.ts'), source), source).toBe(filteredOut)
    }
  })

  it("dev: under a root base, the pre-bundled deps (whose code names it) go to a dir of the root base's own", () => {
    type DevConfig = { cacheDir?: string }
    const configOf = (target: Plugin, config: object) =>
      (target.config as (config: object, env: { command: string }) => DevConfig)(config, { command: 'serve' })
    expect(configOf(plugin(), { root: app1.root }).cacheDir).toBeUndefined()
    expect(configOf(plugin({ rootBase: 'mariner/showcase' }), { root: app1.root }).cacheDir).toBe(
      path.join(app1.root, 'node_modules', '.vite', 'mariner-mariner-showcase'),
    )
    // The app's own cacheDir wins
    expect(configOf(plugin({ rootBase: 'harbor' }), { root: app1.root, cacheDir: '.cache' }).cacheDir).toBeUndefined()
  })

  it('dev: a pre-bundled binding or history imports the core root-relative, the full URL once served', () => {
    const shared = plugin()
    type DevConfig = { optimizeDeps: { exclude: string[]; rolldownOptions: { plugins: Plugin[] } } }
    const config = (shared.config as (config: object, env: { command: string }) => DevConfig)({}, { command: 'serve' })
    const [deps] = config.optimizeDeps.rolldownOptions.plugins
    resolved(shared, 'serve')
    expect(callResolveId(deps, 'mariner-fe/helm', helmBinding, { kind: 'import-statement' })).toEqual({
      id: '/_shared/mariner-fe@3/helm.js',
      external: true,
    })
    expect(callResolveId(shared, '/_shared/mariner-fe@3/helm.js', helmBinding, {})).toEqual({
      id: 'http://localhost:3000/_shared/mariner-fe@3/helm.js',
      external: true,
    })
  })

  it("the facade loads by the app's install before any import resolved; none for an unknown app", async () => {
    expect(await callLoad(plugin(), '\0mariner-helm:app1')).toContain('/_shared/mariner-fe@3/helm.js')
    expect(await callLoad(plugin(), '\0mariner-helm:unknown')).toBeNull()
  })

  it('the warning for a listed mariner-fe names both cores', () => {
    expect(MARINER_FE_LISTED).toContain('mariner-fe/lighthouse')
    expect(MARINER_FE_LISTED).toContain('mariner-fe/helm')
  })
})
