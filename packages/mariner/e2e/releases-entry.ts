/**
 * E2E helper for releases.e2e.ts: three releases of the playground's `envs` app (it exports its
 * MARINER_GLOBAL_MODE, so a page can tell which code ran) built with the built CLI into dist/e2e-releases
 * (linked) and dist/e2e-releases-map (--import-map, with --public-url: its map is for pages of another origin),
 * each with --overrides (a staging dir: the built importmap.js takes ?mariner=): v1, v2 (live), and v3
 * (recorded, not promoted), then v3 a canary for 50% of users. The --import-map dir also with --overlay (its
 * importmap.js opens the overlay; the linked one has none, the default). Both are served with sail serve's server with
 * overrides on, on ports 4400 and 4401; the linked dir also with overrides off (the default) on 4402, and with
 * a secret (signed overrides only) on 4403. The dirs are removed when the server stops (playwright.config.ts
 * stops it with SIGTERM).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createServeServer } from '../src/server/serve'

const monorepoRoot = path.resolve(import.meta.dirname, '../../..')
const distDir = path.join(monorepoRoot, 'dist')
const cli = path.join(monorepoRoot, 'packages/mariner/bin/index.mjs')
const RELEASE_DIRS = { linked: 'e2e-releases', map: 'e2e-releases-map' } as const

const remove = () => {
  for (const rootBase of Object.values(RELEASE_DIRS)) {
    fs.rmSync(path.join(distDir, rootBase), { recursive: true, force: true })
  }
}

const sail = (args: string[], mode?: string) => {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: monorepoRoot,
    encoding: 'utf-8',
    env: { ...process.env, CI: '1', NO_COLOR: '1', ...(mode && { MARINER_GLOBAL_MODE: mode }) },
  })
  if (result.status !== 0) {
    throw new Error(
      `sail ${args.join(' ')} failed (build mariner-fe first: pnpm build in packages/mariner):\n${result.stderr}`,
    )
  }
}

remove()
for (const [kind, rootBase] of Object.entries(RELEASE_DIRS)) {
  const build = (release: string, ...flags: string[]) =>
    sail(
      [
        'build',
        '-n',
        'envs',
        '--rootBase',
        rootBase,
        '--release',
        release,
        ...(kind === 'map' ? ['--import-map', '--public-url', 'http://localhost:4401', '--overlay'] : []),
        '--overrides',
        ...flags,
      ],
      `release-${release}`,
    )
  build('v1')
  build('v2')
  build('v3', '--no-promote')
  sail(['promote', 'envs', 'v3', '--canary', '50', '--rootBase', rootBase])
}

/** The secret of the server on 4403 (releases.e2e.ts signs its overrides with the same) */
const E2E_OVERRIDE_SECRET = 'e2e-override-secret'

const linked = { distDir: path.join(distDir, RELEASE_DIRS.linked), rootBase: RELEASE_DIRS.linked }
// The last port is the one playwright.config.ts waits for: the others listen by then
const servers = [
  createServeServer({ ...linked, port: 4402, hostname: 'localhost', releaseTtl: 0 }),
  createServeServer({
    ...linked,
    port: 4403,
    hostname: 'localhost',
    releaseTtl: 0,
    overrides: true,
    overrideSecret: E2E_OVERRIDE_SECRET,
  }),
  createServeServer({ ...linked, port: 4400, hostname: 'localhost', releaseTtl: 0, overrides: true }),
  createServeServer({
    distDir: path.join(distDir, RELEASE_DIRS.map),
    rootBase: RELEASE_DIRS.map,
    port: 4401,
    hostname: 'localhost',
    releaseTtl: 0,
    overrides: true,
  }),
]
console.log(
  'Releases served on http://localhost:4400 (linked) and http://localhost:4401 (--import-map) with overrides, 4402 without, 4403 signed',
)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    for (const { server } of servers) server.close()
    remove()
    process.exit(0)
  })
}
