import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CARGO_INLINE_LINE } from '../../constants'
import type { AppManifest } from '../build/manifest'
import { createImportMapScript } from '../import-map/import-map'
import { writeNamesOnlyImportMap } from '../import-map/names-only'
import { canaryBucket } from '../releases/choice'
import { signOverride } from '../releases/signing'
import type { ReleaseRecord } from '../releases/types'
import { CACHE_IMMUTABLE, CACHE_REVALIDATE, type MarinerHandlerOptions, VARY_RELEASE } from './handler'
import { createMarinerHandler } from './mariner-handler'
import { nodeCargo, nodeFiles } from './node-files'

// Two dist dirs with app1's releases v1 and v2 (live): a linked one (navigator.js is v2's code, a names-only
// importmap.js) and an --import-map one (navigator.js a pointer, the full map). app2 has no releases

let root: string
const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
}

const manifest = (links: 'pinned' | 'pointer', entry: string, extra: Partial<AppManifest> = {}): AppManifest => ({
  version: 1,
  name: 'app1',
  entry,
  exports: ['navigator'],
  files: entry === 'navigator.js' ? [] : [entry],
  integrity: { [entry]: `sha384-${entry}` },
  navigators: [],
  shared: {},
  cargo: null,
  links,
  ...extra,
})

const record = (links: 'pinned' | 'pointer', id: string, entry: string): ReleaseRecord => ({
  version: 1,
  app: 'app1',
  id,
  at: `2026-12-0${id === 'v1' ? 1 : 2}T00:00:00.000Z`,
  manifest: manifest(links, entry),
})

const linkedDir = () => path.join(root, 'linked')
const pointerDir = () => path.join(root, 'pointer')
const inlineDir = () => path.join(root, 'inline')

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-serve-releases-')))
  // Linked
  const linked = linkedDir()
  write(path.join(linked, 'app1/navigator.js'), 'export const navigator = "v2"\n')
  write(path.join(linked, 'app1/navigator-11111111.js'), 'export const navigator = "v1"\n')
  write(path.join(linked, 'app1/navigator-22222222.js'), 'export const navigator = "v2"\n')
  write(path.join(linked, 'app1/mariner-manifest.json'), {
    ...manifest('pinned', 'navigator.js'),
    release: { id: 'v2', at: '2026-12-02T00:00:00.000Z' },
  })
  write(path.join(linked, '_releases/app1/v1/release.json'), record('pinned', 'v1', 'navigator-11111111.js'))
  write(path.join(linked, '_releases/app1/v2/release.json'), record('pinned', 'v2', 'navigator-22222222.js'))
  write(path.join(linked, 'app2/navigator.js'), 'export const navigator = "app2"\n')
  write(path.join(linked, 'app2/mariner-manifest.json'), { ...manifest('pinned', 'navigator.js'), name: 'app2' })
  await writeNamesOnlyImportMap(linked)

  // --import-map
  const pointer = pointerDir()
  write(path.join(pointer, 'app1/navigator.js'), 'export * from "./navigator-Hhhhhhhh.js"\n')
  write(path.join(pointer, 'app1/navigator-Hhhhhhhh.js'), 'export const navigator = "v2"\n')
  write(path.join(pointer, 'app1/navigator-Pppppppp.js'), 'export const navigator = "v1"\n')
  write(path.join(pointer, 'app1/mariner-manifest.json'), {
    ...manifest('pointer', 'navigator-Hhhhhhhh.js'),
    pointer: 'navigator.js',
    release: { id: 'v2', at: '2026-12-02T00:00:00.000Z' },
  })
  write(path.join(pointer, '_releases/app1/v1/release.json'), record('pointer', 'v1', 'navigator-Pppppppp.js'))
  write(path.join(pointer, '_releases/app1/v2/release.json'), record('pointer', 'v2', 'navigator-Hhhhhhhh.js'))
  const map = {
    imports: { '/app1/navigator.js': '/app1/navigator-Hhhhhhhh.js', 'navigator:app1': '/app1/navigator-Hhhhhhhh.js' },
    integrity: { '/app1/navigator-Hhhhhhhh.js': 'sha384-live' },
  }
  write(path.join(pointer, 'importmap.json'), map)

  // Inline cargo, linked: each release's code (data null) and its cargo
  const inline = inlineDir()
  const inlineCode = (id: string) => `${CARGO_INLINE_LINE}export const navigator = "${id}"\n`
  const inlineCargo = (id: string) => `export const cargo = async () => ({ release: "${id}" })`
  const inlineRecord = (id: string, entry: string): ReleaseRecord => ({
    ...record('pinned', id, entry),
    cargo: true,
    manifest: manifest('pinned', entry, { cargo: 'inline', integrity: {} }),
  })
  write(path.join(inline, 'app1/navigator.js'), inlineCode('v2'))
  write(path.join(inline, 'app1/navigator-11111111.js'), inlineCode('v1'))
  write(path.join(inline, 'app1/navigator-22222222.js'), inlineCode('v2'))
  write(path.join(inline, 'app1/cargo.js'), inlineCargo('v2'))
  write(path.join(inline, 'app1/mariner-manifest.json'), {
    ...manifest('pinned', 'navigator.js', { cargo: 'inline', integrity: {} }),
    release: { id: 'v2', at: '2026-12-02T00:00:00.000Z' },
  })
  write(path.join(inline, '_releases/app1/v1/release.json'), inlineRecord('v1', 'navigator-11111111.js'))
  write(path.join(inline, '_releases/app1/v1/cargo.js'), inlineCargo('v1'))
  write(path.join(inline, '_releases/app1/v2/release.json'), inlineRecord('v2', 'navigator-22222222.js'))
  write(path.join(inline, '_releases/app1/v2/cargo.js'), inlineCargo('v2'))
  await writeNamesOnlyImportMap(inline)
  write(
    path.join(pointer, 'importmap.js'),
    createImportMapScript(map, {
      app1: { v1: ['navigator-Pppppppp.js', 'sha384-v1'], v2: ['navigator-Hhhhhhhh.js', 'sha384-live'] },
    }),
  )
})

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

type Init = { method?: string; headers?: Record<string, string> }
type Options = Partial<MarinerHandlerOptions> & { distDir?: string }

/** One request to a new handler over a dist dir (as `sail serve` runs it): status, headers (lowercase), body */
const request = async (url: string, { method = 'GET', headers = {} }: Init = {}, options: Options = {}) => {
  const { distDir = linkedDir(), ...rest } = options
  // As sail serve makes it: the dir the CLI joined ({dist}/{rootBase}) as the files
  const handler = createMarinerHandler({ rootBase: '', ...rest, files: nodeFiles(distDir), cargo: nodeCargo(distDir) })
  const host = Object.entries(headers).find(([name]) => name.toLowerCase() === 'host')?.[1] ?? 'localhost'
  const response = await handler(new Request(`http://${host}${url}`, { method, headers }))
  const answer = {
    status: response.status,
    headers: {} as Record<string, string>,
    body: undefined as string | undefined,
  }
  for (const [name, value] of response.headers) answer.headers[name] = value
  if (response.body) answer.body = await response.text()
  return answer
}

/** The same request to a server with overrides on (`sail serve --overrides`) */
const tester = (url: string, init: Init = {}, options: Options = {}) =>
  request(url, init, { overrides: true, ...options })

const canary = (dir: string, share: number | null) => {
  const file = path.join(dir, '_releases/app1/canary.json')
  if (share === null) fs.rmSync(file, { force: true })
  else write(file, { release: 'v1', share })
}

/** A seed whose bucket for app1 is inside (or outside) a canary's share */
const seedIn = (share: number, inside: boolean) => {
  for (let i = 0; ; i++) if (canaryBucket(`s${i}`, 'app1') < share === inside) return `s${i}`
}

describe('sail serve and releases: navigator.js', () => {
  it('gives the live release, revalidated, with an entity tag, varying by origin, cookie and Mariner-Release', async () => {
    const live = await request('/app1/navigator.js')
    expect(live.status).toBe(200)
    expect(live.body).toBe('export const navigator = "v2"\n')
    expect(live.headers['cache-control']).toBe(CACHE_REVALIDATE)
    expect(live.headers.vary).toBe(VARY_RELEASE)
    expect(live.headers.etag).toMatch(/^"[\w-]+"$/)
    expect(live.headers['set-cookie']).toBeUndefined()

    const again = await request('/app1/navigator.js', { headers: { 'If-None-Match': live.headers.etag } })
    expect(again.status).toBe(304)
    expect(again.body).toBeUndefined()
  })

  it('gives the release the Mariner-Release header or the mariner_release cookie names (the header first)', async () => {
    const header = await tester('/app1/navigator.js', { headers: { 'Mariner-Release': 'app1@v1' } })
    expect(header.body).toBe('export const navigator = "v1"\n')
    expect(header.headers.vary).toBe(VARY_RELEASE)
    expect(header.headers['cache-control']).toBe(CACHE_REVALIDATE)

    const cookie = await tester('/app1/navigator.js', { headers: { Cookie: 'mariner_release=app1%40v1' } })
    expect(cookie.body).toBe('export const navigator = "v1"\n')
    const both = await tester('/app1/navigator.js', {
      headers: { Cookie: 'mariner_release=app1%40v1', 'Mariner-Release': 'app1@current' },
    })
    expect(both.body).toBe('export const navigator = "v2"\n')
    // A release the app does not have: the live one
    expect((await tester('/app1/navigator.js', { headers: { 'Mariner-Release': 'app1@v9' } })).body).toContain('"v2"')
    // An --import-map build's navigator.js is the release's pointer
    const pointer = await tester(
      '/app1/navigator.js',
      { headers: { 'Mariner-Release': 'app1@v1' } },
      { distDir: pointerDir() },
    )
    expect(pointer.body).toContain('./navigator-Pppppppp.js')
  })

  it('overrides are off by default: the header and the cookie are ignored, and there is no override endpoint', async () => {
    expect((await request('/app1/navigator.js', { headers: { 'Mariner-Release': 'app1@v1' } })).body).toContain('"v2"')
    expect((await request('/app1/navigator.js', { headers: { Cookie: 'mariner_release=app1%40v1' } })).body).toContain(
      '"v2"',
    )
    expect((await request('/_mariner/override?app1=v1')).status).toBe(404)
    // The import map carries no releases, and never reads ?mariner=
    const map = await request('/importmap.js', { headers: { 'Mariner-Release': 'app1@v1' } })
    expect(map.body).not.toContain('var releases')
    expect(map.body).not.toContain('?mariner=')
    expect(map.body).toContain('var chosen = {"app1":"navigator-22222222.js"}')
    const pointer = await request('/importmap.js', {}, { distDir: pointerDir() })
    expect(pointer.body).not.toContain('var releases')
    // --overrides: they are on, and the map carries the releases for ?mariner=
    expect((await tester('/importmap.js')).body).toContain('var releases = {"app1":{"v1":"navigator-11111111.js"')
    expect((await tester('/app1/navigator.js', { headers: { 'Mariner-Release': 'app1@v1' } })).body).toContain('"v1"')
  })

  it('with a secret, takes only overrides signed with it that have not expired, and ?mariner= is off', async () => {
    const secret = 'test-secret'
    const options = { overrideSecret: secret }
    const future = Math.floor(Date.now() / 1000) + 3600
    const signed = signOverride(secret, 'app1', 'v1', future)
    const header = (value: string) => tester('/app1/navigator.js', { headers: { 'Mariner-Release': value } }, options)
    expect((await header(`app1@${signed}`)).body).toContain('"v1"')
    // Unsigned, signed with another secret, for another app, or expired: the live release
    expect((await header('app1@v1')).body).toContain('"v2"')
    expect((await header(`app1@${signOverride('other', 'app1', 'v1', future)}`)).body).toContain('"v2"')
    expect((await header(`app1@${signOverride(secret, 'app2', 'v1', future)}`)).body).toContain('"v2"')
    expect((await header(`app1@${signOverride(secret, 'app1', 'v1', future - 7200)}`)).body).toContain('"v2"')
    // The cookie too, checked on every request
    const cookie = `mariner_release=${encodeURIComponent(`app1@${signed}`)}`
    expect((await tester('/app1/navigator.js', { headers: { Cookie: cookie } }, options)).body).toContain('"v1"')

    // The endpoint keeps the signed value in the cookie; refuses an unsigned one
    const set = await tester(`/_mariner/override?app1=${encodeURIComponent(signed)}&return=/`, {}, options)
    expect(set.status).toBe(302)
    expect(set.headers['set-cookie']).toContain(encodeURIComponent(`app1@${signed}`))
    const refused = await tester('/_mariner/override?app1=v1&return=/', {}, options)
    expect(refused.status).toBe(404)
    expect(refused.body).toContain('not signed with this server&#39;s secret')
    expect(refused.body).not.toContain('Releases here')
    expect((await tester('/_mariner/override?app1=current&return=/', {}, options)).status).toBe(302)

    // The map: the server's (checked) choice, but no releases for ?mariner= (a page cannot check a signature)
    const map = await tester('/importmap.js', { headers: { 'Mariner-Release': `app1@${signed}` } }, options)
    expect(map.body).toContain('var chosen = {"app1":"navigator-11111111.js"}')
    expect(map.body).not.toContain('var releases')
  })

  it('gives a canary to its share, keeping each browser on its side with a seed cookie', async () => {
    canary(linkedDir(), 30)
    try {
      // No seed yet: one is drawn, and the browser keeps it (HttpOnly, the server's own path)
      const first = await request('/app1/navigator.js')
      expect(first.headers['set-cookie']).toMatch(/^mariner_seed=[\w-]+; Max-Age=\d+; Path=\/; SameSite=Lax; HttpOnly$/)
      const inside = await request('/app1/navigator.js', { headers: { Cookie: `mariner_seed=${seedIn(30, true)}` } })
      expect(inside.body).toContain('"v1"')
      expect(inside.headers['set-cookie']).toBeUndefined()
      const outside = await request('/app1/navigator.js', { headers: { Cookie: `mariner_seed=${seedIn(30, false)}` } })
      expect(outside.body).toContain('"v2"')
      // An override wins over the canary, either way
      const forced = await tester('/app1/navigator.js', {
        headers: { Cookie: `mariner_seed=${seedIn(30, true)}`, 'Mariner-Release': 'app1@v2' },
      })
      expect(forced.body).toContain('"v2"')
      // Behind a proxy that says HTTPS, the cookie is Secure
      const secure = await request('/app1/navigator.js', { headers: { 'X-Forwarded-Proto': 'https' } })
      expect(secure.headers['set-cookie']).toMatch(/; Secure$/)
    } finally {
      canary(linkedDir(), null)
    }
  })

  it('an app without releases is served as it is; hashed modules stay immutable; _releases/ is never served', async () => {
    const app2 = await request('/app2/navigator.js', { headers: { 'Mariner-Release': 'app2@v1' } })
    expect(app2.body).toContain('"app2"')
    const v1 = await request('/app1/navigator-11111111.js')
    expect(v1.headers['cache-control']).toBe(CACHE_IMMUTABLE)
    expect(v1.headers.vary).toBe('Origin')
    expect((await request('/_releases/app1/v1/release.json')).status).toBe(404)
    expect((await request('/_releases/mariner-releases.json')).status).toBe(404)
  })
})

describe('sail serve and releases: the import map', () => {
  it("a linked dir's names-only importmap.js carries the releases the request runs", async () => {
    const live = await tester('/importmap.js')
    expect(live.body).toContain('// mariner-import-map: names-only')
    // The live release by its hashed entry too: a module script of another origin sends no cookie, so the
    // stable navigator.js would be chosen again without the browser's seed
    expect(live.body).toContain('var chosen = {"app1":"navigator-22222222.js"}')
    expect(live.headers.vary).toBe(VARY_RELEASE)
    expect(live.headers['cache-control']).toBe(CACHE_REVALIDATE)
    // And by its id, for the page's measures and errors (window.__MARINER__.releases)
    expect(live.body).toContain('var running = {"app1":"v2"}')
    const chosen = await tester('/importmap.js', { headers: { 'Mariner-Release': 'app1@v1' } })
    expect(chosen.body).toContain('var chosen = {"app1":"navigator-11111111.js"}')
    expect(chosen.body).toContain('var running = {"app1":"v1"}')
    expect(chosen.headers.etag).not.toBe(live.headers.etag)
    // A linked dir has no importmap.json
    expect((await tester('/importmap.json')).status).toBe(404)
  })

  it("a linked dir's names-only map names Lighthouse's core mariner-fe/lighthouse (as written, and per request)", async () => {
    const dir = path.join(root, 'lighthouse')
    const file = 'mariner-fe@2/lighthouse-Cccccccc.js'
    const core = {
      name: 'mariner-fe',
      version: '2.1.0',
      line: '2',
      pointers: {},
      entries: { 'mariner-fe/lighthouse': file },
      apps: ['app1'],
      links: 'pinned',
    }
    write(path.join(dir, 'app1/navigator.js'), `import "/_shared/${file}"\nexport const navigator = "v1"\n`)
    write(path.join(dir, 'app1/mariner-manifest.json'), manifest('pinned', 'navigator.js'))
    write(path.join(dir, `_shared/${file}`), 'export const forApp = () => {}\n')
    write(path.join(dir, '_shared/mariner-fe@2/mariner-package.json'), { ...core, files: [file], integrity: {} })
    write(path.join(dir, '_shared/mariner-shared.json'), { version: 1, packages: [core], files: [file], integrity: {} })
    await writeNamesOnlyImportMap(dir)

    const line = `imports["mariner-fe/lighthouse"] = new URL("_shared/${file}", dir).href`
    expect(fs.readFileSync(path.join(dir, 'importmap.js'), 'utf-8')).toContain(line)
    expect((await request('/importmap.js', {}, { distDir: dir })).body).toContain(line)
    // The module it names: content-hashed, immutable
    expect((await request(`/_shared/${file}`, {}, { distDir: dir })).headers['cache-control']).toBe(CACHE_IMMUTABLE)
    // A dir without the core names none
    expect((await request('/importmap.js')).body).not.toContain('mariner-fe/lighthouse')
  })

  it("an --import-map build's map names the chosen release's module, with its integrity", async () => {
    const options = { distDir: pointerDir() }
    const live = JSON.parse((await tester('/importmap.json', {}, options)).body!)
    expect(live.imports['navigator:app1']).toBe('/app1/navigator-Hhhhhhhh.js')
    const chosen = await tester('/importmap.json', { headers: { Cookie: 'mariner_release=app1%40v1' } }, options)
    expect(chosen.headers.vary).toBe(VARY_RELEASE)
    const map = JSON.parse(chosen.body!)
    expect(map.imports['navigator:app1']).toBe('/app1/navigator-Pppppppp.js')
    expect(map.imports['/app1/navigator.js']).toBe('/app1/navigator-Pppppppp.js')
    expect(map.integrity['/app1/navigator-Pppppppp.js']).toBe('sha384-navigator-Pppppppp.js')
    const script = (await tester('/importmap.js', { headers: { Cookie: 'mariner_release=app1%40v1' } }, options)).body!
    expect(script).toContain('"navigator:app1":"/app1/navigator-Pppppppp.js"')
    expect(script).toContain('var running = {"app1":"v1"}')
  })
})

describe('sail serve and releases: inline cargo', () => {
  const options = {
    get distDir() {
      return inlineDir()
    },
  }
  /** The release's code and the data of the release's cargo, as one response gives them */
  const served = (body: string | undefined) => {
    const [first, ...rest] = body!.split('\n')
    return { data: JSON.parse(first.slice('const __MARINER_CARGO__='.length, -1)), code: rest.join('\n') }
  }

  it("gives the chosen release's code with the data of that release's cargo, never cached", async () => {
    const live = await request('/app1/navigator.js', {}, options)
    expect(served(live.body)).toEqual({ data: { release: 'v2' }, code: 'export const navigator = "v2"\n' })
    expect(live.headers['cache-control']).toBe('no-store')
    expect(live.headers.vary).toBe(VARY_RELEASE)
    const header = await tester('/app1/navigator.js', { headers: { 'Mariner-Release': 'app1@v1' } }, options)
    expect(served(header.body)).toEqual({ data: { release: 'v1' }, code: 'export const navigator = "v1"\n' })
    expect(header.headers['cache-control']).toBe('no-store')
    const cookie = await tester('/app1/navigator.js', { headers: { Cookie: 'mariner_release=app1%40v1' } }, options)
    expect(served(cookie.body).data).toEqual({ release: 'v1' })
  })

  it('takes ?mariner= in its URL as the header, with overrides on only', async () => {
    expect(served((await tester('/app1/navigator.js?mariner=app1%40v1', {}, options)).body).data).toEqual({
      release: 'v1',
    })
    expect(served((await request('/app1/navigator.js?mariner=app1%40v1', {}, options)).body).data).toEqual({
      release: 'v2',
    })
  })

  it('keeps a canary on its side by the seed cookie, or by the seed the import map put in the URL', async () => {
    canary(inlineDir(), 30)
    try {
      const inside = seedIn(30, true)
      const cookie = await request('/app1/navigator.js', { headers: { Cookie: `mariner_seed=${inside}` } }, options)
      expect(served(cookie.body)).toEqual({ data: { release: 'v1' }, code: 'export const navigator = "v1"\n' })
      // A module request of another origin sends no cookie: the map's URL carries the seed
      const url = await request(`/app1/navigator.js?mariner_seed=${inside}`, {}, options)
      expect(served(url.body).data).toEqual({ release: 'v1' })
      expect(url.headers['set-cookie']).toBeUndefined()
      const outside = await request(`/app1/navigator.js?mariner_seed=${seedIn(30, false)}`, {}, options)
      expect(served(outside.body).data).toEqual({ release: 'v2' })

      // The map names navigator.js with the seed it chose by
      const map = await request('/importmap.js', { headers: { Cookie: `mariner_seed=${inside}` } }, options)
      expect(map.body).toContain(`var chosen = {"app1":"navigator.js?mariner_seed=${inside}"}`)
      expect(map.body).toContain('var running = {"app1":"v1"}')
    } finally {
      canary(inlineDir(), null)
    }
  })

  it('the import map names navigator.js (no integrity, never a hashed copy) and the cargo mode of each app', async () => {
    const live = await tester('/importmap.js', {}, options)
    expect(live.body).toContain('var chosen = {"app1":"navigator.js"}')
    expect(live.body).toContain('var cargo = {"app1":"inline"}')
    // ?mariner= picks a release by its navigator.js URL, which sail serve takes as the header
    expect(live.body).toContain('"v1":"navigator.js?mariner=app1@v1"')
    const override = await tester('/importmap.js', { headers: { 'Mariner-Release': 'app1@v1' } }, options)
    expect(override.body).toContain('var chosen = {"app1":"navigator.js?mariner=app1%40v1"}')
    expect(override.body).toContain('var running = {"app1":"v1"}')
  })

  it('with a secret, the map carries the signed override in the URL, which sail serve checks again', async () => {
    const secret = 'test-secret'
    const signed = signOverride(secret, 'app1', 'v1', Math.floor(Date.now() / 1000) + 3600)
    const withSecret = { distDir: inlineDir(), overrideSecret: secret }
    const map = await tester('/importmap.js', { headers: { 'Mariner-Release': `app1@${signed}` } }, withSecret)
    const url = /var chosen = \{"app1":"([^"]+)"\}/.exec(map.body!)![1]
    expect(url).toBe(`navigator.js?mariner=${encodeURIComponent(`app1@${signed}`)}`)
    expect(served((await tester(`/app1/${url}`, {}, withSecret)).body).data).toEqual({ release: 'v1' })
    // Unsigned in the URL: the live release
    expect(served((await tester('/app1/navigator.js?mariner=app1%40v1', {}, withSecret)).body).data).toEqual({
      release: 'v2',
    })
  })
})

describe('sail serve and releases: the release index (--release-index)', () => {
  it("is off by default; on, each app's live release, canary and releases: names and declarations, no cargo", async () => {
    expect((await request('/_mariner/releases')).status).toBe(404)
    canary(linkedDir(), 25)
    try {
      const answer = await request('/_mariner/releases', {}, { releaseIndex: true })
      expect(answer.status).toBe(200)
      expect(answer.headers['cache-control']).toBe('no-store')
      expect(answer.headers['content-type']).toContain('application/json')
      const index = JSON.parse(answer.body!)
      expect(index.version).toBe(1)
      expect(index.apps.app1).toEqual({
        manifest: { name: 'app1', exports: ['navigator'] },
        live: 'v2',
        canary: { release: 'v1', share: 25 },
        releases: [
          { id: 'v1', at: '2026-12-01T00:00:00.000Z', manifest: { name: 'app1', exports: ['navigator'] } },
          { id: 'v2', at: '2026-12-02T00:00:00.000Z', manifest: { name: 'app1', exports: ['navigator'] } },
        ],
      })
      expect(index.apps.app2).toMatchObject({ live: null, canary: null, releases: [] })
      // Nothing of the cargo, the files or the integrity
      expect(answer.body).not.toMatch(/cargo|integrity|files/)
      expect((await request('/_mariner/releases', { method: 'HEAD' }, { releaseIndex: true })).body).toBeUndefined()
    } finally {
      canary(linkedDir(), null)
    }
  })
})

describe('sail serve and releases: CORS', () => {
  it('echoes the origin with credentials (never * with them); * without an origin; always varies by origin', async () => {
    const cross = await request('/app1/navigator.js', { headers: { Origin: 'http://localhost:4174' } })
    expect(cross.headers['access-control-allow-origin']).toBe('http://localhost:4174')
    expect(cross.headers['access-control-allow-credentials']).toBe('true')
    const plain = await request('/app1/navigator-11111111.js')
    expect(plain.headers['access-control-allow-origin']).toBe('*')
    expect(plain.headers['access-control-allow-credentials']).toBeUndefined()
    expect(plain.headers.vary).toBe('Origin')
  })

  it('answers a preflight for the Mariner-Release header, and for private network access', async () => {
    const preflight = await request('/app1/navigator.js', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://www.example.com',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'mariner-release',
        'Access-Control-Request-Private-Network': 'true',
      },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers).toMatchObject({
      'access-control-allow-origin': 'https://www.example.com',
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET, HEAD',
      'access-control-allow-headers': 'mariner-release',
      'access-control-allow-private-network': 'true',
    })
  })
})

describe('sail serve and releases: the override endpoint', () => {
  it('sets the cookie and sends the browser back to the page it came from', async () => {
    const answer = await tester('/_mariner/override?app1=v1&return=http://localhost:4174/host', {
      headers: { Referer: 'http://localhost:4174/host', Host: 'localhost:3000' },
    })
    expect(answer.status).toBe(302)
    expect(answer.headers.location).toBe('http://localhost:4174/host')
    expect(answer.headers['set-cookie']).toBe('mariner_release=app1%40v1; Path=/; SameSite=Lax; HttpOnly')
    expect(answer.headers['cache-control']).toBe('no-store')
  })

  it('keeps the other overrides; app=current drops one, clear all', async () => {
    const cookie = 'mariner_release=app1%40v1'
    const kept = await tester('/_mariner/override?return=/', { headers: { Cookie: cookie } })
    expect(kept.headers['set-cookie']).toMatch(/^mariner_release=app1%40v1;/)
    const dropped = await tester('/_mariner/override?app1=current&return=/', { headers: { Cookie: cookie } })
    expect(dropped.headers['set-cookie']).toMatch(/^mariner_release=; Max-Age=0;/)
    const cleared = await tester('/_mariner/override?clear&return=/', { headers: { Cookie: cookie } })
    expect(cleared.headers['set-cookie']).toMatch(/^mariner_release=; Max-Age=0;/)
  })

  it('never sends anyone to another origin: a page says what it set; an unknown app or release changes nothing', async () => {
    const foreign = await tester('/_mariner/override?app1=v1&return=https://evil.example/', {
      headers: { Referer: 'http://localhost:4174/', Host: 'localhost:3000' },
    })
    expect(foreign.status).toBe(200)
    expect(foreign.headers.location).toBeUndefined()
    expect(foreign.body).toContain('<code>app1@v1</code>')
    expect(foreign.body).toContain('Not sent back to <code>https://evil.example/</code>')
    expect(foreign.body).not.toContain('href=')

    const unknown = await tester('/_mariner/override?app1=v9&return=/')
    expect(unknown.status).toBe(404)
    expect(unknown.headers['set-cookie']).toBeUndefined()
    expect(unknown.body).toContain('app1 has no release &#34;v9&#34; here.')
    expect((await tester('/_mariner/override?nope=v1')).status).toBe(404)
  })

  it('lives under the rootBase', async () => {
    const live = path.join(root, 'rooted')
    fs.cpSync(linkedDir(), live, { recursive: true })
    const answer = await tester(
      '/live/_mariner/override?app1=v1&return=/live/',
      {},
      { distDir: live, rootBase: 'live' },
    )
    expect(answer.status).toBe(302)
    expect(answer.headers['set-cookie']).toContain('Path=/live/')
    expect(
      (
        await tester(
          '/live/app1/navigator.js',
          { headers: { Cookie: 'mariner_release=app1%40v1' } },
          { distDir: live, rootBase: 'live' },
        )
      ).body,
    ).toContain('"v1"')
  })
})
