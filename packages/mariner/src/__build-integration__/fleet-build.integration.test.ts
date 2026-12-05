import './production-env'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { buildFleet } from '../server/build/fleet'
import type { BuildServerOptions } from '../server/options'
import { getMarinerSetup } from '../setup'
import { resolveFleetGroups } from '../setup/fleet'
import { readNavigatorCode } from './navigator-code'

// The playground's shared-vue fleet (app1, tailwind-vue, shared) built in one Vite build, as
// `sail build --fleet shared-vue` does. Into its own root base, so the shared dist/ stays as it is.

const monorepoRoot = path.resolve(__dirname, '../../../..')
const rootBase = 'fleet-build-test'
const distDir = path.join(monorepoRoot, 'dist', rootBase)
let originalCwd: string

beforeAll(async () => {
  originalCwd = process.cwd()
  process.chdir(monorepoRoot)
  await fs.rm(distDir, { recursive: true, force: true })

  const env = { command: 'build', mode: 'production' } as const
  const setup = await getMarinerSetup(env)
  const projects = setup.projects.filter((project) => project.isValid)
  const fleetGroups = resolveFleetGroups(setup.global.fleet, projects, 'shared-vue')
  const options: BuildServerOptions = { setup, projects, fleetGroups, env, rootBase }

  await buildFleet(
    options,
    fleetGroups.find((group) => group.name === 'shared-vue')!,
  )
}, 120000)

afterAll(async () => {
  await fs.rm(distDir, { recursive: true, force: true })
  process.chdir(originalCwd)
})

describe('shared fleet build', () => {
  it('builds every app of the fleet', async () => {
    for (const app of ['app1', 'tailwind-vue', 'shared']) {
      expect(await readNavigatorCode(path.join(distDir, app))).toContain('export')
    }
  })

  it('finds a fleet app\'s public file: app1\'s <img src="/vite.svg"> (small, so Vite inlines it)', async () => {
    // The fleet's root (playground/) has no public dir of its own; the file is in app1/public/
    const code = await readNavigatorCode(path.join(distDir, 'app1'))
    expect(code).toContain('IconifyId1813088fe1fbc01fb466') // a gradient id only vite.svg has
  })

  it('bundles navigators of the same fleet and keeps the others external', async () => {
    const code = await readNavigatorCode(path.join(distDir, 'app1'))
    expect(code).not.toContain(`/${rootBase}/shared/navigator.js`)
    // app1's HelloWorld.vue imports navigator:lazy, which is not in the fleet
    expect(code).toContain(`/${rootBase}/lazy/navigator.js`)
  })
})
