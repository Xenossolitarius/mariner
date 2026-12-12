import { type ConfigEnv, runnerImport, type UserConfig } from 'vite'

type ConfigExport = UserConfig | Promise<UserConfig> | ((env: ConfigEnv) => UserConfig | Promise<UserConfig>)

/**
 * A config file loaded as an ES module whatever its `package.json` says, for a workspace without `"type": "module"`:
 * Vite's own loader would take the file for CommonJS there, whose `require` finds no `mariner-fe` (ES modules only).
 * `file` has no extension, as `loadConfigFromFile` is given it; `__dirname` and `__filename` are the file's, as there
 */
export const loadConfigModule = async (env: ConfigEnv, file: string, root: string) => {
  const { module, dependencies } = await runnerImport<{ default?: ConfigExport }>(file, {
    root,
    logLevel: 'error',
    define: { __dirname: 'import.meta.dirname', __filename: 'import.meta.filename' },
  })
  const config = await (typeof module.default === 'function' ? module.default(env) : module.default)
  if (typeof config !== 'object' || config === null) throw new Error('config must export or return an object.')
  return { path: file, config, dependencies }
}
