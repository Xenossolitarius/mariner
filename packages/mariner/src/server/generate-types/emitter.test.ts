import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  chooseEmitter,
  type EmitterFacts,
  emitterFacts,
  findTsconfig,
  hasContentMappers,
  isNativeTypeScript,
  mapsVueContent,
  parseJsonc,
  takesNoCheck,
} from './emitter'

const tool = (version: string, bin = '/bin') => ({ dir: '/pkg', version, bin })

/** An app with .vue files on TypeScript 7.0, a tsconfig, vue, and nothing Vue-aware */
const facts = (overrides: Partial<EmitterFacts> = {}): EmitterFacts => ({
  vue: true,
  typescript: tool('7.0.2'),
  tsconfig: '/app/tsconfig.json',
  golar: null,
  golarVue: false,
  golarConfig: false,
  vueTsc: null,
  contentMappers: false,
  compilerSfc: '/app/node_modules/vue',
  ...overrides,
})

const golar = { golar: tool('0.1.11'), golarVue: true, golarConfig: true }

describe('chooseEmitter', () => {
  it('without .vue files: TypeScript (rolldown-plugin-dts), whatever is installed', () => {
    expect(chooseEmitter(facts({ vue: false, ...golar }))).toEqual({ tool: 'typescript' })
  })

  it('TypeScript 7.0 with golar, @golar/vue and a golar config: Golar', () => {
    expect(chooseEmitter(facts(golar))).toEqual({ tool: 'golar' })
  })

  it('TypeScript 7.1+ whose tsconfig maps .vue: content mappers, before Golar', () => {
    expect(chooseEmitter(facts({ typescript: tool('7.1.0-beta'), contentMappers: true, ...golar }))).toEqual({
      tool: 'content-mappers',
    })
    // 7.0 has no content mappers: Golar
    expect(chooseEmitter(facts({ contentMappers: true, ...golar }))).toEqual({ tool: 'golar' })
  })

  it('TypeScript 5/6 with vue-tsc: vue-tsc (Golar is for TypeScript 7)', () => {
    expect(chooseEmitter(facts({ typescript: tool('5.9.3'), vueTsc: tool('3.4.0'), ...golar }))).toEqual({
      tool: 'vue-tsc',
    })
    expect(chooseEmitter(facts({ typescript: tool('6.0.1'), vueTsc: tool('3.4.0') }))).toEqual({ tool: 'vue-tsc' })
  })

  it('otherwise compiler-sfc, with a note naming what would give Vue its own declarations', () => {
    expect(chooseEmitter(facts())).toEqual({
      tool: 'compiler-sfc',
      note: ".vue props read with @vue/compiler-sfc (install golar and @golar/vue, with a golar.config.ts importing @golar/vue for Vue's own declarations)",
    })
    expect(chooseEmitter(facts({ golar: tool('0.1.11'), golarVue: true })).note).toContain('add a golar.config.ts')
    expect(chooseEmitter(facts({ typescript: tool('5.9.3') })).note).toContain('install vue-tsc')
    expect(chooseEmitter(facts({ ...golar, tsconfig: null })).note).toContain('add a tsconfig.json')
    expect(chooseEmitter(facts({ typescript: null })).note).toContain('install typescript')
  })

  it('without vue/compiler-sfc: the shim, with a note', () => {
    expect(chooseEmitter(facts({ compilerSfc: null }))).toEqual({
      tool: 'typescript',
      note: '.vue files typed by their shim: vue is not installed for the app (install golar and @golar/vue, with a golar.config.ts importing @golar/vue)',
    })
  })
})

describe('TypeScript versions', () => {
  it('native (7+), content mappers (7.1+), --noCheck on the command line (5.6+)', () => {
    expect([isNativeTypeScript('7.0.2'), isNativeTypeScript('6.0.3'), isNativeTypeScript('5.9.3')]).toEqual([
      true,
      false,
      false,
    ])
    expect([hasContentMappers('7.1.0-beta'), hasContentMappers('7.0.2'), hasContentMappers('8.0.0')]).toEqual([
      true,
      false,
      true,
    ])
    expect([takesNoCheck('5.6.0'), takesNoCheck('5.5.4'), takesNoCheck('7.0.2')]).toEqual([true, false, true])
  })
})

describe('tsconfig', () => {
  it('parseJsonc: comments and trailing commas, strings left alone', () => {
    expect(
      parseJsonc('{\n  // a comment\n  "a": "x // not a comment", /* block */ "b": [1, 2,],\n  "c": "\\"/*\\"",\n}'),
    ).toEqual({ a: 'x // not a comment', b: [1, 2], c: '"/*"' })
    expect(parseJsonc('{ nope')).toBeNull()
  })

  it('mapsVueContent: a content mapper whose extensions include .vue', () => {
    const mapper = { package: '@vue/content-mapper', extensions: ['.vue'], options: { target: 3.5 } }
    expect(mapsVueContent({ contentMappers: [mapper] })).toBe(true)
    expect(mapsVueContent({ contentMappers: [{ ...mapper, extensions: ['.astro'] }] })).toBe(false)
    expect(mapsVueContent({ compilerOptions: {} })).toBe(false)
    expect(mapsVueContent(null)).toBe(false)
  })
})

describe('emitterFacts', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-emitter-')))
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), content)
  }

  it("reads the app's install: packages from its root up (as Node finds them), its tsconfig and golar config", () => {
    // A workspace: typescript at the root, the Vue tools in the app
    write('node_modules/typescript/package.json', JSON.stringify({ version: '7.1.0-rc', bin: { tsc: './bin/tsc' } }))
    write('app/node_modules/golar/package.json', JSON.stringify({ version: '0.1.11', bin: { golar: './dist/bin.js' } }))
    write('app/node_modules/@golar/vue/package.json', JSON.stringify({ version: '0.1.11' }))
    write('app/node_modules/vue/package.json', JSON.stringify({ version: '3.5.47' }))
    write('app/node_modules/vue/compiler-sfc/index.js', '')
    write('app/golar.config.ts', "import '@golar/vue'")
    write(
      'app/tsconfig.json',
      '{\n  // TypeScript 7.1\n  "contentMappers": [{ "package": "@vue/content-mapper", "extensions": [".vue"] }],\n}',
    )
    const app = path.join(root, 'app')

    expect(emitterFacts(app, true)).toEqual({
      vue: true,
      typescript: {
        dir: path.join(root, 'node_modules/typescript'),
        version: '7.1.0-rc',
        bin: path.join(root, 'node_modules/typescript/bin/tsc'),
      },
      tsconfig: path.join(app, 'tsconfig.json'),
      golar: {
        dir: path.join(app, 'node_modules/golar'),
        version: '0.1.11',
        bin: path.join(app, 'node_modules/golar/dist/bin.js'),
      },
      golarVue: true,
      golarConfig: true,
      vueTsc: null,
      contentMappers: true,
      compilerSfc: path.join(app, 'node_modules/vue'),
    })
    expect(chooseEmitter(emitterFacts(app, true)).tool).toBe('content-mappers')
    // Without .vue files only TypeScript is looked up
    expect(emitterFacts(app, false)).toMatchObject({
      vue: false,
      golar: null,
      contentMappers: false,
      compilerSfc: null,
    })
  })

  it('findTsconfig: the nearest tsconfig.json from the root up, else none', () => {
    write('nested/deep/x.ts', '')
    write('nested/tsconfig.json', '{}')
    expect(findTsconfig(path.join(root, 'nested/deep'))).toBe(path.join(root, 'nested/tsconfig.json'))
  })
})
