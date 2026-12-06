import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { islandFile, islandRuntimeFile, writeIslandRuntime } from './island'

const packageRoot = fileURLToPath(new URL('../..', import.meta.url))

let distRoot: string

beforeEach(() => {
  distRoot = fs.mkdtempSync(path.join(tmpdir(), 'mariner-island-'))
})

afterEach(() => {
  fs.rmSync(distRoot, { recursive: true, force: true })
})

describe('island runtime', () => {
  it("is mariner-fe's built island entry", () => {
    expect(islandRuntimeFile()).toBe(path.join(packageRoot, 'dist', 'island', 'index.mjs'))
    expect(islandFile('/dist/mfe')).toBe(path.join('/dist/mfe', 'mariner-island.js'))
  })

  it('writes it into a dist dir; with ifMissing it leaves one already there', async () => {
    const source = path.join(distRoot, 'runtime.mjs')
    fs.writeFileSync(source, 'export const runtime = 1\n')
    const target = path.join(distRoot, 'mfe')

    expect(await writeIslandRuntime(target, { source })).toBe(true)
    expect(fs.readFileSync(islandFile(target), 'utf-8')).toBe('export const runtime = 1\n')

    fs.writeFileSync(islandFile(target), '// deployed')
    expect(await writeIslandRuntime(target, { ifMissing: true, source })).toBe(false)
    expect(fs.readFileSync(islandFile(target), 'utf-8')).toBe('// deployed')

    expect(await writeIslandRuntime(target, { source })).toBe(true)
    expect(fs.readFileSync(islandFile(target), 'utf-8')).toBe('export const runtime = 1\n')
  })

  it('fails when the runtime is not built', async () => {
    await expect(writeIslandRuntime(distRoot, { source: path.join(distRoot, 'missing.mjs') })).rejects.toThrow(/ENOENT/)
  })
})
