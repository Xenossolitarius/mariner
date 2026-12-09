import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { builtCargoIn, removeBuiltCargo } from './built-cargo'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-built-cargo-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const write = (name: string) => fs.writeFileSync(path.join(dir, name), 'export const cargo = () => 1\n')

describe('built cargo on disk', () => {
  it('finds cargo.mjs first, else cargo.js (a dir an earlier mariner-fe built); null for neither', () => {
    expect(builtCargoIn(dir)).toBeNull()
    write('cargo.js')
    expect(builtCargoIn(dir)).toBe(path.join(dir, 'cargo.js'))
    write('cargo.mjs')
    expect(builtCargoIn(dir)).toBe(path.join(dir, 'cargo.mjs'))
  })

  it('removes both names, and nothing else', async () => {
    write('cargo.mjs')
    write('cargo.js')
    write('cargo.ts')
    await removeBuiltCargo(dir)
    expect(fs.readdirSync(dir)).toEqual(['cargo.ts'])
    // A dir without either: nothing to do
    await removeBuiltCargo(dir)
    await removeBuiltCargo(path.join(dir, 'missing'))
  })
})
