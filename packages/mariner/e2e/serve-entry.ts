/**
 * E2E helper: builds all navigators with runtime cargo (`--cargo runtime`: each imports its
 * cargo-data.js), the shared dependencies and the cargo files, links them as `sail build` does,
 * then starts the serve server on port 4200.
 */
import path from 'node:path'
import { getMarinerSetup } from '../src/setup'
import { buildNavigator } from '../src/server/build/build'
import { buildCargo } from '../src/server/build/build-cargo'
import { linkDist } from '../src/server/link/link'
import { buildSharedDeps } from '../src/server/shared/build-shared'
import { createServeServer } from '../src/server/serve'
import type { ServerOptions } from '../src/server/options'

const monorepoRoot = path.resolve(import.meta.dirname, '../../..')
const runtimeDistDir = path.join(monorepoRoot, '.mariner-serve-e2e', 'dist')

import fs from 'node:fs'

// Discover projects from monorepo root (before chdir)
const setup = await getMarinerSetup({ command: 'build', mode: 'production' })

// Build into isolated dir
const workDir = path.join(monorepoRoot, '.mariner-serve-e2e')
fs.mkdirSync(workDir, { recursive: true })
process.chdir(workDir)
const projects = setup.projects.filter((p) => p.isValid)

const opts: ServerOptions = {
  setup: { projects, global: { fleet: null } },
  projects,
  env: { command: 'build', mode: 'production' },
  cargo: 'runtime',
  rootBase: '',
} as ServerOptions

console.log('Building client bundles (runtime cargo)...')
for (const project of projects) {
  await buildNavigator(opts, project)
}

console.log('Building shared dependencies...')
await buildSharedDeps({ distRoot: runtimeDistDir, mode: 'production', projects })

console.log('Building cargo files...')
for (const project of projects) {
  const outDir = path.join(runtimeDistDir, project.mariner!)
  await buildCargo(project, outDir)
}

console.log('Linking...')
await linkDist({ distRoot: runtimeDistDir })

fs.mkdirSync(runtimeDistDir, { recursive: true })
console.log('Starting serve server...')
createServeServer({
  distDir: runtimeDistDir,
  rootBase: '',
  port: 4200,
  hostname: 'localhost',
})

console.log('Serve server listening on http://localhost:4200')

process.on('SIGINT', () => {
  fs.rmSync(path.join(monorepoRoot, '.mariner-serve-e2e'), { recursive: true, force: true })
  process.exit(0)
})
