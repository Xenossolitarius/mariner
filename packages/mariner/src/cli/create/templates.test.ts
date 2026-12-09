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
    // No cargo: no useCargo
    for (const framework of ['vue', 'react', 'vanilla'] as const) {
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
    // Nothing touches window or document while it renders
    for (const framework of ['vue', 'react'] as const) {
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
