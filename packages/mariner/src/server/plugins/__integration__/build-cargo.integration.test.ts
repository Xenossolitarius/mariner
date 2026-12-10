import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createLogger } from 'vite'
import { buildCargo } from '../../build/build-cargo'
import { loadCargo } from '../../cargo'
import type { MarinerProject } from '../../../setup'

// A real Vite build of a runtime/inline cargo into cargo.mjs: process.env is the server's, read when the cargo runs
// (Vite's client build would replace it with {}), NODE_ENV the build's. Then the same cargo through the module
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
  await buildCargo(project, outDir, createLogger('silent'))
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

describe('loadCargo (sail dev, build-mode cargo)', () => {
  it("reads the running process's environment", async () => {
    process.env[PROBE] = 'dev-time'
    const ran = await loadCargo(path.join(root, 'cargo.js'), root, 'production')
    expect(ran.error).toBeUndefined()
    expect(ran.data).toMatchObject({ probe: 'dev-time', global: 'dev-time' })
  })
})
