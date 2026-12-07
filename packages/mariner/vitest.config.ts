import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // The Lighthouse and Helm bindings (and the Helm core) import their cores by package name (kept external
    // in the build): the source here
    alias: [
      {
        find: /^mariner-fe\/lighthouse$/,
        replacement: fileURLToPath(new URL('./src/lighthouse/index.ts', import.meta.url)),
      },
      {
        find: /^mariner-fe\/helm$/,
        replacement: fileURLToPath(new URL('./src/helm/index.ts', import.meta.url)),
      },
    ],
  },
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        '**/*.test.ts',
        '**/*.d.ts',
        '**/__integration__/**',
        '**/__build-integration__/**',
        '**/index.ts',
        'src/cli/main.ts',
        'src/cli/commands/**',
        'src/server/build/worker.ts',
        'src/server/generate-types/worker.ts',
        'src/server/worker-pool.ts',
        'src/setup/types.ts',
      ],
    },
  },
})
