import type { Framework, Language } from './answers'

/*
 * The files of a new app, per framework and language: TypeScript strings bundled into the CLI (nothing is
 * read from disk). They follow the playground apps (app1: Vue, app3: React, js-test: plain JavaScript)
 * and the repository's style (oxfmt: single quotes, no semicolons), trimmed to what an app needs.
 */

export type AppPlan = {
  name: string
  framework: Framework
  language: Language
  /** Packages shared by URL (`shared` in mariner.config) */
  shared: string[]
  cargo: boolean
  /** From the app's folder to the workspace's `.mariner/mariner.d.ts`, which TypeScript apps include */
  typesPath: string
  /** Package → the range package.json declares: every package `appPackages` lists */
  versions: Record<string, string>
  /** Vue apps type-check with Golar on TypeScript 7 (vue-tsc needs the JS API TypeScript 7 removed), else vue-tsc */
  golar: boolean
}

export type TemplateFile = { path: string; content: string }

/** The packages an app of this kind declares; `extra` (shared packages and their peers) are dependencies too */
export const appPackages = (
  plan: Pick<AppPlan, 'framework' | 'language' | 'golar'>,
  extra: string[] = [],
): { dependencies: string[]; devDependencies: string[] } => {
  const ts = plan.language === 'ts'
  const runtime = { vue: ['vue'], react: ['react', 'react-dom'], vanilla: [] }[plan.framework]
  const tooling = {
    vue: ['@vitejs/plugin-vue', ...(ts ? (plan.golar ? ['golar', '@golar/vue'] : ['vue-tsc']) : [])],
    react: ['@vitejs/plugin-react', ...(ts ? ['@types/react', '@types/react-dom'] : [])],
    vanilla: [],
  }[plan.framework]
  const devDependencies = ['mariner-fe', 'vite', ...tooling, ...(ts ? ['typescript'] : [])]
  const dependencies = [...new Set([...runtime, ...extra])].filter((name) => !devDependencies.includes(name))
  return { dependencies: dependencies.sort(), devDependencies: devDependencies.sort() }
}

const sorted = (names: string[], versions: Record<string, string>) =>
  Object.fromEntries(names.map((name) => [name, versions[name] ?? 'latest']))

const packageJson = (plan: AppPlan, extra: string[]) => {
  const { dependencies, devDependencies } = appPackages(plan, extra)
  const typecheck =
    plan.language === 'ts'
      ? plan.framework === 'vue'
        ? plan.golar
          ? 'golar tsc --noEmit'
          : 'vue-tsc --noEmit'
        : 'tsc --noEmit'
      : undefined
  return `${JSON.stringify(
    {
      name: plan.name,
      private: true,
      version: '0.0.0',
      type: 'module',
      ...(typecheck && { scripts: { typecheck } }),
      ...(dependencies.length > 0 && { dependencies: sorted(dependencies, plan.versions) }),
      devDependencies: sorted(devDependencies, plan.versions),
    },
    null,
    2,
  )}\n`
}

const list = (values: string[]) => `[${values.map((value) => `'${value}'`).join(', ')}]`

const marinerConfig = (plan: AppPlan) => {
  const plugin = { vue: ['vue', '@vitejs/plugin-vue'], react: ['react', '@vitejs/plugin-react'], vanilla: null }[
    plan.framework
  ]
  return [
    ...(plugin ? [`import ${plugin[0]} from '${plugin[1]}'`] : []),
    `import { defineMarinerConfig } from 'mariner-fe'`,
    '',
    "// defineMarinerConfig() keeps the navigator's exports in a build: a plain object would build an empty module",
    'export default defineMarinerConfig({',
    `  mariner: '${plan.name}',`,
    ...(plugin ? [`  plugins: [${plugin[0]}()],`] : []),
    ...(plan.shared.length > 0 ? [`  shared: ${list(plan.shared)},`] : []),
    '})',
    '',
  ].join('\n')
}

/** The type of what cargo returns, as `useCargo` takes it; null when the cargo fails */
const CARGO_TYPE = '<{ greeting: string; time: string } | null>'

const cargoUse = (plan: AppPlan) => [
  '// The data cargo returns (null when it fails), baked into the navigator',
  `const cargo = useCargo${plan.language === 'ts' ? CARGO_TYPE : ''}()`,
]

const cargoFile = () =>
  [
    '// Runs on the server: on every page load in sail dev, once in sail build (with sail build --ssr: per',
    '// request, on sail serve). What it returns is what useCargo() gives the app',
    'export const cargo = async () => ({',
    "  greeting: 'Hello from the server',",
    '  time: new Date().toISOString(),',
    '})',
    '',
  ].join('\n')

const vueNavigator = (plan: AppPlan) =>
  [
    "import { createVueNavigator } from 'mariner-fe/navigator'",
    "import { createApp } from 'vue'",
    "import App from './src/App.vue'",
    '',
    `// A host page imports /${plan.name}/navigator.js and mounts it: navigator.mount('#${plan.name}') (a selector)`,
    'export const navigator = createVueNavigator(createApp(App))',
    '',
  ].join('\n')

const vueComponent = (plan: AppPlan) =>
  [
    `<script setup${plan.language === 'ts' ? ' lang="ts"' : ''}>`,
    ...(plan.cargo ? ["import { useCargo } from 'mariner-fe/navigator'"] : []),
    "import { ref } from 'vue'",
    '',
    ...(plan.cargo ? cargoUse(plan) : []),
    'const count = ref(0)',
    '</script>',
    '',
    '<template>',
    `  <section class="${plan.name}">`,
    `    <h1>${plan.name}</h1>`,
    ...(plan.cargo ? ['    <p v-if="cargo">{{ cargo.greeting }} at {{ cargo.time }}</p>'] : []),
    '    <button type="button" @click="count++">count is {{ count }}</button>',
    '  </section>',
    '</template>',
    '',
  ].join('\n')

const reactNavigator = (plan: AppPlan) =>
  [
    "import { createReactNavigator } from 'mariner-fe/navigator'",
    "import { createElement } from 'react'",
    "import { createRoot } from 'react-dom/client'",
    "import { App } from './src/App'",
    '',
    `// A host page imports /${plan.name}/navigator.js and mounts it: navigator.mount('${plan.name}') (an element id)`,
    'export const navigator = createReactNavigator(createRoot, createElement(App))',
    '',
  ].join('\n')

const reactComponent = (plan: AppPlan) =>
  [
    ...(plan.cargo ? ["import { useCargo } from 'mariner-fe/navigator'"] : []),
    "import { useState } from 'react'",
    '',
    ...(plan.cargo ? [...cargoUse(plan), ''] : []),
    'export function App() {',
    '  const [count, setCount] = useState(0)',
    '',
    '  return (',
    `    <section className="${plan.name}">`,
    `      <h1>${plan.name}</h1>`,
    ...(plan.cargo
      ? ['      {cargo && (', '        <p>', '          {cargo.greeting} at {cargo.time}', '        </p>', '      )}']
      : []),
    '      <button type="button" onClick={() => setCount(count + 1)}>',
    '        count is {count}',
    '      </button>',
    '    </section>',
    '  )',
    '}',
    '',
  ].join('\n')

const vanillaNavigator = (plan: AppPlan) => {
  const ts = plan.language === 'ts'
  return [
    "import { defineNavigator } from 'mariner-fe/navigator'",
    "import { render } from './src/app'",
    '',
    `let target${ts ? ': HTMLElement | null' : ''} = null`,
    '',
    `// A host page imports /${plan.name}/navigator.js and mounts it: navigator.mount('${plan.name}') (an id or a selector)`,
    'export const navigator = defineNavigator({',
    '  mount(id) {',
    `    target = document.getElementById(id) ?? document.querySelector${ts ? '<HTMLElement>' : ''}(id)`,
    '    if (target) render(target)',
    '  },',
    '  unmount() {',
    '    target?.replaceChildren()',
    '    target = null',
    '  },',
    '})',
    '',
  ].join('\n')
}

const vanillaApp = (plan: AppPlan) => {
  const ts = plan.language === 'ts'
  return [
    ...(plan.cargo ? ["import { useCargo } from 'mariner-fe/navigator'", '', ...cargoUse(plan), ''] : []),
    '/** Renders the app into its element */',
    `export const render = (target${ts ? ': HTMLElement' : ''}) => {`,
    "  const title = document.createElement('h1')",
    `  title.textContent = '${plan.name}'`,
    '',
    '  let count = 0',
    "  const button = document.createElement('button')",
    "  button.type = 'button'",
    '  button.textContent = `count is ${count}`',
    "  button.addEventListener('click', () => {",
    '    count++',
    '    button.textContent = `count is ${count}`',
    '  })',
    '',
    ...(plan.cargo
      ? [
          "  const greeting = document.createElement('p')",
          "  greeting.textContent = cargo ? `${cargo.greeting} at ${cargo.time}` : ''",
          '',
          '  target.replaceChildren(title, greeting, button)',
        ]
      : ['  target.replaceChildren(title, button)']),
    '}',
    '',
  ].join('\n')
}

const tsconfig = (plan: AppPlan) =>
  `${JSON.stringify(
    {
      compilerOptions: {
        target: 'ES2020',
        useDefineForClassFields: true,
        module: 'ESNext',
        lib: ['ES2020', 'DOM', 'DOM.Iterable'],
        skipLibCheck: true,
        moduleResolution: 'bundler',
        allowImportingTsExtensions: true,
        resolveJsonModule: true,
        isolatedModules: true,
        noEmit: true,
        jsx: plan.framework === 'react' ? 'react-jsx' : 'preserve',
        strict: true,
        noUnusedLocals: true,
        noUnusedParameters: true,
        noFallthroughCasesInSwitch: true,
      },
      include: ['navigator.ts', 'mariner.config.ts', ...(plan.cargo ? ['cargo.ts'] : []), 'src', plan.typesPath],
    },
    null,
    2,
  ).replace(/\[\n\s+([^[\]{}]*?)\n\s+\]/g, (_, items: string) => `[${items.split(/,\n\s+/).join(', ')}]`)}\n`

const golarConfig = () =>
  [
    "import { defineConfig } from 'golar/unstable'",
    "import '@golar/vue'",
    '',
    '// Type-checks .vue files on TypeScript 7, which dropped the JS compiler API that vue-tsc drives.',
    '// The import registers SFC support (a side effect), without which Golar does not read .vue files.',
    'export default defineConfig({})',
    '',
  ].join('\n')

/** Every file of the new app, paths relative to its folder; `extra` are dependencies beyond the framework's */
export const appFiles = (plan: AppPlan, extra: string[] = []): TemplateFile[] => {
  const ts = plan.language === 'ts'
  const ext = ts ? 'ts' : 'js'
  const files: TemplateFile[] = [
    { path: 'package.json', content: packageJson(plan, extra) },
    { path: `mariner.config.${ext}`, content: marinerConfig(plan) },
  ]
  switch (plan.framework) {
    case 'vue':
      files.push({ path: `navigator.${ext}`, content: vueNavigator(plan) })
      files.push({ path: 'src/App.vue', content: vueComponent(plan) })
      break
    case 'react':
      files.push({ path: `navigator.${ext}`, content: reactNavigator(plan) })
      files.push({ path: `src/App.${ts ? 'tsx' : 'jsx'}`, content: reactComponent(plan) })
      break
    case 'vanilla':
      files.push({ path: `navigator.${ext}`, content: vanillaNavigator(plan) })
      files.push({ path: `src/app.${ext}`, content: vanillaApp(plan) })
      break
  }
  if (plan.cargo) files.push({ path: `cargo.${ext}`, content: cargoFile() })
  if (ts) {
    files.push({ path: 'tsconfig.json', content: tsconfig(plan) })
    files.push({ path: 'src/vite-env.d.ts', content: '/// <reference types="vite/client" />\n' })
    if (plan.framework === 'vue' && plan.golar) files.push({ path: 'golar.config.ts', content: golarConfig() })
  }
  return files
}
