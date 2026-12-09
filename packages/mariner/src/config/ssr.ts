// Server rendering's opt-in (experimental). Imports nothing

/**
 * The `ssr` field of an app's `mariner.config`: `true` makes `sail build` also build the app's server module
 * (`server-[hash].mjs`, `navigator.render()`) and its CSS file (`style-[hash].css`). Vite's own `ssr` options have no
 * use in Mariner's builds: `environments.ssr` sets them for the server build
 */
export type SsrConfig = boolean

/** What is wrong with a config's `ssr` field (undefined: nothing; absent is fine) */
export const ssrConfigProblem = (ssr: unknown): string | undefined =>
  ssr === undefined || typeof ssr === 'boolean'
    ? undefined
    : `ssr must be true or false (server rendering), got ${JSON.stringify(ssr)}. Vite's ssr options go in environments.ssr`

/** The app renders on the server: its config says `ssr: true`. Throws on a value that is not a boolean */
export const rendersOnServer = (config: { ssr?: unknown }): boolean => {
  const problem = ssrConfigProblem(config.ssr)
  if (problem) throw new TypeError(problem)
  return config.ssr === true
}

/** A config as Vite takes it: Mariner's boolean `ssr` is no Vite option */
export const withoutSsrFlag = <Config extends { ssr?: unknown }>(config: Config): Omit<Config, 'ssr'> => {
  const { ssr, ...rest } = config
  return typeof ssr === 'boolean' ? rest : config
}
