/**
 * E2E helper for edge.e2e.ts: a workspace of its own (in the system's temp dir) with two plain apps that render
 * what they run: `canary-app` (the release its code is from) and `lib-app` (also the version of `tiny-lib`, a
 * package it shares from its own node_modules). Built with the built CLI twice into `dist/cdn` (v1 with
 * tiny-lib 1.2.3, then v2 with 1.2.4, live), with --overrides; then canary-app's v1 a canary for 50% of users.
 * The dir is served as a static host does (files only, no Mariner) on port 4701, the origin, and Mariner's
 * handler reads it over fetch on port 4702 (`createMarinerHandler({ origin })`, overrides on), the edge.
 * SIGTERM (playwright.config.ts) removes the workspace.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createMarinerHandler } from '../src/server/serve/mariner-handler'
import { toNodeListener } from '../src/server/serve/node-adapter'
import { EDGE_E2E } from './edge-workspace'

const monorepoRoot = path.resolve(import.meta.dirname, '../../..')
const cli = path.join(monorepoRoot, 'packages/mariner/bin/index.mjs')
const { workspace, rootBase, originPort, edgePort } = EDGE_E2E
const dist = path.join(workspace, 'dist')

const remove = () => fs.rmSync(workspace, { recursive: true, force: true })

/** An app that renders, as JSON, the release its code is from (and what else it is given) */
const navigator = (app: string, imports = '', extra = '') => `${imports}export const navigator = {
  mount(element) {
    const out = document.createElement('pre')
    out.dataset.app = ${JSON.stringify(app)}
    out.textContent = JSON.stringify({ code: import.meta.env.MARINER_E2E_RELEASE${extra} })
    element.replaceChildren(out)
    return { update() {}, unmount: () => element.replaceChildren() }
  },
}
`

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}

const sail = (args: string[], release?: string) => {
  const result = spawnSync(process.execPath, [cli, ...args, '--rootBase', rootBase], {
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
write('package.json', '{ "name": "edge-e2e", "private": true, "type": "module" }\n')
write('canary-app/mariner.config.js', "export default { mariner: 'canary-app' }\n")
write('canary-app/navigator.js', navigator('canary-app'))
write('lib-app/mariner.config.js', "export default { mariner: 'lib-app', shared: ['tiny-lib'] }\n")
write('lib-app/navigator.js', navigator('lib-app', "import { tiny } from 'tiny-lib'\n", ', tiny'))
for (const [release, version] of [
  ['v1', '1.2.3'],
  ['v2', '1.2.4'],
]) {
  write(
    'lib-app/node_modules/tiny-lib/package.json',
    JSON.stringify({ name: 'tiny-lib', version, type: 'module', exports: './index.js' }),
  )
  write('lib-app/node_modules/tiny-lib/index.js', `export const tiny = '${version}'\n`)
  sail(['build', '--all', '--release', release, '--overrides'], release)
}
sail(['promote', 'canary-app', 'v1', '--canary', '50'])

// The origin: the dir as a static host serves it (no listing, no headers of Mariner's)
const origin = http.createServer((req, res) => {
  const file = path.join(dist, decodeURIComponent(new URL(req.url!, 'http://origin').pathname))
  if (!file.startsWith(dist + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    res.writeHead(404).end()
    return
  }
  res.writeHead(200, { 'Content-Type': file.endsWith('.json') ? 'application/json' : 'text/javascript' })
  res.end(fs.readFileSync(file))
})
origin.listen(originPort, 'localhost')

// The edge: Mariner's handler over the origin, asking it again on every request (ttl 0: the test changes the dir)
const handler = createMarinerHandler({
  origin: { url: `http://localhost:${originPort}/${rootBase}/`, ttl: 0 },
  rootBase,
  overrides: true,
  releaseTtl: 0,
})
// The last port is the one playwright.config.ts waits for
const edge = http.createServer(toNodeListener(handler))
edge.listen(edgePort, 'localhost', () => {
  console.log(`Edge on http://localhost:${edgePort}/${rootBase} over the static origin on ${originPort}`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    edge.close()
    origin.close()
    handler.close()
    remove()
    process.exit(0)
  })
}
