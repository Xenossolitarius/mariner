/**
 * E2E helper for nitro.e2e.ts (mariner-fe/nitro, experimental): a workspace of its own (in the system's temp
 * dir) with three plain apps, one per cargo mode (`inline-app`, `runtime-app` from `--cargo runtime`,
 * `build-app`), built with the built CLI twice into `dist/e2e-nitro` (v1, then v2 live; MARINER_E2E_RELEASE is
 * each build's name), with a 50% canary of inline-app v1. Then a Nitro project around it (`nitro build`, node
 * preset; the module with overrides on, a cache rule over runtime-app's cargo-data.js and one over inline-app's
 * navigator.js, keyed by what the release choice reads), run from `.output/server/index.mjs` on port 4601.
 * SIGTERM (playwright.config.ts) stops it and removes the workspace.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { NITRO_E2E } from './nitro-workspace'

const pkgDir = path.resolve(import.meta.dirname, '..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const { workspace, rootBase, port } = NITRO_E2E

const remove = () => fs.rmSync(workspace, { recursive: true, force: true })

/** An app that renders, as JSON, the release its code is from, its cargo and its props */
const navigator = (app: string) => `const cargo = useCargo()
export const navigator = {
  mount(element, props = {}) {
    const render = (next) => {
      const out = document.createElement('pre')
      out.dataset.app = ${JSON.stringify(app)}
      out.textContent = JSON.stringify({ code: import.meta.env.MARINER_E2E_RELEASE, cargo, props: next })
      element.replaceChildren(out)
    }
    render(props)
    return { update: render, unmount: () => element.replaceChildren() }
  },
}
`
/** Its cargo: the release it was built in, and a value new on every run */
const CARGO = `export const cargo = async () => ({
  release: import.meta.env.MARINER_E2E_RELEASE,
  run: Date.now() + Math.random(),
})
`
const APPS: Record<string, string> = {
  'inline-app': "{ mariner: 'inline-app', cargo: { mode: 'inline' } }",
  'runtime-app': "{ mariner: 'runtime-app' }",
  'build-app': "{ mariner: 'build-app', cargo: { mode: 'build' } }",
}

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}

const run = (args: string[], env: Record<string, string> = {}) => {
  const result = spawnSync(process.execPath, args, {
    cwd: workspace,
    encoding: 'utf-8',
    env: { ...process.env, CI: '1', NO_COLOR: '1', ...env },
  })
  if (result.status !== 0) {
    throw new Error(
      `${args.join(' ')} failed (build mariner-fe first: pnpm build in packages/mariner):\n${result.stderr}`,
    )
  }
}

remove()
write('package.json', '{ "name": "nitro-e2e", "private": true, "type": "module" }\n')
for (const [app, config] of Object.entries(APPS)) {
  write(`${app}/mariner.config.js`, `export default ${config}\n`)
  write(`${app}/navigator.js`, navigator(app))
  write(`${app}/cargo.js`, CARGO)
}
for (const release of ['v1', 'v2']) {
  run([cli, 'build', '--all', '--cargo', 'runtime', '--rootBase', rootBase, '--release', release, '--overrides'], {
    MARINER_E2E_RELEASE: release,
  })
}
run([cli, 'promote', 'inline-app', 'v1', '--canary', '50', '--rootBase', rootBase])

// The Nitro project: its packages linked as an install would, and its config
fs.mkdirSync(path.join(workspace, 'node_modules'), { recursive: true })
fs.symlinkSync(fs.realpathSync(path.join(pkgDir, 'node_modules/nitro')), path.join(workspace, 'node_modules/nitro'))
fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'))
const rules = {
  [`/${rootBase}/runtime-app/cargo-data.js`]: {
    cache: { maxAge: 60, allowCookies: ['mariner_release'], varies: ['mariner-release'], sendCacheControl: false },
  },
  [`/${rootBase}/inline-app/navigator.js`]: {
    cache: {
      maxAge: 60,
      allowCookies: ['mariner_release', 'mariner_seed'],
      varies: ['mariner-release'],
      allowQuery: ['mariner', 'mariner_seed'],
      sendCacheControl: false,
    },
  },
}
write(
  'nitro.config.mjs',
  `import { defineConfig } from 'nitro'
import { mariner } from 'mariner-fe/nitro'

export default defineConfig({
  compatibilityDate: '2026-12-01',
  modules: [mariner({ dist: './dist', rootBase: ${JSON.stringify(rootBase)}, overrides: true })],
  routeRules: ${JSON.stringify(rules, null, 2)},
})
`,
)
run([path.join(workspace, 'node_modules/nitro/dist/cli/index.mjs'), 'build', '--preset', 'node'])

const server = spawn(process.execPath, [path.join(workspace, '.output/server/index.mjs')], {
  cwd: workspace,
  env: { ...process.env, PORT: String(port), HOST: 'localhost' },
  stdio: 'inherit',
})
console.log(`Nitro serves ${rootBase} on http://localhost:${port}/${rootBase}`)

const stop = () => {
  server.kill('SIGKILL')
  remove()
  process.exit(0)
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop)
server.on('exit', (code) => {
  remove()
  process.exit(code ?? 1)
})
