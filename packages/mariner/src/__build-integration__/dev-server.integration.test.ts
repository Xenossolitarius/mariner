import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer as createViteServer, type ViteDevServer } from 'vite'
import fs from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { getMarinerSetup } from '../setup'
import { resolveVirtualNavigators } from '../server/plugins/resolve-virtual-navigators'
import { navigatorNames, type DevServerOptions, type ServerOptions } from '../server/options'
import { createDevServer, type DevServer } from '../server/dev/dev'
import type { DevEvent } from '../server/dev/events'
import type { MarinerProject } from '../setup'
import path from 'node:path'
import { withoutSsrFlag } from '../config/ssr'

// Tests the dev server Vite middleware setup for individual apps.
// Requires mariner-fe to be built first.

const monorepoRoot = path.resolve(__dirname, '../../../..')
let originalCwd: string
let allProjects: MarinerProject[]
let serverOptions: ServerOptions

function makeServerOptions(projects: MarinerProject[]): ServerOptions {
  return {
    setup: { projects, global: { fleet: null } },
    projects,
    env: { command: 'serve', mode: 'development' },
  } as ServerOptions
}

async function createTestServer(project: MarinerProject): Promise<ViteDevServer> {
  const config = project.configFile!.config
  config.build = config.build ?? {}
  config.build.rolldownOptions = config.build.rolldownOptions ?? {}
  const base = `/${project.mariner}`

  return createViteServer({
    ...withoutSsrFlag(config),
    appType: 'custom',
    base,
    mode: 'development',
    configFile: false,
    logLevel: 'silent',
    root: project.root,
    plugins: [...(config.plugins || []), resolveVirtualNavigators({ navigators: navigatorNames(serverOptions) })],
    // As Mariner's dev server: the origin every app is served from
    server: { middlewareMode: true, origin: 'http://localhost:3000' },
    optimizeDeps: { noDiscovery: true },
  })
}

beforeAll(async () => {
  originalCwd = process.cwd()
  process.chdir(monorepoRoot)

  const setup = await getMarinerSetup({ command: 'serve', mode: 'development' })
  allProjects = setup.projects.filter((p) => p.isValid)
  serverOptions = makeServerOptions(allProjects)
}, 30000)

afterAll(() => {
  process.chdir(originalCwd)
})

describe('dev server integration', () => {
  describe('Vite dev server creation per app', () => {
    it('creates a Vite dev server for shared app in middleware mode', async () => {
      const project = allProjects.find((p) => p.mariner === 'shared')!
      const server = await createTestServer(project)

      expect(server).toBeDefined()
      expect(server.middlewares).toBeDefined()

      await server.close()
    }, 30000)

    it('creates a Vite dev server for React app (app3)', async () => {
      const project = allProjects.find((p) => p.mariner === 'app3')!
      const server = await createTestServer(project)

      expect(server).toBeDefined()
      await server.close()
    }, 30000)

    it('middleware transforms navigator.ts to JS on request', async () => {
      const project = allProjects.find((p) => p.mariner === 'shared')!
      const server = await createTestServer(project)

      const result = await server.transformRequest('/navigator.ts')

      expect(result).toBeDefined()
      expect(result!.code).toContain('export')

      await server.close()
    }, 30000)

    it('resolves navigator:shared as external in dev mode', async () => {
      const project = allProjects.find((p) => p.mariner === 'app1')!
      const server = await createTestServer(project)

      const resolved = await server.pluginContainer.resolveId('navigator:shared')
      expect(resolved).toMatchObject({ id: 'http://localhost:3000/shared/navigator.js', external: true })

      await server.close()
    }, 30000)

    it("serves app1 with its navigator imports as full URLs, which Vite's import analysis leaves alone", async () => {
      const project = allProjects.find((p) => p.mariner === 'app1')!
      const server = await createTestServer(project)

      // app1's navigator.ts imports { pinia } from 'navigator:shared'
      const result = await server.transformRequest('/navigator.ts')
      expect(result!.code).toContain('"http://localhost:3000/shared/navigator.js"')
      expect(result!.code).not.toContain('@id/navigator:')

      await server.close()
    }, 30000)
  })

  describe('multiple apps on same server', () => {
    it('creates middleware for multiple apps without conflicts', async () => {
      const apps = ['shared', 'app3']
      const servers: ViteDevServer[] = []

      for (const appName of apps) {
        const project = allProjects.find((p) => p.mariner === appName)!
        servers.push(await createTestServer(project))
      }

      expect(servers).toHaveLength(2)
      expect(servers.every((s) => s.middlewares)).toBe(true)

      for (const server of servers) {
        await server.close()
      }
    }, 30000)
  })
})

// The whole dev server, for real: two tiny JS apps in a temp workspace (real paths: Vite reports files
// by them), each Vite server's lines and the server's events captured as the CLI would get them
describe('createDevServer: events, index page, request log, restart', () => {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-dev-live-')))
  const appDir = (name: string) => path.join(workspace, name)

  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }

  const makeApp = (name: string): MarinerProject => {
    const root = appDir(name)
    // An ES module package, as the playground apps are: Vite loads their configs as ESM
    write(path.join(root, 'package.json'), `{ "name": "${name}", "type": "module" }\n`)
    write(path.join(root, 'mariner.config.js'), `export default { mariner: '${name}' }\n`)
    write(
      path.join(root, 'navigator.js'),
      'export const data = useCargo()\nexport const navigator = { mount() {}, unmount() {} }\n',
    )
    write(path.join(root, 'cargo.js'), `export const cargo = () => ({ app: '${name}' })\n`)
    write(path.join(root, 'src/broken.js'), "import './missing.js'\n")
    return {
      root,
      mariner: name,
      navigator: 'navigator.js',
      isJs: true,
      isValid: true,
      packageJson: null,
      configFile: { path: path.join(root, 'mariner.config.js'), config: { mariner: name }, dependencies: [] },
    }
  }

  const apps = [makeApp('app-a'), makeApp('app-b')]

  const freePort = () =>
    new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, 'localhost', () => {
        const { port } = probe.address() as net.AddressInfo
        probe.close(() => resolve(port))
      })
    })

  const start = async (overrides: Partial<DevServerOptions> = {}) => {
    const events: DevEvent[] = []
    const server = await createDevServer({
      setup: { projects: apps, global: { fleet: null } },
      projects: apps,
      env: { command: 'serve', mode: 'development' },
      port: await freePort(),
      onEvent: (event) => events.push(event),
      // The workspace's template, not one in the directory the tests run from
      previewTemplate: path.join(workspace, 'mariner.host.html'),
      ...overrides,
    })
    return { server, events }
  }

  const until = async (check: () => boolean, ms = 10000) => {
    const end = Date.now() + ms
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }

  const logs = (events: DevEvent[]) => events.filter((event) => event.type === 'log')

  afterAll(() => fs.rmSync(workspace, { recursive: true, force: true }))

  describe('isolated apps', () => {
    let dev: { server: DevServer; events: DevEvent[] }
    beforeAll(async () => {
      dev = await start()
    }, 30000)
    afterAll(() => dev?.server.close())

    it('serves the dev index page at /, listing every navigator URL', async () => {
      const response = await fetch(dev.server.indexUrl)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
      const html = await response.text()
      for (const app of ['app-a', 'app-b']) expect(html).toContain(`${dev.server.url}/${app}/navigator.js`)
      expect(dev.server.apps.map((app) => app.name)).toEqual(['app-a', 'app-b'])
    })

    it('reports requests only while the request log is on, labeled with the app', async () => {
      await fetch(`${dev.server.url}/app-a/navigator.js`)
      expect(dev.events.filter((event) => event.type === 'request')).toEqual([])

      dev.server.setRequestLog(true)
      await (await fetch(`${dev.server.url}/app-b/navigator.js`)).text()
      await until(() => dev.events.some((event) => event.type === 'request'))
      dev.server.setRequestLog(false)

      expect(dev.events.filter((event) => event.type === 'request')).toEqual([
        expect.objectContaining({ source: 'app-b', url: '/app-b/navigator.js', target: '/navigator.js', status: 200 }),
      ])
    })

    it("labels a Vite server's error with its app", async () => {
      await (await fetch(`${dev.server.url}/app-b/src/broken.js`)).text()
      await until(() => logs(dev.events).some((event) => event.level === 'error'))
      expect(logs(dev.events).filter((event) => event.level === 'error')).toEqual([
        expect.objectContaining({ source: 'app-b', message: expect.stringContaining('Failed to resolve import') }),
      ])
    })

    it('reports each cargo run, attributed to its app', async () => {
      const navigator = await (await fetch(`${dev.server.url}/app-a/navigator.js`)).text()
      const cargoUrl = /from "([^"]*virtual:mariner-cargo[^"]*)"/.exec(navigator)![1]
      await (await fetch(new URL(cargoUrl, dev.server.url))).text()

      // Every load of a navigator runs its app's cargo (Vite loads the cargo module along with it)
      const runs = dev.events.filter((event) => event.type === 'cargo')
      expect(runs).toContainEqual({ type: 'cargo', source: 'app-a', ms: expect.any(Number), error: undefined })
      expect(runs.every((run) => run.source === 'app-a' || run.source === 'app-b')).toBe(true)
    })

    it('serves the dev import map: every app by navigator: name, no React preamble without React apps', async () => {
      const response = await fetch(`${dev.server.url}/importmap.js`)
      expect(response.headers.get('content-type')).toBe('application/javascript; charset=utf-8')
      const script = await response.text()
      expect(script).toContain('var apps = ["app-a","app-b"]')
      expect(script).not.toContain('$RefreshReg$')
    })

    it('serves the preview pages, in the host template when there is one, with the last cargo run', async () => {
      const all = await (await fetch(dev.server.previewUrl)).text()
      expect(all).toContain('<script src="/importmap.js"></script>')
      expect(all).toContain('name="app-a"')
      expect(all).toContain('name="app-b"')
      expect(all).toContain('<script type="module" src="/_preview/@panel.js"></script>')

      write(
        path.join(workspace, 'mariner.host.html'),
        '<!doctype html><html><head><link rel="stylesheet" href="site.css"></head><body><header>Site</header><main><!-- mariner --></main></body></html>',
      )
      write(path.join(workspace, 'site.css'), 'header { color: red }')
      const one = await (await fetch(`${dev.server.previewUrl}/app-b`)).text()
      expect(one).toContain('<link rel="stylesheet" href="/_preview/@host/site.css">')
      expect(one).toContain('<header>Site</header><main>\n<mariner-island id="mariner-preview-app-b-1" name="app-b"')
      expect(one).not.toContain('name="app-a"')
      expect(await (await fetch(`${dev.server.previewUrl}/@host/site.css`)).text()).toBe('header { color: red }')
      fs.rmSync(path.join(workspace, 'mariner.host.html'))

      // app-a's cargo ran in the test before: the panel reads that run, without running it again
      const runs = dev.events.filter((event) => event.type === 'cargo').length
      expect(await (await fetch(`${dev.server.previewUrl}/@cargo/app-a`)).json()).toEqual({
        cargo: true,
        run: { data: { app: 'app-a' }, ms: expect.any(Number), at: expect.any(Number) },
      })
      expect(dev.events.filter((event) => event.type === 'cargo')).toHaveLength(runs)
      expect((await fetch(`${dev.server.previewUrl}/nope`)).status).toBe(404)
    })

    it('restarts every Vite server with each mariner.config loaded again', async () => {
      // Vite defines `define` values for the browser in its env module
      const env = async () => (await fetch(`${dev.server.url}/app-a/@vite/env`)).text()
      expect(await env()).not.toContain('__FLAG__')

      write(
        path.join(appDir('app-a'), 'mariner.config.js'),
        `export default { mariner: 'app-a', define: { __FLAG__: '"on"' } }\n`,
      )
      await dev.server.restart()

      expect(await env()).toContain('__FLAG__')
      expect((await fetch(`${dev.server.url}/app-b/navigator.js`)).status).toBe(200)
    }, 30000)

    it('keeps serving when a config no longer loads, and says which app', async () => {
      write(path.join(appDir('app-b'), 'mariner.config.js'), 'export default {\n')
      await expect(dev.server.restart()).rejects.toThrow(/^app-b: /)
      expect((await fetch(`${dev.server.url}/app-b/navigator.js`)).status).toBe(200)
      write(path.join(appDir('app-b'), 'mariner.config.js'), `export default { mariner: 'app-b' }\n`)
    }, 30000)

    it('closes, freeing its port', async () => {
      const { port } = new URL(dev.server.url)
      await dev.server.close()
      await new Promise<void>((resolve, reject) => {
        const probe = net.createServer().once('error', reject)
        probe.listen(Number(port), 'localhost', () => probe.close(() => resolve()))
      })
    })
  })

  describe('a shared fleet', () => {
    it("labels its Vite server's lines with the app whose file they name", async () => {
      const { server, events } = await start({ fleetGroups: [{ name: 'pair', mode: 'shared', projects: apps }] })
      try {
        expect(server.apps.map(({ name, fleet }) => ({ name, fleet }))).toEqual([
          { name: 'app-a', fleet: 'pair' },
          { name: 'app-b', fleet: 'pair' },
        ])
        await (await fetch(`${server.url}/app-b/src/broken.js`)).text()
        await until(() => logs(events).some((event) => event.level === 'error'))
        expect(
          logs(events)
            .filter((event) => event.level === 'error')
            .map((event) => event.source),
        ).toEqual(['app-b'])
      } finally {
        await server.close()
      }
    }, 30000)
  })
})

// Types that follow the files, for real: two TypeScript apps in a temp workspace, the dev server's
// Vite watchers, the built type worker. The workspace is the working directory meanwhile (the type file
// is `.mariner/mariner.d.ts` there): never the repository's own
describe("createDevServer: types follow a TypeScript app's files", () => {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-dev-types-')))
  const typeFile = path.join(workspace, '.mariner', 'mariner.d.ts')
  const write = (relative: string, content: string) => {
    const file = path.join(workspace, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }

  const makeApp = (name: string): MarinerProject => {
    write(`${name}/package.json`, `{ "name": "${name}", "type": "module" }\n`)
    write(`${name}/mariner.config.js`, `export default { mariner: '${name}' }\n`)
    write(
      `${name}/tsconfig.json`,
      '{ "compilerOptions": { "target": "ESNext", "module": "ESNext", "moduleResolution": "Bundler", "strict": true, "noEmit": true }, "include": ["navigator.ts", "src"] }\n',
    )
    write(
      `${name}/navigator.ts`,
      "import type { Props } from './src/props'\nexport const navigator = {\n  mount: (_target: string, _props?: Props) => ({ update() {}, unmount() {} }),\n}\n",
    )
    write(`${name}/src/props.ts`, `export type Props = { ${name.replace('-', '')}Title?: string }\n`)
    const root = path.join(workspace, name)
    return {
      root,
      mariner: name,
      navigator: 'navigator.ts',
      isJs: false,
      isValid: true,
      packageJson: null,
      configFile: { path: path.join(root, 'mariner.config.js'), config: { mariner: name }, dependencies: [] },
    }
  }

  const apps = [makeApp('app-t'), makeApp('app-u')]
  let cwd: string
  let dev: DevServer
  const events: DevEvent[] = []
  const typeEvents = () => events.filter((event) => event.type === 'types')

  const until = async (check: () => boolean, ms = 15000) => {
    const end = Date.now() + ms
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }

  beforeAll(async () => {
    cwd = process.cwd()
    process.chdir(workspace)
    dev = await createDevServer({
      setup: { projects: apps, global: { fleet: null } },
      projects: apps,
      env: { command: 'serve', mode: 'development' },
      port: await new Promise<number>((resolve) => {
        const probe = net.createServer().listen(0, 'localhost', () => {
          const { port } = probe.address() as net.AddressInfo
          probe.close(() => resolve(port))
        })
      }),
      types: true,
      onEvent: (event) => events.push(event),
      previewTemplate: path.join(workspace, 'mariner.host.html'),
    })
  }, 30000)

  afterAll(async () => {
    await dev?.close()
    process.chdir(cwd)
    fs.rmSync(workspace, { recursive: true, force: true })
  })

  it('t writes every app; a change to a file the navigator imports regenerates that app only, the other block kept', async () => {
    const all = await dev.generateTypes()
    expect(all).toMatchObject({ apps: ['app-t', 'app-u'], file: '.mariner/mariner.d.ts', failed: [] })
    const before = fs.readFileSync(typeFile, 'utf8')
    const blockOf = (text: string, app: string) =>
      new RegExp(`^declare module 'navigator:${app}' \\{\\n[\\s\\S]*?\\n\\}$`, 'm').exec(text)?.[0]
    expect(blockOf(before, 'app-t')).toContain('apptTitle?: string')
    expect(before).toContain("'app-u': import('mariner-fe/navigator')")

    write('app-t/src/props.ts', 'export type Props = { apptTitle?: string; subtitle: string }\n')
    await until(() => typeEvents().length === 2)

    const after = fs.readFileSync(typeFile, 'utf8')
    expect(typeEvents()[1]).toMatchObject({
      source: 'app-t',
      apps: ['app-t'],
      file: '.mariner/mariner.d.ts',
      changed: path.join(workspace, 'app-t/src/props.ts'),
      failed: [],
    })
    expect(blockOf(after, 'app-t')).toContain('subtitle: string')
    expect(blockOf(after, 'app-u')).toBe(blockOf(before, 'app-u'))
    // The apps' dirs are gone again: only the combined file
    expect(fs.readdirSync(path.join(workspace, '.mariner'))).toEqual(['mariner.d.ts'])
  }, 30000)

  it('an import that does not resolve keeps the last types and says why; fixing it writes them', async () => {
    const before = fs.readFileSync(typeFile, 'utf8')
    write(
      'app-u/navigator.ts',
      "import type { Props } from './src/missing'\nexport const navigator = { mount: (_t: string, _p?: Props) => ({ update() {}, unmount() {} }) }\n",
    )
    await until(() => typeEvents().length === 3)

    expect(typeEvents()[2]).toMatchObject({
      source: 'app-u',
      file: null,
      failed: [{ app: 'app-u', error: expect.stringContaining("Could not resolve './src/missing'") }],
    })
    expect(fs.readFileSync(typeFile, 'utf8')).toBe(before)

    write('app-u/src/missing.ts', 'export type Props = { found: true }\n')
    write(
      'app-u/navigator.ts',
      "import type { Props } from './src/missing'\nexport const navigator = { mount: (_t: string, _p?: Props) => ({ update() {}, unmount() {} }) }\n",
    )
    await until(() => typeEvents().length === 4)
    expect(typeEvents()[3]).toMatchObject({ source: 'app-u', failed: [] })
    expect(fs.readFileSync(typeFile, 'utf8')).toContain('found: true')
  }, 30000)
})
