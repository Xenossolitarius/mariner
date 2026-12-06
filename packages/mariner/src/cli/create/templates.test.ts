import { describe, it, expect } from 'vitest'
import { type AppPlan, appFiles, appPackages } from './templates'

const plan = (overrides: Partial<AppPlan> = {}): AppPlan => ({
  name: 'my-app',
  framework: 'vue',
  language: 'ts',
  shared: [],
  cargo: false,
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
