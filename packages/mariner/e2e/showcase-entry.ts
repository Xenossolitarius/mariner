/**
 * E2E helper for harbor.e2e.ts: Harbor's showcase, built by `scripts/build-showcase.mjs --site <temp dir>` (the
 * `harbor` fleet with the built CLI, as the docs workflow builds it, with a 404.html of the site's own instead of the
 * docs': no `pnpm docs:build`), served under /mariner/ as GitHub Pages serves the docs (`scripts/showcase-preview.mjs`'s
 * server) on port 4801. Nothing in the repo's dist/ (the build's intermediate dir is `playground/dist/mariner/showcase/`,
 * which the script locks while it writes it). SIGTERM (playwright.config.ts) stops the server and removes the dir
 */
import { type ChildProcess, spawn } from 'node:child_process'
import fs from 'node:fs'
import type { Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const monorepoRoot = path.resolve(import.meta.dirname, '../../..')
/**
 * The script's server, imported by URL: a static import would put the script in this package's TypeScript program,
 * and the build's declarations step would write a `scripts/showcase-preview.d.mts` next to it
 */
const { createPagesServer } = (await import(
  pathToFileURL(path.join(monorepoRoot, 'scripts/showcase-preview.mjs')).href
)) as {
  createPagesServer: (options: { root: string }) => Server
}
const PORT = 4801

const site = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-showcase-e2e-'))
/** The build while it runs, then the server */
const running: { build?: ChildProcess; server?: Server } = {}

const stop = (code: number) => {
  running.build?.kill('SIGTERM')
  running.server?.close()
  fs.rmSync(site, { recursive: true, force: true })
  process.exit(code)
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => stop(0))

const output: string[] = []
const status = await new Promise<number | null>((done) => {
  const build = spawn(process.execPath, [path.join(monorepoRoot, 'scripts/build-showcase.mjs'), '--site', site], {
    cwd: monorepoRoot,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  running.build = build
  build.stdout.on('data', (chunk: Buffer) => output.push(chunk.toString()))
  build.stderr.on('data', (chunk: Buffer) => output.push(chunk.toString()))
  build.on('close', done)
})
running.build = undefined
if (status !== 0) {
  console.error(output.join(''))
  console.error('The showcase did not build (build mariner-fe first: pnpm build in packages/mariner)')
  stop(1)
}

running.server = createPagesServer({ root: site }).listen(PORT, 'localhost', () =>
  console.log(`Harbor's showcase on http://localhost:${PORT}/mariner/showcase/ (from ${site})`),
)
