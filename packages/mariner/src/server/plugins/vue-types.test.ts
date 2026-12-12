import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Plugin, ResolvedConfig } from 'vite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { vueTypes } from './vue-types'
import { registerTypeScript, typescriptForVue } from './vue-typescript'

const require = createRequire(import.meta.url)

const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-vue-types-')))
const at = (file: string) => path.join(root, file)
const write = (file: string, content = '') => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true })
  fs.writeFileSync(at(file), content)
}
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const found = (file: string, source: string) =>
  typescriptForVue.resolveModuleName(source, at(file)).resolvedModule?.resolvedFileName.replace(root + path.sep, '')

describe('typescriptForVue: the part of the API TypeScript 7 lacks', () => {
  beforeAll(() => {
    write('node_modules/typed/package.json', '{ "name": "typed", "version": "1.0.0", "types": "lib/index.d.ts" }')
    write('node_modules/typed/lib/index.d.ts', 'export interface Typed { a: 1 }')
    write(
      'node_modules/mapped/package.json',
      '{ "name": "mapped", "exports": { "./props": { "import": { "types": "./props.d.mts", "default": "./props.mjs" } } } }',
    )
    write('node_modules/mapped/props.d.mts', 'export interface Mapped { b: 2 }')
    write('node_modules/mapped/props.mjs')
    write('app/src/types.ts', 'export interface Props { a: 1 }')
    write('app/src/Chip.vue', '<template><i /></template>')
    write('app/src/App.vue', '<template><p /></template>')
  })

  it("reads files as TypeScript's `sys` does: a directory is no file, a path that is none no error", () => {
    const { fileExists, readFile, realpath } = typescriptForVue.sys
    expect([fileExists(at('app/src/types.ts')), fileExists(at('app/src')), fileExists(at('nope.ts'))]).toEqual([
      true,
      false,
      false,
    ])
    expect(readFile(at('app/src/types.ts'))).toBe('export interface Props { a: 1 }')
    expect([readFile(at('app/src')), readFile(at('nope.ts'))]).toEqual([undefined, undefined])
    fs.symlinkSync(at('node_modules/typed'), at('linked'), 'junction')
    expect(realpath(at('linked'))).toBe(at('node_modules/typed'))
    expect(realpath(at('nope.ts'))).toBe(at('nope.ts'))
  })

  it("finds a package's types, by `types` or its exports, and nothing for what is not there", () => {
    expect(found('app/src/App.vue', 'typed')).toBe('node_modules/typed/lib/index.d.ts')
    expect(found('app/src/App.vue', 'mapped/props')).toBe('node_modules/mapped/props.d.mts')
    expect(found('app/src/App.vue', 'mapped')).toBeUndefined()
    expect(found('app/src/App.vue', 'missing')).toBeUndefined()
  })

  it("follows the tsconfig's paths, as it is now, to a script or a component", () => {
    expect(found('app/src/App.vue', '@/types')).toBeUndefined()
    // "." covers TypeScript's files alone: the component belongs to it all the same
    write('app/tsconfig.json', '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } }, "include": ["."] }')
    expect(found('app/src/App.vue', '@/types')).toBe('app/src/types.ts')
    expect(found('app/src/App.vue', '@/Chip.vue')).toBe('app/src/Chip.vue')
    expect(found('app/src/App.vue', '@/later')).toBeUndefined()
    write('app/src/later.ts')
    expect(found('app/src/App.vue', '@/later')).toBe('app/src/later.ts')
  })

  it('takes the paths of the project reference the component belongs to', () => {
    write(
      'solution/tsconfig.json',
      '{ "files": [], "references": [{ "path": "./tsconfig.node.json" }, { "path": "./tsconfig.app.json" }] }',
    )
    const reference = (dir: string, include: string) =>
      `{ // ${dir}\n "compilerOptions": { "composite": true, "paths": { "@/*": ["./${dir}/*"] } }, "include": [${include}], }`
    write('solution/tsconfig.node.json', reference('scripts', '"scripts/**/*.ts"'))
    write('solution/tsconfig.app.json', reference('src', '"src/**/*.ts", "src/**/*.vue"'))
    write('solution/scripts/types.ts')
    write('solution/src/types.ts')
    write('solution/src/App.vue')
    expect(found('solution/src/App.vue', '@/types')).toBe('solution/src/types.ts')
    expect(found('solution/scripts/build.ts', '@/types')).toBe('solution/scripts/types.ts')
  })

  it('goes on without a tsconfig it cannot read', () => {
    write('broken/tsconfig.json', '{ "extends": "./missing.json" }')
    write('broken/App.vue')
    expect(found('broken/App.vue', 'typed')).toBe('node_modules/typed/lib/index.d.ts')
  })
})

describe('registerTypeScript', () => {
  const registered = (dir: string) => {
    const registerTS = vi.fn<(load: () => unknown) => void>()
    registerTypeScript({ registerTS }, at(dir))
    expect(registerTS).toHaveBeenCalledTimes(1)
    return registerTS.mock.calls[0][0]()
  }
  const installed = (dir: string, typescript?: string) => {
    write(`${dir}/node_modules/vue/package.json`, '{ "name": "vue", "version": "3.5.0" }')
    if (typescript !== undefined) write(`${dir}/node_modules/typescript/index.js`, typescript)
  }

  it("gives Vue's compiler the app's own TypeScript while it has the API (5, 6)", () => {
    installed('six', "module.exports = { version: '6.0.3', sys: { name: 'own' } }")
    expect(registered('six')).toMatchObject({ version: '6.0.3', sys: { name: 'own' } })
  })

  it('gives it the stand-in with TypeScript 7, and where Vue finds none', () => {
    installed('seven', "module.exports = { version: '7.0.2', versionMajorMinor: '7.0' }")
    expect(registered('seven')).toBe(typescriptForVue)
    installed('none')
    expect(registered('none')).toBe(typescriptForVue)
  })

  it('leaves a compiler without registerTS (before Vue 3.3) as it is', () => {
    expect(() => registerTypeScript({}, root)).not.toThrow()
    expect(() => registerTypeScript(undefined, root)).not.toThrow()
  })

  it("is what Vue's own compiler asks for: a type of a package compiles, with TypeScript 7 here", () => {
    const compiler = require('vue/compiler-sfc') as {
      registerTS: (load: () => unknown) => void
      parse: (source: string, options: { filename: string }) => { descriptor: unknown }
      compileScript: (descriptor: unknown, options: { id: string }) => { content: string; deps?: string[] }
    }
    const compile = (source: string) => {
      const { descriptor } = compiler.parse(
        `<script setup lang="ts">\nimport type { Typed } from '${source}'\ndefineProps<Typed>()\n</script>`,
        { filename: at('app/src/Compiled.vue') },
      )
      return compiler.compileScript(descriptor, { id: 'compiled' })
    }
    // Before the first compile: Vue keeps the first TypeScript it loaded
    registerTypeScript(compiler, at('app'))
    const { content, deps } = compile('typed')
    expect(content).toContain('a: { type: Number, required: true }')
    expect(deps).toEqual([at('node_modules/typed/lib/index.d.ts')])
    expect(() => compile('missing')).toThrow('Failed to resolve import source "missing"')
  })
})

describe('vueTypes', () => {
  const resolved = async (plugins: Plugin[]) => {
    const hook = vueTypes().configResolved as { order: string; handler: (config: ResolvedConfig) => Promise<void> }
    expect(hook.order).toBe('post')
    await hook.handler({ plugins, root } as unknown as ResolvedConfig)
  }

  it('registers with the compiler @vitejs/plugin-vue loaded, and does nothing for an app without it', async () => {
    const registerTS = vi.fn<(load: () => unknown) => void>()
    await resolved([{ name: 'vite:css' }])
    await resolved([{ name: 'vite:css' }, { name: 'vite:vue', api: { options: { compiler: { registerTS } } } }])
    expect(registerTS).toHaveBeenCalledTimes(1)
    // Another version of the plugin, without its options: no error
    await resolved([{ name: 'vite:vue' }])
  })
})
