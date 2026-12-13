import { build, type InlineConfig, type Logger } from 'vite'
import { MARINER_ENV_PREFIX } from '../../constants'
import { BUILT_CARGO } from '../../constants/built-cargo'
import type { MarinerProject } from '../../setup'
import { findCargoFile } from '../cargo'
import { nodeBuiltins } from '../plugins/node-builtins'

/**
 * `cargo.mjs` is server code: it runs in `sail serve`, the render service or a Nitro server, per request, so
 * `process.env` (and `global.process.env`, `globalThis.process.env`) stays as written and reads the server's
 * environment when the cargo runs. `process.env.NODE_ENV` is still replaced as the build's (Vite's value: the build
 * process's `NODE_ENV`, else the mode), so a bundled library's development branches stay out of the file
 */
export const cargoEnvOptions = (nodeEnv = process.env.NODE_ENV || 'production') => {
  const value = JSON.stringify(nodeEnv)
  return {
    define: {
      'process.env.NODE_ENV': value,
      'global.process.env.NODE_ENV': value,
      'globalThis.process.env.NODE_ENV': value,
    },
  } satisfies InlineConfig
}

/** How `cargo.mjs` is built, as the app's own build was */
export type CargoBuildOptions = {
  /** Vite's logger for it (`sail build` reports the lines as its app's) */
  customLogger?: Logger
  /** The build's mode (`--mode`): `import.meta.env.MODE` and the `.env.{mode}` files read; `production` by default */
  mode?: string
  /**
   * The folder whose `.env` files the app's code read: its own (the default), or its shared fleet's common root, where
   * the fleet's one Vite reads them
   */
  envDir?: string
}

/**
 * Runtime and inline cargo: bundles the app's cargo into `cargo.mjs` for `sail serve` to run per request: one file
 * (its dynamic imports inlined), an ES module whatever the nearest `package.json` says. Vite's server build for Node:
 * every dependency bundled in its Node build (a deployed dist dir has no `node_modules`), Node's built-ins left as
 * imports, so a cargo reads files and asks databases as it does in `sail dev`. `process.env` is read when it runs
 * (`cargoEnvOptions`); `import.meta.env` (the `MARINER_` variables, the mode) is the build's, the app's code's
 */
export const buildCargo = async (project: MarinerProject, outDir: string, options: CargoBuildOptions = {}) => {
  const entry = findCargoFile(project.root)
  if (!entry) return
  const { customLogger, mode = 'production', envDir } = options

  await build({
    ...cargoEnvOptions(),
    appType: 'custom',
    // With a logger of its own, Rolldown's reporter must not print past it (see QUIET_REPORTER in build.ts)
    ...(customLogger && { customLogger, logLevel: 'warn' as const }),
    mode,
    envPrefix: MARINER_ENV_PREFIX,
    ...(envDir && { envDir }),
    configFile: false,
    root: project.root,
    plugins: [nodeBuiltins()],
    ssr: { target: 'node', noExternal: true },
    // Vite's own list is the runtime's the build runs on, with Bun's packages on Bun (`nodeBuiltinName`)
    environments: { ssr: { resolve: { builtins: [/^(?:node|bun|npm):/, 'bun'] } } },
    build: {
      ssr: entry,
      outDir,
      emptyOutDir: false,
      // The app's own build has copied its public dir
      copyPublicDir: false,
      // What every supported runtime runs, as the server modules
      target: 'es2022',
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
