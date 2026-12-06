import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import type { BuildReport } from '../server/build/events'
import type { AppManifest } from '../server/build/navigator-output'
import type { CheckReport } from '../server/check/compare'

// sail check and sail build's breaking-export warning through the built CLI (`pnpm build` first): app1 and
// shared (app1 imports pinia and useCounter from navigator:shared, and lazy, which is not built here) built under a root base of their own in the repo's
// dist/, copies of it with a manifest changed by hand, and a served copy for --against. All removed after

const pkgDir = path.resolve(__dirname, '../..')
const monorepoRoot = path.resolve(pkgDir, '../..')
const distDir = path.join(monorepoRoot, 'dist')
const ROOT_BASES = ['it-check', 'it-check-broken', 'it-check-warn']

const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1' }
const cli = path.join(pkgDir, 'bin/index.mjs')
const sail = (args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { cwd: monorepoRoot, encoding: 'utf-8', timeout: 120_000, env: ENV })

/** The same, while this process answers HTTP (a served dir for --against) */
const sailAsync = async (args: string[]) => {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [cli, ...args], {
      cwd: monorepoRoot,
      encoding: 'utf-8',
      env: ENV,
    })
    return { status: 0, stdout, stderr }
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string }
    return { status: failed.code, stdout: failed.stdout, stderr: failed.stderr }
  }
}

const manifestFile = (rootBase: string, app: string) => path.join(distDir, rootBase, app, 'mariner-manifest.json')
const readManifest = (rootBase: string, app: string) =>
  JSON.parse(fs.readFileSync(manifestFile(rootBase, app), 'utf-8')) as AppManifest
const editManifest = (rootBase: string, app: string, edit: (manifest: AppManifest) => AppManifest) =>
  fs.writeFileSync(manifestFile(rootBase, app), JSON.stringify(edit(readManifest(rootBase, app)), null, 2))

/** A copy of the it-check build under another root base */
const copyBuild = (rootBase: string) =>
  fs.cpSync(path.join(distDir, 'it-check'), path.join(distDir, rootBase), { recursive: true })

beforeAll(() => {
  for (const rootBase of ROOT_BASES) fs.rmSync(path.join(distDir, rootBase), { recursive: true, force: true })
  const built = sail(['build', '-n', 'app1,shared', '--rootBase', 'it-check', '--json'])
  expect(built.status, built.stderr).toBe(0)
}, 180_000)

afterAll(() => {
  for (const rootBase of ROOT_BASES) fs.rmSync(path.join(distDir, rootBase), { recursive: true, force: true })
})

describe('sail check', () => {
  it('a build records the names each app imports from the others', () => {
    // navigator:lazy is a dynamic import(): every name
    expect(readManifest('it-check', 'app1').imports).toEqual({ lazy: ['*'], shared: ['pinia', 'useCounter'] })
    expect(readManifest('it-check', 'shared').imports).toEqual({})
    expect(readManifest('it-check', 'shared').exports).toContain('pinia')
  })

  it('passes a build whose imports are all exported', () => {
    const result = sail(['check', '--rootBase', 'it-check'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('Every import is exported: 1 pair of 2 apps checked')
    // lazy is not in this build: a warning, not a failure
    expect(result.stderr).toContain('app1 imports navigator:lazy, which is not here')
  })

  it('fails (exit code 1) when an app imports a name the other no longer exports; --json for CI', () => {
    copyBuild('it-check-broken')
    editManifest('it-check-broken', 'shared', (manifest) => ({ ...manifest, exports: [] }))

    const result = sail(['check', '--rootBase', 'it-check-broken', '--json'])

    expect(result.status).toBe(1)
    const report = JSON.parse(result.stdout) as CheckReport
    expect(report.problems).toEqual([
      expect.objectContaining({ consumer: 'app1', provider: 'shared', missing: ['pinia', 'useCounter'] }),
    ])
    expect(result.stderr).toContain(
      'app1 imports pinia, useCounter from navigator:shared, which shared does not export',
    )
  })

  it('--against a served URL: the deployed apps against the dist dir, both ways', async () => {
    // The good build, deployed: its app1 imports pinia, which the broken dist dir's shared lacks
    const root = path.join(distDir, 'it-check')
    const server = http.createServer((req, res) => {
      const file = path.join(root, decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname))
      if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404).end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(fs.readFileSync(file))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      // Only shared is deployed from the broken dir: app1 is the deployed one
      fs.rmSync(path.join(distDir, 'it-check-broken', 'app1'), { recursive: true })
      const result = await sailAsync(['check', '--rootBase', 'it-check-broken', '--against', url])
      expect(result.status).toBe(1)
      expect(`${result.stdout}${result.stderr}`).toContain(
        'app1 (deployed) imports pinia, useCounter from navigator:shared, which shared does not export',
      )
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('sail build warns (breaking-export) when an app it builds drops a name another app imports', () => {
    copyBuild('it-check-warn')
    // As if app1 had been built against a shared exporting one more name
    editManifest('it-check-warn', 'app1', (manifest) => ({
      ...manifest,
      imports: { ...manifest.imports, shared: ['gone', 'pinia', 'useCounter'] },
    }))

    const result = sail(['build', '-n', 'shared', '--rootBase', 'it-check-warn', '--json'])

    expect(result.status, result.stderr).toBe(0)
    const report = JSON.parse(result.stdout) as BuildReport
    expect(report.apps.find((app) => app.name === 'shared')?.warnings).toContainEqual({
      code: 'breaking-export',
      message: 'no longer exports gone, which app1 imports (sail check)',
    })
  }, 120_000)
})
