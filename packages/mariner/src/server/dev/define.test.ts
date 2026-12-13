import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer, type UserConfig, type ViteDevServer } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import { appDefine } from './define'

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'mariner-define-'))
const servers: ViteDevServer[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
  fs.rmSync(root, { recursive: true, force: true })
})

/** An app's module as its Vite server serves it to a browser, and what it exports once run on its own (no client) */
const serve = async (app: string, source: string, config: UserConfig, file = 'navigator.js') => {
  const dir = path.join(root, app)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, file), source)
  const server = await createServer({
    ...config,
    root: dir,
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: [appDefine()],
  })
  servers.push(server)
  const { code, map } = (await server.environments.client.transformRequest(`/${file}`))!
  const run = () => import(`data:text/javascript,${encodeURIComponent(code)}`) as Promise<Record<string, unknown>>
  return { code, map, run }
}

describe('appDefine (sail dev: an app’s `define` in its own code)', () => {
  it('gives each app its own values, without the globals Vite’s client sets on the page', async () => {
    const source = 'export const values = [__VERSION__, __FLAGS__.beta, __ON__]\n'
    const cart = await serve('cart', source, { define: { __VERSION__: '"1.2"', __FLAGS__: { beta: 1 }, __ON__: true } })
    const help = await serve('help', source, {
      define: { __VERSION__: '"9.0"', __FLAGS__: { beta: 2 }, __ON__: false },
    })
    expect(cart.code).not.toContain('@vite/client')
    expect((await cart.run()).values).toEqual(['1.2', 1, true])
    expect((await help.run()).values).toEqual(['9.0', 2, false])
  })

  it('replaces the name alone: no string, property or longer name with it', async () => {
    const { run } = await serve(
      'names',
      [
        'const __A__B = 5',
        'export const values = ["__A__", { __A__: 2 }.__A__, __A__B, typeof __A__, process.env.PLACE, process.env?.PLACE]',
        '',
      ].join('\n'),
      { define: { __A__: '7', 'process.env.PLACE': '"berlin"' } },
    )
    expect((await run()).values).toEqual(['__A__', 2, 5, 'number', 'berlin', 'berlin'])
  })

  it('keeps the comments Vite reads', async () => {
    const source = 'export const load = (url) => import(/* @vite-ignore */ url + __A__)\n'
    const { code } = await serve('comments', source, { define: { __A__: '7' } })
    expect(code).toContain('@vite-ignore')
    expect(code).not.toContain('__A__')
  })

  it('works in TypeScript, and maps the code to its source', async () => {
    const source = 'type Value = number\n\nexport const value: Value = __A__ as Value\n'
    const { map, run } = await serve('typed', source, { define: { __A__: '7' } }, 'navigator.ts')
    expect((await run()).value).toBe(7)
    expect(map).toMatchObject({ sourcesContent: [source] })
  })

  it('leaves import.meta.env to Vite, and NODE_ENV in place under a `define` of process.env', async () => {
    const { run } = await serve(
      'env',
      'export const values = [import.meta.env.PLACE, process.env.NODE_ENV, process.env.OTHER]\n',
      { define: { 'import.meta.env.PLACE': '"berlin"', 'process.env': {} } },
    )
    expect((await run()).values).toEqual(['berlin', process.env.NODE_ENV, undefined])
  })

  it('touches no module without one of the names, nor an app without `define`', async () => {
    const source = '/* as   written */ export const value =   1\n'
    expect((await serve('plain', source, { define: { __A__: '7' } })).code).toContain(source.trimEnd())
    expect((await serve('none', source, {})).code).toContain(source.trimEnd())
  })

  it('gives the npm packages the values too, at another URL once a value changes', async () => {
    const dir = path.join(root, 'packages')
    const dep = path.join(dir, 'node_modules/reads-define')
    fs.mkdirSync(dep, { recursive: true })
    fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }')
    fs.writeFileSync(path.join(dep, 'package.json'), '{ "name": "reads-define", "type": "module", "main": "index.js" }')
    fs.writeFileSync(path.join(dep, 'index.js'), 'export const read = () => __A__\n')
    fs.writeFileSync(path.join(dir, 'navigator.js'), "export { read } from 'reads-define'\n")
    const served = async (value: string) => {
      const server = await createServer({
        root: dir,
        configFile: false,
        logLevel: 'silent',
        define: { __A__: value },
        server: { middlewareMode: true, ws: false, watch: null },
        optimizeDeps: { include: ['reads-define'], noDiscovery: true },
        plugins: [appDefine()],
      })
      servers.push(server)
      const { client } = server.environments
      const { code } = (await client.transformRequest('/navigator.js'))!
      const url = /from "([^"]+)"|import\("([^"]+)"\)/.exec(code)![1]!
      return { url, code: (await client.transformRequest(url))!.code }
    }
    const first = await served('"berlin"')
    const second = await served('"paris"')
    expect(first.code).toContain('"berlin"')
    expect(second.code).toContain('"paris"')
    expect(first.url).toMatch(/[?&]v=/)
    expect(second.url).not.toBe(first.url)
  })

  it('names a value that is no JavaScript', async () => {
    await expect(serve('broken', 'export const value = __A__\n', { define: { __A__: 'not a value' } })).rejects.toThrow(
      /define/,
    )
  })

  it('only in sail dev’s browser modules: the server rendering’s environment has Vite’s own', () => {
    const applies = (consumer: 'client' | 'server', define = { __A__: '1' }) =>
      (appDefine().applyToEnvironment as unknown as (environment: object) => unknown)({
        config: { consumer, define, mode: 'development' },
      })
    expect(appDefine().apply).toBe('serve')
    expect(applies('client')).toBeTruthy()
    expect(applies('server')).toBe(false)
  })
})
