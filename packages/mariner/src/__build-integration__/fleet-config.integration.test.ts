import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { DoctorReport } from '../cli/doctor/types'
import type { BuildReport } from '../server/build/events'
import type { AppManifest } from '../server/build/manifest'

// The workspace's config (`fleet.config.ts`, `.json`) through the built CLI (`pnpm build` first), in a workspace of its
// own in a temp dir, without a framework: cart (ssr) and list in a shared fleet, help on its own. Every app exports what
// its `define`s say, so a build shows which defaults it got. Removed after

const pkgDir = path.resolve(__dirname, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')

let workspace: string
let port: number
// As a user runs it: NODE_ENV unset (Vitest's `test` would be the builds' NODE_ENV), so Vite builds for production
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

const at = (...parts: string[]) => path.join(workspace, ...parts)
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true })
  fs.writeFileSync(at(file), content)
}
const read = (...parts: string[]) => fs.readFileSync(at(...parts), 'utf-8')
const sail = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args], {
    cwd: workspace,
    encoding: 'utf-8',
    timeout: 120_000,
    env: { ...ENV, ...env },
  })
const build = (args: string[] = [], env: Record<string, string> = {}) => {
  const result = sail(['build', '--json', ...args], env)
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  return JSON.parse(result.stdout) as BuildReport
}
/** All the JavaScript of a dir: an app's, or a shared fleet's chunks */
const code = (...parts: string[]) =>
  fs
    .readdirSync(at(...parts))
    .filter((file) => file.endsWith('.js'))
    .map((file) => read(...parts, file))
    .join('\n')

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = net.createServer().listen(0, 'localhost', () => {
      const { port: free } = server.address() as net.AddressInfo
      server.close(() => resolve(free))
    })
  })

/** A server command, until `url` answers; stopped after `use` */
const running = async (args: string[], url: string, use: () => Promise<void>) => {
  const child = spawn(process.execPath, [cli, ...args], { cwd: workspace, env: ENV })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (output += String(chunk)))
  const exited = new Promise((resolve) => child.once('exit', resolve))
  try {
    await expect
      .poll(
        () =>
          fetch(url).then(
            (answer) => answer.status,
            () => output,
          ),
        { timeout: 20_000, interval: 100 },
      )
      .toBe(200)
    await use()
  } finally {
    child.kill('SIGINT')
    await exited
  }
}

const app = (name: string, config = '') => {
  write(`${name}/mariner.config.js`, `export default { mariner: '${name}', ${config} }\n`)
  write(
    `${name}/navigator.js`,
    `import { defineNavigator, useCargo } from 'mariner-fe/navigator'
export const said = '${name}: ' + __TEAM__ + ', ' + __LAYER__ + ', ' + __MADE_FOR__
export const navigator = defineNavigator({
  mount: (element) => ((element.textContent = said + useCargo()?.note), { update() {}, unmount() {} }),
  render: async () => ({ html: '<p>' + said + '</p>' }),
})
`,
  )
  write(`${name}/cargo.js`, `export const cargo = () => ({ note: 'from ${name}' })\n`)
}

const FLEETS = `fleets: {
    web: {
      apps: ['cart', 'list'],
      mode: 'shared',
      defaults: { define: { __LAYER__: '"web"' }, build: { sourcemap: true } },
    },
    docs: ['help'],
  },`

/** The config the tests below run with: every app's defaults, a shared fleet's, and the commands' options */
const script = () => `import { defineFleetConfig } from 'mariner-fe'
import { team } from './team.ts'

export default defineFleetConfig({
  rootBase: 'mfe',
  dist: 'out',
  defaults: {
    define: { __TEAM__: JSON.stringify(team), __LAYER__: '"workspace"' },
    cargo: { mode: 'runtime' },
    plugins: () => [{ name: 'made-for', config: () => ({ define: { __MADE_FOR__: '"each app"' } }) }],
  },
  ${FLEETS}
  dev: { fleet: 'web', port: ${port} },
  build: { all: true, fleet: 'web', release: 'v1' },
  serve: { port: ${port}, releaseIndex: true },
})
`

beforeAll(async () => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-fleet-config-')))
  port = await freePort()
  write('package.json', '{ "name": "it-fleet-config", "private": true, "type": "module" }\n')
  fs.mkdirSync(at('node_modules'))
  fs.symlinkSync(pkgDir, at('node_modules/mariner-fe'), 'junction')
  fs.symlinkSync(fs.realpathSync(path.join(pkgDir, 'node_modules/vite')), at('node_modules/vite'), 'junction')
  write('team.ts', "export const team: string = 'shop'\n")
  app('cart', 'ssr: true')
  app('list')
  app('help', "define: { __TEAM__: '\"help itself\"' }, cargo: { mode: 'build' }")
}, 30_000)

beforeEach(() => {
  for (const file of ['fleet.config.ts', 'fleet.config.json']) fs.rmSync(at(file), { force: true })
  write('fleet.config.ts', script())
})

afterAll(() => {
  fs.rmSync(workspace, { recursive: true, force: true })
})

describe('sail build with a fleet.config.ts', () => {
  it('builds what the file says, where it says, each app with its defaults', () => {
    const report = build()

    expect(Object.fromEntries(report.apps.map((one) => [one.name, one.fleet]))).toEqual({
      cart: 'web',
      help: undefined,
      list: 'web',
    })
    expect(fs.existsSync(at('out/mfe/_releases/cart/v1'))).toBe(true)
    expect(fs.existsSync(at('dist'))).toBe(false)

    // An isolated app: the workspace's defaults under its own config
    const help = code('out/mfe/help')
    expect(help).toContain('help itself')
    expect(help).toContain('workspace')
    expect(help).toContain('each app')
    // A shared fleet's one Vite: the workspace's and the fleet's, its options too
    const fleet = code('out/mfe/cart') + code('out/mfe/list') + code('out/mfe/chunks')
    expect(fleet).toContain('shop')
    expect(fleet).toContain('web')
    expect(fleet).not.toContain('workspace')
    expect(fs.readdirSync(at('out/mfe/chunks')).some((file) => file.endsWith('.map'))).toBe(true)
    expect(fs.readdirSync(at('out/mfe/help')).some((file) => file.endsWith('.map'))).toBe(false)

    // The cargo mode: the defaults', and help's own
    const manifest = (name: string) => JSON.parse(read('out/mfe', name, 'mariner-manifest.json')) as AppManifest
    expect(manifest('cart').cargo).toBe('runtime')
    expect(manifest('help').cargo).not.toBe('runtime')

    // cart's server module, built as the fleet's browser build
    const server = read('out/mfe/cart', manifest('cart').ssr!.server)
    expect(server).toContain('shop')
    expect(server).toContain('web')
    expect(server).not.toContain('workspace')
  }, 120_000)

  it('a flag wins over a variable, a variable over the file; an opposite flag turns a setting off', () => {
    build(['-n', 'help'], { SAIL_ROOT_BASE: 'from-env', SAIL_DIST: 'out-env' })
    expect(fs.existsSync(at('out-env/from-env/help/navigator.js'))).toBe(true)

    const report = build(['-n', 'help', '--rootBase', 'typed', '--dist', 'out-typed', '--no-release'], {
      SAIL_ROOT_BASE: 'from-env',
      SAIL_DIST: 'out-env',
    })
    expect(fs.existsSync(at('out-typed/typed/help/navigator.js'))).toBe(true)
    expect(fs.existsSync(at('out-typed/typed/_releases'))).toBe(false)
    expect(report.apps.map((one) => one.name)).toEqual(['help'])
  }, 120_000)

  it('stops with a problem in the file, before it builds anything', () => {
    write('fleet.config.ts', "export default { rootBase: 'broken', build: { al: true, port: 1 } }\n")
    const result = sail(['build', '--all'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'fleet.config.ts: "build.al" is no setting, did you mean all?; "build.port" goes in "dev" or "serve"',
    )
    expect(fs.existsSync(at('dist'))).toBe(false)

    write('fleet.config.ts', script())
    write('fleet.config.json', '{}')
    expect(sail(['link']).stderr).toContain('There are fleet.config.ts and fleet.config.json: keep one of them')
  }, 60_000)
})

describe('sail dev and sail serve with a fleet.config.ts', () => {
  it('sail dev runs the fleet of the file, at its address, with its defaults', async () => {
    const url = `http://localhost:${port}/mfe`
    await running(['dev'], `${url}/importmap.js`, async () => {
      // The values are in the app's code, as in a build: no app has to load Vite's client for them
      const cart = await (await fetch(`${url}/cart/navigator.js`)).text()
      expect(cart).not.toContain('@vite/client')
      for (const value of ['"shop"', '"web"', '"each app"']) expect(cart).toContain(value)
      expect(cart).not.toMatch(/__(?:TEAM|LAYER|MADE_FOR)__/)
      // The fleet's apps alone
      expect((await fetch(`${url}/help/navigator.js`)).status).toBe(404)
    })
  }, 60_000)

  it('sail dev gives each isolated app its own values of one name', async () => {
    const url = `http://localhost:${port}/mfe`
    await running(['dev', '-n', 'cart,help'], `${url}/importmap.js`, async () => {
      const code = async (app: string) => (await fetch(`${url}/${app}/navigator.js`)).text()
      expect(await code('cart')).toContain('"shop"')
      expect(await code('help')).toContain('"help itself"')
      expect(await code('help')).not.toContain('"shop"')
    })
  }, 60_000)

  it('sail serve finds the build the file says', async () => {
    build()
    const url = `http://localhost:${port}/mfe`
    await running(['serve'], `${url}/cart/navigator.js`, async () => {
      expect(await (await fetch(`${url}/cart/cargo-data.js`)).text()).toContain('from cart')
      expect((await fetch(`${url}/_mariner/releases`)).status).toBe(200)
    })
  }, 120_000)
})

describe('fleet.config.json', () => {
  it('holds the same settings, checked by the schema the package has', () => {
    fs.rmSync(at('fleet.config.ts'))
    write(
      'fleet.config.json',
      JSON.stringify({
        $schema: './node_modules/mariner-fe/dist/fleet.schema.json',
        rootBase: 'json',
        dist: 'out',
        defaults: { define: { __TEAM__: '"json"', __LAYER__: '"workspace"', __MADE_FOR__: '"nobody"' } },
        fleets: { web: { apps: ['cart', 'list'], mode: 'shared', defaults: { define: { __LAYER__: '"web"' } } } },
        build: { fleet: 'web' },
      }),
    )
    const report = build()
    expect(report.apps.map((one) => one.name).sort()).toEqual(['cart', 'list'])
    const fleet = code('out/json/cart') + code('out/json/list') + code('out/json/chunks')
    expect(fleet).toContain('json')
    expect(fleet).toContain('nobody')
    expect(fs.existsSync(at('node_modules/mariner-fe/dist/fleet.schema.json'))).toBe(true)
  }, 60_000)

  it('may hold the fleets alone, as before: an invalid one is ignored with a warning', () => {
    fs.rmSync(at('fleet.config.ts'))
    const defined = "define: { __TEAM__: '1', __LAYER__: '1', __MADE_FOR__: '1' }"
    const config = read('help/mariner.config.js')
    try {
      write('help/mariner.config.js', `export default { mariner: 'help', ${defined} }\n`)
      write('fleet.config.json', JSON.stringify({ docs: ['help'] }))
      expect(build(['--fleet', 'docs', '--rootBase', 'old']).apps.map((one) => one.name)).toEqual(['help'])
      expect(fs.existsSync(at('dist/old/help/navigator.js'))).toBe(true)

      write('fleet.config.json', JSON.stringify({ docs: { apps: ['help'] } }))
      const ignored = sail(['build', '-n', 'help', '--rootBase', 'old'])
      expect(ignored.status).toBe(0)
      expect(ignored.stdout + ignored.stderr).toContain('Ignoring fleet.config.json: "docs" needs "mode"')
    } finally {
      write('help/mariner.config.js', config)
      fs.rmSync(at('dist'), { recursive: true, force: true })
    }
  }, 60_000)
})

describe('the commands about the file', () => {
  it('sail doctor lists every setting with where it comes from, and what has no effect', () => {
    const config = read('list/mariner.config.js')
    write('list/mariner.config.js', "export default { mariner: 'list', define: { __MINE__: '1' } }\n")
    try {
      const result = sail(['doctor', '--json'], { SAIL_PORT: '4999', SAIL_RENDER_SECRET: 'hush' })
      const { checks } = JSON.parse(result.stdout) as DoctorReport
      const check = (id: string) => checks.find((one) => one.id === id)
      expect(check('fleet-config')).toMatchObject({ status: 'ok', title: 'fleet.config.ts: 2 fleets (web, docs)' })
      expect(check('settings')).toMatchObject({
        status: 'ok',
        details: [
          'rootBase: mfe',
          'dist: out',
          'dev.fleet: web',
          `dev.port: 4999 (SAIL_PORT; the file says ${port})`,
          'build.all: true',
          'build.fleet: web',
          'build.release: v1',
          `serve.port: 4999 (SAIL_PORT; the file says ${port})`,
          'serve.releaseIndex: true',
          'SAIL_RENDER_SECRET is set',
          'defaults of every app: define, cargo, plugins',
          'defaults of web (cart, list): define, build',
        ],
      })
      expect(result.stdout).not.toContain('hush')
      expect(check('fleet-options')).toMatchObject({
        status: 'warn',
        details: ['list: define in its mariner.config, while the shared fleet web runs it'],
      })
      expect(check('configs')!.status).toBe('ok')
    } finally {
      write('list/mariner.config.js', config)
    }
  }, 60_000)

  it('sail doctor reports a file no command runs with, once, and goes on', () => {
    write('fleet.config.ts', "export default { serve: { renderSecret: 'x' } }\n")
    const result = sail(['doctor', '--json'])
    expect(result.status).toBe(1)
    const { checks } = JSON.parse(result.stdout) as DoctorReport
    expect(checks.filter((one) => one.status === 'fail').map((one) => [one.id, one.title])).toEqual([
      ['fleet-config', 'fleet.config.ts: "serve.renderSecret": a secret stays out of the file: set SAIL_RENDER_SECRET'],
    ])
  }, 60_000)

  it('sail create adds the app to a fleet in the code', () => {
    const before = read('fleet.config.ts')
    const result = sail(['create', 'extra', '--framework', 'vanilla', '--js', '--fleet', 'docs'])
    try {
      expect(result.status, result.stderr).toBe(0)
      expect(read('fleet.config.ts')).toBe(before.replace("docs: ['help']", "docs: ['help', 'extra']"))
      expect(result.stdout).toContain('fleet.config.ts')
    } finally {
      fs.rmSync(at('extra'), { recursive: true, force: true })
    }
  }, 60_000)

  it("shell completion offers the code's fleets, and no hidden flag", () => {
    expect(sail(['complete', '--', 'build', '--fleet', '']).stdout).toMatch(/^web\t.*\ndocs\t/)
    const flags = sail(['complete', '--', 'build', '--']).stdout
    expect(flags).toContain('--import-map')
    expect(flags).not.toContain('--no-import-map')
  }, 60_000)
})
