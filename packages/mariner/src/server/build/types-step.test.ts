import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { moduleBlock, moduleBlocksOf } from '../generate-types/combine'
import { contentTag } from '../utils/sha256'
import type { AppManifest } from './manifest'
import { againstFile, againstText, declarationsFile, isDeclarationFile, writeAppTypes } from './types-step'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-types-step-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const manifest = (extra: Partial<AppManifest> = {}): AppManifest => ({
  version: 1,
  name: 'app1',
  entry: 'navigator.js',
  exports: ['navigator'],
  files: ['chunk-abcdefgh.js'],
  integrity: {},
  navigators: ['shared'],
  imports: { shared: ['pinia'], legacy: ['x'] },
  shared: {},
  cargo: null,
  ...extra,
})

describe('the files', () => {
  it('are named by their content, so each release keeps its own', () => {
    expect(declarationsFile('a')).toBe(`navigator-${contentTag('a')}.d.ts`)
    expect(againstFile('a')).toBe(`imports-${contentTag('a')}.d.ts`)
    expect(declarationsFile('a')).not.toBe(declarationsFile('b'))
    expect([isDeclarationFile('navigator-x.d.ts'), isDeclarationFile('navigator-x.js')]).toEqual([true, false])
  })
})

describe('againstText', () => {
  it('the blocks of the apps imported that have declarations, as .mariner/mariner.d.ts has them', () => {
    const declarations = new Map([
      ['shared', 'export declare const pinia: Pinia;'],
      ['app3', 'export declare const x: 1;'],
    ])
    const against = againstText(['shared', 'legacy', 'shared'], declarations, moduleBlock)!
    expect(against.apps).toEqual(['shared'])
    expect(against.text).toBe("declare module 'navigator:shared' {\n\n  export const pinia: Pinia;\n}\n")
    // What sail check reads back
    expect(moduleBlocksOf(against.text).get('shared')).toBe(against.text.trimEnd())
    expect(againstText(['legacy'], declarations, moduleBlock)).toBeNull()
  })
})

describe('writeAppTypes', () => {
  it("writes the declarations and what it was built against, and names them in the manifest's types and files", async () => {
    fs.writeFileSync(path.join(dir, 'mariner-manifest.json'), '{}')
    const against = { apps: ['shared'], text: "declare module 'navigator:shared' {\n\n  export const pinia: 1;\n}\n" }
    const types = await writeAppTypes(dir, manifest(), 'export declare const navigator: 1;\n', against)

    expect(types).toEqual({
      file: declarationsFile('export declare const navigator: 1;\n'),
      against: { file: againstFile(against.text), apps: ['shared'] },
    })
    expect(fs.readFileSync(path.join(dir, types.file), 'utf8')).toBe('export declare const navigator: 1;\n')
    expect(fs.readFileSync(path.join(dir, types.against!.file), 'utf8')).toBe(against.text)
    const written = JSON.parse(fs.readFileSync(path.join(dir, 'mariner-manifest.json'), 'utf8')) as AppManifest
    expect(written.types).toEqual(types)
    expect(written.files).toEqual(['chunk-abcdefgh.js', types.file, types.against!.file])
  })

  it('replaces the declarations a manifest named before; without imports, no against', async () => {
    const before = manifest({
      files: ['chunk-abcdefgh.js', 'navigator-oldoldol.d.ts', 'imports-oldoldol.d.ts'],
      types: { file: 'navigator-oldoldol.d.ts', against: { file: 'imports-oldoldol.d.ts', apps: ['shared'] } },
    })
    const types = await writeAppTypes(dir, before, 'export {};\n', null)
    expect(types).toEqual({ file: declarationsFile('export {};\n') })
    const written = JSON.parse(fs.readFileSync(path.join(dir, 'mariner-manifest.json'), 'utf8')) as AppManifest
    expect(written.files).toEqual(['chunk-abcdefgh.js', types.file])
  })
})
