import { describe, it, expect } from 'vitest'
import { type AppPlan, appFiles, appPackages } from './templates'

const plan = (overrides: Partial<AppPlan> = {}): AppPlan => ({
  name: 'my-app',
  framework: 'vue',
  language: 'ts',
  shared: [],
  cargo: false,
  ssr: false,
  typesPath: '../.mariner/mariner.d.ts',
  versions: { vue: '^3.5.47', vite: 'catalog:', 'mariner-fe': 'workspace:*' },
  golar: true,
  ...overrides,
})

const files = (overrides: Partial<AppPlan> = {}, extra: string[] = []) =>
  Object.fromEntries(appFiles(plan(overrides), extra).map((file) => [file.path, file.content]))

const json = (text: string) => JSON.parse(text) as Record<string, Record<string, string>>

describe('appFiles', () => {
  it.each([
    [
      'vue',
      'ts',
      [
        'package.json',
        'mariner.config.ts',
        'navigator.ts',
        'src/App.vue',
        'tsconfig.json',
        'src/vite-env.d.ts',
        'golar.config.ts',
      ],
    ],
    ['vue', 'js', ['package.json', 'mariner.config.js', 'navigator.js', 'src/App.vue']],
    [
      'react',
      'ts',
      ['package.json', 'mariner.config.ts', 'navigator.ts', 'src/App.tsx', 'tsconfig.json', 'src/vite-env.d.ts'],
    ],
    ['react', 'js', ['package.json', 'mariner.config.js', 'navigator.js', 'src/App.jsx']],
    [
      'preact',
      'ts',
      ['package.json', 'mariner.config.ts', 'navigator.ts', 'src/App.tsx', 'tsconfig.json', 'src/vite-env.d.ts'],
    ],
    ['preact', 'js', ['package.json', 'mariner.config.js', 'navigator.js', 'src/App.jsx']],
    [
      'svelte',
      'ts',
      ['package.json', 'mariner.config.ts', 'navigator.ts', 'src/App.svelte', 'tsconfig.json', 'src/vite-env.d.ts'],
    ],
    ['svelte', 'js', ['package.json', 'mariner.config.js', 'navigator.js', 'src/App.svelte']],
    [
      'solid',
      'ts',
      ['package.json', 'mariner.config.ts', 'navigator.ts', 'src/App.tsx', 'tsconfig.json', 'src/vite-env.d.ts'],
    ],
    ['solid', 'js', ['package.json', 'mariner.config.js', 'navigator.js', 'src/App.jsx']],
    [
      'lit',
      'ts',
      ['package.json', 'mariner.config.ts', 'navigator.ts', 'src/App.ts', 'tsconfig.json', 'src/vite-env.d.ts'],
    ],
    ['lit', 'js', ['package.json', 'mariner.config.js', 'navigator.js', 'src/App.js']],
    [
      'vanilla',
      'ts',
      ['package.json', 'mariner.config.ts', 'navigator.ts', 'src/app.ts', 'tsconfig.json', 'src/vite-env.d.ts'],
    ],
    ['vanilla', 'js', ['package.json', 'mariner.config.js', 'navigator.js', 'src/app.js']],
  ] as const)('%s in %s: %j', (framework, language, expected) => {
    expect(Object.keys(files({ framework, language }))).toEqual(expected)
    // A cargo adds its file, in the app's language
    expect(Object.keys(files({ framework, language, cargo: true }))).toContain(`cargo.${language}`)
  })

  it('every mariner.config uses defineMarinerConfig() with the app name, its plugin and what it shares', () => {
    expect(files({ shared: ['vue', 'pinia'] })['mariner.config.ts']).toBe(
      [
        "import vue from '@vitejs/plugin-vue'",
        "import { defineMarinerConfig } from 'mariner-fe'",
        '',
        "// defineMarinerConfig() keeps the navigator's exports in a build: a plain object would build an empty module",
        'export default defineMarinerConfig({',
        "  mariner: 'my-app',",
        '  plugins: [vue()],',
        "  shared: ['vue', 'pinia'],",
        '})',
        '',
      ].join('\n'),
    )
    expect(files({ framework: 'react', language: 'js' })['mariner.config.js']).toContain('plugins: [react()],')
    const preact = files({ framework: 'preact', shared: ['preact'] })['mariner.config.ts']
    expect(preact).toContain("import preact from '@preact/preset-vite'")
    expect(preact).toContain("  plugins: [preact()],\n  shared: ['preact'],")
    // vite-plugin-svelte has a named export only
    const svelte = files({ framework: 'svelte' })['mariner.config.ts']
    expect(svelte).toContain("import { svelte } from '@sveltejs/vite-plugin-svelte'")
    expect(svelte).toContain('  plugins: [svelte()],')
    // Solid's plugin: hydratable components only with ssr (below)
    const solid = files({ framework: 'solid' })['mariner.config.ts']
    expect(solid).toContain("import solid from '@solidjs/vite-plugin'")
    expect(solid).toContain('  plugins: [solid()],')
    const vanilla = files({ framework: 'vanilla' })['mariner.config.ts']
    expect(vanilla).toContain('export default defineMarinerConfig({')
    expect(vanilla).not.toContain('plugins')
    expect(vanilla).not.toContain('shared')
  })

  it("exports each framework's navigator (contract v2: a title prop, one app per mount)", () => {
    const vue = files()['navigator.ts']
    expect(vue).toContain("import { createVueNavigator } from 'mariner-fe/navigator/vue'")
    expect(vue).toContain("import App from './src/App.vue'")
    // App.vue's props, inferred: Golar (or vue-tsc) reads them, and so does sail generate
    expect(vue).toContain('export const navigator = createVueNavigator(App)')
    expect(vue).not.toContain('createVueNavigator<')
    expect(vue).toContain(`<mariner-island name="my-app"></mariner-island>`)
    expect(vue).toContain("navigator.mount('#my-app', { title: 'Hi' })")
    expect(files({ language: 'js' })['navigator.js']).toContain('export const navigator = createVueNavigator(App)')
    expect(files()['src/App.vue']).toContain('defineProps<{ title?: string }>()')
    expect(files()['src/App.vue']).toContain("<h1>{{ title ?? 'my-app' }}</h1>")
    expect(files({ language: 'js' })['src/App.vue']).toContain('defineProps({ title: String })')

    const react = files({ framework: 'react' })
    expect(react['navigator.ts']).toContain("import { createReactNavigator } from 'mariner-fe/navigator/react'")
    expect(react['navigator.ts']).toContain('export const navigator = createReactNavigator(App)')
    expect(react['src/App.tsx']).toContain("export function App({ title = 'my-app' }: { title?: string }) {")
    expect(files({ framework: 'react', language: 'js' })['src/App.jsx']).toContain(
      "export function App({ title = 'my-app' }) {",
    )

    // Preact's: React's component with its hooks module and the class attribute
    const preact = files({ framework: 'preact' })
    expect(preact['navigator.ts']).toContain("import { createPreactNavigator } from 'mariner-fe/navigator/preact'")
    expect(preact['navigator.ts']).toContain('export const navigator = createPreactNavigator(App)')
    expect(preact['src/App.tsx']).toBe(
      files({ framework: 'react' })
        ['src/App.tsx'].replace("from 'react'", "from 'preact/hooks'")
        .replace('className=', 'class='),
    )
    expect(preact['src/App.tsx']).toContain('<section class="my-app">')
    expect(files({ framework: 'preact', language: 'js' })['navigator.js']).toContain(
      'export const navigator = createPreactNavigator(App)',
    )

    // Svelte's: App.svelte's props, inferred ($props(): sail generate reads them with svelte/compiler)
    const svelte = files({ framework: 'svelte' })
    expect(svelte['navigator.ts']).toContain("import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'")
    expect(svelte['navigator.ts']).toContain("import App from './src/App.svelte'")
    expect(svelte['navigator.ts']).toContain('export const navigator = createSvelteNavigator(App)')
    expect(svelte['src/App.svelte']).toBe(
      [
        '<script lang="ts">',
        "  let { title = 'my-app' }: { title?: string } = $props()",
        '',
        '  let count = $state(0)',
        '</script>',
        '',
        '<section class="my-app">',
        '  <h1>{title}</h1>',
        '  <button type="button" onclick={() => count++}>count is {count}</button>',
        '</section>',
        '',
      ].join('\n'),
    )
    expect(svelte['src/vite-env.d.ts']).toBe(
      '/// <reference types="vite/client" />\n/// <reference types="svelte" />\n',
    )
    expect(files({ framework: 'svelte', language: 'js' })['src/App.svelte']).toContain(
      "<script>\n  let { title = 'my-app' } = $props()",
    )
    expect(JSON.parse(svelte['package.json'])).toMatchObject({
      scripts: { typecheck: 'tsc --noEmit' },
      dependencies: { svelte: expect.any(String) },
      devDependencies: { '@sveltejs/vite-plugin-svelte': expect.any(String), 'mariner-fe': expect.any(String) },
    })

    // Solid's: its props read where they are shown (update() reaches them), its JSX typed by @solidjs/web
    const solid = files({ framework: 'solid' })
    expect(solid['navigator.ts']).toContain("import { createSolidNavigator } from 'mariner-fe/navigator/solid'")
    expect(solid['navigator.ts']).toContain('export const navigator = createSolidNavigator(App)')
    expect(solid['src/App.tsx']).toBe(
      [
        "import { createSignal } from 'solid-js'",
        '',
        'export function App(props: { title?: string }) {',
        '  const [count, setCount] = createSignal(0)',
        '',
        '  return (',
        '    <section class="my-app">',
        "      <h1>{props.title ?? 'my-app'}</h1>",
        '      <button type="button" onClick={() => setCount(count() + 1)}>',
        '        count is {count()}',
        '      </button>',
        '    </section>',
        '  )',
        '}',
        '',
      ].join('\n'),
    )
    expect(files({ framework: 'solid', language: 'js' })['src/App.jsx']).toContain('export function App(props) {')
    expect(JSON.parse(solid['tsconfig.json']).compilerOptions).toMatchObject({
      jsx: 'preserve',
      jsxImportSource: '@solidjs/web',
    })
    expect(JSON.parse(solid['package.json'])).toMatchObject({
      scripts: { typecheck: 'tsc --noEmit' },
      dependencies: { 'solid-js': expect.any(String), '@solidjs/web': expect.any(String) },
      devDependencies: { '@solidjs/vite-plugin': expect.any(String), 'mariner-fe': expect.any(String) },
    })

    // Lit's: its adapter first (Lit's hydration support), a LitElement class the adapter defines, no plugin
    const lit = files({ framework: 'lit' })
    expect(lit['navigator.ts']).toContain("import { createLitNavigator } from 'mariner-fe/navigator/lit'")
    expect(lit['navigator.ts'].indexOf("from 'mariner-fe/navigator/lit'")).toBeLessThan(
      lit['navigator.ts'].indexOf("from './src/App'"),
    )
    expect(lit['navigator.ts']).toContain('export const navigator = createLitNavigator(App)')
    expect(lit['src/App.ts']).toContain('export class App extends LitElement {')
    expect(lit['src/App.ts']).toContain('  declare title: string\n  declare private count: number')
    expect(lit['src/App.ts']).not.toContain('customElements.define(')
    expect(lit['mariner.config.ts']).not.toContain('plugins')
    expect(files({ framework: 'lit', language: 'js' })['src/App.js']).not.toContain('declare')
    expect(JSON.parse(lit['package.json'])).toMatchObject({
      scripts: { typecheck: 'tsc --noEmit' },
      dependencies: { lit: expect.any(String), '@lit-labs/ssr-client': expect.any(String) },
      devDependencies: { 'mariner-fe': expect.any(String) },
    })
    expect(JSON.parse(lit['package.json']).dependencies).not.toHaveProperty('@lit-labs/ssr')

    const vanilla = files({ framework: 'vanilla' })
    expect(vanilla['navigator.ts']).toContain("import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'")
    expect(vanilla['navigator.ts']).toContain('export const navigator = defineNavigator<Props>({')
    expect(vanilla['navigator.ts']).toContain('update: (next) => app.update(next),')
    expect(vanilla['src/app.ts']).toContain('export const render = (target: Element, props: Props) => {')
    expect(files({ framework: 'vanilla', language: 'js' })['navigator.js']).toContain(
      'export const navigator = defineNavigator({',
    )
    expect(files({ framework: 'vanilla', language: 'js' })['src/app.js']).toContain(
      'export const render = (target, props) => {',
    )
  })

  it('uses the cargo in the component, typed in TypeScript', () => {
    const vue = files({ cargo: true })
    expect(vue['src/App.vue']).toContain('<script setup lang="ts">')
    expect(vue['src/App.vue']).toContain('const cargo = useCargo<{ greeting: string; time: string } | null>()')
    expect(vue['src/App.vue']).toContain('<p v-if="cargo">')
    expect(vue['cargo.ts']).toContain('export const cargo = async () => ({')
    expect(files({ language: 'js', cargo: true })['src/App.vue']).toContain('const cargo = useCargo()')
    expect(files({ framework: 'react', cargo: true })['src/App.tsx']).toContain('{cargo && (')
    expect(files({ framework: 'vanilla', language: 'js', cargo: true })['src/app.js']).toContain(
      'const cargo = useCargo()',
    )
    expect(files({ framework: 'preact', cargo: true })['src/App.tsx']).toContain('{cargo && (')
    const svelte = files({ framework: 'svelte', cargo: true })['src/App.svelte']
    expect(svelte).toContain("  import { useCargo } from 'mariner-fe/navigator'")
    expect(svelte).toContain('  const cargo = useCargo<{ greeting: string; time: string } | null>()')
    expect(svelte).toContain('  {#if cargo}\n    <p>{cargo.greeting} at {cargo.time}</p>\n  {/if}')
    expect(files({ framework: 'solid', cargo: true })['src/App.tsx']).toContain('{cargo && (')
    expect(files({ framework: 'lit', cargo: true })['src/App.ts']).toContain(
      '      ${cargo ? html`<p>${cargo.greeting} at ${cargo.time}</p>` : nothing}',
    )
    // No cargo: no useCargo
    for (const framework of ['vue', 'react', 'preact', 'svelte', 'solid', 'lit', 'vanilla'] as const) {
      expect(Object.values(files({ framework })).join('\n')).not.toContain('useCargo')
    }
  })

  it('ssr: true in the config (server rendering); the rest as an app rendered in the browser, ready to hydrate', () => {
    const vue = files({ ssr: true, cargo: true })
    expect(vue['mariner.config.ts']).toContain(
      [
        "  mariner: 'my-app',",
        "  // Server rendering (experimental): sail build also writes its server module, sail dev's preview pages render",
        '  // it on the server and hydrate it, and a backend asks for its HTML (POST /_mariner/render)',
        '  ssr: true,',
        '  plugins: [vue()],',
      ].join('\n'),
    )
    expect(files()['mariner.config.ts']).not.toContain('ssr')
    // Vue reads its cargo in setup already: the same component
    expect(vue['src/App.vue']).toBe(files({ cargo: true })['src/App.vue'])
    expect(vue['navigator.ts']).toBe(files()['navigator.ts'])

    // React reads it while it renders (its server module runs module scope once per process, not per page view)
    const react = files({ framework: 'react', ssr: true, cargo: true })['src/App.tsx']
    expect(react).toContain(
      [
        "export function App({ title = 'my-app' }: { title?: string }) {",
        '  // The data cargo returns (null when it fails): in the navigator, or per request with sail serve',
        '  const cargo = useCargo<{ greeting: string; time: string } | null>()',
        '',
        '  const [count, setCount] = useState(0)',
      ].join('\n'),
    )
    expect(react.indexOf('useCargo<')).toBeGreaterThan(react.indexOf('export function App'))
    expect(files({ framework: 'react', ssr: true })['src/App.tsx']).toBe(files({ framework: 'react' })['src/App.tsx'])
    // Preact's the same way
    const preact = files({ framework: 'preact', ssr: true, cargo: true })
    expect(preact['src/App.tsx'].indexOf('useCargo<')).toBeGreaterThan(
      preact['src/App.tsx'].indexOf('export function App'),
    )
    expect(preact['mariner.config.ts']).toContain('  ssr: true,\n  plugins: [preact()],')
    // Svelte's instance script runs per render, as Vue's setup: the same component
    const svelte = files({ framework: 'svelte', ssr: true, cargo: true })
    expect(svelte['src/App.svelte']).toBe(files({ framework: 'svelte', cargo: true })['src/App.svelte'])
    expect(svelte['mariner.config.ts']).toContain('  ssr: true,\n  plugins: [svelte()],')
    // Solid's as React's, its plugin compiling hydratable components and the server's
    const solid = files({ framework: 'solid', ssr: true, cargo: true })
    expect(solid['src/App.tsx'].indexOf('useCargo<')).toBeGreaterThan(
      solid['src/App.tsx'].indexOf('export function App'),
    )
    expect(solid['mariner.config.ts']).toContain('  ssr: true,\n  plugins: [solid({ ssr: true })],')
    // Lit's reads it as it renders, and has its server renderer
    const lit = files({ framework: 'lit', ssr: true, cargo: true })
    expect(lit['src/App.ts'].indexOf('useCargo<')).toBeGreaterThan(lit['src/App.ts'].indexOf('  render() {'))
    expect(JSON.parse(lit['package.json']).dependencies).toHaveProperty('@lit-labs/ssr')
    // Nothing touches window or document while it renders
    for (const framework of ['vue', 'react', 'preact', 'svelte', 'solid', 'lit'] as const) {
      const code = Object.values(files({ framework, ssr: true, cargo: true })).join('\n')
      expect(code, framework).not.toMatch(/\b(?:window|document)\b/)
    }
  })

  it('a plain app with ssr: its HTML as a string for render, the same nodes built for mount, hydrate attaching', () => {
    const plain = files({ framework: 'vanilla', ssr: true, cargo: true })
    expect(Object.keys(plain)).toEqual([
      'package.json',
      'mariner.config.ts',
      'navigator.ts',
      'src/html.ts',
      'src/app.ts',
      'cargo.ts',
      'tsconfig.json',
      'src/vite-env.d.ts',
    ])
    expect(plain['mariner.config.ts']).toContain('  ssr: true,')
    expect(plain['navigator.ts']).toContain(
      [
        'export const navigator = defineNavigator<Props>({',
        '  // Each mount is one instance of the app: a page may mount it several times',
        '  mount(target, props = {}) {',
        '    const element = resolveTarget(target)',
        '    build(element, props)',
        '    return attach(element)',
        '  },',
        '  // Server rendering (experimental): the HTML for these props, on the server',
        '  render(props = {}) {',
        '    return Promise.resolve({ html: html(props) })',
        '  },',
      ].join('\n'),
    )
    expect(plain['navigator.ts']).toContain('  hydrate(target) {\n    return attach(resolveTarget(target))\n  },')
    // Every value escaped; the cargo read while it renders (its server module runs module scope once per process)
    const html = plain['src/html.ts']
    expect(html).toContain("import { escapeHtml, useCargo } from 'mariner-fe/navigator'")
    expect(html).toContain("`<h1>${escapeHtml(props.title ?? 'my-app')}</h1>`,")
    expect(html).toContain("cargo ? `<p>${escapeHtml(cargo.greeting)} at ${escapeHtml(cargo.time)}</p>` : '',")
    expect(html.indexOf('useCargo<')).toBeGreaterThan(html.indexOf('export const html'))
    expect(html).not.toMatch(/\b(?:window|document)\b/)
    expect(plain['navigator.ts']).not.toMatch(/\b(?:window|document)\b/)
    // The browser builds the nodes the HTML describes (no innerHTML: Trusted Types) and starts on them
    const app = plain['src/app.ts']
    expect(app).toContain('export const build = (target: Element, props: Props) => {')
    expect(app).toContain('export const attach = (target: Element) => {')
    expect(app).not.toContain('innerHTML')
    for (const tag of ['section', 'h1', 'p', 'button']) expect(app).toContain(`document.createElement('${tag}')`)

    // JavaScript, no cargo: no types, no useCargo
    const js = files({ framework: 'vanilla', language: 'js', ssr: true })
    expect(Object.keys(js)).toEqual(['package.json', 'mariner.config.js', 'navigator.js', 'src/html.js', 'src/app.js'])
    expect(js['navigator.js']).toContain('export const navigator = defineNavigator({')
    expect(js['src/html.js']).toContain("import { escapeHtml } from 'mariner-fe/navigator'")
    expect(js['src/html.js']).toContain('export const html = (props) => {')
    expect(js['src/app.js']).toContain("const title = target.querySelector('h1')\n")
    expect(Object.values(js).join('\n')).not.toContain('useCargo')
    // Without --ssr the plain template is as it was
    expect(files({ framework: 'vanilla', ssr: false })['navigator.ts']).not.toContain('hydrate')
  })

  it("writes tsconfig.json as the playground apps have it, with the workspace's types", () => {
    const tsconfig = json(files({ cargo: true })['tsconfig.json']) as unknown as {
      compilerOptions: Record<string, unknown>
      include: string[]
    }
    expect(tsconfig.compilerOptions).toMatchObject({ jsx: 'preserve', strict: true, moduleResolution: 'bundler' })
    expect(tsconfig.include).toEqual([
      'navigator.ts',
      'mariner.config.ts',
      'cargo.ts',
      'src',
      '../.mariner/mariner.d.ts',
    ])
    expect(files()['tsconfig.json']).toContain('"lib": ["ES2020", "DOM", "DOM.Iterable"],')
    expect(json(files({ framework: 'react' })['tsconfig.json']).compilerOptions.jsx).toBe('react-jsx')
    expect(json(files({ framework: 'react' })['tsconfig.json']).compilerOptions.jsxImportSource).toBeUndefined()
    expect(json(files({ framework: 'preact' })['tsconfig.json']).compilerOptions).toMatchObject({
      jsx: 'react-jsx',
      jsxImportSource: 'preact',
    })
  })
})

describe('package.json', () => {
  it('declares the versions planned, sorted, with a typecheck script for TypeScript', () => {
    const packageJson = json(files()['package.json'])
    expect(packageJson).toMatchObject({ name: 'my-app', private: true, type: 'module' })
    expect(packageJson.scripts).toEqual({ typecheck: 'golar tsc --noEmit' })
    expect(packageJson.dependencies).toEqual({ vue: '^3.5.47' })
    expect(Object.keys(packageJson.devDependencies)).toEqual([
      '@golar/vue',
      '@vitejs/plugin-vue',
      'golar',
      'mariner-fe',
      'typescript',
      'vite',
    ])
    expect(packageJson.devDependencies['mariner-fe']).toBe('workspace:*')
    expect(packageJson.devDependencies.vite).toBe('catalog:')
    // A package without a planned version
    expect(packageJson.devDependencies.golar).toBe('latest')
  })

  it('checks Vue with vue-tsc before TypeScript 7, React and vanilla with tsc; JavaScript without', () => {
    expect(json(files({ golar: false })['package.json']).scripts).toEqual({ typecheck: 'vue-tsc --noEmit' })
    expect(Object.keys(files({ golar: false }))).not.toContain('golar.config.ts')
    expect(json(files({ framework: 'react' })['package.json']).scripts).toEqual({ typecheck: 'tsc --noEmit' })
    expect(json(files({ framework: 'preact' })['package.json']).scripts).toEqual({ typecheck: 'tsc --noEmit' })
    expect(json(files({ framework: 'vanilla', language: 'js' })['package.json'])).not.toHaveProperty('scripts')
    expect(json(files({ framework: 'vanilla', language: 'js' })['package.json'])).not.toHaveProperty('dependencies')
  })

  it('shared packages and their peers are dependencies', () => {
    const packageJson = json(
      files({ shared: ['vue', 'pinia'] }, ['vue', 'pinia', 'vue', '@vue/devtools-api'])['package.json'],
    )
    expect(Object.keys(packageJson.dependencies)).toEqual(['@vue/devtools-api', 'pinia', 'vue'])
  })
})

describe('appPackages', () => {
  it("lists each kind's packages", () => {
    expect(appPackages({ framework: 'react', language: 'ts', golar: true })).toEqual({
      dependencies: ['react', 'react-dom'],
      devDependencies: ['@types/react', '@types/react-dom', '@vitejs/plugin-react', 'mariner-fe', 'typescript', 'vite'],
    })
    // Preact's preset and its Babel peer; its server renderer only for an app rendered on the server
    expect(appPackages({ framework: 'preact', language: 'ts', golar: true })).toEqual({
      dependencies: ['preact'],
      devDependencies: ['@babel/core', '@preact/preset-vite', 'mariner-fe', 'typescript', 'vite'],
    })
    expect(appPackages({ framework: 'preact', language: 'js', golar: true, ssr: true }).dependencies).toEqual([
      'preact',
      'preact-render-to-string',
    ])
    expect(appPackages({ framework: 'vanilla', language: 'js', golar: true })).toEqual({
      dependencies: [],
      devDependencies: ['mariner-fe', 'vite'],
    })
    // A package the app already has as a devDependency stays one
    expect(
      appPackages({ framework: 'vanilla', language: 'ts', golar: true }, ['typescript', 'lit']).dependencies,
    ).toEqual(['lit'])
  })
})
