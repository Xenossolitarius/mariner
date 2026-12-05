import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MarinerProject } from '../../setup'
import { resolveFleetPublicAssets } from './resolve-fleet-public-assets'
import { callResolveId, filteredOut } from './__integration__/hooks'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-fleet-public-'))
const project = (mariner: string) => ({ mariner, root: path.join(base, mariner) }) as MarinerProject
const app1 = project('app1')
const shared = project('shared')

beforeAll(() => {
  for (const [app, files] of [
    [app1, ['vite.svg']],
    [shared, ['vite.svg', 'only-shared.png']],
  ] as const) {
    fs.mkdirSync(path.join(app.root, 'public'), { recursive: true })
    for (const file of files) fs.writeFileSync(path.join(app.root, 'public', file), file)
  }
})

afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

describe('resolveFleetPublicAssets', () => {
  const plugin = resolveFleetPublicAssets([app1, shared])

  it("resolves a root-relative URL to the file in the importing app's public dir", () => {
    expect(callResolveId(plugin, '/vite.svg', path.join(shared.root, 'src', 'App.vue'))).toBe(
      path.join(shared.root, 'public', 'vite.svg'),
    )
    expect(callResolveId(plugin, '/vite.svg', path.join(app1.root, 'src', 'App.vue?vue&type=script'))).toBe(
      path.join(app1.root, 'public', 'vite.svg'),
    )
  })

  it("falls back to the other apps' public dirs, and keeps the query", () => {
    expect(callResolveId(plugin, '/only-shared.png?url', path.join(app1.root, 'navigator.ts'))).toBe(
      `${path.join(shared.root, 'public', 'only-shared.png')}?url`,
    )
  })

  it('returns null for files in no public dir', () => {
    expect(callResolveId(plugin, '/missing.svg', path.join(app1.root, 'navigator.ts'))).toBeNull()
  })

  it("never sees bare imports or Vite's own URLs", () => {
    expect(callResolveId(plugin, 'vue')).toBe(filteredOut)
    expect(callResolveId(plugin, '/@vite/client')).toBe(filteredOut)
    expect(callResolveId(plugin, './logo.png')).toBe(filteredOut)
  })
})
