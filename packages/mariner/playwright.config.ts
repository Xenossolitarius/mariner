import { defineConfig, devices, type Project } from '@playwright/test'
import path from 'node:path'

const monorepoRoot = path.resolve(import.meta.dirname, '../..')
const cli = path.join(monorepoRoot, 'packages/mariner/src/cli/main.ts')

// Every project runs in Chromium. Firefox and WebKit (Safari) run the shared dependency and import
// map tests only on request: `pnpm test:e2e:browsers` sets E2E_BROWSERS=1
const otherBrowsers: Project[] =
  process.env.E2E_BROWSERS === '1'
    ? [
        { name: 'built-client-firefox', device: devices['Desktop Firefox'] },
        { name: 'built-client-webkit', device: devices['Desktop Safari'] },
      ].map(({ name, device }) => ({
        name,
        testMatch: 'built-client.e2e.ts',
        grep: /shared dependencies|import map/,
        use: { ...device, baseURL: 'http://localhost:4173' },
      }))
    : []

export default defineConfig({
  testDir: './e2e',
  timeout: 30000,
  retries: 0,
  snapshotPathTemplate: '{testDir}/{testFileDir}/{testFileName}-snapshots/{arg}{ext}',
  projects: [
    {
      name: 'dev-server',
      testMatch: 'dev-server.e2e.ts',
      use: {
        baseURL: 'http://localhost:3000',
      },
    },
    {
      name: 'built-client',
      testMatch: 'built-client.e2e.ts',
      use: {
        baseURL: 'http://localhost:4173',
      },
    },
    {
      name: 'dev-build-sync',
      testMatch: 'dev-build-sync.e2e.ts',
      use: {
        baseURL: 'http://localhost:3000',
      },
    },
    {
      name: 'html-snapshots',
      testMatch: 'html-snapshots.e2e.ts',
      use: {
        baseURL: 'http://localhost:3000',
      },
    },
    {
      name: 'screenshots',
      testMatch: 'screenshots.e2e.ts',
      use: {
        baseURL: 'http://localhost:3000',
      },
    },
    {
      name: 'shared-fleet',
      testMatch: 'shared-fleet.e2e.ts',
      use: {
        baseURL: 'http://localhost:3001',
      },
    },
    {
      name: 'cargo-serve',
      testMatch: 'cargo-serve.e2e.ts',
      use: {
        baseURL: 'http://localhost:4200',
      },
    },
    {
      name: 'tailwind-vue',
      testMatch: 'tailwind-vue.e2e.ts',
      use: {
        baseURL: 'http://localhost:3001',
      },
    },
    ...otherBrowsers,
  ],
  webServer: [
    {
      command: `npx tsx ${cli} dev --all`,
      cwd: monorepoRoot,
      url: 'http://localhost:3000/shared/navigator.js',
      reuseExistingServer: true,
      timeout: 30000,
    },
    {
      // --dev: read files per request (tests add index.html after start); --dotfiles: serve .vite/manifest.json
      command: `npx sirv ${path.join(monorepoRoot, 'dist')} --port 4173 --cors --dev --dotfiles`,
      port: 4173,
      reuseExistingServer: true,
      timeout: 10000,
    },
    {
      command: `npx tsx ${cli} dev --all --fleet shared-vue --port 3001`,
      cwd: monorepoRoot,
      url: 'http://localhost:3001/shared-vue/shared/navigator.js',
      reuseExistingServer: true,
      timeout: 30000,
    },
    {
      command: `npx tsx ${path.join(monorepoRoot, 'packages/mariner/e2e/serve-entry.ts')}`,
      cwd: monorepoRoot,
      port: 4200,
      reuseExistingServer: true,
      timeout: 120000,
    },
  ],
})
