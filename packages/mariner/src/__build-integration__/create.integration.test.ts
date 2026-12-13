import './production-env'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { CreateAnswers } from '../cli/create/answers'
import { readCreateContext, writeApp } from '../cli/create/create'
import { createBuildServer } from '../server/build/build'
import type { BuildReport } from '../server/build/events'
import { getMarinerSetup } from '../setup'

// `sail create`'s templates, built for real: an app of each framework and language is written into a
// workspace of its own (a temp dir), the way `sail create` writes it, then built with the built workers
// (dist/ of the package, so `pnpm build` first). The frameworks come from the playground's installs (Preact, its
// preset and renderer, Svelte, Solid and their Vite plugins, Lit and its SSR packages from the package's devDependencies),
// linked into the workspace's
// node_modules: they must resolve from the new apps' folders.

const repo = path.resolve(import.meta.dirname, '../../../..')
const pkgDir = path.join(repo, 'packages/mariner')

/** The packages the templates import, from the installs the playground apps have */
const LINKS: Record<string, string> = {
  'mariner-fe': pkgDir,
  vite: path.join(pkgDir, 'node_modules/vite'),
  vue: path.join(repo, 'playground/app1/node_modules/vue'),
  '@vitejs/plugin-vue': path.join(repo, 'playground/app1/node_modules/@vitejs/plugin-vue'),
  react: path.join(repo, 'playground/app3/node_modules/react'),
  'react-dom': path.join(repo, 'playground/app3/node_modules/react-dom'),
  '@vitejs/plugin-react': path.join(repo, 'playground/app3/node_modules/@vitejs/plugin-react'),
  preact: path.join(pkgDir, 'node_modules/preact'),
  'preact-render-to-string': path.join(pkgDir, 'node_modules/preact-render-to-string'),
  '@preact/preset-vite': path.join(pkgDir, 'node_modules/@preact/preset-vite'),
  '@babel/core': path.join(pkgDir, 'node_modules/@babel/core'),
  svelte: path.join(pkgDir, 'node_modules/svelte'),
  '@sveltejs/vite-plugin-svelte': path.join(pkgDir, 'node_modules/@sveltejs/vite-plugin-svelte'),
  'solid-js': path.join(pkgDir, 'node_modules/solid-js'),
  '@solidjs/web': path.join(pkgDir, 'node_modules/@solidjs/web'),
  '@solidjs/vite-plugin': path.join(pkgDir, 'node_modules/@solidjs/vite-plugin'),
  lit: path.join(pkgDir, 'node_modules/lit'),
  '@lit-labs/ssr-client': path.join(pkgDir, 'node_modules/@lit-labs/ssr-client'),
  '@lit-labs/ssr': path.join(pkgDir, 'node_modules/@lit-labs/ssr'),
}

const APPS: (Pick<CreateAnswers, 'name' | 'framework' | 'language'> & Partial<CreateAnswers>)[] = [
  { name: 'vue-ts', framework: 'vue', language: 'ts', shared: ['vue'], cargo: true },
  { name: 'vue-js', framework: 'vue', language: 'js' },
  { name: 'react-ts', framework: 'react', language: 'ts', cargo: true },
  { name: 'react-js', framework: 'react', language: 'js' },
  { name: 'preact-ts', framework: 'preact', language: 'ts', shared: ['preact'], cargo: true },
  { name: 'preact-js', framework: 'preact', language: 'js' },
  { name: 'svelte-ts', framework: 'svelte', language: 'ts', cargo: true },
  { name: 'svelte-js', framework: 'svelte', language: 'js' },
  { name: 'solid-ts', framework: 'solid', language: 'ts', cargo: true },
  { name: 'solid-jsx', framework: 'solid', language: 'js' },
  { name: 'lit-ts', framework: 'lit', language: 'ts', cargo: true },
  { name: 'lit-js', framework: 'lit', language: 'js' },
  { name: 'vanilla-ts', framework: 'vanilla', language: 'ts' },
  { name: 'vanilla-js', framework: 'vanilla', language: 'js', cargo: true },
  // sail create --ssr (server rendering, experimental): a server module too, rendered below
  { name: 'vue-ssr', framework: 'vue', language: 'ts', cargo: true, ssr: true },
  { name: 'react-ssr', framework: 'react', language: 'js', cargo: true, ssr: true },
  { name: 'preact-ssr', framework: 'preact', language: 'ts', cargo: true, ssr: true },
  { name: 'svelte-ssr', framework: 'svelte', language: 'ts', cargo: true, ssr: true },
  { name: 'solid-ssr', framework: 'solid', language: 'ts', cargo: true, ssr: true },
  { name: 'lit-ssr', framework: 'lit', language: 'ts', cargo: true, ssr: true },
  // A plain one: its own render (HTML as a string, escaped) and hydrate
  { name: 'vanilla-ssr', framework: 'vanilla', language: 'ts', cargo: true, ssr: true },
]

const gitStatus = () =>
  execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: repo, encoding: 'utf-8' })

let workspace: string
let originalCwd: string
let repoStatus: string
let report: BuildReport

beforeAll(async () => {
  repoStatus = gitStatus()
  originalCwd = process.cwd()
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-create-build-')))
  for (const [name, target] of Object.entries(LINKS)) {
    const link = path.join(workspace, 'node_modules', name)
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync(fs.realpathSync(target), link, 'dir')
  }
  fs.writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ name: 'workspace', private: true }))

  // Written one by one, as `sail create` would: the first starts a fleet, the next ones join it
  for (const [index, app] of APPS.entries()) {
    const context = readCreateContext(workspace)
    writeApp(
      {
        dir: path.join(workspace, 'apps', app.name),
        fleet: index === 0 ? { kind: 'new', name: 'made', mode: 'isolated' } : { kind: 'join', name: 'made' },
        shared: [],
        cargo: false,
        ssr: false,
        ...app,
      },
      context,
    )
  }

  process.chdir(workspace)
  const env = { command: 'build' as const, mode: 'production' }
  const setup = await getMarinerSetup(env)
  report = await createBuildServer({ setup, projects: setup.projects, env, rootBase: '', threads: 3 })
}, 180_000)

afterAll(() => {
  process.chdir(originalCwd)
  fs.rmSync(workspace, { recursive: true, force: true })
})

describe('sail create, built', () => {
  it('discovery finds every app created, and the fleet they joined', () => {
    const fleets = JSON.parse(fs.readFileSync(path.join(workspace, 'fleet.config.json'), 'utf-8'))
    expect(fleets.fleets).toEqual({ made: { apps: APPS.map((app) => app.name), mode: 'isolated' } })
    expect(report.apps.map((app) => app.name).sort()).toEqual(APPS.map((app) => app.name).sort())
  })

  it.each(APPS.map((app) => app.name))('%s builds, its navigator module exporting the navigator', (name) => {
    const app = report.apps.find((one) => one.name === name)!
    expect(app.error).toBeUndefined()
    expect(app).toMatchObject({ status: 'built' })
    // A plain config would build an empty entry: defineMarinerConfig() keeps the exports
    expect(app.entry!.bytes).toBeGreaterThan(100)
    const code = fs.readFileSync(path.join(workspace, 'dist', name, app.entry!.file), 'utf-8')
    expect(code).toMatch(/export\s*\{[^}]*\bnavigator\b[^}]*\}/)
  })

  it('bundles the framework, unless the app shares it (then imports it by URL)', () => {
    const entry = (name: string) => {
      const app = report.apps.find((one) => one.name === name)!
      return fs.readFileSync(path.join(workspace, 'dist', name, app.entry!.file), 'utf-8')
    }
    // Linked: by the hashed URL of the shared vue
    expect(entry('vue-ts')).toMatch(/\/_shared\/vue@3\/index-[\w-]{8}\.js/)
    expect(report.shared).toMatchObject({ status: 'built' })
    expect(fs.existsSync(path.join(workspace, 'dist', '_shared', 'vue@3', 'mariner-package.json'))).toBe(true)
    // vue-js bundles its Vue: no shared URL
    expect(entry('vue-js')).not.toMatch(/\/_shared\//)
    // Preact shared: the app's hooks and JSX runtime and the adapter's Preact, all by the shared package's URLs
    for (const module of ['index', 'hooks', 'jsx-runtime'])
      expect(entry('preact-ts'), module).toMatch(new RegExp(`/_shared/preact@11/${module}-[\\w-]{8}\\.js`))
    expect(entry('preact-ts')).not.toContain('__H')
    expect(entry('preact-js')).not.toMatch(/\/_shared\//)
    // Svelte is never shared (its compiled components import svelte/internal): bundled
    expect(entry('svelte-ts')).not.toMatch(/\/_shared\//)
    // So is Solid (its compiled templates import @solidjs/web's internals)
    expect(entry('solid-ts')).not.toMatch(/\/_shared\//)
    // And Lit (one element registry: the hydration support patches the app's own copy)
    expect(entry('lit-ts')).not.toMatch(/\/_shared\//)
  })

  it('writes navigators of contract v2: the adapter of its framework, or defineNavigator', () => {
    const navigator = (name: string, language: string) =>
      fs.readFileSync(path.join(workspace, 'apps', name, `navigator.${language}`), 'utf-8')
    expect(navigator('vue-ts', 'ts')).toContain("import { createVueNavigator } from 'mariner-fe/navigator/vue'")
    expect(navigator('vue-ts', 'ts')).toContain('createVueNavigator(App)')
    expect(navigator('vue-js', 'js')).toContain('createVueNavigator(App)')
    expect(navigator('react-ts', 'ts')).toContain("import { createReactNavigator } from 'mariner-fe/navigator/react'")
    expect(navigator('react-js', 'js')).toContain('createReactNavigator(App)')
    expect(navigator('preact-ts', 'ts')).toContain(
      "import { createPreactNavigator } from 'mariner-fe/navigator/preact'",
    )
    expect(navigator('preact-js', 'js')).toContain('createPreactNavigator(App)')
    expect(navigator('svelte-ts', 'ts')).toContain(
      "import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'",
    )
    expect(navigator('svelte-js', 'js')).toContain('createSvelteNavigator(App)')
    expect(navigator('solid-ts', 'ts')).toContain("import { createSolidNavigator } from 'mariner-fe/navigator/solid'")
    expect(navigator('solid-jsx', 'js')).toContain('createSolidNavigator(App)')
    expect(navigator('lit-ts', 'ts')).toContain("import { createLitNavigator } from 'mariner-fe/navigator/lit'")
    expect(navigator('lit-js', 'js')).toContain('createLitNavigator(App)')
    for (const [name, language] of [
      ['vanilla-ts', 'ts'],
      ['vanilla-js', 'js'],
    ]) {
      const code = navigator(name, language)
      expect(code, name).toContain('defineNavigator')
      expect(code, name).toContain('resolveTarget(target)')
      expect(code, name).toMatch(/return \{\s*update:/)
    }
  })

  it("names each adapter's app from the build: its navigator passes no name", () => {
    for (const { name, framework, ssr } of APPS) {
      if (framework === 'vanilla') continue
      const dir = path.join(workspace, 'dist', name)
      const files = fs
        .readdirSync(dir)
        .filter((file) => (ssr && /^server-.*\.mjs$/.test(file)) || file === 'navigator.js')
      expect(files, name).toHaveLength(ssr ? 2 : 1)
      for (const file of files) {
        const code = fs.readFileSync(path.join(dir, file), 'utf-8')
        expect(code, `${name}/${file}`).toMatch(new RegExp(`\\{\\s*name:\\s*["'\`]${name}["'\`],\\s*\\.\\.\\.`))
      }
    }
  })

  it('writes the <mariner-island> runtime next to the apps: minified, with a content-hashed copy and its record', () => {
    const stable = fs.readFileSync(path.join(workspace, 'dist', 'mariner-island.js'), 'utf-8')
    expect(stable).toContain(fs.readFileSync(path.join(pkgDir, 'dist/island/mariner-island.js'), 'utf-8'))
    const record = JSON.parse(fs.readFileSync(path.join(workspace, 'dist', 'mariner-island.json'), 'utf-8')) as {
      file: string
    }
    expect(fs.readFileSync(path.join(workspace, 'dist', record.file), 'utf-8')).toBe(stable)
  })

  it('bakes the cargo into the apps that have one', () => {
    for (const name of [
      'vue-ts',
      'react-ts',
      'preact-ts',
      'svelte-ts',
      'solid-ts',
      'lit-ts',
      'vanilla-js',
      'vue-ssr',
      'react-ssr',
      'preact-ssr',
      'svelte-ssr',
      'solid-ssr',
      'lit-ssr',
      'vanilla-ssr',
    ]) {
      const app = report.apps.find((one) => one.name === name)!
      const files = fs.readdirSync(path.join(workspace, 'dist', name), { recursive: true }) as string[]
      const code = files
        .filter((file) => file.endsWith('.js'))
        .map((file) => fs.readFileSync(path.join(workspace, 'dist', name, file), 'utf-8'))
        .join('\n')
      expect(code, name).toContain('Hello from the server')
      expect(app.warnings, name).toEqual([])
    }
  })

  it('--ssr: builds a server module, which renders the app with its cargo (the renderer of the built package)', () => {
    for (const name of ['vue-ssr', 'react-ssr', 'preact-ssr', 'svelte-ssr', 'solid-ssr', 'lit-ssr', 'vanilla-ssr']) {
      const app = report.apps.find((one) => one.name === name)!
      expect(app.server?.file, name).toMatch(/^server-[\w-]{8}\.mjs$/)
      expect(fs.existsSync(path.join(workspace, 'dist', name, app.server!.file)), name).toBe(true)
    }
    expect(report.apps.find((one) => one.name === 'vue-ts')).not.toHaveProperty('server')

    const script = path.join(workspace, 'render.mjs')
    fs.writeFileSync(
      script,
      `const [server, dist] = process.argv.slice(2)
const { createMarinerRenderer } = await import(server)
const renderer = createMarinerRenderer({ dist })
const result = await renderer.renderIslands({
  islands: [
    { app: 'vue-ssr', props: { title: 'Vue here' } },
    { app: 'react-ssr', props: { title: 'React here' } },
    { app: 'vanilla-ssr', props: { title: 'Plain <here> & "now"' } },
    { app: 'preact-ssr', props: { title: 'Preact here' } },
    { app: 'svelte-ssr', props: { title: 'Svelte here' }, id: 'svelte-1' },
    { app: 'solid-ssr', props: { title: 'Solid here' }, id: 'solid-1' },
    { app: 'lit-ssr', props: { title: 'Lit here' }, id: 'lit-1' },
  ],
})
await renderer.close()
process.stdout.write(JSON.stringify(result))
`,
    )
    const result = JSON.parse(
      execFileSync(
        process.execPath,
        [script, path.join(pkgDir, 'dist/server/index.mjs'), path.join(workspace, 'dist')],
        {
          encoding: 'utf-8',
        },
      ),
    ) as { islands: { app: string; html?: string; attributes: Record<string, string>; error?: string }[] }
    for (const [island, title] of [
      [result.islands[0], 'Vue here'],
      [result.islands[1], 'React here'],
      [result.islands[2], 'Plain &lt;here&gt; &amp; &quot;now&quot;'],
      [result.islands[3], 'Preact here'],
      [result.islands[4], 'Svelte here'],
      [result.islands[5], 'Solid here'],
      [result.islands[6], 'Lit here'],
    ] as const) {
      expect(island.error, island.app).toBeUndefined()
      expect(island.html, island.app).toContain(title)
      expect(island.html, island.app).toContain('Hello from the server')
      expect(island.html, island.app).toMatch(/count is (?:<!-- -->|<!--\$-->|<!--lit-part-->)?0/)
      expect(island.attributes, island.app).toMatchObject({ ssr: '' })
    }
    // The plain app's own HTML, as its template writes it: escaped by escapeHtml, the button the browser wires
    expect(result.islands[2].html).toMatch(
      /^<section class="vanilla-ssr"><h1>Plain &lt;here&gt; &amp; &quot;now&quot;<\/h1><p>Hello from the server at [^<]+<\/p><button type="button">count is 0<\/button><\/section>$/,
    )
    // Preact's: its class attribute as written, no markers
    expect(result.islands[3].html).toMatch(
      /^<section class="preact-ssr"><h1>Preact here<\/h1><p>Hello from the server at [^<]+<\/p><button type="button">count is 0<\/button><\/section>$/,
    )
    // Svelte's: its hydration markers (the adapter's root, the error boundary, the component; `{#if}`'s first branch)
    expect(result.islands[4].html).toMatch(
      /^<!--\[--><!--\[--><!--\[--><section class="svelte-ssr"><h1>Svelte here<\/h1> <!--\[0--><p>Hello from the server at [^<]+<\/p><!--\]--> <button type="button">count is 0<\/button><\/section><!--\]--><!--\]--><!--\]-->$/,
    )
    // Solid's: its hydration keys, prefixed with the island's id (the plugin's ssr: true: hydratable), its markers
    // around each dynamic part
    expect(result.islands[5].html).toMatch(
      /^<section _hk=solid-solid-1-0000 class="solid-ssr"><h1>Solid here<\/h1><!--\$--><p _hk=solid-solid-1-0002><!--\$-->Hello from the server<!--\/--> at <!--\$-->[^<]+<!--\/--><\/p><!--\/--><button type="button">count is <!--\$-->0<!--\/--><\/button><\/section>$/,
    )
    // Lit's: the element its adapter defines (`mariner-{app}`: the app's name is the build's), a declarative
    // shadow root with the component's styles, Lit's part markers (each template's digest) and node markers
    expect(result.islands[6].html).toMatch(
      /^<!--lit-part [\w+/]+=*--><!--lit-node 0--><mariner-lit-ssr ><template shadowroot="open" shadowrootmode="open" shadowrootclonable><style>\s*button \{\s*font: inherit;\s*\}\s*<\/style><!--lit-part [\w+/]+=*--><section class="lit-ssr">\s*<h1><!--lit-part-->Lit here<!--\/lit-part--><\/h1>\s*<!--lit-part [\w+/]+=*--><p><!--lit-part-->Hello from the server<!--\/lit-part--> at <!--lit-part-->[^<]+<!--\/lit-part--><\/p><!--\/lit-part-->\s*<!--lit-node 4--><button type="button" >count is <!--lit-part-->0<!--\/lit-part--><\/button>\s*<\/section><!--\/lit-part--><\/template><\/mariner-lit-ssr><!--\/lit-part-->$/,
    )
  })

  it('leaves the repository as it was', () => {
    expect(gitStatus()).toBe(repoStatus)
  })
})
