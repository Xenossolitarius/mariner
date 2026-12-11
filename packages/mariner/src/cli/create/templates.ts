import type { Framework, Language } from './answers'

/*
 * The files of a new app, per framework and language: TypeScript strings bundled into the CLI (nothing is
 * read from disk). They follow the playground apps (app1: Vue, app3: React, js-test: plain JavaScript; Preact's as
 * React's, with its preset and hooks; Svelte's as Vue's, with runes; Solid's as React's, with signals and its props
 * read where they are shown; Lit's a LitElement class with reactive properties) and the repository's style (oxfmt: single
 * quotes, no semicolons), trimmed to what an app needs.
 */

export type AppPlan = {
  name: string
  framework: Framework
  language: Language
  /** Packages shared by URL (`shared` in mariner.config) */
  shared: string[]
  cargo: boolean
  /** `ssr: true` (server rendering, experimental): a plain app gets its own `render` and `hydrate` */
  ssr: boolean
  /** From the app's folder to the workspace's `.mariner/mariner.d.ts`, which TypeScript apps include */
  typesPath: string
  /** Package → the range package.json declares: every package `appPackages` lists */
  versions: Record<string, string>
  /** Vue apps type-check with Golar on TypeScript 7 (vue-tsc needs the JS API TypeScript 7 removed), else vue-tsc */
  golar: boolean
}

export type TemplateFile = { path: string; content: string }

/**
 * The packages an app of this kind declares; `extra` (shared packages and their peers) are dependencies too. A
 * Preact app rendered on the server has its server renderer (`preact-render-to-string`: Vue's and React's come with
 * them); its preset runs Babel, a peer of it
 */
export const appPackages = (
  plan: Pick<AppPlan, 'framework' | 'language' | 'golar'> & { ssr?: boolean },
  extra: string[] = [],
): { dependencies: string[]; devDependencies: string[] } => {
  const ts = plan.language === 'ts'
  const runtime = {
    vue: ['vue'],
    react: ['react', 'react-dom'],
    preact: ['preact', ...(plan.ssr ? ['preact-render-to-string'] : [])],
    svelte: ['svelte'],
    // Solid 2: its compiled JSX imports @solidjs/web (and its JSX types are there)
    solid: ['solid-js', '@solidjs/web'],
    // Lit's hydration support (the adapter imports it), and its server renderer for an app rendered on the server
    lit: ['lit', '@lit-labs/ssr-client', ...(plan.ssr ? ['@lit-labs/ssr'] : [])],
    vanilla: [],
  }[plan.framework]
  const tooling = {
    vue: ['@vitejs/plugin-vue', ...(ts ? (plan.golar ? ['golar', '@golar/vue'] : ['vue-tsc']) : [])],
    react: ['@vitejs/plugin-react', ...(ts ? ['@types/react', '@types/react-dom'] : [])],
    preact: ['@preact/preset-vite', '@babel/core'],
    svelte: ['@sveltejs/vite-plugin-svelte'],
    solid: ['@solidjs/vite-plugin'],
    // No plugin: Lit is plain JavaScript
    lit: [],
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
  const plugin = {
    vue: ['vue', '@vitejs/plugin-vue'],
    react: ['react', '@vitejs/plugin-react'],
    preact: ['preact', '@preact/preset-vite'],
    svelte: ['svelte', '@sveltejs/vite-plugin-svelte'],
    solid: ['solid', '@solidjs/vite-plugin'],
    lit: null,
    vanilla: null,
  }[plan.framework]
  return [
    // vite-plugin-svelte has no default export
    ...(plugin ? [`import ${plan.framework === 'svelte' ? `{ ${plugin[0]} }` : plugin[0]} from '${plugin[1]}'`] : []),
    `import { defineMarinerConfig } from 'mariner-fe'`,
    '',
    "// defineMarinerConfig() keeps the navigator's exports in a build: a plain object would build an empty module",
    'export default defineMarinerConfig({',
    `  mariner: '${plan.name}',`,
    ...(plan.ssr
      ? [
          "  // Server rendering (experimental): sail build also writes its server module, sail dev's preview pages render",
          '  // it on the server and hydrate it, and a backend asks for its HTML (POST /_mariner/render)',
          '  ssr: true,',
        ]
      : []),
    // Solid's plugin compiles hydratable components (and the server's) only with `ssr: true`
    ...(plugin ? [`  plugins: [${plugin[0]}(${plan.framework === 'solid' && plan.ssr ? '{ ssr: true }' : ''})],`] : []),
    ...(plan.shared.length > 0 ? [`  shared: ${list(plan.shared)},`] : []),
    '})',
    '',
  ].join('\n')
}

/** The type of what cargo returns, as `useCargo` takes it; null when the cargo fails */
const CARGO_TYPE = '<{ greeting: string; time: string } | null>'

const cargoUse = (plan: AppPlan) => [
  '// The data cargo returns (null when it fails): in the navigator, or per request with sail serve',
  `const cargo = useCargo${plan.language === 'ts' ? CARGO_TYPE : ''}()`,
]

const cargoFile = () =>
  [
    '// Runs on the server: on every page load in sail dev, once in sail build (with --cargo runtime or',
    '// inline, or cargo: { mode } in mariner.config: per request, on sail serve). useCargo() returns it',
    'export const cargo = async () => ({',
    "  greeting: 'Hello from the server',",
    '  time: new Date().toISOString(),',
    '})',
    '',
  ].join('\n')

/** How a host page mounts the app, said once at the top of every navigator */
const mountHint = (plan: AppPlan) => [
  `// A host page mounts it with <mariner-island name="${plan.name}"></mariner-island> (and the island runtime,`,
  `// mariner-island.js), or imports /${plan.name}/navigator.js: navigator.mount('#${plan.name}', { title: 'Hi' })`,
]

const vueNavigator = (plan: AppPlan) => {
  const ts = plan.language === 'ts'
  return [
    "import { createVueNavigator } from 'mariner-fe/navigator/vue'",
    "import App from './src/App.vue'",
    '',
    ...mountHint(plan),
    ...(ts
      ? ["// The props are App.vue's (its defineProps): { title?: string }, in other apps' types too (sail generate)"]
      : []),
    'export const navigator = createVueNavigator(App)',
    '',
  ].join('\n')
}

const vueComponent = (plan: AppPlan) => {
  const ts = plan.language === 'ts'
  return [
    `<script setup${ts ? ' lang="ts"' : ''}>`,
    ...(plan.cargo ? ["import { useCargo } from 'mariner-fe/navigator'"] : []),
    "import { ref } from 'vue'",
    '',
    // The navigator's props: update() gives new ones, and the count stays
    ts ? 'defineProps<{ title?: string }>()' : 'defineProps({ title: String })',
    '',
    ...(plan.cargo ? cargoUse(plan) : []),
    'const count = ref(0)',
    '</script>',
    '',
    '<template>',
    `  <section class="${plan.name}">`,
    `    <h1>{{ title ?? '${plan.name}' }}</h1>`,
    ...(plan.cargo ? ['    <p v-if="cargo">{{ cargo.greeting }} at {{ cargo.time }}</p>'] : []),
    '    <button type="button" @click="count++">count is {{ count }}</button>',
    '  </section>',
    '</template>',
    '',
  ].join('\n')
}

const svelteNavigator = (plan: AppPlan) =>
  [
    "import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'",
    "import App from './src/App.svelte'",
    '',
    ...mountHint(plan),
    ...(plan.language === 'ts'
      ? ["// The props are App.svelte's (its $props()): { title?: string }, in other apps' types too (sail generate)"]
      : []),
    'export const navigator = createSvelteNavigator(App)',
    '',
  ].join('\n')

const svelteComponent = (plan: AppPlan) => {
  const ts = plan.language === 'ts'
  return [
    `<script${ts ? ' lang="ts"' : ''}>`,
    ...(plan.cargo ? ["  import { useCargo } from 'mariner-fe/navigator'", ''] : []),
    // The navigator's props: update() gives new ones, and the count stays
    `  let { title = '${plan.name}' }${ts ? ': { title?: string }' : ''} = $props()`,
    '',
    ...(plan.cargo ? [...cargoUse(plan).map((line) => `  ${line}`), ''] : []),
    '  let count = $state(0)',
    '</script>',
    '',
    `<section class="${plan.name}">`,
    '  <h1>{title}</h1>',
    ...(plan.cargo ? ['  {#if cargo}', '    <p>{cargo.greeting} at {cargo.time}</p>', '  {/if}'] : []),
    '  <button type="button" onclick={() => count++}>count is {count}</button>',
    '</section>',
    '',
  ].join('\n')
}

const solidNavigator = (plan: AppPlan) =>
  [
    "import { createSolidNavigator } from 'mariner-fe/navigator/solid'",
    "import { App } from './src/App'",
    '',
    ...mountHint(plan),
    ...(plan.language === 'ts' ? ["// The props are App's: { title?: string }"] : []),
    'export const navigator = createSolidNavigator(App)',
    '',
  ].join('\n')

/** Solid's component: its props read where they are shown (`props.title`), so update() reaches them */
const solidComponent = (plan: AppPlan) =>
  [
    ...(plan.cargo ? ["import { useCargo } from 'mariner-fe/navigator'"] : []),
    "import { createSignal } from 'solid-js'",
    '',
    ...(plan.cargo && !plan.ssr ? [...cargoUse(plan), ''] : []),
    `export function App(props${plan.language === 'ts' ? ': { title?: string }' : ''}) {`,
    // Server rendering: read while it renders, as its server module runs the module's own code once, not per page view
    ...(plan.cargo && plan.ssr ? [...cargoUse(plan).map((line) => `  ${line}`), ''] : []),
    '  const [count, setCount] = createSignal(0)',
    '',
    '  return (',
    `    <section class="${plan.name}">`,
    `      <h1>{props.title ?? '${plan.name}'}</h1>`,
    ...(plan.cargo
      ? ['      {cargo && (', '        <p>', '          {cargo.greeting} at {cargo.time}', '        </p>', '      )}']
      : []),
    '      <button type="button" onClick={() => setCount(count() + 1)}>',
    '        count is {count()}',
    '      </button>',
    '    </section>',
    '  )',
    '}',
    '',
  ].join('\n')

const litNavigator = (plan: AppPlan) =>
  [
    "// Lit's adapter before the app's elements: it installs Lit's hydration support, which must come before Lit",
    "import { createLitNavigator } from 'mariner-fe/navigator/lit'",
    "import { App } from './src/App'",
    '',
    ...mountHint(plan),
    ...(plan.language === 'ts' ? ["// The props are App's public properties: { title?: string }"] : []),
    'export const navigator = createLitNavigator(App)',
    '',
  ].join('\n')

/**
 * Lit's component: a LitElement class with reactive properties (`static properties`; in TypeScript `declare`d fields,
 * as a class field would hide Lit's accessors), its styles in its shadow DOM. Not defined here: the adapter defines it
 * under a tag of its own (`mariner-{app}`)
 */
const litComponent = (plan: AppPlan) => {
  const ts = plan.language === 'ts'
  const cargo = plan.cargo
    ? [
        '    // The data cargo returns (null when it fails): read as it renders, on the server too',
        `    const cargo = useCargo${ts ? CARGO_TYPE : ''}()`,
      ]
    : []
  return [
    `import { css, html, LitElement${plan.cargo ? ', nothing' : ''} } from 'lit'`,
    ...(plan.cargo ? ["import { useCargo } from 'mariner-fe/navigator'"] : []),
    '',
    "// Defined by createLitNavigator under a tag of Mariner's (mariner-…): no customElements.define here",
    'export class App extends LitElement {',
    '  static properties = { title: {}, count: { state: true } }',
    "  // In its shadow DOM: the page's CSS and the app's CSS files do not reach it",
    '  static styles = css`',
    '    button {',
    '      font: inherit;',
    '    }',
    '  `',
    ...(ts ? ['  declare title: string', '  declare private count: number'] : []),
    '',
    '  constructor() {',
    '    super()',
    `    this.title = '${plan.name}'`,
    '    this.count = 0',
    '  }',
    '',
    '  render() {',
    ...cargo,
    '    return html`<section class="' + plan.name + '">',
    '      <h1>${this.title}</h1>',
    ...(plan.cargo ? ['      ${cargo ? html`<p>${cargo.greeting} at ${cargo.time}</p>` : nothing}'] : []),
    '      <button type="button" @click=${() => (this.count += 1)}>count is ${this.count}</button>',
    '    </section>`',
    '  }',
    '}',
    '',
  ].join('\n')
}

/** React's and Preact's: their adapter and its module */
const JSX_ADAPTERS = {
  react: ['createReactNavigator', 'mariner-fe/navigator/react'],
  preact: ['createPreactNavigator', 'mariner-fe/navigator/preact'],
} as const

const jsxNavigator = (plan: AppPlan, framework: keyof typeof JSX_ADAPTERS) => {
  const [adapter, module] = JSX_ADAPTERS[framework]
  return [
    `import { ${adapter} } from '${module}'`,
    "import { App } from './src/App'",
    '',
    ...mountHint(plan),
    ...(plan.language === 'ts' ? ["// The props are App's: { title?: string }"] : []),
    `export const navigator = ${adapter}(App)`,
    '',
  ].join('\n')
}

/** React's and Preact's component: the same JSX, Preact's hooks from `preact/hooks` and its `class` attribute */
const jsxComponent = (plan: AppPlan, framework: keyof typeof JSX_ADAPTERS) =>
  [
    ...(plan.cargo ? ["import { useCargo } from 'mariner-fe/navigator'"] : []),
    `import { useState } from '${framework === 'preact' ? 'preact/hooks' : 'react'}'`,
    '',
    ...(plan.cargo && !plan.ssr ? [...cargoUse(plan), ''] : []),
    `export function App({ title = '${plan.name}' }${plan.language === 'ts' ? ': { title?: string }' : ''}) {`,
    // Server rendering: read while it renders, as its server module runs the module's own code once, not per page view
    ...(plan.cargo && plan.ssr ? [...cargoUse(plan).map((line) => `  ${line}`), ''] : []),
    '  const [count, setCount] = useState(0)',
    '',
    '  return (',
    `    <section ${framework === 'preact' ? 'class' : 'className'}="${plan.name}">`,
    '      <h1>{title}</h1>',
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
    "import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'",
    `import { render${ts ? ', type Props' : ''} } from './src/app'`,
    '',
    ...(ts ? ['export type { Props }', ''] : []),
    ...mountHint(plan),
    `export const navigator = defineNavigator${ts ? '<Props>' : ''}({`,
    '  // Each mount is one instance of the app: a page may mount it several times',
    '  mount(target, props = {}) {',
    '    const element = resolveTarget(target)',
    '    const app = render(element, props)',
    '    return {',
    '      update: (next) => app.update(next),',
    '      unmount: () => element.replaceChildren(),',
    '    }',
    '  },',
    '})',
    '',
  ].join('\n')
}

const vanillaApp = (plan: AppPlan) => {
  const ts = plan.language === 'ts'
  return [
    ...(plan.cargo ? ["import { useCargo } from 'mariner-fe/navigator'", '', ...cargoUse(plan), ''] : []),
    ...(ts ? ['export type Props = { title?: string }', ''] : []),
    '/** Renders the app into its element; `update` shows new props and keeps the count */',
    `export const render = (target${ts ? ': Element' : ''}, props${ts ? ': Props' : ''}) => {`,
    "  const title = document.createElement('h1')",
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
    `  const update = (next${ts ? ': Props' : ''}) => {`,
    `    title.textContent = next.title ?? '${plan.name}'`,
    '  }',
    '  update(props)',
    '  return { update }',
    '}',
    '',
  ].join('\n')
}

/*
 * A plain app rendered on the server (`--framework vanilla --ssr`): `src/html` is the HTML as a string (what `render`
 * gives on the server, where there is no window or document), `src/app` builds the same nodes in the browser for
 * `mount` (no HTML parsed, which a strict CSP's Trusted Types would refuse) and starts the app on its nodes, which
 * `hydrate` does on the server's HTML without rendering it again
 */
const vanillaSsrNavigator = (plan: AppPlan) => {
  const ts = plan.language === 'ts'
  return [
    "import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'",
    "import { attach, build } from './src/app'",
    `import { html${ts ? ', type Props' : ''} } from './src/html'`,
    '',
    ...(ts ? ['export type { Props }', ''] : []),
    ...mountHint(plan),
    `export const navigator = defineNavigator${ts ? '<Props>' : ''}({`,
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
    "  // In the browser, on an element holding render()'s HTML: its nodes kept, the button wired, nothing rendered again",
    '  hydrate(target) {',
    '    return attach(resolveTarget(target))',
    '  },',
    '})',
    '',
  ].join('\n')
}

const vanillaSsrHtml = (plan: AppPlan) => {
  const ts = plan.language === 'ts'
  return [
    `import { escapeHtml${plan.cargo ? ', useCargo' : ''} } from 'mariner-fe/navigator'`,
    '',
    ...(ts ? ['export type Props = { title?: string }', ''] : []),
    '/** The HTML of the app for these props, as a string: render() gives it on the server, where there is no DOM */',
    `export const html = (props${ts ? ': Props' : ''}) => {`,
    // Read while it renders: its server module runs the module's own code once, not per page view
    ...(plan.cargo ? [...cargoUse(plan).map((line) => `  ${line}`), ''] : []),
    '  // A template string escapes nothing: escapeHtml() for every value',
    '  return [',
    `    '<section class="${plan.name}">',`,
    `    \`<h1>\${escapeHtml(props.title ?? '${plan.name}')}</h1>\`,`,
    ...(plan.cargo ? ["    cargo ? `<p>${escapeHtml(cargo.greeting)} at ${escapeHtml(cargo.time)}</p>` : '',"] : []),
    `    '<button type="button">count is 0</button>',`,
    "    '</section>',",
    "  ].join('')",
    '}',
    '',
  ].join('\n')
}

const vanillaSsrApp = (plan: AppPlan) => {
  const ts = plan.language === 'ts'
  return [
    ...(plan.cargo ? ["import { useCargo } from 'mariner-fe/navigator'"] : []),
    ...(ts ? ["import type { Props } from './html'"] : []),
    ...(plan.cargo || ts ? [''] : []),
    '/** The nodes html() describes, built in the browser for mount(): no HTML parsed, which Trusted Types allow */',
    `export const build = (target${ts ? ': Element' : ''}, props${ts ? ': Props' : ''}) => {`,
    ...(plan.cargo ? [...cargoUse(plan).map((line) => `  ${line}`), ''] : []),
    "  const section = document.createElement('section')",
    `  section.className = '${plan.name}'`,
    "  const title = document.createElement('h1')",
    `  title.textContent = props.title ?? '${plan.name}'`,
    '  section.append(title)',
    ...(plan.cargo
      ? [
          '  if (cargo) {',
          "    const greeting = document.createElement('p')",
          '    greeting.textContent = `${cargo.greeting} at ${cargo.time}`',
          '    section.append(greeting)',
          '  }',
        ]
      : []),
    "  const button = document.createElement('button')",
    "  button.type = 'button'",
    "  button.textContent = 'count is 0'",
    '  section.append(button)',
    '  target.replaceChildren(section)',
    '}',
    '',
    "/** Starts the app on its nodes (mount()'s, or the server's when it hydrates): the button counts */",
    `export const attach = (target${ts ? ': Element' : ''}) => {`,
    `  const title = target.querySelector('h1')${ts ? '!' : ''}`,
    `  const button = target.querySelector('button')${ts ? '!' : ''}`,
    '  let count = 0',
    "  button.addEventListener('click', () => {",
    '    count++',
    '    button.textContent = `count is ${count}`',
    '  })',
    '  return {',
    '    // New props: the title changes, the count stays',
    `    update: (next${ts ? ': Props' : ''}) => {`,
    `      title.textContent = next.title ?? '${plan.name}'`,
    '    },',
    '    unmount: () => target.replaceChildren(),',
    '  }',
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
        jsx: plan.framework === 'react' || plan.framework === 'preact' ? 'react-jsx' : 'preserve',
        ...(plan.framework === 'preact' && { jsxImportSource: 'preact' }),
        // Solid's JSX: compiled by its plugin, typed by @solidjs/web
        ...(plan.framework === 'solid' && { jsxImportSource: '@solidjs/web' }),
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
    case 'svelte':
      files.push({ path: `navigator.${ext}`, content: svelteNavigator(plan) })
      files.push({ path: 'src/App.svelte', content: svelteComponent(plan) })
      break
    case 'solid':
      files.push({ path: `navigator.${ext}`, content: solidNavigator(plan) })
      files.push({ path: `src/App.${ts ? 'tsx' : 'jsx'}`, content: solidComponent(plan) })
      break
    case 'lit':
      files.push({ path: `navigator.${ext}`, content: litNavigator(plan) })
      files.push({ path: `src/App.${ext}`, content: litComponent(plan) })
      break
    case 'react':
    case 'preact':
      files.push({ path: `navigator.${ext}`, content: jsxNavigator(plan, plan.framework) })
      files.push({ path: `src/App.${ts ? 'tsx' : 'jsx'}`, content: jsxComponent(plan, plan.framework) })
      break
    case 'vanilla':
      if (plan.ssr) {
        files.push({ path: `navigator.${ext}`, content: vanillaSsrNavigator(plan) })
        files.push({ path: `src/html.${ext}`, content: vanillaSsrHtml(plan) })
        files.push({ path: `src/app.${ext}`, content: vanillaSsrApp(plan) })
        break
      }
      files.push({ path: `navigator.${ext}`, content: vanillaNavigator(plan) })
      files.push({ path: `src/app.${ext}`, content: vanillaApp(plan) })
      break
  }
  if (plan.cargo) files.push({ path: `cargo.${ext}`, content: cargoFile() })
  if (ts) {
    files.push({ path: 'tsconfig.json', content: tsconfig(plan) })
    files.push({
      path: 'src/vite-env.d.ts',
      // Svelte's: its `*.svelte` module declaration, for TypeScript alone (type generation reads the props)
      content: `/// <reference types="vite/client" />\n${plan.framework === 'svelte' ? '/// <reference types="svelte" />\n' : ''}`,
    })
    if (plan.framework === 'vue' && plan.golar) files.push({ path: 'golar.config.ts', content: golarConfig() })
  }
  return files
}
