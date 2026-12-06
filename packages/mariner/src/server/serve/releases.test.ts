import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AppManifest } from '../build/navigator-output'
import { createImportMapScript } from '../import-map/import-map'
import { writeNamesOnlyImportMap } from '../import-map/names-only'
import { canaryBucket } from '../releases/choice'
import { signOverride } from '../releases/signing'
import type { ReleaseRecord } from '../releases/types'
import {
  CACHE_IMMUTABLE,
  CACHE_REVALIDATE,
  createServeHandler,
  loadAppBundles,
  VARY_RELEASE,
  type ServeOptions,
} from './serve'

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

type Request = { method?: string; headers?: Record<string, string> }

/** One request to a new handler over a dist dir: status, headers (lowercase), body */
const request = async (
  url: string,
  { method = 'GET', headers = {} }: Request = {},
  options: Partial<ServeOptions> = {},
) => {
  const distDir = options.distDir ?? linkedDir()
  const answer = { status: 0, headers: {} as Record<string, string>, body: undefined as string | undefined }
  const res = {
    setHeader: (name: string, value: string) => {
      answer.headers[name.toLowerCase()] = value
    },
    writeHead: (code: number) => {
      answer.status = code
      return {
        end: (content?: string | Buffer) => {
          answer.body = content === undefined ? undefined : String(content)
        },
      }
    },
  } as unknown as ServerResponse
  const lowered = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]))
  const handler = createServeHandler(loadAppBundles(distDir), {
    rootBase: '',
    port: 3000,
    hostname: 'localhost',
    ...options,
    distDir,
  })
  await handler({ url, method, headers: lowered } as unknown as IncomingMessage, res)
  return answer
}

/** The same request to a server with overrides on (`sail serve --overrides`) */
const tester = (url: string, init: Request = {}, options: Partial<ServeOptions> = {}) =>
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
