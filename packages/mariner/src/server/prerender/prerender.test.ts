import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MarinerProject } from '../../setup'
import type { AppManifest } from '../build/manifest'
import type { ReleasesReport } from '../build/events'
import { linkDist } from '../link/link'
import { adoptLiveReleases, recordReleases } from '../releases/record'
import { currentRelease, readRecord } from '../releases/records'
import { promoteRelease, ReleaseError } from '../releases/restore'
import type { RenderIslandsResult } from '../render/call'
import { prerenderedFiles, prerenderedUses, withEntry } from './files'
import { prerenderedHtml } from './rendered'
import { settlePrerendered } from './settle'
import {
  emptyWarnings,
  outdatedWarnings,
  PRERENDER_NO_RENDERS,
  prerenderTargets,
  PRERENDERED_GONE,
  removeOutdated,
} from './step'

// The files `sail build --prerender` writes, in a synthetic dist dir: what a release keeps, what goes live with it, and
// which module the HTML names. The renders themselves: `prerender.integration.test.ts`, with the built CLI

let dist: string
const at = (file: string) => path.join(dist, file)
const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true })
  fs.writeFileSync(at(file), typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n')
}
const read = (file: string) => fs.readFileSync(at(file), 'utf8')
const json = <T>(file: string) => JSON.parse(read(file)) as T
const exists = (file: string) => fs.existsSync(at(file))
const time = (minutes: number) => new Date(Date.UTC(2026, 11, 12, 10, minutes))
const manifestOf = (app: string) => json<AppManifest>(`${app}/mariner-manifest.json`)

/** An app as a linked build leaves it; `ssr`: with a server module */
const build = (app: string, code: string, ssr: Partial<AppManifest['ssr']> | false = {}) => {
  write(`${app}/navigator.js`, `export const navigator = ${JSON.stringify(code)}\n`)
  write(`${app}/mariner-manifest.json`, {
    version: 1,
    name: app,
    entry: 'navigator.js',
    exports: ['navigator'],
    files: [],
    integrity: {},
    navigators: [],
    shared: {},
    cargo: null,
    links: 'pinned',
    pins: {},
    ...(ssr && { ssr: { server: 'server-Ssssssss.mjs', css: ['style-Cccccccc.css'], ...ssr } }),
  } satisfies AppManifest)
}

const result = (app: string, src: string, html: string): RenderIslandsResult => ({
  islands: [{ app, id: `${app}-default`, html, attributes: { src, ssr: '' }, ms: 0 }],
  head: `<link rel="stylesheet" href="/cdn/${app}/style-Cccccccc.css" data-mariner-css="${app}">`,
  context: '',
  cacheControl: 'no-cache',
  cookies: [],
})

/** Records a build of app1 as `id` and gives it one prerendered file, as the prerender step does */
const release = async (id: string, options: { html?: string; promote?: boolean; minutes?: number } = {}) => {
  const before = currentRelease(dist, 'app1')
  build('app1', id)
  const promote = options.promote !== false
  await recordReleases(
    { distRoot: dist, id, promote, now: time(options.minutes ?? 0) },
    ['app1'],
    new Map([['app1', before]]),
  )
  if (options.html === undefined) return
  const record = readRecord(dist, 'app1', id)!
  const prerendered = [{ name: 'default' }]
  const answer = result('app1', `/cdn/app1/${record.manifest.entry}`, options.html)
  const dirs = [`_releases/app1/${id}`, ...(promote ? ['app1'] : [])]
  for (const dir of dirs) {
    write(`${dir}/prerendered/default.html`, prerenderedHtml(answer))
    write(`${dir}/prerendered/default.json`, `${JSON.stringify(answer)}\n`)
  }
  write(`_releases/app1/${id}/release.json`, {
    ...record,
    manifest: { ...record.manifest, ssr: { ...record.manifest.ssr, prerendered } },
  })
  if (promote) {
    const live = manifestOf('app1')
    write('app1/mariner-manifest.json', { ...live, ssr: { ...live.ssr, prerendered } })
  }
}

beforeEach(() => {
  dist = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-prerender-')))
})
afterEach(() => {
  fs.rmSync(dist, { recursive: true, force: true })
})

describe('the files', () => {
  it("write the head part, then the island with everything its tag needs, escaped, and the app's HTML as it is", () => {
    const answer = result('app1', '/cdn/app1/navigator-a.js', '<p id="x">5 &gt; 4</p>')
    answer.islands[0]!.attributes = { props: '{"q":"a & \\"b\\""}', loading: 'visible', src: '/a.js', ssr: '' }
    expect(prerenderedHtml(answer)).toBe(
      '<link rel="stylesheet" href="/cdn/app1/style-Cccccccc.css" data-mariner-css="app1">\n' +
        '<mariner-island id="app1-default" name="app1" props="{&quot;q&quot;:&quot;a &amp; \\&quot;b\\&quot;&quot;}"' +
        ' loading="visible" src="/a.js" ssr><p id="x">5 &gt; 4</p></mariner-island>\n',
    )
    expect(prerenderedHtml({ ...answer, head: '' })).toMatch(/^<mariner-island /)
  })

  it('are two per render, in prerendered/', () => {
    expect(
      prerenderedFiles({ ssr: { server: 's.mjs', css: [], prerendered: [{ name: 'a' }, { name: 'b', url: '/b' }] } }),
    ).toEqual(['prerendered/a.html', 'prerendered/a.json', 'prerendered/b.html', 'prerendered/b.json'])
    expect(prerenderedFiles({ ssr: { server: 's.mjs', css: [] } })).toEqual([])
    expect(prerenderedFiles({})).toEqual([])
    expect(prerenderedFiles(null)).toEqual([])
  })

  it("name a module of the app's dir: another one keeps the origin, the path and the query", () => {
    expect(withEntry('/cdn/app1/navigator-a.js', 'navigator-b.js')).toBe('/cdn/app1/navigator-b.js')
    expect(withEntry('https://x.example/app1/navigator.js?mariner_cargo=page', 'navigator-$1.js')).toBe(
      'https://x.example/app1/navigator-$1.js?mariner_cargo=page',
    )
  })

  it('load files of the dir: the stylesheets and images they name, another app’s too, no other origin’s or missing', () => {
    write('app1/logo-Llllllll.svg', '<svg/>')
    write('other/style-Oooooooo.css', '')
    write('app1/style-Cccccccc.css', '')
    write(
      'app1/prerendered/default.html',
      '<link rel="stylesheet" href="/cdn/app1/style-Cccccccc.css"><link rel="stylesheet" href="https://x.example/cdn/other/style-Oooooooo.css?v=1">' +
        '<mariner-island src="/cdn/app1/navigator-gone.js" ssr><img src="/cdn/app1/logo-Llllllll.svg"><a href="/shop/42">a</a><img src="/cdn/../secret"></mariner-island>',
    )
    const manifest = { ssr: { server: 's.mjs', css: [], prerendered: [{ name: 'default' }, { name: 'missing' }] } }
    expect([...prerenderedUses(dist, at('app1'), manifest, '/cdn')].sort()).toEqual([
      'app1/logo-Llllllll.svg',
      'app1/style-Cccccccc.css',
      'other/style-Oooooooo.css',
    ])
  })
})

describe('releases', () => {
  it("a rollback puts the release's files back, each naming the module of its release", async () => {
    await release('v1', { html: '<p>one</p>', minutes: 0 })
    await release('v2', { html: '<p>two</p>', minutes: 10 })
    expect(read('app1/prerendered/default.html')).toContain('<p>two</p>')

    await promoteRelease({ distRoot: dist, rootBase: 'cdn', app: 'app1', id: 'v1', now: time(20) })
    const html = read('app1/prerendered/default.html')
    expect(html).toContain('<p>one</p>')
    expect(html).toContain(`src="/cdn/app1/${readRecord(dist, 'app1', 'v1')!.manifest.entry}"`)
    expect(json<RenderIslandsResult>('app1/prerendered/default.json').islands[0]!.html).toBe('<p>one</p>')
    expect(manifestOf('app1').ssr?.prerendered).toEqual([{ name: 'default' }])
    // The other release keeps its own
    expect(read('_releases/app1/v2/prerendered/default.html')).toContain('<p>two</p>')
  })

  it('a release without any leaves none in the app’s dir, and one that lost its files cannot go live', async () => {
    await release('v1', { minutes: 0 })
    await release('v2', { html: '<p>two</p>', minutes: 10 })
    await promoteRelease({ distRoot: dist, app: 'app1', id: 'v1', now: time(20) })
    expect(exists('app1/prerendered')).toBe(false)
    expect(manifestOf('app1').ssr).not.toHaveProperty('prerendered')

    fs.rmSync(at('_releases/app1/v2/prerendered/default.json'))
    const refused = promoteRelease({ distRoot: dist, app: 'app1', id: 'v2' })
    await expect(refused).rejects.toBeInstanceOf(ReleaseError)
    await expect(refused).rejects.toMatchObject({ missing: ['_releases/app1/v2/prerendered/default.json'] })
  })

  it('--no-promote keeps the live release’s files; promoting the new one puts its own', async () => {
    await release('v1', { html: '<p>one</p>', minutes: 0 })
    await release('v2', { html: '<p>two</p>', promote: false, minutes: 10 })
    expect(read('app1/prerendered/default.html')).toContain('<p>one</p>')
    await promoteRelease({ distRoot: dist, app: 'app1', id: 'v2', now: time(20) })
    expect(read('app1/prerendered/default.html')).toContain('<p>two</p>')
  })

  it('a live app recorded before a build (it had no release) takes its files along', async () => {
    build('app1', 'one', { prerendered: [{ name: 'default' }] })
    const answer = result('app1', '/cdn/app1/navigator.js', '<p>one</p>')
    write('app1/prerendered/default.html', prerenderedHtml(answer))
    write('app1/prerendered/default.json', `${JSON.stringify(answer)}\n`)
    const id = (await adoptLiveReleases(dist, ['app1'])).get('app1')!
    const { entry } = readRecord(dist, 'app1', id)!.manifest
    expect(entry).toMatch(/^navigator-.+\.js$/)
    expect(read(`_releases/app1/${id}/prerendered/default.html`)).toContain(`src="/cdn/app1/${entry}"`)
    expect(read(`_releases/app1/${id}/prerendered/default.json`)).toContain(`"src":"/cdn/app1/${entry}"`)
  })

  it('a link that renames a release’s module writes its files and the live ones again', async () => {
    await release('v1', { html: '<p>one</p>', minutes: 0 })
    const before = readRecord(dist, 'app1', 'v1')!.manifest.entry
    // As a link does: the module under another name, the record following it
    const record = fs.readFileSync(at('_releases/app1/v1/release.json'), 'utf8')
    write('_releases/app1/v1/release.json', record.replaceAll(before, 'navigator-Renamed1.js'))
    await settlePrerendered(dist)
    for (const dir of ['app1', '_releases/app1/v1']) {
      for (const file of ['default.html', 'default.json']) {
        expect(read(`${dir}/prerendered/${file}`)).toContain('/cdn/app1/navigator-Renamed1.js')
        expect(read(`${dir}/prerendered/${file}`)).not.toContain(before)
      }
    }
    // Nothing to rename: a link writes nothing
    const stat = fs.statSync(at('app1/prerendered/default.html')).mtimeMs
    await linkDist({ distRoot: dist, rootBase: 'cdn' })
    expect(fs.statSync(at('app1/prerendered/default.html')).mtimeMs).toBe(stat)
  })
})

describe('the step', () => {
  const project = (mariner: string, ssr?: unknown) =>
    ({ mariner, configFile: { config: { mariner, ssr } } }) as unknown as MarinerProject
  const releases = (...names: string[]): ReleasesReport =>
    ({
      status: 'recorded',
      apps: names.map((name) => ({ name, id: 'v1', recorded: true, live: true, previous: null })),
      ms: 1,
    }) as unknown as ReleasesReport

  it('renders the ssr apps built, each from its release; with none it says so', async () => {
    const projects = [
      project('app1', true),
      project('app2'),
      project('app3', { prerender: false }),
      project('app4', true),
    ]
    expect(await prerenderTargets(dist, projects, ['app1', 'app2', 'app3'], releases('app1', 'app2', 'app3'))).toEqual({
      targets: [{ app: 'app1', entries: [{ name: 'default' }], release: 'v1' }],
      warnings: [],
    })
    expect(await prerenderTargets(dist, projects, ['app2'], releases('app2'))).toMatchObject({
      targets: [],
      warnings: [{ app: '--prerender', warning: { code: 'prerender' } }],
    })
    // --no-release: the app's dir, unless the dir has releases of it (its renders would take the live one)
    expect((await prerenderTargets(dist, projects, ['app1'], null)).targets).toEqual([
      { app: 'app1', entries: [{ name: 'default' }] },
    ])
  })

  it("asks a config's function for its list; one that fails is its app's failure, an empty one a warning", async () => {
    const projects = [
      project('app1', { prerender: async () => [{ name: 'a' }, { name: 'b', url: '/b' }] }),
      project('app2', { prerender: () => Promise.reject(new Error('no such table')) }),
      project('app3', { prerender: async () => [] }),
    ]
    expect(await prerenderTargets(dist, projects, ['app1', 'app2', 'app3'], null)).toEqual({
      targets: [
        { app: 'app1', entries: [{ name: 'a' }, { name: 'b', url: '/b' }] },
        { app: 'app2', entries: [], error: 'ssr.prerender() failed: no such table' },
        { app: 'app3', entries: [] },
      ],
      warnings: [{ app: 'app3', warning: { code: 'prerender', message: PRERENDER_NO_RENDERS } }],
    })
  })

  it('--no-release in a dir whose app has releases is refused', async () => {
    await release('v1')
    await expect(prerenderTargets(dist, [project('app1', true)], ['app1'], null)).rejects.toThrow(
      'app1 has releases in this dir and --no-release records none of this build',
    )
  })

  it('a build without the flag removes the files of the apps it built, with a warning, and no others', async () => {
    await release('v1', { html: '<p>one</p>', minutes: 0 })
    expect(await removeOutdated(dist, ['app1'], new Set(['app1']))).toEqual([])
    await release('v2', { minutes: 10 })
    expect(exists('app1/prerendered/default.html')).toBe(true)
    expect(await removeOutdated(dist, ['app1'], new Set())).toEqual([])
    expect(await removeOutdated(dist, ['app1'], new Set(['app1']))).toEqual([
      { app: 'app1', warning: { code: 'prerender', message: PRERENDERED_GONE('app1') } },
    ])
    expect(exists('app1/prerendered')).toBe(false)
    expect(exists('_releases/app1/v1/prerendered/default.html')).toBe(true)
  })

  it('warns about HTML that holds an app built now, of an app that was not, and about empty renders', () => {
    build('page', 'page', { imports: ['cart'], bundles: ['badge'], prerendered: [{ name: 'default' }] })
    build('plain', 'plain', { imports: ['cart'] })
    build('cart', 'cart')
    expect(outdatedWarnings(dist, ['cart'])).toEqual([
      {
        app: 'page',
        warning: {
          code: 'prerender',
          message: 'its prerendered HTML holds cart as before this build: build page with --prerender too',
        },
      },
    ])
    expect(outdatedWarnings(dist, ['cart', 'page'])).toEqual([])
    expect(outdatedWarnings(dist, ['plain'])).toEqual([])

    const file = (name: string, empty?: true) => ({ name, file: '', bytes: 1, ms: 1, ...(empty && { empty }) })
    expect(
      emptyWarnings([
        { name: 'page', live: true, files: [file('default', true), file('a')] },
        { name: 'cart', live: true, files: [file('default')] },
      ]).map(({ app, warning }) => [app, warning.message.split(':')[0]]),
    ).toEqual([['page', 'rendered nothing into default.html']])
  })
})
