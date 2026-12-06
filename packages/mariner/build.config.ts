import { defineBuildConfig } from 'obuild/config'

// license: obuild now strips comments from bundled code, so THIRD-PARTY-LICENSES.md is where the
// bundled dependencies' licenses ship; keep it a plain, readable file instead of the default .gz
export default defineBuildConfig({
  entries: [
    // Library entries (consumed by user code) — with declarations
    {
      type: 'bundle',
      input: ['src/index.ts', 'src/navigator/index.ts', 'src/server/plugins/index.ts'],
      dts: true,
      license: { gzip: false },
      rolldown: {
        external: ['vite', 'defu', 'vue', 'react', 'react-dom/client'],
      },
    },
    // Workers (internal, no types needed)
    {
      type: 'bundle',
      input: ['src/server/build/worker.ts', 'src/server/generate-types/worker.ts'],
      dts: false,
      license: { gzip: false },
      rolldown: {
        external: ['vite', 'rolldown', 'rolldown-plugin-dts', 'defu', 'vue', 'react', 'react-dom/client'],
      },
    },
    // CLI (standalone bundle, inline deps)
    {
      type: 'bundle',
      input: ['src/cli/index.ts'],
      dts: false,
      license: { gzip: false },
      rolldown: {
        external: [
          'vite',
          'rolldown',
          'rolldown-plugin-dts',
          'fsevents',
          'node:buffer',
          'node:child_process',
          'node:crypto',
          'node:fs',
          'node:fs/promises',
          'node:http',
          'node:https',
          'node:os',
          'node:path',
          'node:process',
          'node:url',
          'node:worker_threads',
        ],
      },
    },
  ],
  hooks: {
    // obuild keeps every `#…` import external, meant for a package's own "imports" map. mariner-fe has
    // none, so a bundled dependency's internal `#…` import left external breaks the published CLI
    // (ERR_PACKAGE_IMPORT_NOT_DEFINED: chalk's `#ansi-styles` once did). Let Rolldown resolve them
    // through the dependency's own package.json instead; package-build.integration.test.ts checks dist.
    rolldownConfig(config) {
      if (Array.isArray(config.external)) {
        config.external = config.external.filter((rule) => !(rule instanceof RegExp && rule.source === '^#'))
      }
    },
  },
})
