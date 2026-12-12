import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  chooseEmitter,
  type EmitterFacts,
  emitterFacts,
  hasContentMappers,
  isNativeTypeScript,
  sidecarConfig,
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
  contentMappers: [],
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
    const typescript = tool('7.1.0-beta')
    expect(chooseEmitter(facts({ typescript, contentMappers: ['.vue'], ...golar }))).toEqual({
      tool: 'content-mappers',
    })
    // Mappers of other files only, or 7.0, which has none: Golar
    expect(chooseEmitter(facts({ typescript, contentMappers: ['.astro'], ...golar }))).toEqual({ tool: 'golar' })
    expect(chooseEmitter(facts({ contentMappers: ['.vue'], ...golar }))).toEqual({ tool: 'golar' })
  })

  it('TypeScript 7.1+ with any content mapper and no .vue file: its own tsc too (the plugin takes no such config)', () => {
    const plain = { vue: false, contentMappers: ['.vue'] }
    expect(chooseEmitter(facts({ ...plain, typescript: tool('7.1.1-rc') }))).toEqual({ tool: 'content-mappers' })
    expect(chooseEmitter(facts(plain))).toEqual({ tool: 'typescript' })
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
    expect(chooseEmitter(facts({ typescript: tool('7.1.1') })).note).toContain('install @vue/content-mapper')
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
    const entry = path.join(app, 'navigator.ts')

    expect(emitterFacts(app, entry, true)).toEqual({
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
      contentMappers: ['.vue'],
      compilerSfc: path.join(app, 'node_modules/vue'),
    })
    expect(chooseEmitter(emitterFacts(app, entry, true)).tool).toBe('content-mappers')
    // Without .vue files only TypeScript and its mappers are looked up
    expect(emitterFacts(app, entry, false)).toMatchObject({
      vue: false,
      golar: null,
      contentMappers: ['.vue'],
      compilerSfc: null,
    })
  })
})

describe('sidecarConfig', () => {
  it("the app's tsconfig, or a strict one for the entry; no content mappers, no build information", () => {
    const none = { composite: false, incremental: false, tsBuildInfoFile: null }
    expect(JSON.parse(sidecarConfig('/app/tsconfig.app.json', '/app/navigator.ts', ['/app', '/tmp/side']))).toEqual({
      extends: '/app/tsconfig.app.json',
      compilerOptions: { rootDirs: ['/app', '/tmp/side'], ...none },
      contentMappers: [],
    })
    const own = JSON.parse(sidecarConfig(null, '/app/navigator.ts', ['/app', '/tmp/side']))
    expect(own.files).toEqual(['/app/navigator.ts'])
    expect(own.compilerOptions).toMatchObject({ ...none, strict: true, moduleResolution: 'Bundler' })
  })
})
