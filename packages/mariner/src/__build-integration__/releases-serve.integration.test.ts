import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { CARGO_INLINE_LINE } from '../constants'
import type { BuildReport } from '../server/build/events'
import type { AppManifest } from '../server/build/navigator-output'
import type { PruneReport } from '../server/releases/prune'
import { canaryBucket } from '../server/releases/choice'
import type { ReleaseIndex, ReleaseRecord, SharedReleaseRecord } from '../server/releases/types'
import type { MarinerHandler, MarinerHandlerOptions } from '../server/serve/handler'

// Releases of shared packages, inline releases' copies and a handler over a remote origin, through the built
// CLI and the built `mariner-fe/server` (`pnpm build` first). A workspace of its own in a temp dir: lib-app
// shares tiny-lib (its own node_modules), inline-app and runtime-app have inline and runtime cargo. Two builds
// (v1 with tiny-lib 1.2.3, v2 with 1.2.4), then `sail releases`, `sail rollback`/`sail promote` of the app and
// of the package (`--with-shared`), the handler over the dir and over a static server, and last
// `sail link --prune`

const pkgDir = path.resolve(__dirname, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cdn'

let workspace: string
let distRoot: string
let reports: Record<'v1' | 'v2', BuildReport>
let server: { createMarinerHandler: (options: MarinerHandlerOptions) => MarinerHandler }

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}
const sail = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args, '--rootBase', ROOT_BASE], {
    cwd: workspace,
    encoding: 'utf-8',
    timeout: 180_000,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', ...env },
  })
/** A command that must succeed: its output (stdout and stderr) */
const ok = (args: string[], env: Record<string, string> = {}) => {
  const result = sail(args, env)
  expect(result.status, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`).toBe(0)
  return `${result.stdout}${result.stderr}`
}
/** A command that must succeed, printing JSON (`--json`) */
const okJson = <T>(args: string[]) => {
  const result = sail(args)
  expect(result.status, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`).toBe(0)
  return JSON.parse(result.stdout) as T
}
const readJson = <T>(file: string) => JSON.parse(fs.readFileSync(path.join(distRoot, file), 'utf-8')) as T
const recordOf = (app: string, id: string) => readJson<ReleaseRecord>(`_releases/${app}/${id}/release.json`)
const manifestOf = (app: string) => readJson<AppManifest>(`${app}/mariner-manifest.json`)
const releases = (filter?: string) => okJson<ReleaseIndex>(['releases', ...(filter ? [filter] : []), '--json'])

/** The tiny-lib version the module a file imports is (`1.2.3`): its live code, or a release's entry */
const tinyOf = (file: string) => {
  const code = fs.readFileSync(path.join(distRoot, file), 'utf-8')
  const url = /\/cdn\/_shared\/(tiny-lib@1\/index-[\w-]{8}\.js)/.exec(code)?.[1]
  if (!url) throw new Error(`${file} imports no tiny-lib module:\n${code}`)
  return /tiny (\d+\.\d+\.\d+)/.exec(fs.readFileSync(path.join(distRoot, '_shared', url), 'utf-8'))![1]
}

/** The tiny-lib version lib-app runs live */
const liveTiny = () => tinyOf('lib-app/navigator.js')

/** What tiny-lib's entry module is in a shared release */
const tinyModule = (id: string) =>
  `_shared/${readJson<SharedReleaseRecord>(`_releases/_shared/tiny-lib@1/${id}/release.json`).manifest.entries['tiny-lib']}`

/** An app that renders the release its code is from and its cargo */
const navigator = (imports = '', uses = '') => `${imports}const cargo = useCargo()
export const navigator = {
  mount(element) {
    element.textContent = JSON.stringify({ code: import.meta.env.MARINER_IT_RELEASE, cargo${uses} })
    return { update() {}, unmount() {} }
  },
}
`
const CARGO = 'export const cargo = async () => ({ release: import.meta.env.MARINER_IT_RELEASE })\n'

const tinyLib = (version: string) => {
  write(
    'lib-app/node_modules/tiny-lib/package.json',
    JSON.stringify({ name: 'tiny-lib', version, type: 'module', exports: './index.js' }),
  )
  write('lib-app/node_modules/tiny-lib/index.js', `export const tiny = 'tiny ${version}'\n`)
}

beforeAll(async () => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-releases-serve-')))
  distRoot = path.join(workspace, 'dist', ROOT_BASE)
  write('package.json', '{ "name": "it-releases-serve", "private": true, "type": "module" }\n')
  write('inline-app/mariner.config.js', "export default { mariner: 'inline-app', cargo: { mode: 'inline' } }\n")
  write('runtime-app/mariner.config.js', "export default { mariner: 'runtime-app', cargo: { mode: 'runtime' } }\n")
  write('lib-app/mariner.config.js', "export default { mariner: 'lib-app', shared: ['tiny-lib'] }\n")
  for (const app of ['inline-app', 'runtime-app']) {
    write(`${app}/navigator.js`, navigator())
    write(`${app}/cargo.js`, CARGO)
  }
  write('lib-app/navigator.js', navigator("import { tiny } from 'tiny-lib'\n", ', tiny'))
  write('lib-app/cargo.js', CARGO)
  const built = {} as Record<'v1' | 'v2', BuildReport>
  for (const [release, version] of [
    ['v1', '1.2.3'],
    ['v2', '1.2.4'],
  ] as const) {
    tinyLib(version)
    const result = sail(['build', '--all', '--release', release, '--overrides', '--json'], {
      MARINER_IT_RELEASE: release,
    })
    if (result.status !== 0) throw new Error(`sail build ${release} failed:\n${result.stdout}\n${result.stderr}`)
    built[release] = JSON.parse(result.stdout) as BuildReport
  }
  reports = built
  server = (await import(pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href)) as typeof server
}, 300_000)

afterAll(() => {
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
})

describe('releases of a shared package', () => {
  it('a build records each build of the package it makes live; an app release notes the ones it pins', () => {
    expect(reports.v1.releases?.shared).toEqual([{ package: 'tiny-lib@1', id: 'v1', recorded: true, previous: null }])
    expect(reports.v2.releases?.shared).toEqual([{ package: 'tiny-lib@1', id: 'v2', recorded: true, previous: 'v1' }])
    expect(readJson<{ release: unknown; version: string }>('_shared/tiny-lib@1/mariner-package.json')).toMatchObject({
      version: '1.2.4',
      release: { id: 'v2' },
    })
    expect(recordOf('lib-app', 'v1').own?.shared).toEqual({ 'tiny-lib@1': 'v1' })
    expect(recordOf('lib-app', 'v2').own?.shared).toEqual({ 'tiny-lib@1': 'v2' })
    // The apps that share nothing pin nothing
    expect(recordOf('inline-app', 'v1').own).toBeUndefined()

    const index = releases('_shared')
    expect(index.apps).toEqual({})
    expect(index.shared?.['tiny-lib@1']).toMatchObject({
      current: 'v2',
      releases: [
        { id: 'v2', packageVersion: '1.2.4' },
        { id: 'v1', packageVersion: '1.2.3' },
      ],
    })
    const text = ok(['releases', 'tiny-lib@1'])
    expect(text).toContain('tiny-lib@1 (shared)')
    expect(text).toMatch(/● v2 {2}1\.2\.4 .* live/)
  })

  it('sail rollback of an app keeps the shared packages of the dir; --with-shared puts back those of its build', () => {
    expect(liveTiny()).toBe('1.2.4')
    expect(ok(['rollback', 'lib-app'])).toContain('lib-app is back on v1 (was v2)')
    expect(liveTiny()).toBe('1.2.4')
    expect(manifestOf('lib-app').ownPins).toBeUndefined()

    expect(ok(['rollback', 'lib-app', 'v1', '--with-shared'])).toContain(
      'lib-app is back on v1, with the shared packages of its build (tiny-lib@1 v1)',
    )
    expect(liveTiny()).toBe('1.2.3')
    expect(manifestOf('lib-app')).toMatchObject({ ownPins: true, release: { id: 'v1' } })
    // sail link leaves it on them; sail doctor would say so
    ok(['link'])
    expect(liveTiny()).toBe('1.2.3')

    // Back on the dir's packages, live as built
    expect(ok(['promote', 'lib-app', 'v2'])).toContain('lib-app@v2 is live (was v1)')
    expect(liveTiny()).toBe('1.2.4')
    expect(manifestOf('lib-app').ownPins).toBeUndefined()
  })

  it('sail rollback of the package puts its earlier build back for every app and release; sail promote again', () => {
    expect(ok(['rollback', 'tiny-lib@1'])).toContain('tiny-lib@1 is back on v1 for every app (was v2)')
    expect(liveTiny()).toBe('1.2.3')
    expect(tinyOf(`lib-app/${recordOf('lib-app', 'v1').manifest.entry}`)).toBe('1.2.3')
    expect(tinyOf(`lib-app/${recordOf('lib-app', 'v2').manifest.entry}`)).toBe('1.2.3')
    expect(
      readJson<{ version: string; release: { id: string } }>('_shared/tiny-lib@1/mariner-package.json'),
    ).toMatchObject({
      version: '1.2.3',
      release: { id: 'v1' },
    })
    expect(releases().shared?.['tiny-lib@1'].current).toBe('v1')
    // Linking again changes nothing
    const before = fs.readFileSync(path.join(distRoot, 'lib-app/navigator.js'), 'utf-8')
    ok(['link'])
    expect(fs.readFileSync(path.join(distRoot, 'lib-app/navigator.js'), 'utf-8')).toBe(before)

    expect(ok(['promote', 'tiny-lib@1', 'v2'])).toContain('tiny-lib@1 v2 is live for every app (was v1)')
    expect(liveTiny()).toBe('1.2.4')
  })

  it('refuses --with-shared and a canary for a package, and a package or release the dir lacks', () => {
    for (const [args, message] of [
      [['rollback', 'tiny-lib@1', '--with-shared'], "--with-shared puts an app's release back"],
      [['promote', 'tiny-lib@1', 'v1', '--canary', '10'], 'A shared package has no canary'],
      [['promote', 'lib-app', 'v1', '--with-shared', '--canary', '10'], '--with-shared makes a release live'],
      [['rollback', 'vue@3'], 'No releases of a shared package "vue@3"'],
      [['promote', 'tiny-lib@1', 'v9'], 'tiny-lib@1 has no release "v9"'],
    ] as const) {
      const result = sail([...args])
      expect(result.status, args.join(' ')).toBe(1)
      expect(result.stderr, args.join(' ')).toContain(message)
    }
    expect(liveTiny()).toBe('1.2.4')
  })
})

/** Requests a handler answers, with the response's text */
const ask = async (handler: MarinerHandler, url: string, headers: Record<string, string> = {}, method = 'GET') => {
  const response = await handler(new Request(`http://edge.test/${ROOT_BASE}${url}`, { headers, method }))
  return { response, text: await response.text() }
}
const inlineData = (code: string) => /^const __MARINER_CARGO__=(.*);\n/.exec(code)?.[1]

describe('an inline release’s copy of navigator.js', () => {
  it('answers with the data of the release it is (live, overridden or a canary), never cached; null otherwise', async () => {
    const handler = server.createMarinerHandler({
      dist: path.join(workspace, 'dist'),
      rootBase: ROOT_BASE,
      overrides: true,
      releaseTtl: 0,
    })
    const copy = (id: string) => `/inline-app/${recordOf('inline-app', id).manifest.entry}`
    // On disk, as a static host serves it: null
    expect(fs.readFileSync(path.join(distRoot, copy('v1').slice(1)), 'utf-8').startsWith(CARGO_INLINE_LINE)).toBe(true)

    const live = await ask(handler, copy('v2'))
    expect(live.response.status).toBe(200)
    expect(inlineData(live.text)).toBe('{"release":"v2"}')
    expect(live.response.headers.get('cache-control')).toBe('no-store')
    expect(live.response.headers.get('etag')).toBeNull()
    // Not the live release, nor chosen: a URL alone runs no release's cargo
    expect(inlineData((await ask(handler, copy('v1'))).text)).toBe('null')
    expect(inlineData((await ask(handler, copy('v1'), { 'Mariner-Release': 'inline-app@v1' })).text)).toBe(
      '{"release":"v1"}',
    )
    expect(inlineData((await ask(handler, copy('v1'), { Cookie: 'mariner_release=inline-app@v1' })).text)).toBe(
      '{"release":"v1"}',
    )
    // A canary's copy runs its cargo while it is the canary
    ok(['promote', 'inline-app', 'v1', '--canary', '20'])
    expect(inlineData((await ask(handler, copy('v1'))).text)).toBe('{"release":"v1"}')
    ok(['promote', 'inline-app', 'v1', '--canary', '0'])
    expect(inlineData((await ask(handler, copy('v1'))).text)).toBe('null')
    // HEAD runs nothing
    expect((await ask(handler, copy('v2'), {}, 'HEAD')).response.status).toBe(200)
    handler.close()
  })
})

describe('a handler over a remote origin (a static server)', () => {
  let staticServer: http.Server
  let originUrl: string
  const asked: string[] = []

  beforeAll(async () => {
    // A static host of the dist dir: files only, no listing, no Mariner
    staticServer = http.createServer((req, res) => {
      const pathname = decodeURIComponent(new URL(req.url!, 'http://static').pathname)
      asked.push(pathname)
      const file = path.join(workspace, 'dist', pathname)
      if (
        !file.startsWith(path.join(workspace, 'dist') + path.sep) ||
        !fs.statSync(file, { throwIfNoEntry: false })?.isFile()
      ) {
        res.writeHead(404).end()
        return
      }
      res.writeHead(200, { 'Content-Type': file.endsWith('.json') ? 'application/json' : 'text/javascript' })
      res.end(fs.readFileSync(file))
    })
    await new Promise<void>((resolve) => staticServer.listen(0, '127.0.0.1', resolve))
    originUrl = `http://127.0.0.1:${(staticServer.address() as AddressInfo).port}/${ROOT_BASE}/`
  })

  afterAll(async () => {
    await new Promise((resolve) => staticServer.close(resolve))
  })

  /** The cargo modules, as the server has them (a bundle's, here the dir's files): never fetched */
  const cargo: MarinerHandlerOptions['cargo'] = (file) => import(pathToFileURL(path.join(distRoot, file)).href)

  it("serves the origin's files with Mariner's headers, the release choice at the edge, the cargo from the server", async () => {
    const handler = server.createMarinerHandler({
      origin: { url: originUrl, ttl: 0 },
      rootBase: ROOT_BASE,
      overrides: true,
      releaseTtl: 0,
      cargo,
    })
    const navigator = await ask(handler, '/lib-app/navigator.js')
    expect(navigator.response.status).toBe(200)
    expect(navigator.text).toBe(fs.readFileSync(path.join(distRoot, 'lib-app/navigator.js'), 'utf-8'))
    expect(navigator.response.headers.get('cache-control')).toBe('no-cache')
    const shared = await ask(handler, `/${tinyModule('v2')}`)
    expect(shared.response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')

    // The release the request chooses: lib-app@v1's code, runtime-app@v1's cargo
    const overridden = await ask(handler, '/lib-app/navigator.js', { 'Mariner-Release': 'lib-app@v1' })
    expect(overridden.text).toBe(
      fs.readFileSync(path.join(distRoot, 'lib-app', recordOf('lib-app', 'v1').manifest.entry), 'utf-8'),
    )
    expect((await ask(handler, '/runtime-app/cargo-data.js')).text).toBe('export default {"release":"v2"};\n')
    const v1Data = await ask(handler, '/runtime-app/cargo-data.js', { 'Mariner-Release': 'runtime-app@v1' })
    expect(v1Data.text).toBe('export default {"release":"v1"};\n')
    expect(inlineData((await ask(handler, '/inline-app/navigator.js')).text)).toBe('{"release":"v2"}')

    // A canary set on the origin's dir: the edge gives it to its share
    ok(['promote', 'lib-app', 'v1', '--canary', '50'])
    const seed = (inside: boolean) =>
      ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].find((one) => canaryBucket(one, 'lib-app') < 50 === inside)!
    const canary = await ask(handler, '/lib-app/navigator.js', { Cookie: `mariner_seed=${seed(true)}` })
    expect(canary.text).toBe(overridden.text)
    const rest = await ask(handler, '/lib-app/navigator.js', { Cookie: `mariner_seed=${seed(false)}` })
    expect(rest.text).toBe(navigator.text)
    const map = await ask(handler, '/importmap.js', { Cookie: `mariner_seed=${seed(true)}` })
    expect(map.text).toContain(recordOf('lib-app', 'v1').manifest.entry)
    ok(['promote', 'lib-app', 'v1', '--canary', '0'])

    // Server-only files are not served, and never asked of the origin
    for (const url of ['/runtime-app/cargo.mjs', '/runtime-app/cargo.js', '/_releases/runtime-app/v1/release.json']) {
      expect((await ask(handler, url)).response.status, url).toBe(404)
    }
    expect(asked.filter((one) => /\/cargo\.m?js$/.test(one))).toEqual([])
    handler.close()
  })

  it('without the cargo modules, runtime and inline cargo is null, said once per app', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const handler = server.createMarinerHandler({ origin: originUrl, rootBase: ROOT_BASE, releaseTtl: 0 })
      const data = await ask(handler, '/runtime-app/cargo-data.js')
      expect(data.text).toBe('export default null;\n')
      expect(data.response.headers.get('cache-control')).toBe('no-store')
      await ask(handler, '/runtime-app/cargo-data.js')
      expect(inlineData((await ask(handler, '/inline-app/navigator.js')).text)).toBe('null')
      const said = warn.mock.calls.map(([message]) => String(message))
      expect(said.filter((message) => message.includes('runtime-app has runtime cargo'))).toHaveLength(1)
      expect(said.filter((message) => message.includes('inline-app has inline cargo'))).toHaveLength(1)
      handler.close()
    } finally {
      warn.mockRestore()
    }
  })
})

describe('sail link --prune and shared releases', () => {
  it('keeps the build of a package that a kept app release pins, and deletes one nothing needs', () => {
    // lib-app@v1 kept (its canary) pins tiny-lib v1: kept, though neither live nor the newest
    ok(['promote', 'lib-app', 'v1', '--canary', '10'])
    const plan = okJson<PruneReport>(['link', '--prune', '--keep', '1', '--grace', '0', '--dry-run', '--json'])
    expect(plan.sharedKept).toEqual([
      { package: 'tiny-lib@1', id: 'v1', why: ['pinned'] },
      { package: 'tiny-lib@1', id: 'v2', why: ['live', 'latest', 'pinned'] },
    ])
    expect(plan.sharedReleases).toEqual([])
    expect(plan.files).not.toContain(tinyModule('v1'))

    // Without the canary, nothing kept pins it: it goes, with its record
    ok(['promote', 'lib-app', 'v1', '--canary', '0'])
    const v1Module = tinyModule('v1')
    const pruned = okJson<PruneReport>(['link', '--prune', '--keep', '1', '--grace', '0', '--json'])
    expect(pruned.sharedReleases).toEqual([{ package: 'tiny-lib@1', id: 'v1' }])
    expect(pruned.files).toContain(v1Module)
    expect(fs.existsSync(path.join(distRoot, v1Module))).toBe(false)
    expect(fs.existsSync(path.join(distRoot, '_releases/_shared/tiny-lib@1/v1'))).toBe(false)
    expect(releases().shared?.['tiny-lib@1'].releases.map((release) => release.id)).toEqual(['v2'])
    expect(liveTiny()).toBe('1.2.4')
  })
})
