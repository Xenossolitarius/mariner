/**
 * E2E helper for cargo-modes.e2e.ts: a workspace of its own (in the system's temp dir) with three plain apps
 * that render what they got (their release, their cargo, their props): `inline-app` (`cargo: { mode: 'inline' }`
 * in its config), `runtime-app` (no mode: `--cargo runtime` gives it one) and `build-app` (`cargo: { mode:
 * 'build' }`, which wins over the flag). Built with the built CLI twice into `dist/e2e-cargo` (v1, then v2
 * live; MARINER_E2E_RELEASE is each build's name, in the code and in the cargo), with --overrides, and served
 * by sail serve's server on port 4501 with overrides on. SIGTERM (playwright.config.ts) removes the workspace.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createServeServer } from '../src/server/serve'
import { CARGO_E2E } from './cargo-modes-workspace'

const monorepoRoot = path.resolve(import.meta.dirname, '../../..')
const cli = path.join(monorepoRoot, 'packages/mariner/bin/index.mjs')
const { workspace, rootBase, port } = CARGO_E2E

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
/** Its cargo: the release it was built in, a value new on every run, and text a page must not take for HTML */
const CARGO = `export const cargo = async () => ({
  release: import.meta.env.MARINER_E2E_RELEASE,
  run: Date.now() + Math.random(),
  html: '</script><!-- \\u2028',
})
`
const APPS: Record<string, string> = {
  'inline-app': "{ mariner: 'inline-app', cargo: { mode: 'inline' } }",
  'runtime-app': "{ mariner: 'runtime-app' }",
  'build-app': "{ mariner: 'build-app', cargo: { mode: 'build' } }",
}

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

const sail = (args: string[], release?: string) => {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: workspace,
    encoding: 'utf-8',
    env: { ...process.env, CI: '1', NO_COLOR: '1', ...(release && { MARINER_E2E_RELEASE: release }) },
  })
  if (result.status !== 0) {
    throw new Error(
      `sail ${args.join(' ')} failed (build mariner-fe first: pnpm build in packages/mariner):\n${result.stderr}`,
    )
  }
}

remove()
write(path.join(workspace, 'package.json'), '{ "name": "cargo-modes-e2e", "private": true, "type": "module" }\n')
for (const [app, config] of Object.entries(APPS)) {
  write(path.join(workspace, app, 'mariner.config.js'), `export default ${config}\n`)
  write(path.join(workspace, app, 'navigator.js'), navigator(app))
  write(path.join(workspace, app, 'cargo.js'), CARGO)
}
for (const release of ['v1', 'v2']) {
  sail(['build', '--all', '--cargo', 'runtime', '--rootBase', rootBase, '--release', release, '--overrides'], release)
}

const { server } = createServeServer({
  distDir: path.join(workspace, 'dist', rootBase),
  rootBase,
  port,
  hostname: 'localhost',
  releaseTtl: 0,
  overrides: true,
})
console.log(`Cargo modes served on http://localhost:${port}/${rootBase}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close()
    remove()
    process.exit(0)
  })
}
