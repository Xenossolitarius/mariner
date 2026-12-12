import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import type { BuildReport } from '../server/build/events'
import type { createMarinerRenderer } from '../server/index'

// A component's props typed in another file, on TypeScript 7 (the repo's), through the built CLI (`pnpm build` first), in
// a workspace of its own in a temp dir: each app's `defineProps<Props>()` takes `Props` from a relative file, from one
// the tsconfig's `paths` name (its tsconfig a project reference's), from a package's declarations and from another
// component. vue-app and its server module, a shared fleet, `sail dev`'s modules and its render, and a type edited while
// it runs. TypeScript 7 has none of the JavaScript API Vue's compiler reads such a type with: without
// `server/plugins/vue-types.ts` every one of them fails to compile. Removed after

const pkgDir = path.resolve(__dirname, '../..')
const repoRoot = path.resolve(pkgDir, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cdn'
const APPS = ['vue-app', 'fleet-a', 'fleet-b']
// vue-app on its own, the two others one shared fleet
const EVERY_APP = ['--all', '--fleet', 'pair', '--rootBase', ROOT_BASE]
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

let workspace: string
const running = new Set<ChildProcess>()

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}
const link = (name: string, from: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, 'node_modules', name)), { recursive: true })
  fs.symlinkSync(fs.realpathSync(from), path.join(workspace, 'node_modules', name), 'junction')
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })

const app = (name: string, config = '') => {
  write(
    `${name}/mariner.config.ts`,
    `import vue from '@vitejs/plugin-vue'

export default {
  mariner: '${name}',
  ${config}
  plugins: [vue()],
}
`,
  )
  // As create-vue writes it: the paths are the app's own tsconfig's, a reference of the one found
  write(`${name}/tsconfig.json`, '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }\n')
  write(
    `${name}/tsconfig.app.json`,
    `{
  // The app's sources
  "compilerOptions": { "composite": true, "strict": true, "module": "ESNext", "moduleResolution": "Bundler", "paths": { "@/*": ["./src/*"] } },
  "include": ["src/**/*.ts", "src/**/*.vue"],
}
`,
  )
  write(`${name}/src/types.ts`, 'export interface Own { title: string; open?: boolean }\n')
  write(`${name}/src/models/tag.ts`, 'export interface Tagged { tags?: string[] }\n')
  write(
    `${name}/src/Chip.vue`,
    `<script lang="ts">
export interface ChipProps { tone?: 'red' | 'blue' }
</script>
<script setup lang="ts">
defineProps<ChipProps>()
</script>
<template><i :class="tone"><slot /></i></template>
`,
  )
  write(
    `${name}/src/App.vue`,
    `<script setup lang="ts">
import type { ChipProps } from '@/Chip.vue'
import type { Tagged } from '@/models/tag'
import type { CardProps } from 'card-types'
import Chip from './Chip.vue'
import type { Own } from './types'

const props = defineProps<Own & Tagged & CardProps & ChipProps>()
</script>
<template><p :data-open="String(props.open)"><Chip :tone="props.tone">{{ props.title }} {{ props.size }} {{ props.tags?.join('+') }}</Chip></p></template>
`,
  )
  write(
    `${name}/navigator.ts`,
    `import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

export const navigator = createVueNavigator(App)
`,
  )
}

beforeAll(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-vue-props-')))
  write('package.json', '{ "name": "it-vue-props", "private": true, "type": "module" }\n')
  write('fleet.config.json', JSON.stringify({ pair: { apps: ['fleet-a', 'fleet-b'], mode: 'shared' } }))
  link('mariner-fe', pkgDir)
  link('vue', path.join(pkgDir, 'node_modules/vue'))
  link('typescript', path.join(repoRoot, 'node_modules/typescript'))
  link('@vitejs/plugin-vue', path.join(repoRoot, 'playground/app1/node_modules/@vitejs/plugin-vue'))
  write('node_modules/card-types/package.json', '{ "name": "card-types", "version": "1.0.0", "types": "index.d.ts" }\n')
  write('node_modules/card-types/index.d.ts', "export interface CardProps { size: 'small' | 'large' }\n")
  app('vue-app', 'ssr: true,')
  app('fleet-a')
  app('fleet-b')
})

afterAll(() => {
  for (const child of running) child.kill('SIGKILL')
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
})

describe("a component's props typed in another file, with TypeScript 7", () => {
  it('the TypeScript here has no JavaScript API', () => {
    const manifest = path.join(workspace, 'node_modules/typescript/package.json')
    const { version } = JSON.parse(fs.readFileSync(manifest, 'utf-8')) as { version: string }
    expect(version).toMatch(/^7\./)
  })

  it('a build: an isolated app, its server module and a shared fleet', async () => {
    const built = spawnSync(process.execPath, [cli, 'build', ...EVERY_APP, '--json'], {
      cwd: workspace,
      encoding: 'utf-8',
      timeout: 180_000,
      env: ENV,
    })
    expect(built.status, `${built.stdout}\n${built.stderr}`).toBe(0)
    const report = JSON.parse(built.stdout) as BuildReport
    expect(report.apps.map(({ name }) => name).toSorted()).toEqual(APPS.toSorted())
    expect(report.apps.flatMap(({ warnings }) => warnings)).toEqual([])

    const dist = path.join(workspace, 'dist')
    for (const name of APPS) {
      const dir = path.join(dist, ROOT_BASE)
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, name, 'mariner-manifest.json'), 'utf-8')) as {
        files: string[]
      }
      const code = ['navigator.js', ...manifest.files]
        .filter((file) => file.endsWith('.js'))
        .map((file) => fs.readFileSync(path.join(dir, name, file), 'utf-8'))
        .join('\n')
      // Every prop of the four types; a build keeps what casts a value, a boolean's type
      expect(code, name).toMatch(/props:\{title:\{\},open:\{type:Boolean\},tags:\{\},size:\{\},tone:\{\}\}/)
    }

    const { createMarinerRenderer: create } = (await import(
      pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href
    )) as { createMarinerRenderer: typeof createMarinerRenderer }
    const renderer = create({ dist, rootBase: ROOT_BASE })
    try {
      const props = { title: 'Compass', open: '', tags: ['a', 'b'], size: 'small', tone: 'red' }
      const { islands } = await renderer.renderIslands({ islands: [{ app: 'vue-app', props }] })
      // `open: ''` is true for a boolean prop alone
      expect(islands[0]).toMatchObject({
        html: '<p data-open="true"><i class="red"><!--[-->Compass small a+b<!--]--></i></p>',
      })
    } finally {
      renderer.close()
    }
  })

  it('sail dev: an isolated app and a shared fleet, the page and the server render, a type edited', async () => {
    const port = await freePort()
    const args = ['dev', ...EVERY_APP, '--hostname', '127.0.0.1', '--port', String(port), '--no-types']
    const child = spawn(process.execPath, [cli, ...args], { cwd: workspace, env: ENV })
    running.add(child)
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
    const root = `http://127.0.0.1:${port}/${ROOT_BASE}`
    try {
      for (const until = Date.now() + 60_000; !output.includes('_render') && Date.now() < until; await sleep(25)) {
        if (child.exitCode !== null) break
      }
      expect(output).toContain('_render')
      const component = async (url: string) => {
        const answer = await fetch(`${root}/${url}`)
        // Vite's printer writes each option on a line of its own
        const code = (await answer.text()).replace(/\s+/g, ' ')
        expect(answer.status, code).toBe(200)
        return code
      }
      const COMPONENTS = ['vue-app/src/App.vue', '_fleet/pair/fleet-a/src/App.vue', '_fleet/pair/fleet-b/src/App.vue']
      for (const url of COMPONENTS) {
        const code = await component(url)
        expect(code, url).toMatch(/open: \{ type: Boolean, required: false \}/)
        expect(code, url).toMatch(/tags: \{ type: Array, required: false \}/)
        expect(code, url).toMatch(/size: \{ type: String, required: true \}/)
        expect(code, url).toMatch(/tone: \{ type: String, required: false \}/)
      }

      const rendered = await fetch(`${root}/_mariner/render`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ islands: [{ app: 'vue-app', props: { title: 'Lantern', open: '', size: 'large' } }] }),
      })
      const { islands } = (await rendered.json()) as { islands: { html: string | null; error?: string }[] }
      expect(islands[0].error).toBeUndefined()
      expect(islands[0].html).toContain('data-open="true"')

      // The component is compiled again with the type as it is now
      write('vue-app/src/types.ts', 'export interface Own { title: string; open?: boolean; price: number }\n')
      let code = ''
      for (const until = Date.now() + 10_000; Date.now() < until && !code.includes('price'); await sleep(50)) {
        code = await component('vue-app/src/App.vue')
      }
      expect(code).toMatch(/price: \{ type: Number, required: true \}/)
    } finally {
      child.kill('SIGTERM')
      if (child.exitCode === null) await new Promise((resolve) => child.once('exit', resolve))
      running.delete(child)
    }
  })
})
