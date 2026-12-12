import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BuildReport } from '../server/build/events'
import type { AppManifest } from '../server/build/manifest'
import type { ReleaseRecord } from '../server/releases/types'
import type { RenderIslandsResult } from '../server/render/call'
import type { MarinerHandler, MarinerHandlerOptions } from '../server/serve/handler'

// `sail build --prerender` (server rendering, experimental) through the built CLI (`pnpm build` first), in a workspace
// of its own in a temp dir. No framework: runtime-app (a list of two renders, runtime cargo that counts its runs in a
// file, a CSS file, code that prints), inline-app (`ssr: true`, inline cargo), page-app (page cargo: one render given
// some, one none), quiet-app (`prerender: false`), client-app (no `ssr`), reader-app (its server module imports
// runtime-app), broken-app (one render throws). React: routes-app (Helm routes, a loader, a list with paths). Each
// describe builds into a root base of its own. Removed after

const pkgDir = path.resolve(__dirname, '../..')
const repoRoot = path.resolve(pkgDir, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const APPS = ['runtime-app', 'inline-app', 'page-app', 'quiet-app', 'client-app', 'routes-app']

let workspace: string
// As a user runs it: NODE_ENV unset (Vitest's `test` would be the builds' NODE_ENV), so Vite builds for production
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}
const link = (name: string, target: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, 'node_modules', name)), { recursive: true })
  fs.symlinkSync(fs.realpathSync(target), path.join(workspace, 'node_modules', name), 'junction')
}
const sail = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args], {
    cwd: workspace,
    encoding: 'utf-8',
    timeout: 180_000,
    env: { ...ENV, ...env },
  })
/** `sail build` of some apps with `--json`: the report, the exit code checked */
const build = (apps: string[], args: string[], { status = 0, env = {} as Record<string, string> } = {}) => {
  const result = sail(['build', '-n', apps.join(','), ...args, '--json'], env)
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(status)
  return { report: JSON.parse(result.stdout) as BuildReport, stderr: result.stderr }
}
/** The files of one root base */
const site = (rootBase: string) => {
  const at = (file: string) => path.join(workspace, 'dist', rootBase, file)
  const read = (file: string) => fs.readFileSync(at(file), 'utf-8')
  const json = <T>(file: string) => JSON.parse(read(file)) as T
  return {
    at,
    read,
    json,
    exists: (file: string) => fs.existsSync(at(file)),
    manifest: (app: string) => json<AppManifest>(`${app}/mariner-manifest.json`),
    record: (app: string, id: string) => json<ReleaseRecord>(`_releases/${app}/${id}/release.json`),
    html: (app: string, name = 'default') => read(`${app}/prerendered/${name}.html`),
    data: (app: string, name = 'default') => json<RenderIslandsResult>(`${app}/prerendered/${name}.json`),
  }
}
const runs = () => fs.readFileSync(path.join(workspace, 'runs.txt'), 'utf-8').length

/** An app without a framework: a title from its props, a note from its cargo */
const plain = (app: string, extra = '') => `import { defineNavigator, escapeHtml, useCargo } from 'mariner-fe/navigator'
${extra}
const html = (props) => \`<p class="${app}"><b>\${escapeHtml(props.title ?? 'no title')}</b> \${escapeHtml(useCargo()?.note ?? 'no cargo')}</p>\`
const attach = (element) => ({ update() {}, unmount: () => element.replaceChildren() })
export const label = '${app}'
export const navigator = defineNavigator({
  mount(element, props = {}) {
    element.textContent = props.title
    return attach(element)
  },
  render: async (props = {}, context = {}) => {
    console.log('${app} renders')
    if (props.fail) throw new Error('no such tide')
    return { html: html(props) }
  },
  hydrate: (element) => attach(element),
})
`
const config = (app: string, rest: string) => `export default { mariner: '${app}', ${rest} }\n`

beforeAll(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-prerender-')))
  write('package.json', '{ "name": "it-prerender", "private": true, "type": "module" }\n')
  fs.mkdirSync(path.join(workspace, 'node_modules'))
  fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'), 'junction')
  for (const name of ['react', 'react-dom']) link(name, path.join(pkgDir, 'node_modules', name))
  link('@vitejs/plugin-react', path.join(repoRoot, 'playground/app3/node_modules/@vitejs/plugin-react'))

  write(
    'runtime-app/mariner.config.js',
    config(
      'runtime-app',
      `cargo: { mode: 'runtime' }, ssr: { prerender: [
  { name: 'one', props: { title: 'One' } },
  { name: 'two', props: { title: '<Two> & "2"' }, id: 'second', loading: 'visible' },
] }`,
    ),
  )
  write('runtime-app/navigator.js', plain('runtime-app', "import './app.css'"))
  write('runtime-app/app.css', '.runtime-app { color: rgb(1, 2, 3); }\n')
  write(
    'runtime-app/cargo.js',
    `import fs from 'node:fs'

export const cargo = () => {
  fs.appendFileSync(${JSON.stringify(path.join(workspace, 'runs.txt'))}, '.')
  if (process.env.API_DOWN) throw new Error('API down')
  return { note: process.env.NOTE ?? '</script> from runtime' }
}
`,
  )
  write('inline-app/mariner.config.js', config('inline-app', "cargo: { mode: 'inline' }, ssr: true"))
  write('inline-app/navigator.js', plain('inline-app'))
  write('inline-app/cargo.js', "export const cargo = () => ({ note: 'from inline' })\n")
  write(
    'page-app/mariner.config.js',
    config(
      'page-app',
      "cargo: { mode: 'page' }, ssr: { prerender: [{ name: 'given', cargo: { note: 'from the list' } }, { name: 'none' }] }",
    ),
  )
  write('page-app/navigator.js', plain('page-app'))
  write('quiet-app/mariner.config.js', config('quiet-app', 'ssr: { prerender: false }'))
  write('quiet-app/navigator.js', plain('quiet-app'))
  write('client-app/mariner.config.js', config('client-app', ''))
  write('client-app/navigator.js', plain('client-app'))
  write('reader-app/mariner.config.js', config('reader-app', 'ssr: true'))
  write('reader-app/navigator.js', plain('reader-app', "export { label as other } from 'navigator:runtime-app'"))
  write(
    'broken-app/mariner.config.js',
    config('broken-app', "ssr: { prerender: [{ name: 'fine' }, { name: 'bad', props: { fail: true } }] }"),
  )
  write('broken-app/navigator.js', plain('broken-app'))
  write(
    'listed-app/mariner.config.js',
    `import fs from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const prerender = async () => {
  if (process.env.TIDES === 'down') throw new Error('no tide table')
  if (process.env.TIDES === 'none') return []
  fs.appendFileSync(${JSON.stringify(path.join(workspace, 'asked.txt'))}, '.')
  await sleep(5)
  return [1, 2].map((id) => ({ name: 'tide-' + id, props: { title: 'Tide ' + id } }))
}
export default { mariner: 'listed-app', ssr: { prerender } }
`,
  )
  write('listed-app/navigator.js', plain('listed-app'))

  write(
    'routes-app/mariner.config.js',
    `import react from '@vitejs/plugin-react'
export default {
  mariner: 'routes-app',
  plugins: [react()],
  ssr: { prerender: [
    { name: 'home', url: '/' },
    { name: 'topic-a', url: '/topic/a' },
    { name: 'elsewhere', url: '/nothing/here' },
  ] },
}
`,
  )
  write(
    'routes-app/navigator.js',
    `import { createReactNavigator } from 'mariner-fe/navigator/react'
import { App } from './App.jsx'
export const navigator = createReactNavigator(App)
`,
  )
  write(
    'routes-app/App.jsx',
    `import { useId } from 'react'
import { defineRoutes } from 'mariner-fe/helm'
import { HelmLink, useHelm } from 'mariner-fe/helm/react'
export const routes = defineRoutes(
  { home: '/', topic: '/topic/:id' },
  { load: { topic: async ({ params }) => ({ title: 'Topic ' + params.id }) } },
)
export const App = () => {
  const match = useHelm(routes)
  const id = useId()
  if (!match) return null
  return <p id={id}>{match.name} {match.data?.title ?? 'no data'} <HelmLink to="routes-app:topic" params={{ id: 'b' }}>b</HelmLink></p>
}
`,
  )
}, 60_000)

afterAll(() => {
  fs.rmSync(workspace, { recursive: true, force: true })
})

describe('sail build --prerender', () => {
  const files = site('first')
  let report: BuildReport
  let stderr: string

  beforeAll(() => {
    fs.rmSync(path.join(workspace, 'runs.txt'), { force: true })
    const args = ['--rootBase', 'first', '--prerender', '--prerender-base', '/site', '--release', 'v1']
    ;({ report, stderr } = build(APPS, args))
  }, 180_000)

  it('renders the ssr apps built, each as its config lists; the report names every file', () => {
    expect(report.ok).toBe(true)
    expect(report.prerender).toMatchObject({ status: 'written' })
    expect(
      Object.fromEntries(report.prerender!.apps.map((app) => [app.name, app.files.map((file) => file.name)])),
    ).toEqual({
      'runtime-app': ['one', 'two'],
      'inline-app': ['default'],
      'page-app': ['given', 'none'],
      'routes-app': ['home', 'topic-a', 'elsewhere'],
    })
    for (const app of report.prerender!.apps) {
      expect(app).toMatchObject({ release: 'v1', live: true })
      for (const file of app.files) {
        expect(file.file).toBe(`${app.name}/prerendered/${file.name}.html`)
        expect(file.bytes).toBe(Buffer.byteLength(files.read(file.file)))
        expect(file.error).toBeUndefined()
      }
      expect(files.manifest(app.name).ssr!.prerendered).toEqual(
        app.files.map(({ name, url }) => ({ name, ...(url && { url }) })),
      )
    }
    expect(files.exists('quiet-app/prerendered')).toBe(false)
    expect(files.exists('client-app/prerendered')).toBe(false)
    // stdout was the report alone (it parsed), though the apps print
    expect(stderr).toContain('prerendered: ')
  })

  it("writes the island ready to include: its stylesheet and cargo, then the tag with the release's module and the HTML", () => {
    const manifest = files.manifest('runtime-app')
    const { entry } = files.record('runtime-app', 'v1').manifest
    expect(entry).toMatch(/^navigator-[\w-]{8}\.js$/)
    expect(files.html('runtime-app', 'one')).toBe(
      `<link rel="stylesheet" href="/first/runtime-app/${manifest.ssr!.css[0]}" data-mariner-css="runtime-app">\n` +
        '<script type="application/json" data-mariner="cargo" data-app="runtime-app">{"note":"\\u003c/script> from runtime"}</script>\n' +
        `<mariner-island id="runtime-app-one" name="runtime-app" props="{&quot;title&quot;:&quot;One&quot;}" src="/first/runtime-app/${entry}" ssr data-mariner-rendered>` +
        '<p class="runtime-app"><b>One</b> &lt;/script&gt; from runtime</p></mariner-island>\n',
    )
    const two = files.html('runtime-app', 'two')
    expect(two).toContain(
      '<mariner-island id="second" name="runtime-app" props="{&quot;title&quot;:&quot;&lt;Two&gt; &amp; \\&quot;2\\&quot;&quot;}" loading="visible" src=',
    )
    expect(two).toContain('<b>&lt;Two&gt; &amp; &quot;2&quot;</b>')
    // A module of the dir, never a server module
    expect(files.exists(`runtime-app/${entry}`)).toBe(true)
    expect(two).not.toContain('server-')
  })

  it('writes the same as data: what the render endpoint answers, nothing of the call it came from', () => {
    const data = files.data('runtime-app', 'two')
    const { entry } = files.record('runtime-app', 'v1').manifest
    expect(data).toEqual({
      islands: [
        {
          app: 'runtime-app',
          id: 'second',
          html: expect.stringContaining('<p class="runtime-app">'),
          attributes: {
            props: '{"title":"<Two> & \\"2\\""}',
            loading: 'visible',
            src: `/first/runtime-app/${entry}`,
            ssr: '',
            'data-mariner-rendered': '',
          },
          release: 'v1',
          ms: 0,
        },
      ],
      head: expect.stringContaining('data-mariner="cargo"'),
      context: '',
      cacheControl: 'no-cache',
      cookies: [],
    })
    expect(files.html('runtime-app', 'two')).toContain(data.islands[0].html!)
    expect(files.html('runtime-app', 'two').startsWith(data.head)).toBe(true)
  })

  it("runs a per-request cargo once for all its app's renders, and says the files hold it; page cargo is the list's", () => {
    expect(runs()).toBe(1)
    expect(stderr).toContain('cargo in the prerendered HTML: ')
    expect(stderr).toMatch(/runtime-app \(runtime\).*run once, now/)
    expect(files.html('inline-app')).toContain('{"note":"from inline"}</script>')
    expect(files.html('inline-app')).toMatch(/src="\/first\/inline-app\/navigator-[\w-]{8}\.js\?mariner_cargo=page"/)
    expect(files.html('page-app', 'given')).toContain('</b> from the list</p>')
    expect(files.html('page-app', 'given')).toContain('{"note":"from the list"}</script>')
    expect(files.html('page-app', 'none')).toContain('</b> no cargo</p>')
  })

  it('renders an app with routes at each path of its list, under --prerender-base; an empty one is a warning', () => {
    expect(files.html('routes-app', 'home')).toContain('home')
    const topic = files.html('routes-app', 'topic-a')
    expect(topic).toContain('Topic a')
    expect(topic).toContain('href="/site/topic/b"')
    // What its loader gave, for the browser to hydrate with
    expect(topic).toMatch(/data-mariner="lighthouse" data-app="routes-app">.*Topic a/)
    // useId starts with the island's id: no two islands of a page alike
    expect(topic).toMatch(/<p id="[^"]*routes-app-topic-a[^"]*">/)
    expect(report.prerender!.apps.find((app) => app.name === 'routes-app')!.files.map((file) => file.empty)).toEqual([
      undefined,
      undefined,
      true,
    ])
    const { warnings } = report.apps.find((app) => app.name === 'routes-app')!
    expect(warnings).toMatchObject([
      { code: 'prerender', message: expect.stringContaining('rendered nothing into elsewhere.html') },
    ])
  })

  it('is not rendered again by a proxy the page passes through, which renders the other islands', async () => {
    const { createMarinerHandler } = (await import(pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href)) as {
      createMarinerHandler: (options: MarinerHandlerOptions) => MarinerHandler
    }
    const included = files.html('page-app', 'given')
    const page = (island: string) => `<!doctype html><html><head></head><body>${included}${island}</body></html>`
    for (const mode of ['buffered', 'in-order', 'any-order'] as const) {
      let sent = ''
      const handler = createMarinerHandler({
        dist: path.join(workspace, 'dist'),
        rootBase: 'first',
        proxy: {
          origin: 'http://site.test',
          mode,
          fetch: () => Promise.resolve(new Response(sent, { headers: { 'content-type': 'text/html' } })),
        },
      })
      // Nothing else to render: the page goes out as it came
      sent = page('')
      expect(await (await handler(new Request('http://localhost/'))).text(), mode).toBe(sent)
      sent = page('<mariner-island name="inline-app" id="live" ssr></mariner-island>')
      const text = await (await handler(new Request('http://localhost/'))).text()
      expect(text, mode).toContain(included.trimEnd())
      expect(text, mode).toContain('</b> from inline</p>')
    }
  })

  it('is served as HTML and JSON that every load revalidates (sail serve, the handler)', async () => {
    const { createMarinerHandler } = (await import(pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href)) as {
      createMarinerHandler: (options: MarinerHandlerOptions) => MarinerHandler
    }
    const handler = createMarinerHandler({ dist: path.join(workspace, 'dist'), rootBase: 'first' })
    const html = await handler(new Request('http://localhost/first/runtime-app/prerendered/one.html'))
    expect(html.status).toBe(200)
    expect(html.headers.get('content-type')).toMatch(/^text\/html/)
    expect(html.headers.get('cache-control')).toBe('no-cache')
    expect(await html.text()).toBe(files.html('runtime-app', 'one'))
    const json = await handler(new Request('http://localhost/first/runtime-app/prerendered/one.json'))
    expect(json.headers.get('content-type')).toMatch(/^application\/json/)
  })
})

describe('builds after it', () => {
  const files = site('next')
  const args = ['--rootBase', 'next']
  let first: string

  beforeAll(() => {
    build(['runtime-app', 'reader-app'], [...args, '--prerender'])
    first = files.html('runtime-app', 'one')
  }, 180_000)

  it('the same code gives the same bytes; newer cargo changes the files of the same release', () => {
    const data = files.read('runtime-app/prerendered/one.json')
    const release = files.manifest('runtime-app').release!.id
    build(['runtime-app'], [...args, '--prerender'])
    expect(files.html('runtime-app', 'one')).toBe(first)
    expect(files.read('runtime-app/prerendered/one.json')).toBe(data)
    expect(files.manifest('runtime-app').release!.id).toBe(release)

    build(['runtime-app'], [...args, '--prerender'], { env: { NOTE: 'newer' } })
    expect(files.manifest('runtime-app').release!.id).toBe(release)
    expect(files.html('runtime-app', 'one')).toContain('</b> newer</p>')
    expect(files.read(`_releases/runtime-app/${release}/prerendered/one.html`)).toBe(files.html('runtime-app', 'one'))
  }, 180_000)

  it('a build without the flag keeps the files of unchanged code, and removes those of the code before', () => {
    const kept = files.html('runtime-app', 'one')
    const { report } = build(['runtime-app'], args)
    expect(report.prerender).toBeNull()
    expect(report.apps[0].warnings).toEqual([])
    expect(files.html('runtime-app', 'one')).toBe(kept)

    const before = files.manifest('runtime-app').release!.id
    const source = fs.readFileSync(path.join(workspace, 'runtime-app/navigator.js'), 'utf-8')
    write('runtime-app/navigator.js', source.replace("label = 'runtime-app'", "label = 'runtime-app 2'"))
    const changed = build(['runtime-app'], [...args, '--release', 'v2']).report
    expect(changed.apps[0].warnings).toEqual([
      { code: 'prerender', message: expect.stringContaining('is gone from runtime-app/prerendered/') },
    ])
    // reader-app holds runtime-app as it was
    expect(changed.warnings).toEqual([
      {
        source: 'reader-app',
        code: 'prerender',
        message: expect.stringContaining('its prerendered HTML holds runtime-app as before this build'),
      },
    ])
    expect(files.exists('runtime-app/prerendered')).toBe(false)
    expect(files.manifest('runtime-app').ssr).not.toHaveProperty('prerendered')

    // A rollback puts the release's files back with its code
    const rollback = sail(['rollback', 'runtime-app', before, ...args])
    expect(rollback.status, rollback.stderr).toBe(0)
    expect(files.html('runtime-app', 'one')).toBe(kept)
    expect(files.manifest('runtime-app').ssr!.prerendered).toHaveLength(2)
    expect(sail(['promote', 'runtime-app', 'v2', ...args]).status).toBe(0)
    expect(files.exists('runtime-app/prerendered')).toBe(false)
    write('runtime-app/navigator.js', source)
  }, 180_000)

  it('--no-promote: the files wait in the release, rendered by its own code, until it goes live', () => {
    const source = fs.readFileSync(path.join(workspace, 'reader-app/navigator.js'), 'utf-8')
    const live = files.html('reader-app')
    write('reader-app/navigator.js', source.replace("'no title'", "'the next title'"))
    const { report } = build(['reader-app'], [...args, '--prerender', '--release', 'pr-1', '--no-promote'])
    expect(report.prerender!.apps).toMatchObject([{ name: 'reader-app', release: 'pr-1', live: false }])
    expect(files.html('reader-app')).toBe(live)
    const waiting = files.read('_releases/reader-app/pr-1/prerendered/default.html')
    expect(waiting).toContain('the next title')
    expect(waiting).toContain(files.record('reader-app', 'pr-1').manifest.entry)
    expect(sail(['promote', 'reader-app', 'pr-1', ...args]).status).toBe(0)
    expect(files.html('reader-app')).toBe(waiting)
    write('reader-app/navigator.js', source)
  }, 180_000)
})

describe('other builds', () => {
  it("a render that fails has no file and fails the build; the app's other renders are written", () => {
    const { report, stderr } = build(['broken-app'], ['--rootBase', 'broken', '--prerender'], { status: 1 })
    const files = site('broken')
    expect(report.apps).toMatchObject([{ name: 'broken-app', status: 'built' }])
    expect(report.prerender).toMatchObject({
      status: 'failed',
      apps: [{ files: [{ name: 'fine' }, { name: 'bad', bytes: 0, error: expect.stringContaining('no such tide') }] }],
    })
    expect(stderr).toContain('broken-app/prerendered/bad.html not written: ')
    // What the app printed helps to find out why
    expect(stderr).toContain('broken-app renders')
    expect(files.exists('broken-app/prerendered/fine.html')).toBe(true)
    expect(files.exists('broken-app/prerendered/bad.html')).toBe(false)
    expect(files.manifest('broken-app').ssr!.prerendered).toEqual([{ name: 'fine' }])
  }, 60_000)

  it('a list from a function: called once, by --prerender alone; when it fails, its app has no file, the others theirs', () => {
    const calls = () => (fs.existsSync(path.join(workspace, 'asked.txt')) ? 'asked' : 'not asked')
    // Every command reads the configs: none of these asks the function for the list
    sail(['doctor', '--json'])
    build(['listed-app'], ['--rootBase', 'list'])
    expect(calls()).toBe('not asked')

    const { report } = build(['listed-app'], ['--rootBase', 'list', '--prerender'])
    expect(report.prerender!.apps[0].files.map((file) => file.name)).toEqual(['tide-1', 'tide-2'])
    expect(site('list').html('listed-app', 'tide-2')).toContain('<b>Tide 2</b>')
    expect(fs.readFileSync(path.join(workspace, 'asked.txt'), 'utf-8')).toBe('.')

    const down = build(['listed-app', 'inline-app'], ['--rootBase', 'list', '--prerender'], {
      status: 1,
      env: { TIDES: 'down' },
    })
    expect(down.report.prerender).toMatchObject({
      status: 'failed',
      apps: expect.arrayContaining([
        expect.objectContaining({ name: 'listed-app', files: [], error: 'ssr.prerender() failed: no tide table' }),
        expect.objectContaining({ name: 'inline-app', files: [expect.objectContaining({ name: 'default' })] }),
      ]),
    })
    expect(down.stderr).toContain('the HTML of listed-app not written: ssr.prerender() failed: no tide table')
    expect(site('list').exists('inline-app/prerendered/default.html')).toBe(true)
    // The same code: its files are still the release's
    expect(site('list').exists('listed-app/prerendered/tide-1.html')).toBe(true)

    // None now: the files go, and the build says so
    const none = build(['listed-app'], ['--rootBase', 'list', '--prerender'], { env: { TIDES: 'none' } })
    expect(none.report.prerender).toMatchObject({ status: 'written', apps: [{ name: 'listed-app', files: [] }] })
    expect(none.report.apps[0].warnings.map((warning) => warning.message)).toContain(
      'its ssr.prerender lists no render: no HTML is written',
    )
    expect(site('list').exists('listed-app/prerendered')).toBe(false)
    expect(site('list').manifest('listed-app').ssr).not.toHaveProperty('prerendered')
  }, 120_000)

  it('cargo that fails leaves no file: a page cannot say its data is missing', () => {
    const { report } = build(['runtime-app'], ['--rootBase', 'down', '--prerender'], {
      status: 1,
      env: { API_DOWN: '1' },
    })
    expect(report.prerender!.apps[0].files).toMatchObject([
      { name: 'one', error: expect.stringMatching(/^its cargo failed: .*API down/) },
      { name: 'two', error: expect.stringMatching(/^its cargo failed: .*API down/) },
    ])
    expect(site('down').exists('runtime-app/prerendered')).toBe(false)
  }, 60_000)

  it('--public-url: every URL of the files is on that origin', () => {
    build(['runtime-app'], ['--rootBase', 'cdn', '--prerender', '--public-url', 'https://cdn.example'])
    const html = site('cdn').html('runtime-app', 'one')
    expect(html).toMatch(/ href="https:\/\/cdn\.example\/cdn\/runtime-app\/style-[\w-]{8}\.css"/)
    expect(html).toMatch(/ src="https:\/\/cdn\.example\/cdn\/runtime-app\/navigator-[\w-]{8}\.js"/)
  }, 60_000)

  it('--import-map and --no-release: the HTML names the hashed module, and navigator.js', () => {
    build(['runtime-app'], ['--rootBase', 'map', '--prerender', '--import-map'])
    const { pointer, entry } = site('map').manifest('runtime-app')
    expect(pointer).toBe('navigator.js')
    expect(site('map').html('runtime-app', 'one')).toContain(`src="/map/runtime-app/${entry}"`)

    build(['runtime-app'], ['--rootBase', 'plain', '--prerender', '--no-release'])
    expect(site('plain').html('runtime-app', 'one')).toContain('src="/plain/runtime-app/navigator.js"')
    expect(site('plain').exists('_releases')).toBe(false)
  }, 60_000)

  it('--prerender with no app to render is a warning, and --prerender-base needs it', () => {
    const { report } = build(['client-app', 'quiet-app'], ['--rootBase', 'none', '--prerender'])
    expect(report).toMatchObject({ ok: true, prerender: { status: 'written', apps: [] } })
    expect(report.warnings).toEqual([
      { source: '--prerender', code: 'prerender', message: expect.stringContaining('nothing to write') },
    ])
    const alone = sail(['build', '-n', 'client-app', '--prerender-base', '/site'])
    expect(alone.status).toBe(1)
    expect(alone.stderr).toContain('--prerender-base is for --prerender.')
  }, 60_000)
})
