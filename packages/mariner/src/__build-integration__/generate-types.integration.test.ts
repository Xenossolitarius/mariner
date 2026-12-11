import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { generateTypes } from '../server/generate-types/generate-types'
import { generateMarinerTypeFile } from '../server/generate-types/combine'
import { getMarinerSetup } from '../setup'
import type { ServerOptions } from '../server/options'
import type { MarinerProject } from '../setup'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { installedTool } from '../server/generate-types/emitter'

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
    // package types stay as imports: bundling them would pull in all of vue/pinia/react (hundreds of KB). The
    // playground's own declarations are ~6 KB (Harbor's cart beacon and its types, six Harbor apps' blocks)
    expect(content.length).toBeLessThan(8000)
    expect(content).not.toContain('node_modules')
    expect(content).not.toMatch(/declare module '(vue|pinia|react|react-dom|vue-router|react-router)'/)
    expect(content).toContain('import("mariner-fe/lighthouse").Beacon<')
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

describe('.svelte props: the svelte/compiler sidecars', () => {
  // An app of its own: svelte, TypeScript and mariner-fe (built) linked from the package's installs
  const root = path.join(monorepoRoot, '.mariner-test-svelte-types')
  const app = path.join(root, 'svelte-app')
  const packageDir = path.join(monorepoRoot, 'packages/mariner')
  const write = async (file: string, content: string) => {
    await fs.mkdir(path.dirname(path.join(app, file)), { recursive: true })
    await fs.writeFile(path.join(app, file), content)
  }
  let content = ''
  let choice: Awaited<ReturnType<typeof generateTypes>>

  beforeAll(async () => {
    await fs.rm(root, { recursive: true, force: true })
    await write('package.json', JSON.stringify({ name: 'svelte-app', private: true, type: 'module' }))
    await write('mariner.config.js', "export default { mariner: 'svelte-app' }\n")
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
          types: ['svelte'],
        },
        include: ['navigator.ts', 'src/**/*.ts'],
      }),
    )
    await write('src/theme.ts', "export type Theme = 'light' | 'dark'\n")
    await write(
      'src/Card.svelte',
      "<script module lang=\"ts\">\n  export type Size = 'sm' | 'lg'\n</script>\n<script lang=\"ts\">\n  import type { Theme } from './theme'\n  import Badge from './Badge.svelte'\n  interface Props { title: string; theme?: Theme; size?: Size }\n  let { title, theme = 'light' }: Props = $props()\n</script>\n<p class={theme}>{title}</p><Badge />\n",
    )
    await write('src/Badge.svelte', '<b>new</b>\n')
    await write('src/Loose.svelte', '<script>\n  let { anything } = $props()\n</script>\n<p>{anything}</p>\n')
    await write(
      'navigator.ts',
      [
        "import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'",
        "import Card from './src/Card.svelte'",
        "import Badge from './src/Badge.svelte'",
        "import Loose from './src/Loose.svelte'",
        'export const navigator = createSvelteNavigator(Card)',
        'export const badge = createSvelteNavigator(Badge)',
        'export const loose = createSvelteNavigator(Loose)',
        '',
      ].join('\n'),
    )
    const modules = path.join(app, 'node_modules')
    await fs.mkdir(modules)
    for (const name of ['svelte', 'typescript']) {
      await fs.symlink(path.join(packageDir, 'node_modules', name), path.join(modules, name), 'junction')
    }
    await fs.symlink(packageDir, path.join(modules, 'mariner-fe'), 'junction')
    const project = {
      mariner: 'svelte-app',
      root: app,
      navigator: 'navigator.ts',
      isJs: false,
      isValid: true,
    } as MarinerProject
    const options = { ...makeServerOptions([project]), typesDir: path.join(root, 'types') }
    choice = await generateTypes(options, project)
    content = await fs.readFile(path.join(root, 'types/svelte-app/index.d.ts'), 'utf-8')
  }, 120000)

  afterAll(() => fs.rm(root, { recursive: true, force: true }))

  it('is the tool', () => {
    expect(choice).toEqual({ tool: 'svelte-compiler' })
  })

  it("types each navigator's props from its component's $props(): the type, none, any", () => {
    expect(content).toContain("type Theme = 'light' | 'dark';")
    expect(content).toContain("type Size = 'sm' | 'lg';")
    expect(content).toMatch(/interface Props \{\s+title: string;\s+theme\?: Theme;\s+size\?: Size;\s+\}/)
    expect(content).toMatch(/navigator: import\("mariner-fe\/navigator"\)\.Navigator<Props>/)
    expect(content).toContain('badge: import("mariner-fe/navigator").Navigator<Record<string, never>>')
    expect(content).toContain('loose: import("mariner-fe/navigator").Navigator<Record<string, any>>')
  })

  it("writes nothing next to the app's sources", async () => {
    expect((await fs.readdir(path.join(app, 'src'))).sort()).toEqual([
      'Badge.svelte',
      'Card.svelte',
      'Loose.svelte',
      'theme.ts',
    ])
  })
})

describe("Solid props: the component's props through TypeScript (JSX kept, typed by @solidjs/web)", () => {
  // An app of its own: solid-js, @solidjs/web, TypeScript and mariner-fe (built) linked from the package's installs
  const root = path.join(monorepoRoot, '.mariner-test-solid-types')
  const app = path.join(root, 'solid-app')
  const packageDir = path.join(monorepoRoot, 'packages/mariner')
  const write = async (file: string, content: string) => {
    await fs.mkdir(path.dirname(path.join(app, file)), { recursive: true })
    await fs.writeFile(path.join(app, file), content)
  }
  let content = ''

  beforeAll(async () => {
    await fs.rm(root, { recursive: true, force: true })
    await write('package.json', JSON.stringify({ name: 'solid-app', private: true, type: 'module' }))
    await write('mariner.config.js', "export default { mariner: 'solid-app' }\n")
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
          jsx: 'preserve',
          jsxImportSource: '@solidjs/web',
        },
        include: ['navigator.ts', 'src'],
      }),
    )
    await write('src/theme.ts', "export type Theme = 'light' | 'dark'\n")
    await write(
      'src/Card.tsx',
      [
        "import { createSignal } from 'solid-js'",
        "import type { Theme } from './theme'",
        '',
        'export function Card(props: { title: string; theme?: Theme }) {',
        '  const [count, setCount] = createSignal(0)',
        '  return (',
        "    <p class={props.theme ?? 'light'} onClick={() => setCount(count() + 1)}>",
        '      {props.title} {count()}',
        '    </p>',
        '  )',
        '}',
        '',
      ].join('\n'),
    )
    await write(
      'navigator.ts',
      [
        "import { createSolidNavigator } from 'mariner-fe/navigator/solid'",
        "import { Card } from './src/Card'",
        'export const navigator = createSolidNavigator(Card)',
        '',
      ].join('\n'),
    )
    const modules = path.join(app, 'node_modules')
    await fs.mkdir(path.join(modules, '@solidjs'), { recursive: true })
    for (const name of ['solid-js', '@solidjs/web', 'typescript']) {
      await fs.symlink(
        await fs.realpath(path.join(packageDir, 'node_modules', name)),
        path.join(modules, name),
        'junction',
      )
    }
    await fs.symlink(packageDir, path.join(modules, 'mariner-fe'), 'junction')
    const project = {
      mariner: 'solid-app',
      root: app,
      navigator: 'navigator.ts',
      isJs: false,
      isValid: true,
    } as MarinerProject
    const options = { ...makeServerOptions([project]), typesDir: path.join(root, 'types') }
    await generateTypes(options, project)
    content = await fs.readFile(path.join(root, 'types/solid-app/index.d.ts'), 'utf-8')
  }, 120000)

  afterAll(() => fs.rm(root, { recursive: true, force: true }))

  it("types the navigator's props from its component's (the adapter's types, which it re-exports)", () => {
    expect(content).toContain("type Theme = 'light' | 'dark';")
    expect(content).toMatch(
      /navigator: import\("mariner-fe\/navigator\/solid"\)\.Navigator<\{\s*title: string;\s*theme\?: Theme;\s*\}>/,
    )
  })
})

describe("Lit props: the element's reactive properties (`static properties`) through TypeScript", () => {
  // An app of its own: lit, @lit-labs/ssr-client, TypeScript and mariner-fe (built) linked from the package's installs
  const root = path.join(monorepoRoot, '.mariner-test-lit-types')
  const app = path.join(root, 'lit-app')
  const packageDir = path.join(monorepoRoot, 'packages/mariner')
  const write = async (file: string, content: string) => {
    await fs.mkdir(path.dirname(path.join(app, file)), { recursive: true })
    await fs.writeFile(path.join(app, file), content)
  }
  let content = ''

  beforeAll(async () => {
    await fs.rm(root, { recursive: true, force: true })
    await write('package.json', JSON.stringify({ name: 'lit-app', private: true, type: 'module' }))
    await write('mariner.config.js', "export default { mariner: 'lit-app' }\n")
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
          useDefineForClassFields: false,
        },
        include: ['navigator.ts', 'src'],
      }),
    )
    await write('src/theme.ts', "export type Theme = 'light' | 'dark'\n")
    await write(
      'src/Card.ts',
      [
        "import { html, LitElement } from 'lit'",
        "import type { Theme } from './theme'",
        '',
        'export class Card extends LitElement {',
        '  static properties = { title: {}, theme: {}, count: { state: true } }',
        '  declare title: string',
        '  declare theme: Theme',
        '  declare private count: number',
        '',
        '  render() {',
        '    return html`<p class=${this.theme}>${this.title} ${this.count}</p>`',
        '  }',
        '}',
        '',
      ].join('\n'),
    )
    await write(
      'navigator.ts',
      [
        "import { createLitNavigator } from 'mariner-fe/navigator/lit'",
        "import { Card } from './src/Card'",
        'export const navigator = createLitNavigator(Card)',
        '',
      ].join('\n'),
    )
    const modules = path.join(app, 'node_modules')
    await fs.mkdir(path.join(modules, '@lit-labs'), { recursive: true })
    for (const name of ['lit', '@lit-labs/ssr-client', 'typescript']) {
      await fs.symlink(
        await fs.realpath(path.join(packageDir, 'node_modules', name)),
        path.join(modules, name),
        'junction',
      )
    }
    await fs.symlink(packageDir, path.join(modules, 'mariner-fe'), 'junction')
    const project = {
      mariner: 'lit-app',
      root: app,
      navigator: 'navigator.ts',
      isJs: false,
      isValid: true,
    } as MarinerProject
    const options = { ...makeServerOptions([project]), typesDir: path.join(root, 'types') }
    await generateTypes(options, project)
    content = await fs.readFile(path.join(root, 'types/lit-app/index.d.ts'), 'utf-8')
  }, 120000)

  afterAll(() => fs.rm(root, { recursive: true, force: true }))

  it("types the navigator's props from its element's reactive properties (each property's type), its state left out", () => {
    expect(content).toContain("type Theme = 'light' | 'dark';")
    // Each property's own type (`LitProps` maps over the keys: a mapped type over the declarations' keys with `as`
    // made TypeScript's declaration emit print `{}`, the type of the entry in `static properties`)
    expect(content).toMatch(
      /navigator: import\("mariner-fe\/navigator\/lit"\)\.Navigator<\{\s*theme\?: Theme \| undefined;\s*title\?: string \| undefined;\s*\}>/,
    )
    expect(content).not.toContain('count')
  })
})

describe("an app's declare global (Lighthouse's MarinerState and MarinerEvents) reaches .mariner/mariner.d.ts", () => {
  // Two apps of their own (playground app1's install linked in): plain TypeScript, and Vue through Golar. Each
  // defines a beacon and declares it, and an event, in a module whose types the navigator never names: global-ts
  // by its value's type, global-vue as `typeof cart` (the beacon with its actions)
  const root = path.join(monorepoRoot, '.mariner-test-global')
  let combined = ''

  const cart = (app: string, declared: string) =>
    [
      "import { defineBeacon } from 'mariner-fe/lighthouse'",
      "import type { Item } from './item'",
      '',
      `export const cart = defineBeacon('${app}-cart', {`,
      '  initial: { items: [] as Item[] },',
      `  owner: '${app}',`,
      '  actions: { add: (current, item: Item) => ({ items: [...current.items, item] }) },',
      '})',
      '',
      'declare global {',
      '  interface MarinerState {',
      `    '${app}-cart': ${declared}`,
      '  }',
      '  interface MarinerEvents {',
      `    '${app}:add': Item`,
      '  }',
      '}',
      '',
      'export const startCart = () => cart.get()',
      '',
    ].join('\n')

  const writeApp = async (app: string, declared: string, files: Record<string, string>) => {
    const dir = path.join(root, app)
    for (const [file, content] of Object.entries({
      'package.json': JSON.stringify({ name: app, private: true, type: 'module' }),
      'mariner.config.js': `export default { mariner: '${app}' }\n`,
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          jsx: 'preserve',
        },
        include: ['navigator.ts', 'src/**/*.ts', 'src/**/*.vue'],
      }),
      'src/item.ts': 'export type Item = { id: number; name: string }\n',
      'src/cart.ts': cart(app, declared),
      ...files,
    })) {
      await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true })
      await fs.writeFile(path.join(dir, file), content)
    }
    await fs.symlink(
      path.join(monorepoRoot, 'playground/app1/node_modules'),
      path.join(dir, 'node_modules'),
      'junction',
    )
    return { mariner: app, root: dir, navigator: 'navigator.ts', isJs: false, isValid: true } as MarinerProject
  }

  beforeAll(async () => {
    await fs.rm(root, { recursive: true, force: true })
    const plain = await writeApp('global-ts', '{ items: Item[] }', {
      'navigator.ts': [
        "import { defineNavigator } from 'mariner-fe/navigator'",
        "import { startCart } from './src/cart'",
        'export const navigator = defineNavigator<{ title?: string }>({',
        '  mount: () => {',
        '    startCart()',
        '    return { update: () => {}, unmount: () => {} }',
        '  },',
        '})',
        '',
      ].join('\n'),
    })
    const vue = await writeApp('global-vue', 'typeof cart', {
      'golar.config.ts':
        "import { defineConfig } from 'golar/unstable'\nimport '@golar/vue'\nexport default defineConfig({})\n",
      'src/App.vue':
        '<script setup lang="ts">\nimport { startCart } from \'./cart\'\ndefineProps<{ title?: string }>()\nstartCart()\n</script>\n<template><p>cart</p></template>\n',
      'navigator.ts': [
        "import { createVueNavigator } from 'mariner-fe/navigator/vue'",
        "import App from './src/App.vue'",
        "import './src/cart'",
        'export const navigator = createVueNavigator(App)',
        '',
      ].join('\n'),
    })
    // For the check of the combined file: its `import("mariner-fe/lighthouse")` resolves from the workspace
    await fs.symlink(
      path.join(monorepoRoot, 'playground/app1/node_modules'),
      path.join(root, 'node_modules'),
      'junction',
    )
    const cwd = process.cwd()
    process.chdir(root)
    try {
      const options = makeServerOptions([plain, vue])
      expect(await generateTypes(options, plain)).toEqual({ tool: 'typescript' })
      expect((await generateTypes(options, vue))?.tool).toBe('golar')
      await generateMarinerTypeFile(() => {})
    } finally {
      process.chdir(cwd)
    }
    combined = await fs.readFile(path.join(root, '.mariner/mariner.d.ts'), 'utf-8')
  }, 120000)

  afterAll(() => fs.rm(root, { recursive: true, force: true }))

  it("keeps each global block in its app's module block, with the types it names", () => {
    for (const app of ['global-ts', 'global-vue']) {
      const start = combined.indexOf(`declare module 'navigator:${app}'`)
      const block = combined.slice(start, combined.indexOf('\n}', start))
      expect(block).toMatch(/\bglobal \{/)
      expect(block).toContain(`'${app}:add': Item;`)
      expect(block).toMatch(/type Item = \{/)
    }
    const block = (app: string) => combined.slice(combined.indexOf(`declare module 'navigator:${app}'`))
    expect(block('global-ts')).toContain(`'global-ts-cart': {`)
    // The beacon's type, which the global names: its value and its actions
    expect(block('global-vue')).toContain(`'global-vue-cart': typeof cart;`)
    expect(block('global-vue')).toMatch(/const cart: import\("mariner-fe\/lighthouse"\)\.Beacon<\{/)
  })

  it('TypeScript sees the beacons (their values and actions) and events in the global interfaces', async () => {
    const tool = installedTool('typescript', monorepoRoot, 'tsc')!
    await fs.writeFile(
      path.join(root, 'use.ts'),
      [
        "import { lighthouse, type ValueOf } from 'mariner-fe/lighthouse'",
        "const cart: MarinerState['global-ts-cart'] = { items: [{ id: 1, name: 'a' }] }",
        "const added: MarinerEvents['global-vue:add'] = { id: 2, name: 'b' }",
        "const items: ValueOf<MarinerState['global-vue-cart']> = { items: [added] }",
        "const ran: boolean = lighthouse('global-vue-cart').add(added)",
        "lighthouse('global-ts-cart').set(cart)",
        '// @ts-expect-error: a number is not an item',
        "const wrong: ValueOf<MarinerState['global-vue-cart']> = { items: [1] }",
        '// @ts-expect-error: the beacon declared by its value has no actions',
        "lighthouse('global-ts-cart').add(added)",
        'export { added, cart, items, ran, wrong }',
        'declare global {',
        '  interface MarinerState {}',
        '  interface MarinerEvents {}',
        '}',
        '',
      ].join('\n'),
    )
    await fs.writeFile(
      path.join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          module: 'ESNext',
          moduleResolution: 'bundler',
          types: [],
        },
        files: ['.mariner/mariner.d.ts', 'use.ts'],
      }),
    )
    const run = spawnSync(process.execPath, [tool.bin!, '-p', root, '--pretty', 'false'], { encoding: 'utf8' })
    expect(`${run.stdout}${run.stderr}`).toBe('')
    expect(run.status).toBe(0)
  })
})
