import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { appTsconfig, findTsconfig, mappedExtensions, parseJsonc } from './tsconfig'

const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-tsconfig-')))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const at = (file: string) => path.join(root, file)
const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true })
  fs.writeFileSync(at(file), typeof content === 'string' ? content : JSON.stringify(content))
  return at(file)
}

it('parseJsonc: comments and trailing commas, strings left alone', () => {
  expect(
    parseJsonc('{\n  // a comment\n  "a": "x // not a comment", /* block */ "b": [1, 2,],\n  "c": "\\"/*\\"",\n}'),
  ).toEqual({ a: 'x // not a comment', b: [1, 2], c: '"/*"' })
  expect(parseJsonc('{ nope')).toBeNull()
})

it('findTsconfig: the nearest tsconfig.json from the root up, else none', () => {
  write('nested/deep/x.ts', '')
  write('nested/tsconfig.json', {})
  expect(findTsconfig(at('nested/deep'))).toBe(at('nested/tsconfig.json'))
})

describe('appTsconfig', () => {
  it("the nearest tsconfig.json, whether it includes the navigator or not (TypeScript's to say)", () => {
    const tsconfig = write('one/tsconfig.json', { include: ['src'] })
    expect(appTsconfig(at('one'), write('one/navigator.ts', ''))).toBe(tsconfig)
  })

  it('one that only lists references: the one that includes the navigator', () => {
    write(
      'two/tsconfig.json',
      '{ "files": [], "references": [{ "path": "./tsconfig.node.json" }, { "path": "./tsconfig.app.json" }], }',
    )
    write('two/tsconfig.node.json', { include: ['vite.config.ts'] })
    const tsconfig = write('two/tsconfig.app.json', { include: ['src'] })
    expect(appTsconfig(at('two'), write('two/src/navigator.ts', ''))).toBe(tsconfig)
    // None of them does, or one cannot be read: the nearest
    expect(appTsconfig(at('two'), write('two/navigator.ts', ''))).toBe(at('two/tsconfig.json'))
    write('two/tsconfig.app.json', { extends: './gone.json', include: ['src'] })
    expect(appTsconfig(at('two'), at('two/src/navigator.ts'))).toBe(at('two/tsconfig.json'))
  })
})

describe('mappedExtensions', () => {
  const vue = { package: '@vue/content-mapper', extensions: ['.vue'] }

  it("the extensions of a tsconfig's content mappers, none without any or with a file that is no tsconfig", () => {
    const own = write('own/tsconfig.json', { contentMappers: [vue, { package: 'x', extensions: ['.astro', '.vue'] }] })
    expect(mappedExtensions(own)).toEqual(['.vue', '.astro'])
    expect(mappedExtensions(write('own/none.json', { compilerOptions: {} }))).toEqual([])
    expect(mappedExtensions(write('own/broken.json', '{ nope'))).toEqual([])
    expect(mappedExtensions(at('own/gone.json'))).toEqual([])
    expect(mappedExtensions(write('own/odd.json', { contentMappers: [null, 'x', { extensions: [1] }] }))).toEqual([])
  })

  it("an entry without extensions: the ones its package declares, as TypeScript takes it since 7.1's RC", () => {
    const tsconfig = write('declared/app/tsconfig.json', { contentMappers: [{ package: '@vue/content-mapper' }] })
    // Not installed
    expect(mappedExtensions(tsconfig)).toEqual([])
    write('declared/node_modules/@vue/content-mapper/package.json', {
      version: '4.0.0',
      typescript: { contentMapper: { exec: ['node', 'server.js'], extensions: ['.vue'] } },
    })
    expect(mappedExtensions(tsconfig)).toEqual(['.vue'])
  })

  it('an extended config: a path without its extension, a package, the last of a list first; its own replace them', () => {
    write('base/tsconfig.base.json', { contentMappers: [vue] })
    expect(mappedExtensions(write('base/app/tsconfig.json', { extends: '../tsconfig.base' }))).toEqual(['.vue'])
    expect(
      mappedExtensions(write('base/app/empty.json', { extends: '../tsconfig.base.json', contentMappers: [] })),
    ).toEqual([])

    write('base/node_modules/@acme/tsconfig/package.json', { version: '1.0.0' })
    write('base/node_modules/@acme/tsconfig/tsconfig.json', { contentMappers: [{ ...vue, extensions: ['.acme'] }] })
    write('base/node_modules/@acme/tsconfig/dom.json', { extends: './tsconfig.json' })
    expect(mappedExtensions(write('base/app/package.json5', { extends: '@acme/tsconfig' }))).toEqual(['.acme'])
    expect(mappedExtensions(write('base/app/file.json', { extends: '@acme/tsconfig/dom.json' }))).toEqual(['.acme'])
    const list = ['@acme/tsconfig/dom', '../tsconfig.base.json', './none.json', 'gone']
    expect(mappedExtensions(write('base/app/list.json', { extends: list }))).toEqual(['.vue'])
    // One that extends itself ends
    expect(mappedExtensions(write('base/app/loop.json', { extends: './loop.json' }))).toEqual([])
  })
})
