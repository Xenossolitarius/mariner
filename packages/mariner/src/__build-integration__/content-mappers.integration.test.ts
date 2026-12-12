import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BuildReport } from '../server/build/events'
import type { CheckReport } from '../server/check/compare'

// Types on TypeScript 7.1 with Vue's content mapper (`@vue/content-mapper`, an alpha), through the built CLI (`pnpm
// build` first), in a workspace of its own in a temp dir. The repo is on TypeScript 7.0, so the packages that load the
// installed TypeScript are copied beside 7.1 (the `typescript-7.1` devDependency), as an install of a project on 7.1 has
// them. card-app: Vue, its tsconfig only listing references (as create-vue writes it), the mapper inherited, no
// `extensions` named; host-app: plain TypeScript under the same base config, importing card-app; moon-app: Svelte under
// it. Removed after

const pkgDir = path.resolve(__dirname, '../..')
const ROOT_BASE = 'cdn'
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

let workspace: string

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}
const inModules = (name: string) => {
  const target = path.join(workspace, 'node_modules', name)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  return target
}
const link = (name: string, from: string) => fs.symlinkSync(fs.realpathSync(from), inModules(name), 'junction')

/** A package's files in the workspace's `node_modules`, its dependencies linked beside it: it finds TypeScript 7.1 */
const install = (name: string, files?: string[]) => {
  const from = fs.realpathSync(name === 'mariner-fe' ? pkgDir : path.join(pkgDir, 'node_modules', name))
  for (const file of files ?? fs.readdirSync(from).filter((file) => file !== 'node_modules')) {
    fs.cpSync(path.join(from, file), path.join(inModules(name), file), { recursive: true })
  }
  const { dependencies } = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf-8')) as {
    dependencies?: Record<string, string>
  }
  // pnpm: a package's dependencies are its siblings; the workspace package's are its own node_modules
  const siblings =
    name === 'mariner-fe' ? path.join(pkgDir, 'node_modules') : path.join(from, ...name.split('/').map(() => '..'))
  for (const dependency of Object.keys(dependencies ?? {})) {
    if (!fs.existsSync(path.join(workspace, 'node_modules', dependency))) {
      link(dependency, path.join(siblings, dependency))
    }
  }
}

const node = (args: string[]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    cwd: workspace,
    encoding: 'utf-8',
    timeout: 180_000,
    env: ENV,
  })
  return { status, stdout, stderr, output: `${stdout}\n${stderr}` }
}
const sail = (...args: string[]) => node(['node_modules/mariner-fe/bin/index.mjs', ...args, '--rootBase', ROOT_BASE])
const generatedTypes = () => fs.readFileSync(path.join(workspace, '.mariner/mariner.d.ts'), 'utf-8')

const card = (props: string) =>
  write(
    'card-app/src/Card.vue',
    `<script setup lang="ts">
import Pick, { type PickProps } from './Pick.vue'
import type { Own } from './types'

const props = withDefaults(defineProps<Own & PickProps & ${props}>(), { open: true })
</script>
<template><p :data-open="props.open"><Pick :tone="props.tone" :value="3">{{ props.title }}</Pick></p></template>
`,
  )

beforeAll(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-content-mappers-')))
  write('package.json', '{ "name": "it-content-mappers", "private": true, "type": "module" }\n')
  link('typescript', path.join(pkgDir, 'node_modules/typescript-7.1'))
  install('@vue/content-mapper')
  install('rolldown-plugin-dts')
  install('mariner-fe', ['bin', 'dist', 'package.json'])
  for (const name of ['vite', 'vue', 'svelte', '@sveltejs/vite-plugin-svelte'])
    link(name, path.join(pkgDir, 'node_modules', name))
  link('@vitejs/plugin-vue', path.join(pkgDir, '../../playground/app1/node_modules/@vitejs/plugin-vue'))

  // The extensions are the mapper's own (`typescript.contentMapper` of its package.json)
  write(
    'tsconfig.base.json',
    `{
  // Every app's
  "compilerOptions": { "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler", "strict": true, "skipLibCheck": true, "lib": ["ES2022", "DOM"], "noEmit": true },
  "contentMappers": [{ "package": "@vue/content-mapper" }],
}
`,
  )

  write(
    'card-app/mariner.config.ts',
    `import vue from '@vitejs/plugin-vue'\n\nexport default { mariner: 'card-app', plugins: [vue()] }\n`,
  )
  write('card-app/tsconfig.json', '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }\n')
  write(
    'card-app/tsconfig.app.json',
    `{
  "extends": "../tsconfig.base.json",
  "compilerOptions": { "composite": true, "tsBuildInfoFile": "./.cache/app.tsbuildinfo" },
  "include": ["navigator.ts", "src/**/*"]
}
`,
  )
  write('card-app/.cache/app.tsbuildinfo', 'the type check’s own')
  write('card-app/src/types.ts', 'export interface Own { title: string; open?: boolean }\n')
  write(
    'card-app/src/Pick.vue',
    `<script lang="ts">
export interface PickProps { tone?: 'red' | 'blue' }
</script>
<script setup lang="ts" generic="T extends string | number">
defineProps<PickProps & { value: T }>()
defineEmits<{ pick: [value: T] }>()
</script>
<template><i :class="tone"><slot :value="value" /></i></template>
`,
  )
  card('{ size?: number }')
  write(
    'card-app/navigator.ts',
    `import { createVueNavigator } from 'mariner-fe/navigator/vue'
import Card from './src/Card.vue'

export { default as Pick } from './src/Pick.vue'
export const navigator = createVueNavigator(Card)
`,
  )

  const extendsBase =
    '{ "extends": "../tsconfig.base.json", "include": ["navigator.ts", "../.mariner/mariner.d.ts"] }\n'
  write('host-app/mariner.config.ts', "export default { mariner: 'host-app' }\n")
  write('host-app/tsconfig.json', extendsBase)
  write(
    'host-app/navigator.ts',
    `import { defineNavigator } from 'mariner-fe/navigator'
import { navigator as card } from 'navigator:card-app'

export const navigator = defineNavigator({
  mount(target: string | Element, props?: { heading: string }) {
    const mounted = card.mount(target, { title: props?.heading ?? '', tone: 'red', size: 3 })
    return { update() {}, unmount: () => mounted.unmount() }
  },
})
`,
  )

  write(
    'moon-app/mariner.config.ts',
    `import { svelte } from '@sveltejs/vite-plugin-svelte'\n\nexport default { mariner: 'moon-app', plugins: [svelte()] }\n`,
  )
  write('moon-app/tsconfig.json', extendsBase)
  write(
    'moon-app/src/Moon.svelte',
    '<script lang="ts">\n  let { phase }: { phase: number } = $props()\n</script>\n<p>{phase}</p>\n',
  )
  write(
    'moon-app/navigator.ts',
    `import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'
import Moon from './src/Moon.svelte'

export const navigator = createSvelteNavigator(Moon)
`,
  )
}, 60_000)

afterAll(() => {
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
})

describe('sail generate', () => {
  it("each app's declarations through the mapper TypeScript 7.1 runs, a Svelte app's through its compiler", () => {
    const { status, output } = sail('generate', '--all')
    expect(status, output).toBe(0)
    expect(output).toMatch(/card-app +[\d.]+ m?s +content-mappers/)
    expect(output).toMatch(/host-app +[\d.]+ m?s +content-mappers/)
    expect(output).toMatch(/moon-app +[\d.]+ m?s +\.svelte: svelte\/compiler/)
    expect(output).not.toContain('note:')

    const types = generatedTypes()
    expect(types).toMatch(/title: string/)
    expect(types).toMatch(/tone\?: 'red' \| 'blue'/)
    expect(types).toMatch(/phase: number/)
    expect(types).not.toContain('AnyProps>')
    // The app's build information is the type check's
    expect(fs.readdirSync(path.join(workspace, 'card-app/.cache'))).toEqual(['app.tsbuildinfo'])
    expect(fs.readFileSync(path.join(workspace, 'card-app/.cache/app.tsbuildinfo'), 'utf-8')).toBe(
      'the type check’s own',
    )
  })

  it("another app type-checks against them: the component's props, a generic component's too", () => {
    const check = () => node(['node_modules/typescript/bin/tsc', '--runExternalCode', '-p', 'host-app'])
    const passing = check()
    expect(passing.status, passing.output).toBe(0)

    write(
      'host-app/wrong.ts',
      `import { navigator, Pick } from 'navigator:card-app'

navigator.mount('#card', { title: 'Compass', tone: 'green' })
navigator.mount('#card', { tone: 'red' })
type PickProps = Parameters<typeof Pick<'a' | 'b'>>[0]
export const right: PickProps['value'] = 'a'
export const wrong: PickProps['value'] = 'c'
`,
    )
    write(
      'host-app/tsconfig.json',
      '{ "extends": "../tsconfig.base.json", "include": ["*.ts", "../.mariner/mariner.d.ts"] }\n',
    )
    const { status, output } = check()
    fs.rmSync(path.join(workspace, 'host-app/wrong.ts'))
    expect(status).not.toBe(0)
    expect(output).toMatch(/wrong\.ts\(3,\d+\): error TS\d+: .*green/)
    expect(output).toMatch(/wrong\.ts\(4,\d+\): error TS\d+: /)
    expect(output).toContain("Property 'title' is missing")
    expect(output).not.toMatch(/wrong\.ts\(6,/)
    expect(output).toMatch(/wrong\.ts\(7,\d+\): error TS\d+: /)
  })
})

describe('sail build --types and sail check --types', () => {
  const build = (...args: string[]) => {
    const result = sail('build', ...args, '--types', '--json')
    expect(result.status, result.output).toBe(0)
    return JSON.parse(result.stdout) as BuildReport
  }
  const check = () => {
    const { status, stdout, stderr } = sail('check', '--types', '--json')
    return { status, report: JSON.parse(stdout) as CheckReport, stderr }
  }

  it('builds every app with its declarations, which TypeScript 7.1 compares', () => {
    const report = build('--all', '--release', 'v1')
    expect(report.types!.apps.map((app) => [app.name, app.tool, app.against])).toEqual([
      ['card-app', 'content-mappers', []],
      ['host-app', 'content-mappers', ['card-app']],
      ['moon-app', 'svelte-compiler', []],
    ])
    expect(report.apps.flatMap((app) => app.warnings)).toEqual([])
    const { status, report: checked, stderr } = check()
    expect(status, stderr).toBe(0)
    expect(checked.types).toMatchObject({ typescript: expect.stringMatching(/^7\.1\./), checked: 1, problems: [] })
  }, 180_000)

  it("a prop given another type in the component: the build warns, sail check fails (the navigator's type and its props)", () => {
    card('{ size?: string }')
    const report = build('-n', 'card-app', '--release', 'v2')
    expect(report.apps[0].warnings.map((warning) => warning.code)).toEqual(['breaking-type', 'breaking-type'])
    const { status, report: checked } = check()
    expect(status).toBe(1)
    expect(checked.types!.problems).toEqual([
      expect.objectContaining({ consumer: 'host-app', provider: 'card-app', name: 'navigator' }),
      expect.objectContaining({ consumer: 'host-app', provider: 'card-app', name: 'navigator', props: true }),
    ])
  }, 180_000)
})
