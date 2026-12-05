import { build } from 'vite'
import { MARINER_ENV_PREFIX, FILES } from '../../constants'
import type { MarinerProject } from '../../setup'
import { findCargoFile } from '../cargo'

/** SSR builds: bundles the app's cargo into `cargo.js` for `sail serve` to run per request */
export const buildCargo = async (project: MarinerProject, outDir: string) => {
  const entry = findCargoFile(project.root)
  if (!entry) return

  await build({
    appType: 'custom',
    mode: 'production',
    envPrefix: MARINER_ENV_PREFIX,
    configFile: false,
    root: project.root,
    build: {
      outDir,
      emptyOutDir: false,
      modulePreload: { polyfill: false },
      rolldownOptions: {
        input: entry,
        output: {
          format: 'esm',
          entryFileNames: `${FILES.cargo}.js`,
        },
        preserveEntrySignatures: 'exports-only',
      },
    },
  })
}
