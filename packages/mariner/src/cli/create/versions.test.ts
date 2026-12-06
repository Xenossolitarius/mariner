import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cliPackage } from '../version'
import {
  DEFAULT_VERSIONS,
  effectiveRange,
  inWorkspacePackages,
  majorOf,
  parseCatalog,
  parseWorkspacePackages,
  peersOf,
  pickVersion,
  readWorkspaceVersions,
  type WorkspaceVersions,
} from './versions'

const YAML = `packages:
  - 'packages/*'
  - "playground/**"
  - docs # the site
  - '!playground/legacy'

catalog:
  vue: ^3.5.47
  '@vitejs/plugin-vue': "^6.1.1" # pinned
  typescript: ~7.0.2

catalogs:
  react18:
    react: ^18.3.1

onlyBuiltDependencies:
  - esbuild
`

const versions = (overrides: Partial<WorkspaceVersions> = {}): WorkspaceVersions => ({
  apps: new Map(),
  root: new Map(),
  catalog: new Map(),
  marinerInWorkspace: false,
  ...overrides,
})

describe('parseCatalog / parseWorkspacePackages', () => {
  it("reads pnpm-workspace.yaml's default catalog (quotes and comments dropped), not the named ones", () => {
    expect(parseCatalog(YAML)).toEqual(
      new Map([
        ['vue', '^3.5.47'],
        ['@vitejs/plugin-vue', '^6.1.1'],
        ['typescript', '~7.0.2'],
      ]),
    )
    expect(parseCatalog('packages:\n  - a\n')).toEqual(new Map())
  })

  it('reads the packages globs', () => {
    expect(parseWorkspacePackages(YAML)).toEqual(['packages/*', 'playground/**', 'docs', '!playground/legacy'])
    expect(parseWorkspacePackages('catalog:\n  vue: ^3\n')).toEqual([])
  })
})

describe('inWorkspacePackages', () => {
  const globs = ['packages/*', 'playground/**', 'docs', '!playground/legacy']

  it('matches * within a folder, ** across folders, and honors exclusions', () => {
    expect(inWorkspacePackages('packages/mariner', globs)).toBe(true)
    expect(inWorkspacePackages('packages/a/b', globs)).toBe(false)
    expect(inWorkspacePackages('playground/new-app', globs)).toBe(true)
    expect(inWorkspacePackages('playground/deep/new-app', globs)).toBe(true)
    expect(inWorkspacePackages('docs', globs)).toBe(true)
    expect(inWorkspacePackages('apps/new-app', globs)).toBe(false)
    expect(inWorkspacePackages('playground/legacy', globs)).toBe(false)
    expect(inWorkspacePackages('apps/x', ['apps/'])).toBe(false)
    expect(inWorkspacePackages('apps', ['apps/'])).toBe(true)
    expect(inWorkspacePackages('apps/x', ['**'])).toBe(true)
  })
})

describe('pickVersion', () => {
  it('takes what most apps declare; on a tie the range allowing newer versions', () => {
    const apps = new Map([
      ['vue', ['^3.4.0', '^3.5.47', '^3.5.47']],
      ['react', ['^18.3.1', '^19.3.1']],
      ['vite', ['catalog:', 'catalog:']],
    ])
    expect(pickVersion('vue', versions({ apps }))).toBe('^3.5.47')
    expect(pickVersion('react', versions({ apps }))).toBe('^19.3.1')
    expect(pickVersion('vite', versions({ apps }))).toBe('catalog:')
  })

  it("falls back to the root package.json, pnpm's catalog, then the tested defaults", () => {
    const workspace = versions({
      root: new Map([['typescript', '^6.0.0']]),
      catalog: new Map([['vue', '^3.5.0']]),
    })
    expect(pickVersion('typescript', workspace)).toBe('^6.0.0')
    expect(pickVersion('vue', workspace)).toBe('catalog:')
    expect(pickVersion('react', workspace)).toBe(DEFAULT_VERSIONS.react)
    expect(pickVersion('left-pad', workspace)).toBe('latest')
  })

  it('takes mariner-fe as workspace:* in its own monorepo, else the running version', () => {
    expect(pickVersion('mariner-fe', versions({ marinerInWorkspace: true }))).toBe('workspace:*')
    expect(pickVersion('mariner-fe', versions())).toBe(`^${cliPackage().version}`)
    // What the apps declare wins
    expect(pickVersion('mariner-fe', versions({ apps: new Map([['mariner-fe', ['^3.0.0']]]) }))).toBe('^3.0.0')
  })
})

describe('effectiveRange / majorOf / peersOf', () => {
  it("resolves catalog: to the catalog's range", () => {
    const workspace = versions({ catalog: new Map([['typescript', '~7.0.2']]) })
    expect(effectiveRange('typescript', 'catalog:', workspace)).toBe('~7.0.2')
    expect(effectiveRange('typescript', '^6.0.0', workspace)).toBe('^6.0.0')
    expect(effectiveRange('vue', 'catalog:', workspace)).toBe('catalog:')
  })

  it('the major a range starts at, none for tags and protocols', () => {
    expect(majorOf('~7.0.2')).toBe(7)
    expect(majorOf('^5.9.3')).toBe(5)
    expect(majorOf('>=6')).toBe(6)
    expect(majorOf('latest')).toBeUndefined()
    expect(majorOf('workspace:*')).toBeUndefined()
  })

  it("a package's peers: from its installed package.json, else the known ones", () => {
    expect(peersOf('pinia', null)).toEqual(['vue', '@vue/devtools-api'])
    expect(peersOf('react-dom', null)).toEqual(['react'])
    expect(peersOf('vue', null)).toEqual([])
  })
})

describe('readWorkspaceVersions', () => {
  let cwd: string
  const write = (file: string, content: unknown) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true })
    fs.writeFileSync(path.join(cwd, file), typeof content === 'string' ? content : JSON.stringify(content))
  }

  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-create-versions-')))
  })
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true })
  })

  it("reads the apps' ranges (every dependency field), the root's and the catalog", () => {
    write('a/package.json', { dependencies: { vue: '^3.5.0' }, devDependencies: { vite: '^8.0.0' } })
    write('b/package.json', { dependencies: { vue: '^3.5.47' }, peerDependencies: { vite: '^8.4.1' } })
    write('package.json', { devDependencies: { typescript: '~7.0.2' } })
    write('pnpm-workspace.yaml', YAML)

    const workspace = readWorkspaceVersions(cwd, [path.join(cwd, 'a'), path.join(cwd, 'b'), path.join(cwd, 'gone')])

    expect(workspace.apps.get('vue')).toEqual(['^3.5.0', '^3.5.47'])
    expect(workspace.apps.get('vite')).toEqual(['^8.0.0', '^8.4.1'])
    expect(workspace.root.get('typescript')).toBe('~7.0.2')
    expect(workspace.catalog.get('vue')).toBe('^3.5.47')
    // A temp directory does not hold mariner-fe's sources
    expect(workspace.marinerInWorkspace).toBe(false)
  })

  it("knows mariner-fe's own monorepo", () => {
    const repo = path.resolve(cliPackage().root, '..', '..')
    expect(readWorkspaceVersions(repo, []).marinerInWorkspace).toBe(true)
  })
})
