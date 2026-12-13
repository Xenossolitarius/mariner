import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { build, createLogger } from 'vite'
import { MARINER_ENV_PREFIX } from '../../../constants'
import { buildCargo } from '../../build/build-cargo'
import { loadCargo } from '../../cargo'
import { resolveCargo } from '../resolve-cargo'
import type { MarinerProject } from '../../../setup'

// A real Vite build of a runtime/inline cargo into cargo.mjs: process.env is the server's, read when the cargo runs
// (a browser build would replace it with {}), NODE_ENV the build's, and Node's built-ins and drivers work in it. Then the same cargo through the module
// runner (sail dev, build-mode cargo): the environment of the process that runs it

const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-build-cargo-')))
const outDir = path.join(root, 'dist')
const PROBE = 'MARINER_TEST_CARGO_PROBE'
/** What the build replaces NODE_ENV with (Vitest's `test`) */
const builtNodeEnv = process.env.NODE_ENV || 'production'

const project = { root, mariner: 'app', navigator: 'navigator.js', isJs: true, isValid: true } as MarinerProject

beforeAll(async () => {
  fs.writeFileSync(
    path.join(root, 'cargo.js'),
    `export const cargo = () => ({
  probe: process.env.${PROBE} ?? null,
  global: globalThis.process.env.${PROBE} ?? null,
  nodeEnv: process.env.NODE_ENV,
  mode: import.meta.env.MODE,
})
`,
  )
  delete process.env[PROBE]
  await buildCargo(project, outDir, { customLogger: createLogger('silent') })
}, 30_000)

afterAll(() => {
  delete process.env[PROBE]
  fs.rmSync(root, { recursive: true, force: true })
})

describe('buildCargo (a real build)', () => {
  it('keeps process.env and globalThis.process.env as written, NODE_ENV and the mode replaced', () => {
    const code = fs.readFileSync(path.join(outDir, 'cargo.mjs'), 'utf-8')
    expect(code).toContain(`process.env.${PROBE}`)
    expect(code).toContain(`globalThis.process.env.${PROBE}`)
    expect(code).not.toContain(`{}.${PROBE}`)
    expect(code).not.toContain('process.env.NODE_ENV')
    expect(code).not.toContain('import.meta.env')
  })

  it('reads the variable when it runs, set after the build', async () => {
    const built = (await import(pathToFileURL(path.join(outDir, 'cargo.mjs')).href)) as {
      cargo: () => Record<string, unknown>
    }
    process.env[PROBE] = 'first'
    expect(built.cargo()).toMatchObject({ probe: 'first', global: 'first', mode: 'production' })
    // Imported once, called per request: each call reads the environment as it is
    process.env[PROBE] = 'second'
    expect(built.cargo()).toMatchObject({ probe: 'second', global: 'second' })
    expect(built.cargo().nodeEnv).toBe(builtNodeEnv)
  })
})

// What a cargo is for: it reads files and asks databases. Each package in its Node build, Node's built-ins imports,
// everything else in the one file (a deployed dist dir has no node_modules)
describe('buildCargo with Node code', () => {
  const app = path.join(root, 'node-app')
  const built = path.join(root, 'node-dist', 'cargo.mjs')
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true })
    fs.writeFileSync(path.join(app, file), content)
  }
  const warnings: string[] = []

  beforeAll(async () => {
    write('price.json', '{ "price": 12 }')
    write('public/logo.txt', 'a logo')
    write('server-only.js', 'export const where = import.meta.env.SSR')
    write('node_modules/driver/package.json', '{ "name": "driver", "main": "node.js", "browser": "web.js" }')
    write('node_modules/driver/web.js', "module.exports = { build: 'browser' }")
    write(
      'node_modules/driver/node.js',
      `const EventEmitter = require('events')
const { Socket } = require('node:net')
let native = 'no add-on'
try { native = require('driver-native') } catch {}
class Client extends EventEmitter {}
module.exports = { build: 'node', native, client: new Client() instanceof EventEmitter, socket: typeof Socket, dir: typeof __dirname }
`,
    )
    for (const name of ['ioredis', 'ws']) {
      fs.symlinkSync(fs.realpathSync(path.join('node_modules', name)), path.join(app, 'node_modules', name), 'junction')
    }
    write(
      'cargo.ts',
      `import fs, { existsSync } from 'fs'
import * as os from 'node:os'
import driver from 'driver'
import Redis from 'ioredis'
import WebSocket from 'ws'
import { where } from './server-only'

type Where = { file: string; port: number }
export const cargo = async () => {
  const { file, port } = JSON.parse(process.env.${PROBE}!) as Where
  const { createHash } = await import('crypto')
  const redis = new Redis(port, '127.0.0.1', { enableReadyCheck: false })
  try {
    return {
      ...JSON.parse(fs.readFileSync(file, 'utf-8')),
      exists: existsSync(file),
      platform: os.platform(),
      hash: createHash('sha1').update('a').digest('hex'),
      stock: await redis.get('stock'),
      socket: typeof WebSocket,
      where,
      driver,
    }
  } finally {
    redis.disconnect()
  }
}
`,
    )
    const logger = createLogger('silent')
    logger.warn = logger.warnOnce = (message) => void warnings.push(message)
    await buildCargo({ ...project, root: app }, path.dirname(built), { customLogger: logger })
  }, 30_000)

  it('runs with files, a Redis client and a CommonJS driver', async () => {
    // As little of Redis as GET needs: an answer per command (`*{arguments}`), several of which may come at once
    const redis = net.createServer((socket) =>
      socket.on('data', (data) => {
        for (const command of data
          .toString()
          .split(/^\*\d+\r\n/m)
          .slice(1)) {
          socket.write(command.includes('stock') ? '$1\r\n7\r\n' : '+OK\r\n')
        }
      }),
    )
    await new Promise<void>((resolve) => redis.listen(0, '127.0.0.1', resolve))
    const { port } = redis.address() as net.AddressInfo
    process.env[PROBE] = JSON.stringify({ file: path.join(app, 'price.json'), port })
    try {
      const { cargo } = (await import(pathToFileURL(built).href)) as { cargo: () => Promise<unknown> }
      expect(await cargo()).toEqual({
        price: 12,
        exists: true,
        platform: process.platform,
        hash: '86f7e437faa5a7fce15d1ddcb9eaeaea377667b8',
        stock: '7',
        socket: 'function',
        where: true,
        driver: { build: 'node', native: 'no add-on', client: true, socket: 'function', dir: 'string' },
      })
    } finally {
      await new Promise((resolve) => redis.close(resolve))
    }
  })

  it("is one file, with no imports but Node's built-ins by their full name, and no warning", () => {
    expect(fs.readdirSync(path.dirname(built))).toEqual(['cargo.mjs'])
    const imported = [...fs.readFileSync(built, 'utf-8').matchAll(/^import .* from "(.+)";$/gm)].map(
      (match) => match[1],
    )
    expect(imported).toEqual(expect.arrayContaining(['node:fs', 'node:os']))
    expect(imported.filter((id) => !id!.startsWith('node:'))).toEqual([])
    expect(warnings).toEqual([])
  })
})

describe('loadCargo (sail dev, build-mode cargo)', () => {
  it("reads the running process's environment", async () => {
    process.env[PROBE] = 'dev-time'
    const ran = await loadCargo(path.join(root, 'cargo.js'), root, 'production')
    expect(ran.error).toBeUndefined()
    expect(ran.data).toMatchObject({ probe: 'dev-time', global: 'dev-time' })
  })

  it("gives the cargo's import.meta.env the app's variables, which the runner reads no .env file for", async () => {
    const given = { MARINER_TEST_GIVEN: 'from the app' }
    fs.writeFileSync(
      path.join(root, 'given.js'),
      'export const cargo = () => import.meta.env.MARINER_TEST_GIVEN ?? null',
    )
    expect((await loadCargo(path.join(root, 'given.js'), root, 'production', given)).data).toBe('from the app')
    expect((await loadCargo(path.join(root, 'given.js'), root, 'production')).data).toBeNull()
  })
})

// The `.env` files a cargo's import.meta.env comes from are the ones the app's code read: here a shared fleet's, whose
// one Vite reads them at the fleet's root (`fleet/`), in the build's mode. The app's own `.env` has no effect there
describe("the .env files: the app's code's, in a build cargo and in cargo.mjs", () => {
  const fleet = path.join(root, 'fleet')
  const app = path.join(fleet, 'shop')
  const shop = { ...project, root: app, mariner: 'shop' } as MarinerProject
  const SHELL = 'MARINER_TEST_FROM_SHELL'
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  // What both read: a file's variable, the mode's file, one the shell sets over the file's, the mode
  const reads = `{
  file: import.meta.env.MARINER_TEST_FROM_FILE ?? null,
  staged: import.meta.env.MARINER_TEST_STAGED ?? null,
  shell: import.meta.env.${SHELL} ?? null,
  unprefixed: import.meta.env.NOT_MARINER ?? null,
  mode: import.meta.env.MODE,
}`
  const expected = { file: 'fleet', staged: 'staging', shell: 'shell', unprefixed: null, mode: 'staging' }

  beforeAll(() => {
    write(path.join(fleet, '.env'), `MARINER_TEST_FROM_FILE=fleet\n${SHELL}=file\nNOT_MARINER=secret\n`)
    write(path.join(fleet, '.env.staging'), 'MARINER_TEST_STAGED=staging\n')
    write(path.join(app, '.env'), 'MARINER_TEST_FROM_FILE=own\n')
    write(path.join(app, 'cargo.js'), `export const cargo = () => (${reads})\n`)
    write(path.join(app, 'navigator.js'), `export const data = useCargo()\nexport const own = ${reads}\n`)
    process.env[SHELL] = 'shell'
  })

  afterAll(() => {
    delete process.env[SHELL]
  })

  it("puts the same values in a build cargo's data as in the app's code", async () => {
    const outDir = path.join(fleet, 'dist')
    await build({
      root: fleet,
      mode: 'staging',
      envPrefix: MARINER_ENV_PREFIX,
      configFile: false,
      logLevel: 'silent',
      plugins: [resolveCargo({ projects: [shop] })],
      build: {
        outDir,
        minify: false,
        rolldownOptions: {
          input: path.join(app, 'navigator.js'),
          output: { entryFileNames: 'navigator.js' },
          preserveEntrySignatures: 'exports-only',
        },
      },
    })
    const built = (await import(pathToFileURL(path.join(outDir, 'navigator.js')).href)) as {
      data: unknown
      own: unknown
    }
    expect(built.own).toEqual(expected)
    expect(built.data).toEqual(expected)
  }, 30_000)

  it('builds cargo.mjs with them, in the mode and folder given', async () => {
    const outDir = path.join(fleet, 'cargo-dist')
    await buildCargo(shop, outDir, { customLogger: createLogger('silent'), mode: 'staging', envDir: fleet })
    const built = (await import(pathToFileURL(path.join(outDir, 'cargo.mjs')).href)) as { cargo: () => unknown }
    expect(built.cargo()).toEqual(expected)
  }, 30_000)
})
