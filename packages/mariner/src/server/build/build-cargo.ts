import { build, type Logger } from 'vite'
import { MARINER_ENV_PREFIX, FILES } from '../../constants'
import type { MarinerProject } from '../../setup'
import { findCargoFile } from '../cargo'

/**
 * Runtime and inline cargo: bundles the app's cargo into `cargo.js` for `sail serve` to run per request.
 * `customLogger`: Vite's logger for it (`sail build` reports the lines as its app's)
 */
export const buildCargo = async (project: MarinerProject, outDir: string, customLogger?: Logger) => {
  const entry = findCargoFile(project.root)
  if (!entry) return

  await build({
    appType: 'custom',
    // With a logger of its own, Rolldown's reporter must not print past it (see QUIET_REPORTER in build.ts)
    ...(customLogger && { customLogger, logLevel: 'warn' as const }),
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
