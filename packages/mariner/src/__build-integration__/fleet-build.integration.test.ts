import './production-env'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { buildFleet } from '../server/build/fleet'
import type { AppManifest } from '../server/build/navigator-output'
import { linkDist } from '../server/link/link'
import { importSpecifiers, loadParser } from '../server/link/specifiers'
import type { BuildServerOptions } from '../server/options'
import { buildSharedDeps } from '../server/shared/build-shared'
import { getMarinerSetup, type MarinerProject } from '../setup'
import { resolveFleetGroups } from '../setup/fleet'
import { readNavigatorCode } from './navigator-code'

// The playground's shared-vue fleet (app1, tailwind-vue, shared) built in one Vite build, as
// `sail build --fleet shared-vue` does. Into its own root base, so the shared dist/ stays as it is.

const monorepoRoot = path.resolve(__dirname, '../../../..')
const rootBase = 'fleet-build-test'
const distDir = path.join(monorepoRoot, 'dist', rootBase)
let originalCwd: string
let projects: MarinerProject[]

beforeAll(async () => {
  originalCwd = process.cwd()
  process.chdir(monorepoRoot)
  await fs.rm(distDir, { recursive: true, force: true })

  const env = { command: 'build', mode: 'production' } as const
  const setup = await getMarinerSetup(env)
  projects = setup.projects.filter((project) => project.isValid)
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

  it('records the other apps of the fleet as navigators, not as files of its own', async () => {
    const manifest = JSON.parse(await fs.readFile(path.join(distDir, 'app1', 'mariner-manifest.json'), 'utf-8'))
    expect((manifest as AppManifest).navigators).toEqual(['lazy', 'shared'])
    expect(manifest.files).not.toContain('../shared/navigator.js')
    expect(Object.keys(manifest.integrity)).toEqual(
      expect.not.arrayContaining(['../shared/navigator.js', '../tailwind-vue/navigator.js']),
    )
  })

  it('links: the navigators and the chunks they share import the shared packages by their hashed URLs', async () => {
    await buildSharedDeps({ distRoot: distDir, rootBase, mode: 'production', projects })
    const result = await linkDist({ distRoot: distDir, rootBase })
    expect(result).toMatchObject({ missingShared: {}, missingFiles: [], cycles: [] })
    // lazy is not in this build
    expect(result.missingNavigators).toEqual({ lazy: ['app1'] })

    const parser = await loadParser()
    const files = (await fs.readdir(distDir, { recursive: true })).filter((file) => file.endsWith('.js'))
    const shared: string[] = []
    for (const file of files) {
      const code = await fs.readFile(path.join(distDir, file), 'utf-8')
      for (const { value } of importSpecifiers(parser, file, code)) if (value.includes('/_shared/')) shared.push(value)
    }
    expect(shared.length).toBeGreaterThan(0)
    for (const url of shared) expect(url).toMatch(new RegExp(`^/${rootBase}/_shared/.+-[\\w-]{8}\\.js$`))
    expect((await linkDist({ distRoot: distDir, rootBase, dryRun: true })).changed).toEqual([])
  }, 120000)
})
