// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FleetUserConfig } from '../config/fleet'
import {
  fleetDefaultsOf,
  getFleetConfig,
  holdsWorkspace,
  parseFleetConfig,
  readFleetConfig,
  readWorkspace,
  workspaceProblems,
} from './workspace'

let cwd: string
const write = (file: string, content: unknown) =>
  fs.writeFileSync(path.join(cwd, file), typeof content === 'string' ? content : JSON.stringify(content))

beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-workspace-')))
  write('package.json', { type: 'module' })
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(cwd, { recursive: true, force: true })
})

describe('a fleet.config.json that holds the fleets alone', () => {
  it('is read and normalized, its settings none', async () => {
    write('fleet.config.json', { main: ['app1', 'app2'], vue: { apps: ['app3'], mode: 'shared' } })

    expect(await readWorkspace(cwd)).toEqual({
      file: 'fleet.config.json',
      fleet: { main: { apps: ['app1', 'app2'], mode: 'isolated' }, vue: { apps: ['app3'], mode: 'shared' } },
    })
  })

  it('may call a fleet as a setting is called', async () => {
    write('fleet.config.json', { build: ['app1'], dev: { apps: ['app2'], mode: 'shared' } })

    expect(Object.keys((await readWorkspace(cwd)).fleet!)).toEqual(['build', 'dev'])
  })

  it('is ignored when it is not valid JSON, the file named', () => {
    const { fleet, problem } = parseFleetConfig('{ "main": [')
    expect(fleet).toBeNull()
    expect(problem).toMatch(/^Ignoring fleet\.config\.json: it is not valid JSON \(.+\)$/)
  })

  it('names the fleet and key that are wrong, for the shape the fleet has', () => {
    const problem = (config: unknown) => parseFleetConfig(JSON.stringify(config)).problem

    expect(problem({ main: { apps: ['app1'], mode: 'shard' } })).toBe(
      'Ignoring fleet.config.json: "main.mode" must be one of: shared, isolated',
    )
    expect(problem({ main: { apps: ['app1'] } })).toBe('Ignoring fleet.config.json: "main" needs "mode"')
    expect(problem({ main: { apps: ['app1'], mode: 'shared', extra: 1 } })).toBe(
      'Ignoring fleet.config.json: "main" has an unknown key "extra"',
    )
    expect(problem({ main: ['app1', 2] })).toBe('Ignoring fleet.config.json: "main.1" must be string')
    expect(problem({ main: 'app1' })).toBe(
      'Ignoring fleet.config.json: "main" must be a list of app names, or { "apps": [...], "mode": "shared" | "isolated" }',
    )
    expect(problem(['app1'])).toBe(
      'Ignoring fleet.config.json: it must be an object of fleets, each a list of app names, or { "apps": [...], "mode": "shared" | "isolated" }',
    )
  })
})

describe('the shape of a JSON file', () => {
  it("is the workspace's with its schema, or a setting no fleet could be", () => {
    expect(holdsWorkspace({ $schema: './schema.json' })).toBe(true)
    expect(holdsWorkspace({ fleets: { web: ['a'] } })).toBe(true)
    expect(holdsWorkspace({ rootBase: 'mfe' })).toBe(true)
    expect(holdsWorkspace({ dev: { port: 3000 } })).toBe(true)
    expect(holdsWorkspace({ dev: ['a'], build: { apps: ['b'] } })).toBe(false)
    expect(holdsWorkspace({})).toBe(false)
    expect(holdsWorkspace(['a'])).toBe(false)
  })
})

describe('readWorkspace', () => {
  it('has nothing without a file', async () => {
    expect(await readWorkspace(cwd)).toEqual({ fleet: null })
  })

  it('reads fleets and settings from JSON', async () => {
    const config = { fleets: { web: ['a'], docs: { apps: ['b'] } }, dev: { port: 3100 } }
    write('fleet.config.json', config)

    expect(await readWorkspace(cwd)).toEqual({
      file: 'fleet.config.json',
      fleet: { web: { apps: ['a'], mode: 'isolated' }, docs: { apps: ['b'], mode: 'isolated' } },
      config,
    })
  })

  it.each(['fleet.config.ts', 'fleet.config.js'])('reads %s, what it imports included', async (file) => {
    write('ports.js', 'export const port = 3100')
    write(
      file,
      `import { port } from './ports.js'
      export default { fleets: { web: ['a'] }, defaults: { plugins: () => [{ name: 'one' }] }, dev: { port } }`,
    )

    const { config, ...workspace } = await readWorkspace(cwd)
    expect(workspace).toEqual({ file, fleet: { web: { apps: ['a'], mode: 'isolated' } } })
    expect(config!.dev).toEqual({ port: 3100 })
    expect(config!.defaults!.plugins!()).toEqual([{ name: 'one' }])
  })

  it('reads the file once, and again when it or a file it imports has changed', async () => {
    write('ports.js', 'export const port = 3100')
    write('fleet.config.ts', "import { port } from './ports.js'\nexport default { dev: { port } }")
    const first = readWorkspace(cwd)
    expect(readWorkspace(cwd)).toBe(first)
    expect((await first).config!.dev!.port).toBe(3100)
    expect(readWorkspace(cwd)).toBe(first)

    write('ports.js', 'export const port = 42000')
    expect((await readWorkspace(cwd)).config!.dev!.port).toBe(42_000)

    fs.rmSync(path.join(cwd, 'fleet.config.ts'))
    expect(await readWorkspace(cwd)).toEqual({ fleet: null })
  })

  it('stops a command with a problem, since its settings say what the command does', async () => {
    write('fleet.config.json', { dev: { prot: 3100 } })
    expect(await readWorkspace(cwd)).toEqual({
      file: 'fleet.config.json',
      fleet: null,
      problem: 'fleet.config.json: "dev.prot" is no setting, did you mean port?',
      stops: true,
    })

    // Not valid JSON, and a setting's key in it
    write('fleet.config.json', '{ "rootBase": "mfe", }')
    expect(await readWorkspace(cwd)).toMatchObject({
      problem: expect.stringMatching(/^fleet\.config\.json: it is not valid JSON/),
      stops: true,
    })
  })

  it('stops when the code fails, or there are two files', async () => {
    write('fleet.config.ts', "throw new Error('no such fleet')")
    expect(await readWorkspace(cwd)).toEqual({
      file: 'fleet.config.ts',
      fleet: null,
      problem: 'fleet.config.ts did not load: no such fleet',
      stops: true,
    })

    write('fleet.config.json', {})
    expect(await readWorkspace(cwd)).toMatchObject({
      problem: 'There are fleet.config.ts and fleet.config.json: keep one of them',
      stops: true,
    })
  })
})

describe('readFleetConfig and getFleetConfig', () => {
  beforeEach(() => {
    vi.spyOn(process, 'cwd').mockReturnValue(cwd)
  })

  it('give the fleets of the working directory', async () => {
    write('fleet.config.json', { main: { apps: ['app1'], mode: 'shared' } })

    const fleet = { main: { apps: ['app1'], mode: 'shared' } }
    expect(await readFleetConfig()).toEqual({ fleet, file: 'fleet.config.json' })
    expect(await getFleetConfig()).toEqual(fleet)
  })

  it('have none without a file', async () => {
    expect(await readFleetConfig()).toEqual({ fleet: null })
    expect(await getFleetConfig()).toBeNull()
  })

  it('warn about fleets they ignore, and throw with a problem that stops', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    write('fleet.config.json', { main: 'not-array' })
    expect(await getFleetConfig()).toBeNull()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Ignoring fleet.config.json: "main" must be'))

    write('fleet.config.json', { $schema: 'x', fleets: 'web' })
    await expect(getFleetConfig()).rejects.toThrow('fleet.config.json: "fleets" must be an object')
  })
})

describe('workspaceProblems', () => {
  const problems = (config: unknown) => workspaceProblems(config)

  it('takes every kind of setting, and a key left undefined', () => {
    const config: FleetUserConfig = {
      fleets: { web: ['a'], docs: { apps: ['b'], mode: 'shared', defaults: { define: { X: '1' } } } },
      defaults: { shared: { vue: true, pinia: '^4', react: false }, cargo: { mode: 'runtime' }, ssr: { cache: true } },
      rootBase: 'mfe',
      dev: { port: undefined, open: '/shop', types: false },
      build: { release: false, cargo: 'inline' },
      serve: { workers: 'auto', renderCache: false, proxyCache: 1_048_576, socketBuffer: '64k' },
    }
    expect(problems(config)).toEqual([])
  })

  it('names the key and what it takes', () => {
    expect(problems({ dev: { port: '3000' } })).toEqual(['"dev.port" must be a whole number from 1 to 65535'])
    expect(problems({ serve: { workers: 'all' } })).toEqual(['"serve.workers" must be a whole number from 1, or auto'])
    expect(problems({ build: { cargo: 'live' } })).toEqual([
      '"build.cargo" must be one of: build, runtime, inline, page',
    ])
    expect(problems({ fleets: { web: { mode: 'shared' } } })).toEqual(['"fleets.web.apps" is missing: a list of names'])
    expect(problems({ fleets: { web: { apps: ['a'], mode: 'both' } } })).toEqual([
      '"fleets.web.mode" must be one of: isolated, shared',
    ])
    expect(problems([])).toEqual(['it must hold an object: { fleets, defaults, dev, build, serve }'])
  })

  it('says where a key belongs that stands somewhere else', () => {
    expect(problems({ port: 3000 })).toEqual(['"port" goes in "dev" or "serve"'])
    expect(problems({ build: { dist: 'out' } })).toEqual(['"build.dist" goes at the top of the file'])
    expect(problems({ build: { port: 1 } })).toEqual(['"build.port" goes in "dev" or "serve"'])
    expect(problems({ $schema: 'x', web: ['a'] })).toEqual(['"web" is a fleet: it goes in "fleets"'])
    expect(problems({ shared: ['vue'] })).toEqual(['"shared" is an option of the apps: it goes in "defaults"'])
    expect(problems({ dev: { define: {} } })).toEqual(['"dev.define" is an option of the apps: it goes in "defaults"'])
    expect(problems({ dev: { navigator: ['a'] } })).toEqual([
      '"dev.navigator": it selects a fleet (fleet) or every app (all)',
    ])
  })

  it('keeps secrets out of the file', () => {
    expect(problems({ serve: { renderSecret: 'x', overrideSecret: 'y' } })).toEqual([
      '"serve.renderSecret": a secret stays out of the file: set SAIL_RENDER_SECRET',
      '"serve.overrideSecret": a secret stays out of the file: set SAIL_OVERRIDE_SECRET',
    ])
  })

  it("asks for a function that makes the plugins, and leaves an app's name to the app", () => {
    const plugins =
      'must be a function that makes them, called for each app: plugins: () => [vue()] (in fleet.config.ts or .js)'
    expect(problems({ defaults: { plugins: [] } })).toEqual([`"defaults.plugins" ${plugins}`])
    expect(problems({ fleets: { web: { apps: [], defaults: { plugins: [], mariner: 'a' } } } })).toEqual([
      `"fleets.web.defaults.mariner" is each app's own: it stays in its mariner.config`,
      `"fleets.web.defaults.plugins" ${plugins}`,
    ])
  })
})

describe('fleetDefaultsOf', () => {
  it('gives those of the first fleet that lists the app and has any', () => {
    const config: FleetUserConfig = {
      fleets: {
        all: ['a', 'b', 'c'],
        bare: { apps: ['a'] },
        web: { apps: ['a', 'b'], defaults: { define: { X: 'web' } } },
        docs: { apps: ['b'], defaults: { define: { X: 'docs' } } },
      },
    }
    expect(fleetDefaultsOf(config, 'a')).toEqual({ define: { X: 'web' } })
    expect(fleetDefaultsOf(config, 'b')).toEqual({ define: { X: 'web' } })
    expect(fleetDefaultsOf(config, 'c')).toBeUndefined()
    expect(fleetDefaultsOf({}, 'a')).toBeUndefined()
  })
})
