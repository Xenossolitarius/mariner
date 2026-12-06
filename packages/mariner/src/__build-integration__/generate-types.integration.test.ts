import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { generateTypes } from '../server/generate-types/generate-types'
import { generateMarinerTypeFile } from '../server/generate-types/combine'
import { getMarinerSetup } from '../setup'
import type { ServerOptions } from '../server/options'
import type { MarinerProject } from '../setup'
import fs from 'node:fs/promises'
import path from 'node:path'

// Calls generateTypes directly (bypasses WorkerPool which needs built .mjs workers).
// Requires mariner-fe to be built first (pnpm --filter mariner-fe build).
// Uses a temp directory so the real .mariner/ is never touched.

const monorepoRoot = path.resolve(__dirname, '../../../..')
const testRoot = path.join(monorepoRoot, '.mariner-test-gen')
const marinerDir = path.join(testRoot, '.mariner')
let originalCwd: string

let tsProjects: MarinerProject[]
let serverOptions: ServerOptions

function makeServerOptions(projects: MarinerProject[]): ServerOptions {
  return {
    setup: { projects, global: { fleet: null } },
    projects,
    env: { command: 'build', mode: 'production' },
  } as ServerOptions
}

beforeAll(async () => {
  originalCwd = process.cwd()
  // chdir to monorepo root for project discovery
  process.chdir(monorepoRoot)

  const setup = await getMarinerSetup({ command: 'build', mode: 'production' })
  const allProjects = setup.projects.filter((p) => p.isValid)
  tsProjects = allProjects.filter((p) => !p.isJs)
  serverOptions = makeServerOptions(allProjects)

  // Now chdir to testRoot so generateTypes writes to testRoot/.mariner/ instead of monorepoRoot/.mariner/
  await fs.rm(testRoot, { recursive: true, force: true }).catch(() => {})
  await fs.mkdir(testRoot, { recursive: true })
  process.chdir(testRoot)

  for (const project of tsProjects) {
    await generateTypes(serverOptions, project)
  }

  await generateMarinerTypeFile()
}, 120000)

afterAll(async () => {
  process.chdir(originalCwd)
  await fs.rm(testRoot, { recursive: true, force: true }).catch(() => {})
})

describe('generate-types integration', () => {
  it('produces .mariner/mariner.d.ts', async () => {
    const stat = await fs.stat(path.join(marinerDir, 'mariner.d.ts'))
    expect(stat.isFile()).toBe(true)
  })

  it('contains declare module blocks for TS navigators', async () => {
    const content = await fs.readFile(path.join(marinerDir, 'mariner.d.ts'), 'utf-8')
    expect(content).toContain("declare module 'navigator:app1'")
  })

  it('does not contain JS-only apps', async () => {
    const content = await fs.readFile(path.join(marinerDir, 'mariner.d.ts'), 'utf-8')
    expect(content).not.toContain("declare module 'navigator:js-test'")
  })

  it('inner content is indented and declare keywords are stripped', async () => {
    const content = await fs.readFile(path.join(marinerDir, 'mariner.d.ts'), 'utf-8')
    expect(content).toMatch(/^ {2}\S/m)
    expect(content).not.toMatch(/^ {2}declare /m)
  })

  it('cleans up individual app type folders after combining', async () => {
    const entries = await fs.readdir(marinerDir, { withFileTypes: true })
    const dirs = entries.filter((e) => e.isDirectory())
    expect(dirs.length).toBe(0)
  })

  it('mariner.d.ts has actual type content', async () => {
    const content = await fs.readFile(path.join(marinerDir, 'mariner.d.ts'), 'utf-8')
    expect(content.length).toBeGreaterThan(100)
  })

  it('keeps inferred types from packages (shared: pinia store)', async () => {
    const content = await fs.readFile(path.join(marinerDir, 'mariner.d.ts'), 'utf-8')
    expect(content).toContain("declare module 'navigator:shared'")
    expect(content).toContain('export const pinia: import("pinia").Pinia;')
    expect(content).toMatch(/export const useCounter: import\("pinia"\)\.StoreDefinition<"counter"/)
  })

  it('includes re-exported navigators (lazy)', async () => {
    const content = await fs.readFile(path.join(marinerDir, 'mariner.d.ts'), 'utf-8')
    expect(content).toContain("declare module 'navigator:lazy'")
    expect(content).toContain('export const lazy: () => void;')
  })

  it(".vue props come through: Golar's declarations on TypeScript 7 (app1 has no explicit generic)", async () => {
    const content = await fs.readFile(path.join(marinerDir, 'mariner.d.ts'), 'utf-8')
    // app1: App.vue's defineProps<{ title?: string }>()
    expect(content).toContain(
      'export const navigator: import("mariner-fe/navigator").Navigator<{\n    readonly title?: string;\n  }>;',
    )
    // tailwind-vue and app2: no props (they were Navigator<any> and AnyProps through the shim)
    const block = (app: string) =>
      /declare module 'navigator:[^']+' \{[\s\S]*?\n\}/g.exec(
        content.slice(content.indexOf(`'navigator:${app}'`) - 15),
      )![0]
    expect(block('tailwind-vue')).toContain('Navigator<{}>')
    expect(block('app2')).toContain('Navigator<{}>')
    expect(content).not.toContain('Navigator<any>')
  })

  it('inlines nothing from node_modules', async () => {
    const content = await fs.readFile(path.join(marinerDir, 'mariner.d.ts'), 'utf-8')
    // package types stay as imports: bundling them would pull in all of vue/pinia/react
    expect(content.length).toBeLessThan(5000)
  })
})

describe('.vue props without a Vue-aware emitter: the compiler-sfc fallback', () => {
  // An app of its own (playground app1's install linked in, no golar.config.ts): every form of props
  const root = path.join(monorepoRoot, '.mariner-test-sfc')
  const app = path.join(root, 'sfc-app')
  const write = async (file: string, content: string) => {
    await fs.mkdir(path.dirname(path.join(app, file)), { recursive: true })
    await fs.writeFile(path.join(app, file), content)
  }
  let content = ''
  let choice: Awaited<ReturnType<typeof generateTypes>>

  beforeAll(async () => {
    await fs.rm(root, { recursive: true, force: true })
    await write('package.json', JSON.stringify({ name: 'sfc-app', private: true, type: 'module' }))
    await write('mariner.config.js', "export default { mariner: 'sfc-app' }\n")
    await write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          strict: true,
          skipLibCheck: true,
          noEmit: true,
        },
        include: ['navigator.ts', 'src/**/*.ts', 'shims.d.ts'],
      }),
    )
    await write('shims.d.ts', "declare module '*.vue'\n")
    await write('src/theme.ts', "export type Theme = 'light' | 'dark'\n")
    await write(
      'src/Setup.vue',
      "<script setup lang=\"ts\">\nimport type { Theme } from './theme'\ninterface Props { label: string; theme?: Theme }\nwithDefaults(defineProps<Props>(), { theme: 'light' })\n</script>\n<template><div>{{ label }}</div></template>\n",
    )
    await write(
      'src/Runtime.vue',
      '<script setup>\ndefineProps({ count: { type: Number, required: true }, title: String })\n</script>\n',
    )
    await write(
      'src/Options.vue',
      "<script lang=\"ts\">\nimport { defineComponent, type PropType } from 'vue'\nimport type { Theme } from './theme'\nexport default defineComponent({ props: { theme: { type: String as PropType<Theme>, required: true } } })\n</script>\n",
    )
    await write('src/Plain.vue', '<template><p>no props</p></template>\n')
    await write(
      'navigator.ts',
      [
        "import { createVueNavigator } from 'mariner-fe/navigator/vue'",
        "import Setup from './src/Setup.vue'",
        "import Runtime from './src/Runtime.vue'",
        "import Options from './src/Options.vue'",
        "import Plain from './src/Plain.vue'",
        'export const navigator = createVueNavigator(Setup)',
        'export const runtime = createVueNavigator(Runtime)',
        'export const options = createVueNavigator(Options)',
        'export const plain = createVueNavigator(Plain)',
        '',
      ].join('\n'),
    )
    await fs.symlink(
      path.join(monorepoRoot, 'playground/app1/node_modules'),
      path.join(app, 'node_modules'),
      'junction',
    )
    const project = {
      mariner: 'sfc-app',
      root: app,
      navigator: 'navigator.ts',
      isJs: false,
      isValid: true,
    } as MarinerProject
    const options = { ...makeServerOptions([project]), typesDir: path.join(root, 'types') }
    choice = await generateTypes(options, project)
    content = await fs.readFile(path.join(root, 'types/sfc-app/index.d.ts'), 'utf-8')
  }, 120000)

  afterAll(() => fs.rm(root, { recursive: true, force: true }))

  it('is chosen, with a note naming what to install, when Golar has no config', () => {
    expect(choice).toEqual({
      tool: 'compiler-sfc',
      note: ".vue props read with @vue/compiler-sfc (add a golar.config.ts importing @golar/vue for Vue's own declarations)",
    })
  })

  it('reads defineProps<T>() with withDefaults, runtime props and the Options API, imported types inlined', () => {
    expect(content).toContain("type Theme = 'light' | 'dark';")
    expect(content).toMatch(
      /navigator: import\("mariner-fe\/navigator\/vue"\)\.Navigator<\{\s+readonly label: string;\s+readonly theme\?: Theme;\s+\}>/,
    )
    expect(content).toMatch(
      /runtime: [^;]*Navigator<\{\s+readonly count: number;\s+readonly title\?: string \| undefined;\s+\}>/,
    )
    expect(content).toMatch(/options: [^;]*Navigator<\{\s+readonly theme: Theme;\s+\}>/)
    expect(content).toMatch(/plain: [^;]*Navigator<\{\}>/)
  })

  it("writes nothing next to the app's sources", async () => {
    expect((await fs.readdir(path.join(app, 'src'))).sort()).toEqual([
      'Options.vue',
      'Plain.vue',
      'Runtime.vue',
      'Setup.vue',
      'theme.ts',
    ])
  })
})
