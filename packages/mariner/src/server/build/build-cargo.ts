import { build, type InlineConfig, type Logger } from 'vite'
import { MARINER_ENV_PREFIX } from '../../constants'
import { BUILT_CARGO } from '../../constants/built-cargo'
import type { MarinerProject } from '../../setup'
import { findCargoFile } from '../cargo'

/**
 * `cargo.mjs` is server code: it runs in `sail serve`, the render service or a Nitro server, per request, so
 * `process.env` (and `global.process.env`, `globalThis.process.env`) stays as written and reads the server's
 * environment when the cargo runs. Vite's client build would make it `{}`, so `process.env.API_URL` was always
 * undefined. `process.env.NODE_ENV` is still replaced as the build's (Vite's value: the build process's
 * `NODE_ENV`, else the mode), so a bundled library's development branches stay out of the file
 */
export const cargoEnvOptions = (nodeEnv = process.env.NODE_ENV || 'production') => {
  const value = JSON.stringify(nodeEnv)
  return {
    define: {
      'process.env.NODE_ENV': value,
      'global.process.env.NODE_ENV': value,
      'globalThis.process.env.NODE_ENV': value,
    },
    environments: { client: { keepProcessEnv: true } },
  } satisfies InlineConfig
}

/**
 * Runtime and inline cargo: bundles the app's cargo into `cargo.mjs` for `sail serve` to run per request: one file
 * (its dynamic imports inlined), an ES module whatever the nearest `package.json` says. `process.env` is read when it
 * runs (`cargoEnvOptions`); `import.meta.env` (the `MARINER_` variables, the mode) is the build's.
 * `customLogger`: Vite's logger for it (`sail build` reports the lines as its app's)
 */
export const buildCargo = async (project: MarinerProject, outDir: string, customLogger?: Logger) => {
  const entry = findCargoFile(project.root)
  if (!entry) return

  await build({
    ...cargoEnvOptions(),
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
          entryFileNames: BUILT_CARGO,
          // One module: a chunk next to it would be a `.js` file (and served to browsers)
          codeSplitting: false,
        },
        preserveEntrySignatures: 'exports-only',
      },
    },
  })
}
