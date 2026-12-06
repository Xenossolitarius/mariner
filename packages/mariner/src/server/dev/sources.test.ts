import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { declarationSources, resolveSource } from './sources'

const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-sources-')))
const write = (file: string, content = '') => {
  const full = path.join(root, file)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
  return full
}

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

describe('resolveSource', () => {
  it('finds the file a relative import names: as written, by extension, or a folder index', () => {
    const props = write('a/src/props.ts')
    const index = write('a/src/lib/index.tsx')
    const plain = write('a/src/plain.js')
    const from = path.join(root, 'a/navigator.ts')

    expect(resolveSource(from, './src/props')).toBe(props)
    // A .js specifier names the TypeScript file (as TypeScript resolves it)
    expect(resolveSource(from, './src/props.js')).toBe(props)
    expect(resolveSource(from, './src/lib')).toBe(index)
    expect(resolveSource(from, './src/plain.js')).toBe(plain)
    expect(resolveSource(from, './src/missing')).toBeUndefined()
  })
})

describe('declarationSources', () => {
  it("follows the navigator's relative imports, however written, to the script files and components they name", () => {
    const navigator = write(
      'b/navigator.ts',
      [
        "import { createVueNavigator } from 'mariner-fe/navigator/vue'",
        "import { pinia } from 'navigator:shared'",
        "import type {\n  Props,\n} from './src/props'",
        "import App from './src/App.vue'",
        "import './src/style.css'",
        "import './src/setup'",
        "export * from './src/reexported'",
        "export { helper } from './src/helper.js'",
        "export type Lazy = typeof import('./src/lazy')",
        "import { alias } from '@/aliased'",
      ].join('\n'),
    )
    write('b/src/props.ts', "import type { Base } from '../shared/base'\nexport type Props = Base")
    write('b/shared/base.ts', "import type { Props } from '../src/props'\nexport type Base = { title?: string }")
    // A component's own imports are followed too (its props may name them)
    write(
      'b/src/App.vue',
      "<script setup lang=\"ts\">\nimport Child from './Child.vue'\nimport type { Theme } from './theme'\n</script>",
    )
    write('b/src/Child.vue', '<template />')
    write('b/src/theme.ts')
    write('b/src/style.css', '')
    write('b/src/setup.ts')
    write('b/src/reexported.mts')
    write('b/src/helper.ts')
    write('b/src/lazy.tsx')
    write('b/src/unrelated.ts')

    const files = declarationSources(navigator).map((file) => path.relative(path.join(root, 'b'), file))
    expect(files.sort()).toEqual(
      [
        'navigator.ts',
        'shared/base.ts',
        'src/App.vue',
        'src/Child.vue',
        'src/theme.ts',
        'src/helper.ts',
        'src/lazy.tsx',
        'src/props.ts',
        'src/reexported.mts',
        'src/setup.ts',
      ].sort(),
    )
  })

  it('stops at the limit; a navigator it cannot read is the navigator alone', () => {
    const chain = Array.from({ length: 5 }, (_, i) => write(`c/f${i}.ts`, `export * from './f${i + 1}'`))
    expect(declarationSources(chain[0], 3)).toHaveLength(3)
    expect(declarationSources(path.join(root, 'nope/navigator.ts'))).toEqual([path.join(root, 'nope/navigator.ts')])
  })
})
