import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMarinerConfigFile } from './utils'

// A workspace without "type": "module" (what `npm init` writes): its configs load as ES modules all the same, with a
// package that has no CommonJS entry, as mariner-fe has none
let workspace: string
const ENV = { command: 'build' as const, mode: 'production' }

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}

beforeAll(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-config-')))
  write('package.json', '{ "name": "plain", "private": true }')
  write(
    'node_modules/esm-only/package.json',
    '{ "name": "esm-only", "type": "module", "exports": { ".": { "import": "./index.js" } } }',
  )
  write(
    'node_modules/esm-only/index.js',
    'export const define = (config) => ({ ...config, define: { MADE: "yes" } })\n',
  )
  write(
    'ts-app/mariner.config.ts',
    `import { define } from 'esm-only'
import { name } from './name'
const here: string = __dirname
export default define({ mariner: name, resolve: { alias: { '@': here } } })
`,
  )
  write('ts-app/name.ts', `export const name: string = 'ts-app'\n`)
  write('js-app/mariner.config.js', `export default (env) => ({ mariner: 'js-app', mode: env.mode })\n`)
  write('empty-app/mariner.config.js', 'export const config = {}\n')
  write('module-app/package.json', '{ "type": "module" }')
  write('module-app/mariner.config.ts', `export default { mariner: 'module-app' }\n`)
})

afterAll(() => fs.rmSync(workspace, { recursive: true, force: true }))

describe('a mariner.config in a workspace without "type": "module"', () => {
  it('is an ES module: packages with no CommonJS entry, its own files, __dirname', async () => {
    const root = path.join(workspace, 'ts-app')
    const loaded = await loadMarinerConfigFile(ENV, root)

    expect(loaded?.config).toMatchObject({
      mariner: 'ts-app',
      define: { MADE: 'yes' },
      resolve: { alias: { '@': root } },
    })
  })

  it('may be JavaScript, and a function of the command and mode', async () => {
    const loaded = await loadMarinerConfigFile(ENV, path.join(workspace, 'js-app'))

    expect(loaded?.config).toEqual({ mariner: 'js-app', mode: 'production' })
  })

  it('fails when it exports no config', async () => {
    await expect(loadMarinerConfigFile(ENV, path.join(workspace, 'empty-app'))).rejects.toThrow(
      'config must export or return an object',
    )
  })

  it("is Vite's to load in an app whose package.json says module", async () => {
    const loaded = await loadMarinerConfigFile(ENV, path.join(workspace, 'module-app'))

    expect(loaded?.config).toEqual({ mariner: 'module-app' })
  })
})
